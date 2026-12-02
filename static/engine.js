/*
 * Campaign Tracker engine: calendar math, moons, seasons, holidays, weather and visibility.
 * Pure functions with no DOM access, so the same file can be tested in Node.
 *
 * Time model: every in-game day has an integer "absolute day" (day 0 = first day of the
 * calendar's epoch year). How a day is split depends on the calendar's timeMode:
 *   shifts4 (the default): 4 shifts, 0 Dawn, 1 Midday, 2 Dusk, 3 Overnight, so a day runs from dawn to the night after it;
 *   shifts2: 2 shifts, 0 Day (dawn to dusk) and 1 Night (dusk to the next dawn);
 *   hours: one slot per hour from midnight, like a normal calendar (hoursPerDay of them).
 * The campaign "now" is stored as an absolute slot = absDay * slotsPerDay(cal) + slot. Weather, light and
 * visibility are still worked out for the four quarters of the day (Dawn, Midday, Dusk, Overnight), and
 * every slot takes its quarter's (slotQuarter).
 */
(function (root) {
  'use strict';

  const SHIFT_KEYS = ['dawn', 'midday', 'dusk', 'overnight'];
  const DEFAULT_SHIFT_NAMES = ['Dawn', 'Midday', 'Dusk', 'Overnight'];
  const VIS_LABELS = ['Pitch black', 'Very dark', 'Dim', 'Fair', 'Good', 'Bright'];
  const MOON_PHASES = [
    ['New', '🌑'], ['Waxing crescent', '🌒'], ['First quarter', '🌓'], ['Waxing gibbous', '🌔'],
    ['Full', '🌕'], ['Waning gibbous', '🌖'], ['Last quarter', '🌗'], ['Waning crescent', '🌘'],
  ];

  // Baseline things a party can spend a shift doing on a journey (one task per character
  // per shift: travel roles, camp and provisions). The GM picks them into a shift's activity text,
  // which stays free text, so who does what and anything else can be written alongside.
  const SHIFT_ACTION_GROUPS = { travel: 'On the move', land: 'Living off the land', camp: 'In camp', other: 'Other' };
  const SHIFT_ACTIONS = [
    { name: 'Travel', group: 'travel', icon: '🥾', desc: 'Move towards the destination on foot, mounted, in a vehicle or by boat. Two shifts a day is comfortable; pushing on for a third or fourth is a forced march, and everyone tests their stamina. A rider, driver or rower can do nothing else, but passengers can keep watch, rest or sleep.' },
    { name: 'Navigate', group: 'travel', icon: '🧭', desc: 'Pick the route through unfamiliar or dangerous country. Done well, the party makes good time; done badly, it is slowed, strays off course or walks into trouble.' },
    { name: 'Scout ahead', group: 'travel', icon: '🔭', desc: 'Range ahead of the group to spot shortcuts, shelter, sites worth finding and signs of danger before the rest arrive.' },
    { name: 'Keep watch', group: 'travel', icon: '👁', desc: 'One lookout watches for threats, and can do so while travelling. Without one, the party gets no warning of what is coming.' },
    { name: 'Forage', group: 'land', icon: '🌿', desc: 'Search the area for edible plants or drinkable water. Searching the same place again yields less each time.' },
    { name: 'Hunt / trap', group: 'land', icon: '🏹', desc: 'Track game and bring it down, or set snares. The meat still has to be cooked before it is safe to eat.' },
    { name: 'Fish', group: 'land', icon: '🎣', desc: 'Needs a river, lake or coast and some fishing gear. It can be done from a moving boat.' },
    { name: 'Scrounge', group: 'land', icon: '🪵', desc: 'Search the surroundings for firewood, fuel or other raw materials.' },
    { name: 'Explore', group: 'land', icon: '🗺', desc: 'Stop the journey to search a site, ruin or landmark. It can take one shift or many, and it leaves no time for rest.' },
    { name: 'Make camp', group: 'camp', icon: '⛺', desc: 'Find a sheltered spot, light a fire and settle in, usually in the evening. A poor site invites a mishap during the night.' },
    { name: 'Cook', group: 'camp', icon: '🍲', desc: 'Turn caught or foraged food into safe meals over a fire or in a kitchen. Can happen in the same shift as making camp.' },
    { name: 'Manage provisions', group: 'camp', icon: '🎒', desc: 'Share out food and water and keep track of what is left. Careful handling stretches the supplies.' },
    { name: 'Stand guard', group: 'camp', icon: '🛡', desc: 'Stay awake to watch over the camp. The guard needs to sleep in some other shift.' },
    { name: 'Rest', group: 'camp', icon: '🔥', desc: 'Take it easy and recover from injury and strain. Being interrupted by a fight or similar drama spoils it.' },
    { name: 'Sleep', group: 'camp', icon: '💤', desc: 'Everyone needs at least one shift of sleep a day, usually overnight. Interrupted sleep does not count.' },
    { name: 'Repair', group: 'other', icon: '🔧', desc: 'Fix broken gear, a damaged vehicle or a wrecked camp. Serious damage takes a full shift of work.' },
    { name: 'Tend wounds', group: 'other', icon: '🩹', desc: 'Treat the injured, stop bleeding and nurse the sick.' },
    { name: 'Socialise / trade', group: 'other', icon: '🗣', desc: 'Spend time with locals or fellow travellers: bargain, buy supplies, gather rumours or carouse.' },
  ];
  /** Whether a shift's activity text names one of the "On the move" actions (Travel, Navigate, ...),
   * as the action picker writes them: separated by semicolons, commas or new lines. */
  function isOnTheMove(text) {
    const moving = new Set(SHIFT_ACTIONS.filter(a => a.group === 'travel').map(a => a.name.toLowerCase()));
    return String(text || '').split(/[;,\n]/).some(x => moving.has(x.trim().toLowerCase()));
  }
  /** Add an action's name to a shift's activity text, after anything already written there. */
  function addShiftAction(text, name) {
    const t = String(text || '').replace(/[\s;,]+$/, '');
    return t ? `${t}; ${name}` : name;
  }

  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---------------------------------------------------------------- calendar
  function prep(cal) {
    if (cal._prepped) return cal;
    const months = cal.months || [];
    cal.weekdays = cal.weekdays || [];
    cal.epochYear = Number(cal.epochYear || 0);
    cal.weekdayOffset = Number(cal.weekdayOffset || 0);
    cal._base = months.reduce((s, m) => s + Number(m.days || 0), 0);
    cal._extra = months.reduce((s, m) => s + Number(m.leapDays || 0), 0);
    if (cal._base <= 0 && !months.some(m => Number(m.days) > 0)) throw new Error('Calendar needs at least one month with days');
    // Leap rules repeat: after P years (the least common multiple of every interval in them) the pattern of long and
    // short years starts again. One pass over those P years gives every year's start and weekday count exactly,
    // however many rules there are and whichever months they add to.
    let P = 1;
    for (const mo of months) for (const t of leapTerms(cal, mo)) for (const n of [t.every, t.skip, t.unskip]) if (n > 0) P = lcm(P, n);
    if (!(P <= LEAP_PERIOD_MAX)) throw new Error(`These leap rules only repeat every ${P} years, which is too long to work out. Use intervals that share a multiple under ${LEAP_PERIOD_MAX}.`);
    const days = new Float64Array(P + 1), wdays = new Float64Array(P + 1);
    const hidden = (name, value) => Object.defineProperty(cal, name, { value, enumerable: false, writable: true });
    hidden('_period', P); hidden('_days', days); hidden('_wdays', wdays);
    for (let i = 0; i < P; i++) {
      let n = 0, w = 0;
      for (let m = 0; m < months.length; m++) {
        const len = Number(months[m].days || 0) + (monthLeaps(cal, i, m) ? Number(months[m].leapDays || 0) : 0);
        n += len;
        if (inWeek(months[m])) w += len;
      }
      days[i + 1] = days[i] + n; wdays[i + 1] = wdays[i] + w;
    }
    if (days[P] <= 0) throw new Error('Calendar needs at least one month with days');
    hidden('_prepped', true);
    return cal;
  }
  const LEAP_PERIOD_MAX = 100000;
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
  const lcm = (a, b) => a / gcd(a, b) * b;
  /** Festival (intercalary) days sit outside the weekday cycle unless marked keepWeekday (like the Shire's Yule days). */
  function inWeek(m) { return !ownWeek(m) && (!m.intercalary || !!m.keepWeekday); }
  /** A month's own week (month.week, a list of day names), or null. Such a month starts on its first weekday and counts
   * its own week through, and the calendar's week waits: the month after carries on from where the week left off. */
  function ownWeek(m) { return m && Array.isArray(m.week) && m.week.length ? m.week : null; }
  /** The weekday names month m goes by: its own week, the calendar's, or none for festival days outside the week. */
  function monthWeek(cal, m) {
    const mo = cal.months[m];
    return ownWeek(mo) || (inWeek(mo) ? cal.weekdays || [] : []);
  }
  /** The name of day d's weekday, or '' where it has none. */
  function weekdayName(cal, d) {
    const wd = weekday(cal, d);
    return wd === null ? '' : monthWeek(cal, fromAbs(cal, d).month)[wd] || '';
  }
  /**
   * The week day d falls in, as { from, to } absolute days: from the first weekday to the day before the next one. A
   * week also ends where a month with its own week begins or ends. Festival days outside the week stay with the week
   * they follow. A calendar with no weekdays counts seven days from d.
   */
  function weekBounds(cal, d) {
    prep(cal);
    const kind = x => { const p = fromAbs(cal, x), mo = cal.months[p.month]; return ownWeek(mo) ? `${p.year}|${p.month}` : inWeek(mo) && cal.weekdays.length ? 'main' : null; };
    if (!cal.weekdays.length && kind(d) === null) return { from: d, to: d + 6 };
    const edge = (a, b) => { const ka = kind(a), kb = kind(b); return ka !== null && kb !== null && ka !== kb; };
    let from = d, to = d;
    for (let guard = 0; guard < 400 && weekday(cal, from) !== 0 && !edge(from - 1, from); guard++) from--;
    for (let guard = 0; guard < 400 && weekday(cal, to + 1) !== 0 && !edge(to, to + 1); guard++) to++;
    return { from, to };
  }
  /** The names of the day's four quarters, which weather and light are worked out for: the shift names in four-shift mode. */
  function quarterNames(cal) {
    let n = timeMode(cal) === 'shifts4' ? cal.shiftNames || [] : [];
    // campaigns made before the rename saved the old defaults (moved to dawn-first order by the server); they get the new ones
    if (n.join() === 'Dawn,Noon,Dusk,Overnight') n = [];
    return DEFAULT_SHIFT_NAMES.map((d, i) => n[i] || d);
  }
  /** The name of every slot of a day: the four shift names, Day and Night, or the hours (00:00, 01:00…). */
  function shiftNames(cal) {
    const m = timeMode(cal);
    if (m === 'shifts2') return ['Day', 'Night'];
    if (m === 'hours') return Array.from({ length: slotsPerDay(cal) }, (_, h) => `${String(h).padStart(2, '0')}:00`);
    return quarterNames(cal);
  }

  // ---------------------------------------------------------------- time modes
  const TIME_MODES = { shifts4: 'Four shifts (Dawn, Midday, Dusk, Overnight)', shifts2: 'Two shifts (Day and Night)', hours: 'Hours, like a normal calendar' };
  function timeMode(cal) { return TIME_MODES[cal && cal.timeMode] ? cal.timeMode : 'shifts4'; }
  /** How many slots (shifts or hours) a day has. Hours mode has one per hour of the calendar's day, up to 240. */
  function slotsPerDay(cal) {
    const m = timeMode(cal);
    if (m === 'shifts2') return 2;
    if (m === 'hours') return clamp(Math.round(Number(cal.hoursPerDay) || 24), 1, 240);
    return 4;
  }
  /** How many of the calendar's hours one slot lasts. */
  function slotHours(cal) { return (Number(cal.hoursPerDay) || 24) / slotsPerDay(cal); }
  /** "shift" or "hour": what a slot is called in this calendar. */
  function slotWord(cal) { return timeMode(cal) === 'hours' ? 'hour' : 'shift'; }
  /** The quarter of the day (0 Dawn, 1 Midday, 2 Dusk, 3 Overnight) whose weather and light a slot takes.
   * Day takes Midday's and Night Overnight's; an hour takes the quarter it falls in, hours before dawn the overnight one. */
  function slotQuarter(cal, slot) {
    const m = timeMode(cal);
    if (m === 'shifts2') return slot ? 3 : 1;
    if (m === 'hours') return (Math.floor(4 * slot / slotsPerDay(cal)) + 3) % 4;
    return slot;
  }
  /**
   * The part of the day a slot covers, as [from, to] in the calendar's hours from midnight. Dawn starts a quarter of
   * the way into the day; Overnight is the quarter before it. Day and Night are the halves from then, so Night runs
   * past midnight (to is more than a day's hours).
   */
  function slotSpan(cal, slot) {
    const H = Number(cal.hoursPerDay) || 24, m = timeMode(cal);
    if (m === 'shifts2') return slot ? [3 * H / 4, 5 * H / 4] : [H / 4, 3 * H / 4];
    if (m === 'hours') { const n = slotsPerDay(cal); return [slot * H / n, (slot + 1) * H / n]; }
    const from = mod(Number(slot) + 1, 4) * H / 4;
    return [from, from + H / 4];
  }
  /** A day's weather by quarter (from shiftWeather, or the server's partial copy) as weather by slot. */
  function slotsFromQuarters(cal, quarters) {
    return Array.from({ length: slotsPerDay(cal) }, (_, i) => (quarters && quarters[slotQuarter(cal, i)]) || null);
  }

  /** A leap rule as whole numbers: { every, offset, skip, unskip }, or null when it never comes round. */
  function leapTerm(t) {
    const n = v => Math.max(0, Math.trunc(Number(v)) || 0);
    const every = n(t && t.every);
    return every > 0 ? { every, offset: Math.trunc(Number(t.offset)) || 0, skip: n(t.skip), unskip: n(t.unskip) } : null;
  }
  /**
   * The leap rules a month's leap days follow. A month may carry its own (month.leapRule, a list: the month is long
   * in a year any one of them picks), which is how a calendar has several leap days on different counts, or a month
   * that only some years have (no days of its own, all of them leap days). Without one it follows the calendar's rule.
   */
  function leapTerms(cal, mo) {
    if (!(Number(mo.leapDays) > 0)) return [];
    const own = (Array.isArray(mo.leapRule) ? mo.leapRule : []).map(leapTerm).filter(Boolean);
    if (own.length) return own;
    const t = leapTerm(cal.leap);
    return t ? [t] : [];
  }
  /** Whether a rule picks year y: every N years counted from its offset, except every skip, unless every unskip. */
  function leapTermHit(t, y) {
    const s = y - t.offset;
    if (mod(s, t.every) !== 0) return false;
    if (t.skip && mod(s, t.skip) === 0) return !!(t.unskip && mod(s, t.unskip) === 0);
    return true;
  }
  /** Whether month m gets its leap days in year y. */
  function monthLeaps(cal, y, m) { return leapTerms(cal, cal.months[m]).some(t => leapTermHit(t, y)); }
  /** Days (or days that count toward the weekday) from the start of year 0 to the start of year y. */
  function daysToYear(cal, y, table) { return Math.floor(y / cal._period) * table[cal._period] + table[mod(y, cal._period)]; }
  /** Whether year y is longer than the shortest year: some month has its leap days. */
  function isLeap(cal, y) { prep(cal); return cal.months.some((mo, m) => monthLeaps(cal, y, m)); }
  function yearStart(cal, y) { prep(cal); return daysToYear(cal, y, cal._days) - daysToYear(cal, cal.epochYear, cal._days); }
  function yearLength(cal, y) { prep(cal); const i = mod(y, cal._period); return cal._days[i + 1] - cal._days[i]; }
  function monthLength(cal, y, m) {
    const mo = cal.months[m];
    return Number(mo.days) + (monthLeaps(cal, y, m) ? Number(mo.leapDays || 0) : 0);
  }
  /** Whether the calendar's years are ever numbered 0. With cal.noYearZero the year before 1 is shown as -1. */
  function yearNumber(cal, y) { return cal.noYearZero && y <= 0 ? y - 1 : y; }
  /** The calendar year a typed year number means (the inverse of yearNumber). */
  function yearFromNumber(cal, n) { return cal.noYearZero && n < 0 ? n + 1 : n; }
  /**
   * What the calendar adds up to, for checking it in the editor: the average year and month, the shortest and
   * longest year, and how many years pass before the leap pattern repeats. Months are counted the years they appear;
   * festival days are left out of the month average.
   */
  function calendarStats(cal) {
    prep(cal);
    const P = cal._period;
    let min = Infinity, max = 0, months = 0, monthDays = 0;
    for (let i = 0; i < P; i++) {
      const len = cal._days[i + 1] - cal._days[i];
      min = Math.min(min, len); max = Math.max(max, len);
      cal.months.forEach((mo, m) => { const n = monthLength(cal, i, m); if (n > 0 && !mo.intercalary) { months++; monthDays += n; } });
    }
    return { period: P, avgYear: cal._days[P] / P, minYear: min, maxYear: max, avgMonth: months ? monthDays / months : 0, monthsPerYear: months / P,
      week: cal.weekdays.length, avgWeeks: cal.weekdays.length ? cal._wdays[P] / P / cal.weekdays.length : 0 };
  }

  /** absolute day -> {year, month (index), day (1-based), doy, intercalary} */
  function fromAbs(cal, d) {
    prep(cal);
    let y = cal.epochYear + Math.floor(d / (cal._days[cal._period] / cal._period));
    while (yearStart(cal, y) > d) y--;
    while (yearStart(cal, y + 1) <= d) y++;
    let doy = d - yearStart(cal, y);
    const out = { year: y, doy };
    for (let m = 0; m < cal.months.length; m++) {
      const len = monthLength(cal, y, m);
      if (doy < len) {
        out.month = m; out.day = doy + 1; out.intercalary = !!cal.months[m].intercalary;
        return out;
      }
      doy -= len;
    }
    out.month = cal.months.length - 1; out.day = 1; out.intercalary = false;
    return out;
  }
  function toAbs(cal, y, m, day) {
    prep(cal);
    let d = yearStart(cal, y);
    for (let i = 0; i < m; i++) d += monthLength(cal, y, i);
    return d + (day - 1);
  }
  /** weekday index or null (intercalary days and calendars without weeks have none) */
  function weekday(cal, d) {
    prep(cal);
    const p = fromAbs(cal, d), own = ownWeek(cal.months[p.month]);
    if (own) return mod(p.day - 1, own.length);
    if (!cal.weekdays.length) return null;
    if (!inWeek(cal.months[p.month])) return null;
    // with weekReset every month starts on the first weekday, so the week never carries over from the month before
    if (cal.weekReset) return mod(p.day - 1, cal.weekdays.length);
    let count = daysToYear(cal, p.year, cal._wdays) - daysToYear(cal, cal.epochYear, cal._wdays);
    for (let m = 0; m < p.month; m++) if (inWeek(cal.months[m])) count += monthLength(cal, p.year, m);
    count += p.day - 1;
    return mod(cal.weekdayOffset + count, cal.weekdays.length);
  }
  /** Days in the calendar's week: one per weekday name, any number of them. A calendar without weekdays counts 7 for "a week". */
  function weekLength(cal) { return cal.weekdays && cal.weekdays.length ? cal.weekdays.length : 7; }
  /** The most times one weekday can fall in a month (5 for Gregorian, 4 for the Imperial 8-day week, 10 for a 3-day week of 30-day months). */
  function maxWeekdaysInMonth(cal) {
    const W = (cal.weekdays || []).length;
    return (cal.months || []).reduce((n, m) => {
      const w = ownWeek(m) ? m.week.length : inWeek(m) ? W : 0;
      return w ? Math.max(n, Math.ceil((Number(m.days || 0) + Number(m.leapDays || 0)) / w)) : n;
    }, 0);
  }
  /** 1 → '1st', 2 → '2nd', 11 → '11th', 22 → '22nd' */
  function ordinal(n) {
    const t = n % 100;
    return n + (t >= 11 && t <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
  }

  // ---------------------------------------------------------------- eras
  /**
   * Eras name stretches of years: { name, abbr, start, restart, before }. An era runs from its first year (start)
   * until the next era starts. A restart era counts its own years from 1; otherwise it keeps the calendar's year
   * number. One era may be marked before: it covers the years before its start, counted back from 1 (like BC).
   */
  function eraList(cal) {
    // an imported file or the raw JSON box can hold anything, so skip what isn't an era
    return (Array.isArray(cal.eras) ? cal.eras : []).map((e, i) => (e && typeof e === 'object' ? { ...e, start: Number(e.start) || 0, index: i } : null))
      .filter(e => e && (e.name || e.abbr));
  }
  /** The era year y falls in and its number there: { era, year }. era is null when no era covers y. */
  function eraOf(cal, y) {
    const list = eraList(cal);
    let cur = null;
    for (const e of list.filter(e => !e.before).sort((a, b) => a.start - b.start)) if (y >= e.start) cur = e;
    if (cur) return { era: cur, year: cur.restart ? y - cur.start + 1 : y };
    const pre = list.find(e => e.before);
    if (pre && y < pre.start) return { era: pre, year: pre.start - y };
    return { era: null, year: yearNumber(cal, y) };
  }
  /** The calendar year of year n of era e (the inverse of eraOf). With no era, pass the calendar so a year before 1 is read right. */
  function eraYear(e, n, cal) {
    if (!e) return cal ? yearFromNumber(cal, n) : n;
    const start = Number(e.start) || 0;
    return e.before ? start - n : e.restart ? start + n - 1 : n;
  }
  /** "1492 DR": the year's number in its era with the era's abbreviation, or the calendar's year suffix where no era covers it. */
  function yearLabel(cal, y) {
    const { era, year } = eraOf(cal, y);
    const suffix = era ? era.abbr : cal.yearSuffix;
    return suffix ? `${year} ${suffix}` : String(year);
  }
  /**
   * Cycles name the years in a repeating round, like a zodiac: { name, start, names }. start is a year that takes the
   * first name. Returns one { name, value, index } per cycle for year y.
   */
  function cycleList(cal) {
    return (Array.isArray(cal.cycles) ? cal.cycles : []).filter(c => c && typeof c === 'object' && Array.isArray(c.names) && c.names.length)
      .map(c => ({ name: String(c.name || ''), start: Math.trunc(Number(c.start)) || 0, names: c.names.map(String) }));
  }
  function cyclesOf(cal, y) {
    return cycleList(cal).map(c => { const index = mod(y - c.start, c.names.length); return { name: c.name, value: c.names[index], index }; });
  }
  function fmtDate(cal, d, opts = {}) {
    const p = fromAbs(cal, d);
    const mo = cal.months[p.month];
    const W = opts.noWeekday ? '' : weekdayName(cal, d);
    if (p.intercalary && monthLength(cal, p.year, p.month) === 1) return `${W ? `${W}, ` : ''}${mo.name}, ${yearLabel(cal, p.year)}`;
    const fmt = cal.dateFormat || '{W}, {d} {M} {Y}';
    // {w} is the name of the week within the month, for months that name theirs (Glorantha's Disorder Week, Harmony Week…)
    const wk = (mo.weeks || [])[Math.floor((p.day - 1) / (monthWeek(cal, p.month).length || weekLength(cal)))] || '';
    let out = fmt.replace('{d}', p.day).replace('{M}', mo.name).replace('{Y}', yearLabel(cal, p.year)).replace('{W}', W).replace('{w}', wk)
      .replace('{E}', (eraOf(cal, p.year).era || {}).name || '').replace('{C}', cyclesOf(cal, p.year).map(c => c.value).join(', '));
    return out.replace(/(,\s*)+,/g, ',').replace(/^[\s,·—-]+/, '').trim();
  }
  /** A date typed as words, the inverse of fmtDate: "12 Firstmonth", "Firstmonth 12", "12 Firstmonth 1492" or
   * "12 Firstmonth 1492 DR". The month is matched from the start of its name (the first in calendar order); the year
   * defaults to nearDay's. Returns the absolute day, or null when it can't be read or the month hasn't that day. */
  function parseDate(cal, text, nearDay) {
    prep(cal);
    const words = String(text || '').trim().split(/[\s,]+/).filter(Boolean);
    const nums = [], name = [];
    let era = null;
    for (const w of words) {
      if (/^\d+$/.test(w)) nums.push(Number(w));
      else if (nums.length >= 2 && !era && (era = eraList(cal).find(e => (e.abbr || '').toLowerCase() === w.toLowerCase()))) continue;
      else name.push(w.toLowerCase());
    }
    if (!nums.length || nums.length > 2 || !name.length) return null;
    const q = name.join(' ');
    const m = cal.months.findIndex(mo => String(mo.name || '').toLowerCase().startsWith(q));
    if (m < 0) return null;
    const y = nums.length === 2 ? eraYear(era, nums[1], cal) : fromAbs(cal, nearDay || 0).year;
    const day = nums[0];
    if (day < 1 || day > monthLength(cal, y, m)) return null;
    return toAbs(cal, y, m, day);
  }
  function fmtShift(cal, absShift) {
    const n = slotsPerDay(cal), d = Math.floor(absShift / n), s = mod(absShift, n);
    return `${shiftNames(cal)[s]} · ${fmtDate(cal, d)}`;
  }

  /** Move n months forward/back keeping the day number (clamped). Intercalary months are skipped. */
  function addMonths(cal, d, n) {
    const p = fromAbs(cal, d);
    let y = p.year, m = p.month;
    const step = n >= 0 ? 1 : -1;
    let left = Math.abs(n);
    while (left > 0) {
      m += step;
      if (m >= cal.months.length) { m = 0; y++; }
      if (m < 0) { m = cal.months.length - 1; y--; }
      if (!cal.months[m].intercalary || cal.months.every(x => x.intercalary)) left--;
    }
    return toAbs(cal, y, m, Math.min(p.day, monthLength(cal, y, m)));
  }

  // ---------------------------------------------------------------- seasons
  const SEASON_TYPES = ['spring', 'summer', 'autumn', 'winter', 'none'];
  const SEASON_FLIP = { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' };

  /**
   * Whether the seasons go by length and drift: cal.seasonMode is 'length' and every season has a length in days
   * (which may be a fraction). They then follow one another in a round of their own from absolute day
   * cal.seasonStart, whatever the year's length, so their dates move from year to year.
   */
  function seasonsDrift(cal) {
    return cal.seasonMode === 'length' && (cal.seasons || []).length > 0 && cal.seasons.every(s => Number(s.length) > 0);
  }
  /** The length in days of one round of drifting seasons. */
  function seasonRound(cal) { return cal.seasons.reduce((a, s) => a + Number(s.length), 0); }
  /** The drifting season at the start of day d: { index, from, to }, its place in cal.seasons and the days it runs over. */
  function seasonSpan(cal, d) {
    const total = seasonRound(cal), start = Number(cal.seasonStart) || 0;
    let from = start + Math.floor((d - start) / total) * total;
    for (let i = 0; ; i++) {
      const len = Number(cal.seasons[i].length);
      if (d < from + len || i === cal.seasons.length - 1) return { index: i, from, to: from + len };
      from += len;
    }
  }
  /** Season start days of a year, sorted by day-of-year. Drifting seasons give each start that falls in the year, so a
   * season may be there twice, or not at all. */
  function seasonStarts(cal, year) {
    if (seasonsDrift(cal)) {
      const y0 = yearStart(cal, year), end = y0 + yearLength(cal, year), out = [];
      for (let sp = seasonSpan(cal, y0), guard = 0; sp.from < end && guard < 5000; sp = seasonSpan(cal, Math.max(Math.ceil(sp.to), Math.ceil(sp.from) + 1)), guard++) {
        const at = Math.ceil(sp.from);
        if (at >= y0 && at < end && seasonSpan(cal, at).index === sp.index) { const p = fromAbs(cal, at); out.push({ s: cal.seasons[sp.index], month: p.month, day: p.day, doy: at - y0 }); }
      }
      return out;
    }
    return (cal.seasons || []).map(s => {
      const m = clamp(Number(s.month) || 0, 0, cal.months.length - 1);
      const day = clamp(Number(s.day) || 1, 1, monthLength(cal, year, m));
      return { s, month: m, day, doy: toAbs(cal, year, m, day) - yearStart(cal, year) };
    }).sort((a, b) => a.doy - b.doy);
  }

  /**
   * Season on absolute day d. Season dates are written for the calendar's own hemisphere
   * (cal.hemisphere, default north); a region in the other hemisphere gets the opposite season.
   */
  function season(cal, d, hemisphere) {
    if (!(cal.seasons || []).length) return { name: '', type: 'none' };
    let cur;
    if (seasonsDrift(cal)) cur = cal.seasons[seasonSpan(cal, d).index];
    else {
      const p = fromAbs(cal, d);
      const starts = seasonStarts(cal, p.year);
      cur = starts[starts.length - 1].s; // wraps from previous year
      for (const x of starts) if (x.doy <= p.doy) cur = x.s;
    }
    let name = cur.name, type = cur.type || 'none';
    if (hemisphere && hemisphere !== (cal.hemisphere || 'north') && SEASON_FLIP[type]) {
      type = SEASON_FLIP[type];
      const twin = cal.seasons.find(s => s.type === type);
      if (twin) name = twin.name;
    }
    return { name, type };
  }

  /**
   * Which seasons each month of a year falls in: [{ month, seasons: [{ name, type, from, to }] }],
   * where from/to are day numbers within the month.
   */
  function monthSeasons(cal, year = cal.epochYear) {
    return cal.months.map((mo, m) => {
      const len = monthLength(cal, year, m), out = [];
      for (let day = 1; day <= len; day++) {
        const s = season(cal, toAbs(cal, year, m, day));
        const last = out[out.length - 1];
        if (last && last.name === s.name && last.type === s.type) last.to = day;
        else out.push({ name: s.name, type: s.type, from: day, to: day });
      }
      return { month: m, seasons: out };
    });
  }

  // ---------------------------------------------------------------- sunrise and sunset
  /** A clock time ("06:30", "6.5" or 6.5) as hours from midnight, or null when blank or unreadable. */
  function parseClock(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const s = String(v).trim(), m = s.match(/^(\d{1,3})(?::(\d{1,2}))?$/);
    if (m) return Number(m[1]) + (m[2] ? Number(m[2]) / 60 : 0);
    const n = Number(s);
    return s && Number.isFinite(n) ? n : null;
  }
  /** Hours from midnight as "HH:MM" (an hour is 60 minutes whatever the length of the day). */
  function fmtClock(h) {
    const mins = Math.round(h * 60);
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mod(mins, 60)).padStart(2, '0')}`;
  }
  /**
   * Sunrise and sunset on absolute day d: { sunrise, sunset, daylight } in hours from midnight, or null when no season
   * gives times. Each season may set the times on its start day; days in between blend from one to the next, wrapping
   * into the next year. A region in the other hemisphere takes the times from half a year away.
   */
  function sunTimes(cal, d, hemisphere) {
    if (!(cal.seasons || []).some(s => parseClock(s.sunrise) !== null && parseClock(s.sunset) !== null)) return null;
    const H = Number(cal.hoursPerDay) || 24;
    if (seasonsDrift(cal)) {
      // drifting seasons: blend from the last season start with times to the next, along the round
      const total = seasonRound(cal), start = Number(cal.seasonStart) || 0;
      if (hemisphere && hemisphere !== (cal.hemisphere || 'north')) d += total / 2;
      const base = start + Math.floor((d - start) / total) * total, pts = [];
      for (const turn of [-1, 0, 1]) {
        let at = base + turn * total;
        for (const s of cal.seasons) {
          const r = parseClock(s.sunrise), t = parseClock(s.sunset);
          if (r !== null && t !== null) pts.push({ at, r, s: t });
          at += Number(s.length);
        }
      }
      let a = pts[0], b = pts[pts.length - 1];
      for (const x of pts) if (x.at <= d) a = x;
      for (let i = pts.length - 1; i >= 0; i--) if (pts[i].at > d) b = pts[i];
      const f = b.at > a.at ? (d - a.at) / (b.at - a.at) : 0;
      const sunrise = clamp(a.r + (b.r - a.r) * f, 0, H), sunset = clamp(a.s + (b.s - a.s) * f, 0, H);
      return { sunrise, sunset, daylight: Math.max(0, sunset - sunrise) };
    }
    let p = fromAbs(cal, d);
    if (hemisphere && hemisphere !== (cal.hemisphere || 'north')) p = fromAbs(cal, d + Math.floor(yearLength(cal, p.year) / 2));
    const len = yearLength(cal, p.year);
    const pts = seasonStarts(cal, p.year).map(x => ({ doy: x.doy, r: parseClock(x.s.sunrise), s: parseClock(x.s.sunset) }))
      .filter(x => x.r !== null && x.s !== null);
    let a = pts[pts.length - 1], b = pts[0];
    for (const x of pts) if (x.doy <= p.doy) a = x;
    b = pts[(pts.indexOf(a) + 1) % pts.length];
    const from = a.doy <= p.doy ? a.doy : a.doy - len, to = b.doy > p.doy ? b.doy : b.doy + len;
    const f = to > from ? (p.doy - from) / (to - from) : 0;
    const sunrise = clamp(a.r + (b.r - a.r) * f, 0, H), sunset = clamp(a.s + (b.s - a.s) * f, 0, H);
    return { sunrise, sunset, daylight: Math.max(0, sunset - sunrise) };
  }
  const SUN_EVENTS = { longest: 'Longest day', shortest: 'Shortest day', equinox_rising: 'Equinox, days lengthening', equinox_falling: 'Equinox, days shortening' };
  /**
   * The year's turning points, from the sunrise and sunset times: the longest and shortest day, and the two equinoxes
   * (the days when day and night are nearest equal, once as the days lengthen and once as they shorten). Returns
   * [{ day, kind }] with absolute days, empty when the seasons give no times or every day is as long as the next.
   * A region in the other hemisphere has them half a year away, as sunTimes does.
   */
  function sunEvents(cal, year, hemisphere) {
    prep(cal);
    const key = `${year}|${hemisphere || ''}`;
    if (!cal._sunEvents) Object.defineProperty(cal, '_sunEvents', { value: new Map(), enumerable: false });
    if (cal._sunEvents.has(key)) return cal._sunEvents.get(key);
    const out = [], start = yearStart(cal, year), len = yearLength(cal, year), half = (Number(cal.hoursPerDay) || 24) / 2;
    const light = d => { const t = sunTimes(cal, d, hemisphere); return t ? t.daylight : null; };
    if (light(start) !== null) {
      let hi = start, lo = start;
      const L = Array.from({ length: len + 1 }, (_, i) => light(start - 1 + i)); // L[0] is the day before the year
      for (let i = 1; i <= len; i++) { if (L[i] > light(hi) + 1e-9) hi = start + i - 1; if (L[i] < light(lo) - 1e-9) lo = start + i - 1; }
      if (light(hi) - light(lo) > 1e-6) {
        out.push({ day: hi, kind: 'longest' }, { day: lo, kind: 'shortest' });
        // an equinox is where the day's length crosses half the day: the nearer of the two days either side
        for (let i = 1; i <= len; i++) {
          const a = L[i - 1] - half, b = L[i] - half;
          if (a < 0 && b >= 0) out.push({ day: start + i - 1 - (Math.abs(a) < Math.abs(b) && i > 1 ? 1 : 0), kind: 'equinox_rising' });
          if (a > 0 && b <= 0) out.push({ day: start + i - 1 - (Math.abs(a) < Math.abs(b) && i > 1 ? 1 : 0), kind: 'equinox_falling' });
        }
      }
    }
    out.sort((a, b) => a.day - b.day);
    cal._sunEvents.set(key, out);
    return out;
  }
  /** The turning points that fall on day d: [{ day, kind, label }]. */
  function sunEventsOn(cal, d, hemisphere) {
    if (!(cal.seasons || []).some(x => x && x.sunrise)) return [];
    return sunEvents(cal, fromAbs(cal, d).year, hemisphere).filter(e => e.day === d).map(e => ({ ...e, label: SUN_EVENTS[e.kind] }));
  }
  /** Natural light 0–5 at hour t of a day with these sun times: daylight 5, the hour after sunrise and before sunset 4,
   * the hour of twilight either side 2, night 0. */
  function sunLight(cal, sun, t) {
    const tw = (Number(cal.hoursPerDay) || 24) / 24;
    if (sun.sunset <= sun.sunrise) return 0;
    if (t >= sun.sunrise + tw && t <= sun.sunset - tw) return 5;
    if (t >= sun.sunrise && t <= sun.sunset) return 4;
    if (t >= sun.sunrise - tw && t <= sun.sunset + tw) return 2;
    return 0;
  }
  /** How much lighter (or darker) a quarter of the day is with these sun times than with sunrise and sunset at a quarter
   * and three quarters of the day, the even split the quarters' base scores assume. The quarter runs on the clock as
   * hours mode places it: Dawn from a quarter of the day, Overnight from midnight. */
  function sunShift(cal, sun, quarter) {
    const H = Number(cal.hoursPerDay) || 24, even = { sunrise: H / 4, sunset: 3 * H / 4 }, start = mod(quarter + 1, 4) * H / 4, n = 12;
    let diff = 0;
    for (let i = 0; i < n; i++) {
      const t = start + (i + 0.5) * H / 4 / n;
      diff += sunLight(cal, sun, t) - sunLight(cal, even, t);
    }
    return Math.round(diff / n);
  }

  // ---------------------------------------------------------------- moons
  // Glorantha's Red Moon hangs still over Glamour and turns once a week, so its phase follows the weekday: Black on
  // Clayday and Full on Wildday as seen from Dragon Pass. The phases sweep clockwise round it as bands hundreds of miles
  // wide, so at the same moment other lands see other phases, and Glamour, under it, always sees it Full (redMoonForum).
  // Each phase is placed in an ordinary moon's cycle (0 black, 0.5 full) for the light it gives and its icon.
  const RED_MOON_PHASES = [['Black', 0], ['Crescent-Coming', 0.125], ['Empty Half', 0.25], ['Full', 0.5], ['Full Half', 0.75],
    ['Crescent-Going', 0.875], ['Dying', 0.92]];
  // A region sees it by where it lies around the Red Moon: its bearing from Glamour, in degrees clockwise from north.
  // Each phase is a wedge of 360/7 degrees and the wedges turn clockwise once a week, so a land a seventh of the way
  // round from Dragon Pass sees Dragon Pass's phase a day later. The bearings put each land in the band the thread names.
  const RED_MOON_DEGREES_A_DAY = 360 / 7;
  const RED_MOON_DRAGON_PASS = 175;
  /** The sixteen compass points a region can be placed at around the Red Moon, with the lands that lie that way. */
  const RED_MOON_POINTS = [[0, 'North', 'Valind\'s Glacier, Eol & the White Sea'], [22.5, 'North-northeast', ''], [45, 'Northeast', ''],
    [67.5, 'East-northeast', 'Pent & the Blue Moon Plateau'], [90, 'East', 'Kralorela'], [112.5, 'East-southeast', 'Teshnos & the East Isles'],
    [135, 'Southeast', 'the Wastelands & Dagori Inkarth'], [157.5, 'South-southeast', 'Prax & the Storm Mountains'],
    [180, 'South', 'Dragon Pass, Sartar & Kethaela'], [202.5, 'South-southwest', 'Maniria & Fonrit'], [225, 'Southwest', ''],
    [247.5, 'West-southwest', 'Ralios & Seshnela'], [270, 'West', 'the Rockwood Mountains'], [292.5, 'West-northwest', 'Fronela'],
    [315, 'Northwest', ''], [337.5, 'North-northwest', 'Carmania']];
  /** A region's bearing from the Red Moon, 'full' under it, or null when it has none of its own: set on it, or from the
   * days-ahead band of campaigns made before bearings (0 Dragon Pass, 1 Ralios … 6 Kralorela), or else the Glorantha
   * preset's for a region of the same name, so campaigns made from the preset before every land had one still get it. */
  function redMoonBearing(region) {
    const s = region?.settings || {};
    if (s.moon_shift === 'full') return 'full';
    if (s.moon_bearing !== undefined && s.moon_bearing !== null && s.moon_bearing !== '' && Number.isFinite(Number(s.moon_bearing))) return mod(Number(s.moon_bearing), 360);
    if (s.moon_shift !== undefined && s.moon_shift !== null && Number.isFinite(Number(s.moon_shift))) return mod(RED_MOON_DRAGON_PASS + Number(s.moon_shift) * RED_MOON_DEGREES_A_DAY, 360);
    const p = region?.name && PRESETS.glorantha.regions.find(r => r.name === region.name);
    return p && p.settings !== s ? redMoonBearing(p) : null;
  }
  const RED_MOON_CLAYDAY = 2;
  /** Whether a moon is Glorantha's Red Moon: marked so, or (in campaigns made before it was) the preset's weekly Red Moon. */
  const isRedMoon = moon => moon.kind === 'red_moon' || (moon.kind === undefined && moon.name === 'Red Moon' && Number(moon.cycle) === 7);
  /** How far round its cycle a moon is at noon on day d (0 new, 0.5 full), before any steps or pattern. */
  function moonTurn(moon, d) {
    let ph = (d + 0.5 - Number(moon.ref || 0)) / (Number(moon.cycle) || 28);
    if (moon.erratic) ph += 0.18 * Math.sin(d / 7.3) + 0.11 * Math.sin(d / 3.1 + 1.7);
    return mod(ph, 1);
  }
  const MOON_STEPS_MIN = 4, MOON_STEPS_MAX = 40;
  /** How many phases a moon steps through in a cycle (moon.phases, kept within 4 to 40), or 0 for a smooth moon. */
  function moonSteps(moon) {
    const n = Math.round(Number(moon.phases));
    return Number.isFinite(n) && n !== 0 && moon.phases !== null && moon.phases !== '' && moon.phases !== undefined ? clamp(n, MOON_STEPS_MIN, MOON_STEPS_MAX) : 0;
  }
  /** A moon's hand-written phases (moon.pattern: each 0 new to 7 waning crescent), or null when it has none. */
  function moonPattern(moon) {
    if (!Array.isArray(moon.pattern)) return null;
    const p = moon.pattern.filter(x => x !== '' && x !== null && Number.isInteger(Number(x)) && Number(x) >= 0 && Number(x) <= 7).map(Number);
    return p.length ? p : null;
  }
  /** A moon on day d. cal and region are needed for the Red Moon, whose phase follows the weekday and the region. */
  function moonPhase(moon, d, cal, region) {
    if (cal && isRedMoon(moon)) {
      const bearing = redMoonBearing(region) ?? RED_MOON_DRAGON_PASS;
      const wd = weekday(cal, d);
      // a festival day outside the week keeps counting from the days around it
      const day = wd ?? mod(d - RED_MOON_CLAYDAY, 7);
      // days ahead of Dragon Pass, from -3.5 to 3.5, and the phase the land is in at midday
      const ahead = bearing === 'full' ? 0 : (mod(bearing - RED_MOON_DRAGON_PASS + 180, 360) - 180) / RED_MOON_DEGREES_A_DAY;
      const idx = bearing === 'full' ? 3 : mod(Math.floor(day - RED_MOON_CLAYDAY + ahead + 0.5), 7);
      const [label, ph] = RED_MOON_PHASES[idx];
      const illum = Math.round((1 - Math.cos(2 * Math.PI * ph)) / 2 * 1e9) / 1e9;
      return { name: moon.name, phase: ph, illum, label, icon: MOON_PHASES[mod(Math.round(ph * 8), 8)][1], color: moon.color, shadow: moon.shadow, hidden: !!moon.hidden, redMoon: true };
    }
    let ph = moonTurn(moon, d);
    const pattern = moonPattern(moon), steps = pattern ? 0 : moonSteps(moon);
    // a pattern holds each of its phases for an equal share of the cycle; steps round the phase to so many a cycle
    if (pattern) ph = pattern[Math.min(pattern.length - 1, Math.floor(ph * pattern.length))] / 8;
    else if (steps) ph = mod(Math.round(ph * steps) / steps, 1);
    // rounded, since Math.cos may differ in the last bit between engines (Firefox and V8 do on Eberron's moons)
    const illum = Math.round((1 - Math.cos(2 * Math.PI * ph)) / 2 * 1e9) / 1e9;
    const idx = mod(Math.round(ph * 8), 8);
    return { name: moon.name, phase: ph, illum, label: MOON_PHASES[idx][0], icon: MOON_PHASES[idx][1], color: moon.color, shadow: moon.shadow, hidden: !!moon.hidden,
      ...(steps ? { steps } : {}), ...(pattern ? { pattern: true } : {}) };
  }
  /** Every moon on day d, in the calendar's order, for working out moonlight. */
  function allMoons(cal, d, region) { return (cal.moons || []).map(m => moonPhase(m, d, cal, region)); }
  /** The moons to show on day d. A moon the GM hides reaches a player with no name (unseen): it still gives its
   * light, so everyone gets the same visibility, but it is never listed. A GM's copy has it, marked hidden. */
  function moons(cal, d, region) { return (cal.moons || []).filter(m => !m.unseen).map(m => moonPhase(m, d, cal, region)); }

  // ---------------------------------------------------------------- holidays
  /** n counts from the start (1 = first); a negative n counts from the end (-1 = last, -2 = second to last). */
  function nthWeekdayStart(cal, y, m, wd, n) {
    const len = monthLength(cal, y, m), hits = [];
    for (let day = 1; day <= len; day++) {
      const a = toAbs(cal, y, m, day);
      if (weekday(cal, a) === Number(wd)) hits.push(a);
    }
    n = Number(n);
    return (n < 0 ? hits[hits.length + n] : hits[n - 1]) ?? null;
  }
  /** Circular distance from a moon's noon phase on day d to a target phase (0..1). */
  function phaseGap(moon, d, target, cal) {
    // a stepped moon is judged by where it really is, so the steps don't move the day
    const ph = cal && isRedMoon(moon) ? moonPhase(moon, d, cal).phase : moonTurn(moon, d);
    const g = mod(ph - target, 1);
    return Math.min(g, 1 - g);
  }
  /**
   * Whether day d is the day a moon reaches a phase (0 new … 4 full … 7 waning crescent): the day whose
   * noon phase is nearest the exact phase, once per cycle. An erratic moon can't wobble a near miss into a hit.
   */
  function moonPhaseDay(moon, d, phase, cal) {
    if (moonPattern(moon) && !(cal && isRedMoon(moon))) {
      // a pattern has no nearest day: the phase begins on the first day of each run of it
      const want = mod(Math.trunc(Number(phase)) || 0, 8) / 8;
      return moonPhase(moon, d, cal).phase === want && moonPhase(moon, d - 1, cal).phase !== want;
    }
    const target = mod(Number(phase) || 0, 8) / 8, g = phaseGap(moon, d, target, cal);
    return g <= Math.max(1 / 16, 0.5 / (Number(moon.cycle) || 28)) && g <= phaseGap(moon, d - 1, target, cal) && g < phaseGap(moon, d + 1, target, cal);
  }
  function holidayStartsForYear(cal, rule, y) {
    const m = Number(rule.month);
    if (!(m >= 0 && m < cal.months.length)) return null;
    if (rule.type === 'fixed') {
      const day = Number(rule.day) || 1;
      if (day > monthLength(cal, y, m)) return null;
      return toAbs(cal, y, m, day);
    }
    if (rule.type === 'nth_weekday') return nthWeekdayStart(cal, y, m, rule.weekday, rule.n);
    return null;
  }
  /** Whether a random-chance holiday comes up on day d: the same answer every time, for everyone, from the rule's seed. */
  function chanceHit(h, d) {
    const r = h.rule || {}, pct = clamp(Number(r.percent) || 0, 0, 100);
    return pct > 0 && rngFor(`chance|${r.seed ?? h.name ?? ''}|${d}`)() * 100 < pct;
  }
  /** Whether holiday h begins on day d (the first day of a run of days it is on). */
  function holidayStartsOn(cal, h, d, all, depth) {
    return holidayActive(cal, { ...h, rule: { ...h.rule, span: 1 } }, d, all, depth);
  }
  const optYear = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
  /**
   * Year limits shared by the repeating rules: from_year / until_year (inclusive), every_years (yearly rules only,
   * counted from from_year, or the epoch year), times (how many occurrences, from the first) and cycle with cycle_at
   * (only in years when the calendar's cycle number cycle is on its name number cycle_at). index is the
   * occurrence's number for times; yearly rules work it out from y.
   */
  function holidayYearOk(cal, r, y, index) {
    const from = optYear(r.from_year), until = optYear(r.until_year), cycle = optYear(r.cycle);
    if (cycle !== null && cycle >= 0) { const c = cyclesOf(cal, y)[cycle]; if (!c || c.index !== optYear(r.cycle_at)) return false; }
    if (from !== null && y < from) return false;
    if (until !== null && y > until) return false;
    if (index === undefined) {
      const every = Math.max(1, Math.trunc(Number(r.every_years)) || 1), base = from ?? Number(cal.epochYear || 0);
      if (mod(y - base, every)) return false;
      index = Math.floor((y - base) / every);
    }
    const times = optYear(r.times);
    return !(times !== null && times > 0 && index >= times);
  }
  /** all is the campaign's holidays, which a holiday set relative to another needs to find the other. */
  function holidayActive(cal, h, d, all, depth = 0) {
    const r = h.rule || {};
    const span = Math.max(1, Number(r.span) || 1);
    if (r.type === 'sun') {
      for (let k = 0; k < span; k++) {
        const s = d - k, y = fromAbs(cal, s).year;
        if (holidayYearOk(cal, r, y) && sunEvents(cal, y).some(e => e.day === s && e.kind === r.event)) return true;
      }
      return false;
    }
    if (r.type === 'chance') {
      for (let k = 0; k < span; k++) if (chanceHit(h, d - k) && holidayYearOk(cal, r, fromAbs(cal, d - k).year, 0)) return true;
      return false;
    }
    if (r.type === 'relative') {
      // so many days after (or, with a negative offset, before) the day another holiday begins
      const other = depth < 4 ? (all || []).find(x => x !== h && x.id !== undefined && String(x.id) === String(r.to)) : null;
      if (!other) return false;
      for (let k = 0; k < span; k++) {
        const s = d - k - (Math.trunc(Number(r.offset)) || 0);
        if (holidayStartsOn(cal, other, s, all, depth + 1) && holidayYearOk(cal, r, fromAbs(cal, d - k).year, 0)) return true;
      }
      return false;
    }
    if (r.type === 'once') { const s = Number(r.abs_day); return d >= s && d < s + span; }
    if (r.type === 'every_n') {
      const s = Number(r.start), iv = Math.max(1, Number(r.interval) || 1);
      if (!(d >= s && mod(d - s, iv) < span)) return false;
      const k = Math.floor((d - s) / iv);
      return holidayYearOk(cal, r, fromAbs(cal, s + k * iv).year, k);
    }
    if (r.type === 'moon_phase') {
      const moon = (cal.moons || [])[Number(r.moon) || 0], m = optYear(r.month);
      if (!moon) return false;
      for (let k = 0; k < span; k++) {
        const s = d - k;
        if (!moonPhaseDay(moon, s, r.phase, cal)) continue;
        const p = fromAbs(cal, s);
        if ((m === null || m < 0 || p.month === m) && holidayYearOk(cal, r, p.year, 0)) return true;
      }
      return false;
    }
    const y = fromAbs(cal, d).year;
    for (const yy of [y, y - 1]) {
      if (!holidayYearOk(cal, r, yy)) continue;
      const s = holidayStartsForYear(cal, r, yy);
      if (s !== null && d >= s && d < s + span) return true;
    }
    return false;
  }
  function holidaysOn(cal, holidays, d) { return (holidays || []).filter(h => holidayActive(cal, h, d, holidays)); }

  // ---------------------------------------------------------------- weather
  // day / night: visibility modifier during daylight shifts and the overnight shift.
  // moon: fraction of moonlight that gets through. precip: can turn to snow/rain with temperature.
  const WEATHER = {
    clear:     { label: 'Clear', icon: '☀️', day: 0, night: 0, moon: 1 },
    partly:    { label: 'Partly cloudy', icon: '⛅', day: 0, night: 0, moon: 0.7 },
    overcast:  { label: 'Overcast', icon: '☁️', day: -1, night: 0, moon: 0.15 },
    drizzle:   { label: 'Light rain', icon: '🌦️', day: -1, night: 0, moon: 0.2, precip: 'rain', snowAs: 'snow' },
    rain:      { label: 'Heavy rain', icon: '🌧️', day: -2, night: -1, moon: 0.05, precip: 'rain', snowAs: 'heavysnow' },
    storm:     { label: 'Thunderstorm', icon: '⛈️', day: -2, night: -1, moon: 0, precip: 'rain', snowAs: 'blizzard', wind: 2 },
    fog:       { label: 'Fog', icon: '🌫️', day: -3, night: -1, moon: 0.1 },
    snow:      { label: 'Light snow', icon: '🌨️', day: -1, night: 0, moon: 0.3, precip: 'snow', rainAs: 'drizzle' },
    heavysnow: { label: 'Heavy snow', icon: '❄️', day: -2, night: -1, moon: 0.05, precip: 'snow', rainAs: 'rain' },
    blizzard:  { label: 'Blizzard', icon: '🌬️', day: -4, night: -1, moon: 0, precip: 'snow', rainAs: 'storm', wind: 3 },
    hail:      { label: 'Hail', icon: '🧊', day: -2, night: -1, moon: 0, wind: 1 },
    haze:      { label: 'Heat haze', icon: '🥵', day: -1, night: 0, moon: 0.8 },
    sandstorm: { label: 'Sandstorm', icon: '🌪️', day: -4, night: -1, moon: 0, wind: 3 },
    // underground
    still:     { label: 'Still air', icon: '🕯️', day: 0, night: 0, moon: 0 },
    damp:      { label: 'Damp, dripping', icon: '💧', day: 0, night: 0, moon: 0 },
    drafty:    { label: 'Drafts', icon: '🍃', day: 0, night: 0, moon: 0 },
    dust:      { label: 'Dust or smoke', icon: '🌁', day: -2, night: -1, moon: 0 },
    // shipboard / space
    nominal:   { label: 'Systems nominal', icon: '🛰️', day: 0, night: 0, moon: 1 },
    flicker:   { label: 'Power fluctuations', icon: '⚡', day: -2, night: -1, moon: 1 },
    redalert:  { label: 'Emergency lighting', icon: '🚨', day: -3, night: -1, moon: 1 },
    blackout:  { label: 'Blackout', icon: '⬛', day: -5, night: -5, moon: 1 },
    nebula:    { label: 'Nebula transit', icon: '🌌', day: -1, night: -1, moon: 0.3 },
    ionstorm:  { label: 'Ion storm', icon: '🌀', day: -1, night: -1, moon: 0.5 },
    radiation: { label: 'Radiation alert', icon: '☢️', day: 0, night: 0, moon: 1 },
    flare:     { label: 'Solar flare', icon: '🔆', day: 1, night: 1, moon: 1 },
    debris:    { label: 'Debris field', icon: '☄️', day: -1, night: -1, moon: 0.6 },
  };
  const WIND = ['Calm', 'Breezy', 'Windy', 'Gale'];
  // Sustained wind speed for each WIND level in km/h [from, to] (beaufort), so the GM needn't look it up. Gale has no top.
  const WIND_SPEEDS = [
    { kmh: [0, 19], mph: [0, 12], beaufort: '0–3' },
    { kmh: [20, 38], mph: [13, 24], beaufort: '4–5' },
    { kmh: [39, 61], mph: [25, 38], beaufort: '6–7' },
    { kmh: [62, null], mph: [39, null], beaufort: '8+' },
  ];
  // How hard each precipitating weather falls, by the usual meteorological intensity bands (rain, snowfall, hail; snow as depth of fresh snow).
  const PRECIP_RATES = {
    drizzle:   { metric: 'under 2.5 mm an hour', imperial: 'under 0.1 in an hour' },
    rain:      { metric: '4–15 mm an hour', imperial: '0.15–0.6 in an hour' },
    storm:     { metric: '10–50 mm an hour in bursts', imperial: '0.4–2 in an hour in bursts' },
    snow:      { metric: 'under 1 cm of snow an hour', imperial: 'under 0.4 in of snow an hour' },
    heavysnow: { metric: '2.5–5 cm of snow an hour', imperial: '1–2 in of snow an hour' },
    blizzard:  { metric: '2.5+ cm of snow an hour, blowing and drifting', imperial: '1+ in of snow an hour, blowing and drifting' },
    hail:      { metric: 'hailstones 0.5–2.5 cm across', imperial: 'hailstones ¼–1 in across' },
  };
  /** Whether lengths and speeds are shown in Imperial: unit is 'imperial' or 'metric', or a temperature unit (°F and °R count as Imperial). */
  const isImperial = unit => unit === 'imperial' || unit === 'F' || unit === 'R';
  /** Weather type -> how much falls, e.g. '4–15 mm an hour', or '' for dry weather. Imperial (see isImperial) gets inches. */
  function precipRate(type, unit) {
    const p = PRECIP_RATES[type];
    return p ? (isImperial(unit) ? p.imperial : p.metric) : '';
  }
  /** Wind level -> its speed range, e.g. '39–61 km/h'. Imperial (see isImperial) gets mph. */
  function windSpeed(level, unit) {
    const ws = WIND_SPEEDS[level];
    if (!ws) return '';
    const mph = isImperial(unit), [a, b] = mph ? ws.mph : ws.kmh, sym = mph ? 'mph' : 'km/h';
    return b == null ? `${a}+ ${sym}` : a === 0 ? `under ${b + 1} ${sym}` : `${a}–${b} ${sym}`;
  }

  // Temperatures in °C: [typical low, typical high] for the day's high. The simple climates take their
  // temperatures from one station each (1991–2020 normals in tools/climate-normals.json, worked out the same way
  // as the Köppen baselines below): temperate = Warsaw, arctic = Utqiaġvik, desert = Cairo, tropical = Darwin,
  // mountains = Davos, coastal = Bergen, swamp = Pinsk in the Pripyat Marshes. Underground follows cave air, which
  // holds near the surface's yearly mean (a constant 12 °C in Mammoth Cave, per the US National Park Service);
  // the starship sits at room temperature (20–22 °C); open space spans the Moon's equator, 95–390 K (NASA Moon
  // Fact Sheet). The weather weights (w) are the app's own game tuning, not measurements.
  const CLIMATES = {
    temperate: { label: 'Temperate', persistence: 0.45, seasons: {
      spring: { t: [7, 20], w: { clear: 3, partly: 3, overcast: 2, drizzle: 2, rain: 1, storm: 0.5, fog: 1 } },
      summer: { t: [22, 26], w: { clear: 5, partly: 3, overcast: 1, drizzle: 1, rain: 0.5, storm: 1, fog: 0.3, haze: 0.4 } },
      autumn: { t: [7, 19], w: { clear: 2, partly: 3, overcast: 3, drizzle: 2, rain: 1.5, storm: 0.3, fog: 2 } },
      winter: { t: [0, 4], w: { clear: 2, partly: 2, overcast: 3, drizzle: 1, rain: 1, fog: 1.5, snow: 2, heavysnow: 1, blizzard: 0.3 } },
      any:    { t: [9, 17], w: { clear: 3, partly: 3, overcast: 2, drizzle: 2, rain: 1, storm: 0.5, fog: 1 } } } },
    arctic: { label: 'Arctic / tundra', persistence: 0.55, seasons: {
      spring: { t: [-20, -3], w: { clear: 3, partly: 2, overcast: 3, snow: 3, heavysnow: 1, blizzard: 1, fog: 1 } },
      summer: { t: [5, 9], w: { clear: 3, partly: 3, overcast: 3, drizzle: 2, rain: 1, fog: 2 } },
      autumn: { t: [-11, 3], w: { clear: 2, partly: 2, overcast: 3, snow: 3, heavysnow: 1.5, blizzard: 0.7, fog: 1 } },
      winter: { t: [-21, -17], w: { clear: 3, partly: 2, overcast: 2, snow: 2, heavysnow: 1, blizzard: 2 } },
      any:    { t: [-12, -2], w: { clear: 3, partly: 2, overcast: 3, snow: 3, heavysnow: 1, blizzard: 1 } } } },
    desert: { label: 'Desert', persistence: 0.6, seasons: {
      spring: { t: [24, 32], w: { clear: 6, partly: 2, haze: 2, sandstorm: 0.8, overcast: 0.3, drizzle: 0.1 } },
      summer: { t: [33, 37], w: { clear: 7, haze: 3, sandstorm: 1, partly: 1 } },
      autumn: { t: [25, 33], w: { clear: 6, partly: 2, haze: 1.5, sandstorm: 0.8 } },
      winter: { t: [18, 22], w: { clear: 6, partly: 2, overcast: 1, drizzle: 0.3, sandstorm: 0.5 } },
      any:    { t: [25, 31], w: { clear: 6, partly: 2, haze: 2, sandstorm: 0.8 } } } },
    tropical: { label: 'Tropical / jungle', persistence: 0.4, seasons: {
      spring: { t: [31, 35], w: { clear: 3, partly: 3, rain: 2, storm: 1.5, drizzle: 1 } },
      summer: { t: [30, 34], w: { partly: 2, rain: 3, storm: 3, overcast: 2, clear: 1 } },
      autumn: { t: [31, 35], w: { partly: 3, rain: 2, storm: 2, clear: 2 } },
      winter: { t: [30, 34], w: { clear: 4, partly: 3, drizzle: 1, rain: 0.5, fog: 0.5 } },
      any:    { t: [31, 35], w: { clear: 3, partly: 3, rain: 2, storm: 1.5, drizzle: 1 } } } },
    mountain: { label: 'Mountains / highlands', persistence: 0.4, seasons: {
      spring: { t: [5, 13], w: { clear: 3, partly: 2, overcast: 2, snow: 2, drizzle: 1, fog: 2, storm: 0.5 } },
      summer: { t: [16, 20], w: { clear: 4, partly: 3, storm: 1.5, rain: 1, fog: 1.5, hail: 0.3 } },
      autumn: { t: [5, 14], w: { clear: 3, partly: 2, overcast: 2, fog: 2, snow: 2, drizzle: 1 } },
      winter: { t: [-1, 3], w: { clear: 2, partly: 2, overcast: 2, snow: 3, heavysnow: 2, blizzard: 1.5, fog: 1 } },
      any:    { t: [6, 13], w: { clear: 3, partly: 2, overcast: 2, snow: 1, drizzle: 1, fog: 2 } } } },
    maritime: { label: 'Coastal / maritime', persistence: 0.45, seasons: {
      spring: { t: [7, 15], w: { partly: 3, overcast: 3, drizzle: 3, rain: 1.5, fog: 2.5, clear: 2, storm: 0.5 } },
      summer: { t: [17, 21], w: { clear: 3, partly: 3, fog: 2, drizzle: 1, overcast: 2, storm: 0.5 } },
      autumn: { t: [8, 16], w: { overcast: 3, rain: 2.5, storm: 1.5, drizzle: 2, fog: 2, partly: 2 } },
      winter: { t: [3, 7], w: { overcast: 3, rain: 3, storm: 2, drizzle: 2, snow: 0.5, fog: 1.5 } },
      any:    { t: [9, 15], w: { partly: 3, overcast: 3, drizzle: 2, rain: 1.5, fog: 2, clear: 2, storm: 0.7 } } } },
    swamp: { label: 'Swamp / marsh', persistence: 0.5, seasons: {
      spring: { t: [6, 20], w: { fog: 4, overcast: 3, drizzle: 3, rain: 1, partly: 2, clear: 1 } },
      summer: { t: [22, 26], w: { fog: 2, haze: 2, partly: 3, storm: 1.5, rain: 1, clear: 2 } },
      autumn: { t: [5, 19], w: { fog: 5, overcast: 3, drizzle: 3, rain: 1, partly: 1 } },
      winter: { t: [-2, 2], w: { fog: 4, overcast: 3, drizzle: 2, snow: 1, rain: 1 } },
      any:    { t: [8, 17], w: { fog: 4, overcast: 3, drizzle: 3, rain: 1, partly: 2 } } } },
    underground: { label: 'Underground', persistence: 0.7, seasons: {
      any: { t: [10, 14], w: { still: 6, damp: 3, drafty: 2, dust: 0.4 } } } },
    ship: { label: 'Starship interior', persistence: 0.7, seasons: {
      any: { t: [20, 22], w: { nominal: 20, flicker: 2, nebula: 1, ionstorm: 0.8, redalert: 0.4, radiation: 0.4, blackout: 0.15 } } } },
    vacuum: { label: 'Open space / airless body', persistence: 0.6, seasons: {
      any: { t: [-178, 117], w: { nominal: 12, flare: 1, debris: 1, ionstorm: 0.5, radiation: 0.8 } } } },
  };

  // ---------------------------------------------------------------- Köppen climates
  // Baselines per Köppen–Geiger code, one entry per season (winter, spring, summer, autumn):
  // [low, high] = range of typical daytime highs in °C; wet 0–5 (0 arid … 5 torrential);
  // storm / fog / dust 0–3 (how often thunderstorms or blizzards, fog, and dust storms turn up).
  // Highs and wetness come from one representative station per class (`station`: place, Wikipedia article, normals period, weather service, and a note where it only borders the class),
  // from the 1991–2020 monthly normals in tools/climate-normals.json; `node tools/climate-baselines.js` shows the
  // rules and checks each station's class. Storm, fog and dust are the app's own game tuning, not measurements.
  // Tropical wet and dry seasons follow the sun: the wet season is "summer", the dry season "winter".
  const KOPPEN_GROUPS = {
    A: 'Tropical', B: 'Arid', C: 'Temperate', D: 'Continental', E: 'Polar',
  };
  // Allowed second and third letters per group, with what each letter means.
  const KOPPEN_LETTERS = {
    A: [{ f: 'rainforest (wet all year)', m: 'monsoon (short dry season)', w: 'savanna (dry winter)', s: 'savanna (dry summer)' }, null],
    B: [{ W: 'desert', S: 'steppe (semi-arid)' }, { h: 'hot', k: 'cold' }],
    C: [{ f: 'no dry season', s: 'dry summer', w: 'dry winter' }, { a: 'hot summer', b: 'warm summer', c: 'cool summer' }],
    D: [{ f: 'no dry season', s: 'dry summer', w: 'dry winter' }, { a: 'hot summer', b: 'warm summer', c: 'subarctic', d: 'extremely cold winter' }],
    E: [{ T: 'tundra', F: 'ice cap' }, null],
  };
  const sb = (lo, hi, wet, storm = 0, fog = 0, dust = 0) => ({ t: [lo, hi], wet, storm, fog, dust });
  const KOPPEN = {
    Af:  { label: 'Tropical rainforest', where: 'Singapore, Amazon basin, Congo basin', station: ['Singapore', 'Climate_of_Singapore', '1991–2020', 'Meteorological Service Singapore (NEA)'], s: [sb(29, 33, 4.5, 2.5, 1), sb(30, 34, 4, 2.5, 1), sb(30, 34, 3.8, 3, 1), sb(30, 34, 4.2, 2.5, 1)] },
    Am:  { label: 'Tropical monsoon', where: 'Miami, Kerala, Myanmar coast', station: ['Miami International Airport, Florida, US', 'Miami', '1991–2020', 'NOAA'], s: [sb(23, 27, 2.4, 0.5), sb(27, 31, 3.3, 1.5), sb(30, 34, 4.6, 3), sb(27, 32, 4.2, 2)] },
    Aw:  { label: 'Tropical savanna (dry winter)', where: 'Darwin, Lagos, Bangkok, Rio de Janeiro', station: ['Darwin Airport, Northern Territory, Australia', 'Darwin,_Northern_Territory', '1991–2020', 'Bureau of Meteorology'], s: [sb(30, 34, 0.1, 0, 0.5, 0.5), sb(31, 35, 2.8, 1.5, 0, 0.5), sb(30, 34, 5, 3), sb(31, 35, 3.8, 2)] },
    As:  { label: 'Tropical savanna (dry summer)', where: 'Chennai, Mombasa, Hawaii leeward coasts', station: ['Chennai (Nungambakkam), India', 'Chennai', '1991–2020', 'India Meteorological Department', 'Wikipedia: As, closely bordering Aw (by the rules here it comes out Aw)'], s: [sb(28, 32, 2.7, 1.5), sb(33, 37, 1.4, 1), sb(34, 38, 3.4, 0.5, 0, 0.5), sb(30, 34, 4.8, 1.5)] },
    BWh: { label: 'Hot desert', where: 'Cairo, Dubai, Phoenix, the Sahara', station: ['Cairo International Airport, Egypt', 'Cairo', '1991–2020', 'Egyptian Meteorological Authority / NOAA'], s: [sb(18, 22, 0.3, 0, 0.5, 1), sb(24, 32, 0.2, 0.2, 0, 1.5), sb(33, 37, 0, 0.3, 0, 2), sb(25, 33, 0.1, 0.2, 0, 1)] },
    BWk: { label: 'Cold desert', where: 'Leh (Ladakh), Gobi, Great Basin, Patagonia', station: ['Leh, Ladakh, India', 'Leh', '1951–2020', 'India Meteorological Department'], s: [sb(1, 5, 0.6, 0, 0.5, 0.5), sb(10, 20, 0.7, 0.3, 0, 1.5), sb(24, 29, 0.8, 0.5, 0, 1), sb(11, 23, 0.5, 0.2, 0, 1)] },
    BSh: { label: 'Hot semi-arid steppe', where: 'Niamey, the Sahel, Monterrey', station: ['Niamey Airport, Niger', 'Niamey', '1991–2020', 'NOAA NCEI / WMO'], s: [sb(32, 36, 0, 0, 0.3, 1), sb(39, 43, 0.8, 0.5, 0, 1.5), sb(33, 38, 3.7, 1.5, 0, 1), sb(34, 38, 1.8, 0.7, 0, 0.5)] },
    BSk: { label: 'Cold semi-arid steppe', where: 'Denver, Kazakh steppe, Ulaanbaatar plains', station: ['Denver International Airport, Colorado, US', 'Denver', '1991–2020', 'NOAA'], s: [sb(5, 9, 0.7, 0, 0.5, 0.3), sb(13, 22, 2, 1, 0, 0.7), sb(28, 32, 2.2, 1.5, 0, 0.5), sb(12, 26, 1.5, 0.3, 0.3, 0.3)] },
    Csa: { label: 'Hot-summer Mediterranean', where: 'Rome, Seville, Athens, Los Angeles inland', station: ['Rome Ciampino Airport, Italy', 'Rome', '1991–2020', 'NOAA'], s: [sb(11, 15, 2.8, 0.5, 1), sb(16, 22, 2.5, 0.5, 0.3), sb(28, 32, 1.5, 0.3), sb(17, 27, 3, 0.7, 0.3)] },
    Csb: { label: 'Warm-summer Mediterranean', where: 'Porto, San Francisco, Cape Town', station: ['Porto Airport, Portugal', 'Porto', '1991–2020', 'IPMA'], s: [sb(13, 17, 3.7, 0.3, 1.5), sb(17, 21, 3.1, 0.2, 1.5), sb(22, 26, 1.5, 0, 2.5), sb(17, 24, 3.6, 0.2, 2)] },
    Csc: { label: 'Cold-summer Mediterranean', where: 'Akureyri (by the −3 °C rule), highlands of the Cascades and Andes', station: ['Akureyri, Iceland', 'Akureyri', '1991–2020', 'Icelandic Met Office / NOAA', 'Csc when the C/D line is drawn at −3 °C (Dsc at 0 °C); no station with published open normals is Csc at 0 °C'], s: [sb(1, 5, 2.5, 0.5, 1.5), sb(4, 10, 1.7, 0.3, 1.5), sb(12, 16, 1.7, 0.2, 1), sb(4, 12, 2.6, 0.3, 1.5)] },
    Cwa: { label: 'Monsoon-influenced humid subtropical', where: 'Hong Kong, Delhi, Guangzhou', station: ['Hong Kong Observatory', 'Climate_of_Hong_Kong', '1991–2020', 'Hong Kong Observatory'], s: [sb(18, 22, 1.8, 0, 1, 0.3), sb(22, 29, 4.1, 1.5, 0.5), sb(29, 33, 5, 3), sb(25, 31, 4, 1.5)] },
    Cwb: { label: 'Subtropical highland', where: 'Mexico City, Johannesburg, Bogotá-style highlands', station: ['Mexico City (Tacubaya), Mexico', 'Mexico_City', '1991–2020', 'Servicio Meteorológico Nacional'], s: [sb(21, 25, 0.6, 0, 0.5, 0.3), sb(25, 29, 1.7, 1.5), sb(23, 27, 4, 2.5, 0.5), sb(21, 25, 2.9, 1, 0.5)] },
    Cwc: { label: 'Cold subtropical highland', where: 'El Alto, high Andean and Himalayan valleys', station: ['El Alto International Airport, Bolivia', 'El_Alto', 'not stated', 'SENAMHI Bolivia / Deutscher Wetterdienst', 'Wikipedia classes El Alto as Cwc; its warmest month sits just under the 10 °C line, so it borders on ET'], s: [sb(12, 16, 0.7, 0, 1), sb(14, 18, 2, 1), sb(13, 17, 3.4, 2, 1.5), sb(12, 16, 2, 0.5, 1)] },
    Cfa: { label: 'Humid subtropical', where: 'Atlanta, Shanghai, Buenos Aires, Sydney', station: ['Atlanta (Hartsfield–Jackson Airport), Georgia, US', 'Atlanta', '1991–2020', 'NOAA'], s: [sb(11, 15, 3.5, 0.3, 1), sb(19, 27, 3.3, 1.5, 0.5), sb(29, 33, 3.4, 2.5, 0.3), sb(18, 29, 3.1, 1, 1)] },
    Cfb: { label: 'Temperate oceanic', where: 'London, Paris, Melbourne, Seattle', station: ['London Heathrow, UK', 'London', '1991–2020', 'Met Office'], s: [sb(7, 11, 2.4, 0.2, 2), sb(12, 18, 2.1, 0.5, 1), sb(21, 25, 2.2, 1, 0.5), sb(12, 20, 2.5, 0.5, 2)] },
    Cfc: { label: 'Subpolar oceanic', where: 'Tórshavn (Faroe Islands), Reykjavík coast, Tierra del Fuego', station: ['Tórshavn, Faroe Islands', 'Tórshavn', '1991–2020', 'Danish Meteorological Institute'], s: [sb(4, 8, 3.9, 0.8, 1.5), sb(6, 10, 3.2, 0.3, 1.5), sb(10, 14, 2.8, 0.2, 2), sb(8, 12, 3.8, 0.8, 1.5)] },
    Dsa: { label: 'Hot-summer continental (dry summer)', where: 'Hakkâri, eastern Anatolia, Utah valleys', station: ['Hakkâri, Turkey', 'Hakkâri_(city)', '1991–2020', 'Turkish State Meteorological Service'], s: [sb(-1, 3, 3.2, 0.5, 1), sb(7, 20, 3.3, 1), sb(26, 32, 0.7, 0.5, 0, 0.5), sb(10, 27, 2.2, 0.3, 0.5)] },
    Dsb: { label: 'Warm-summer continental (dry summer)', where: 'Sivas, central Anatolia, Iranian plateau towns', station: ['Sivas, Turkey', 'Sivas', '1991–2020', 'Turkish State Meteorological Service'], s: [sb(1, 5, 2.1, 0.5, 1), sb(10, 21, 2.4, 0.7), sb(25, 30, 1.1, 0.5), sb(11, 26, 1.8, 0.3, 0.5)] },
    Dsc: { label: 'Subarctic (dry summer)', where: 'Akureyri, High Sierra and Anatolian uplands', station: ['Akureyri, Iceland', 'Akureyri', '1991–2020', 'Icelandic Met Office / NOAA'], s: [sb(1, 5, 2.5, 0.8, 0.5), sb(4, 10, 1.7, 0.5), sb(12, 16, 1.7, 0.5), sb(4, 12, 2.6, 0.3, 0.5)] },
    Dsd: { label: 'Extremely cold subarctic (dry summer)', where: 'Rare: Verkhoyansk and high eastern Siberia', station: ['Verkhoyansk, Russia', 'Verkhoyansk', '1991–2020', 'Roshydromet via NOAA', 'Wikipedia: usually called Dfd, but technically qualifies as Dsd'], s: [sb(-42, -37, 0.4, 1, 0.5), sb(-19, 10, 0.6, 0.3), sb(19, 23, 1.7, 0.3), sb(-30, 9, 1, 0.5)] },
    Dwa: { label: 'Monsoon-influenced hot-summer continental', where: 'Seoul, Beijing', station: ['Seoul, South Korea', 'Seoul', '1991–2020', 'Korea Meteorological Administration'], s: [sb(2, 6, 1.4, 0, 0.5, 1), sb(11, 24, 2.7, 0.5, 0, 1.5), sb(27, 31, 5, 2.5, 0.5), sb(12, 26, 2.9, 0.3, 1)] },
    Dwb: { label: 'Monsoon-influenced warm-summer continental', where: 'Vladivostok, northern Korea', station: ['Vladivostok, Russia', 'Vladivostok', '1991–2020', 'Roshydromet via NOAA'], s: [sb(-8, -4, 1, 0, 0.3), sb(3, 15, 2.4, 0.3, 1.5), sb(18, 23, 3.8, 2, 1.5), sb(3, 20, 2.7, 0.3, 0.5)] },
    Dwc: { label: 'Monsoon-influenced subarctic', where: 'Mohe, northern Mongolia, Tibetan uplands', station: ['Mohe, Heilongjiang, China', 'Mohe_City', '1991–2020', 'China Meteorological Administration'], s: [sb(-19, -11, 0.5, 0.3, 0.3, 0.3), sb(-2, 18, 1.4, 0.3, 0, 1), sb(23, 27, 3.1, 1.5), sb(-9, 17, 1.7, 0.3)] },
    Dwd: { label: 'Monsoon-influenced extremely cold subarctic', where: 'Rare: the Oymyakon region', station: ['Oymyakon, Russia', 'Oymyakon', '1991–2020', 'Roshydromet / WMO via NOAA', 'no station with published open normals is clearly Dwd; Oymyakon borders on it (driest winter month 5 mm against a 4.6 mm cut-off)'], s: [sb(-42, -36, 0.5, 0.3, 1), sb(-20, 10, 0.6, 0.2), sb(19, 23, 2, 1), sb(-30, 9, 1.1, 0.3)] },
    Dfa: { label: 'Hot-summer humid continental', where: 'Chicago, Kyiv-area plains, Toronto outskirts', station: ['Chicago O\'Hare Airport, Illinois, US', 'Chicago', '1991–2020', 'NOAA'], s: [sb(-1, 3, 2.3, 1, 1), sb(8, 21, 3.1, 1.5, 0.5), sb(26, 30, 3.3, 2.5), sb(9, 24, 2.8, 0.5, 1)] },
    Dfb: { label: 'Warm-summer humid continental', where: 'Warsaw, Moscow, Toronto, Minneapolis', station: ['Warsaw (Chopin Airport), Poland', 'Warsaw', '1991–2020', 'Institute of Meteorology and Water Management (IMGW)'], s: [sb(0, 4, 1.7, 1, 1), sb(7, 20, 2, 0.7, 0.5), sb(22, 26, 2.7, 1.5, 0.3), sb(7, 19, 2, 0.3, 1.5)] },
    Dfc: { label: 'Subarctic (boreal taiga)', where: 'Yellowknife, Arkhangelsk, northern Scandinavia', station: ['Yellowknife Airport, Canada', 'Yellowknife', '1991–2020', 'Environment and Climate Change Canada'], s: [sb(-22, -18, 0.9, 1.2, 0.5), sb(-11, 10, 1, 0.5, 0.5), sb(18, 22, 1.9, 1), sb(-9, 11, 1.7, 0.5, 1)] },
    Dfd: { label: 'Extremely cold subarctic', where: 'Oymyakon, Verkhoyansk', station: ['Oymyakon, Russia', 'Oymyakon', '1991–2020', 'Roshydromet / WMO via NOAA'], s: [sb(-42, -36, 0.5, 0.5, 1.5), sb(-20, 10, 0.6, 0.2), sb(19, 23, 2, 0.8), sb(-30, 9, 1.1, 0.3, 0.5)] },
    ET:  { label: 'Tundra', where: 'Utqiaġvik (Alaska North Slope), Norilsk, Svalbard coast', station: ['Utqiaġvik (Wiley Post–Will Rogers Airport), Alaska, US', 'Utqiagvik,_Alaska', '1991–2020', 'NOAA'], s: [sb(-21, -17, 0.4, 1.5), sb(-20, -3, 0.4, 1, 0.5), sb(5, 9, 1.3, 0.3, 2.5), sb(-11, 3, 1, 1, 1.5)] },
    EF:  { label: 'Ice cap', where: 'Antarctica (South Pole), interior Greenland', station: ['Amundsen–Scott South Pole Station, Antarctica', 'Amundsen–Scott_South_Pole_Station', '1991–2020 (temperature), 1957–1988 (precipitation)', 'NOAA / Deutscher Wetterdienst'], s: [sb(-56, -52, 0, 2.5), sb(-54, -35, 0, 2), sb(-37, -26, 0, 1, 0.5), sb(-53, -49, 0, 2)] },
  };
  const KOPPEN_SEASONS = ['winter', 'spring', 'summer', 'autumn'];
  const WET_LABELS = ['Arid', 'Very dry', 'Light', 'Moderate', 'Wet', 'Very wet'];

  /** Weather weights for one season's baseline (see KOPPEN). Snow appears on its own when highs are near or below freezing. */
  function baselineWeights(p) {
    const [lo, hi] = p.t, mid = (lo + hi) / 2, wet = clamp(Number(p.wet) || 0, 0, 5);
    const storm = Number(p.storm) || 0, fog = Number(p.fog) || 0, dust = Number(p.dust) || 0;
    const cold = mid <= 1, frosty = lo <= 2;
    const w = {
      clear: Math.max(0.4, 5 - wet), partly: wet ? 3 : 2, overcast: 0.3 + 0.7 * wet,
      drizzle: wet >= 0.5 ? 0.5 * wet : 0.05, rain: wet >= 1 ? 0.4 * wet * (wet > 3 ? 1.4 : 1) : 0.05 * wet,
      storm: cold ? 0 : storm * 0.8, fog: fog * 1.1,
      haze: mid >= 27 && wet < 2.5 ? 2.5 - wet : 0, sandstorm: dust * 0.6,
      hail: storm >= 1.5 && mid >= 8 && mid <= 30 ? 0.25 : 0,
    };
    if (frosty) {
      const share = clamp((3 - lo) / Math.max(1, hi - lo + 3), 0.2, 1); // how much of the season is cold enough
      w.snow = (0.6 * wet + 0.4) * share * 2;
      w.heavysnow = 0.35 * wet * share * 2;
      w.blizzard = (storm * 0.6 + 0.1 * wet) * share;
      if (cold) { w.drizzle *= 0.3; w.rain *= 0.3; }
    }
    for (const k in w) w[k] = Math.round(w[k] * 100) / 100;
    return w;
  }

  /** Baselines (keyed winter/spring/summer/autumn) into the engine's climate shape. */
  function buildClimate(base, meta = {}) {
    const seasons = {};
    for (const k of KOPPEN_SEASONS) {
      const p = base[k];
      seasons[k] = { t: [Math.min(p.t[0], p.t[1]), Math.max(p.t[0], p.t[1])], w: baselineWeights(p) };
    }
    const avg = f => KOPPEN_SEASONS.reduce((s, k) => s + f(base[k]), 0) / 4;
    seasons.any = { t: [Math.round(avg(p => p.t[0])), Math.round(avg(p => p.t[1]))],
      w: baselineWeights({ t: [avg(p => p.t[0]), avg(p => p.t[1])], wet: avg(p => p.wet), storm: avg(p => p.storm), fog: avg(p => p.fog), dust: avg(p => p.dust) }) };
    const g = (meta.koppen || '')[0];
    return { label: meta.label || 'Custom climate', koppen: meta.koppen || '', base,
      persistence: g === 'B' ? 0.6 : g === 'E' ? 0.55 : 0.45, seasons };
  }

  /** Editable season baselines for a Köppen code, keyed winter/spring/summer/autumn (a fresh copy). */
  function koppenBase(code) {
    const k = KOPPEN[code]; if (!k) return null;
    const out = {};
    KOPPEN_SEASONS.forEach((s, i) => (out[s] = JSON.parse(JSON.stringify(k.s[i]))));
    return out;
  }
  const _kCache = {}, _customCache = new WeakMap();
  function koppenClimate(code) {
    if (!KOPPEN[code]) return null;
    return _kCache[code] || (_kCache[code] = buildClimate(koppenBase(code), { koppen: code, label: `${code} · ${KOPPEN[code].label}` }));
  }
  /** Köppen code from letters, or '' when the combination isn't a Köppen class. */
  function koppenCode(group, second, third) {
    const L = KOPPEN_LETTERS[group]; if (!L || !L[0][second]) return '';
    if (L[1] && !L[1][third]) return '';
    const code = group + second + (L[1] ? third : '');
    return KOPPEN[code] ? code : '';
  }
  /** Readable one-liner for a season baseline, e.g. "Highs 11–18°C · Wet · storms". */
  function describeBaseline(p, unit) {
    const parts = [`Highs ${fmtTemp(p.t[0], unit)} to ${fmtTemp(p.t[1], unit)}`, WET_LABELS[Math.round(clamp(p.wet, 0, 5))]];
    if (p.storm >= 1) parts.push((p.t[0] + p.t[1]) / 2 <= 1 ? 'blizzards' : 'thunderstorms');
    if (p.fog >= 1) parts.push('fog');
    if (p.dust >= 1) parts.push('dust storms');
    return parts.join(' · ');
  }

  function hashStr(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rngFor(seedStr) {
    let a = hashStr(seedStr);
    return function () { // mulberry32
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pickWeighted(weights, r) {
    const entries = Object.entries(weights).filter(([k, w]) => w > 0 && WEATHER[k]);
    const total = entries.reduce((s, [, w]) => s + w, 0);
    let x = r * total;
    for (const [k, w] of entries) { if ((x -= w) < 0) return k; }
    return entries.length ? entries[entries.length - 1][0] : 'clear';
  }
  function climateFor(region) {
    const s = (region && region.settings) || {};
    const cc = s.custom_climate;
    if (s.climate === 'koppen_custom' && cc && cc.base) {
      // rebuilt from the baselines so weather tuning in this file reaches saved custom climates
      if (!_customCache.has(cc)) _customCache.set(cc, buildClimate(cc.base, cc));
      return _customCache.get(cc);
    }
    if (s.climate === 'custom' && cc && cc.seasons) return cc;
    if (String(s.climate).startsWith('koppen:')) return koppenClimate(s.climate.slice(7)) || CLIMATES.temperate;
    return CLIMATES[s.climate] || CLIMATES.temperate;
  }

  /**
   * Generate weather for absolute day d.
   * prev: previous day's weather object (or null) for persistence.
   * nonce: change it to "re-roll" the same day.
   */
  function genWeather(cal, seed, region, d, prev, nonce) {
    const clim = climateFor(region);
    const hemi = region && region.settings && region.settings.hemisphere;
    const sea = season(cal, d, hemi);
    const sdef = climateSeason(clim, sea.type);
    const rng = rngFor(`${seed}|${region ? region.id : 0}|${d}|${nonce || 0}`);

    // temperature: random target in the seasonal range, smoothed toward yesterday
    const [lo, hi] = sdef.t;
    let target = lo + (hi - lo) * (rng() * 0.6 + rng() * 0.4);
    let temp = (prev && typeof prev.temp === 'number') ? prev.temp * 0.45 + target * 0.55 : target;
    temp = Math.round(temp);

    let type;
    const persist = clim.persistence ?? 0.45;
    // Repeating yesterday gets less likely the longer a spell lasts; severe weather breaks up faster.
    const SEVERE = ['rain', 'storm', 'heavysnow', 'blizzard', 'sandstorm', 'hail', 'redalert', 'blackout', 'ionstorm', 'flare'];
    let streak = 0;
    if (prev && prev.type && sdef.w[prev.type] > 0) {
      const p = persist * Math.pow(0.6, prev.streak || 0) * (SEVERE.includes(prev.type) ? 0.5 : 1);
      if (rng() < p) { type = prev.type; streak = (prev.streak || 0) + 1; }
    }
    if (!type) type = pickWeighted(sdef.w, rng());

    const def = WEATHER[type];
    if (def.precip === 'rain' && temp <= 0 && def.snowAs) type = def.snowAs;
    if (def.precip === 'snow' && temp >= 3 && def.rainAs) type = def.rainAs;

    const wr = rng();
    let wind = wr < 0.3 ? 0 : wr < 0.75 ? 1 : wr < 0.95 ? 2 : 3;
    if (WEATHER[type].wind) wind = Math.max(wind, WEATHER[type].wind);
    if (clim === CLIMATES.underground || clim === CLIMATES.ship || clim === CLIMATES.vacuum) wind = 0;

    if (prev && prev.type === type && !streak) streak = (prev.streak || 0) + 1;
    return { type, temp, wind, season: sea.name, streak };
  }

  /** The climate's weather table for a season type, as genWeather picks it. */
  function climateSeason(clim, type) { return clim.seasons[type] || clim.seasons.any || Object.values(clim.seasons)[0]; }
  /**
   * A region's year as the weather engine has it, for drawing: { start, days, hasSun, tempRange, outdoor }. Each day
   * has its season (name and type), the range its daytime high is rolled from (lo, hi, in Celsius), the shares of
   * days with rain and with snow in its season's weather mix (0 to 1), and its hours of daylight (null when the
   * seasons give no sun times). Nothing is rolled, so it is the same for everyone.
   */
  function yearProfile(cal, region, year) {
    const clim = climateFor(region), hemi = region && region.settings && region.settings.hemisphere;
    const start = yearStart(cal, year), len = yearLength(cal, year), outdoor = openAir(region), mix = {};
    const days = [];
    let hasSun = false;
    for (let i = 0; i < len; i++) {
      const sea = season(cal, start + i, hemi), sdef = climateSeason(clim, sea.type);
      if (!mix[sea.type]) {
        const w = Object.entries(sdef.w || {}), total = w.reduce((a, [, v]) => a + v, 0) || 1;
        const share = kind => (outdoor ? w.filter(([k]) => WEATHER[k] && WEATHER[k].precip === kind).reduce((a, [, v]) => a + v, 0) / total : 0);
        mix[sea.type] = { rain: share('rain'), snow: share('snow') };
      }
      const sun = sunTimes(cal, start + i, hemi);
      if (sun) hasSun = true;
      days.push({ season: sea.name, type: sea.type, lo: sdef.t[0], hi: sdef.t[1], ...mix[sea.type], daylight: sun ? sun.daylight : null });
    }
    return { start, days, hasSun, tempRange: [Math.min(...days.map(d => d.lo)), Math.max(...days.map(d => d.hi))], outdoor };
  }

  // ---------------------------------------------------------------- weather by shift
  // The day's weather is the forecast: its type is the worst the day gets, its temp the daytime high and its
  // wind the strongest. Each shift either matches it or eases off to one of these milder neighbours.
  const SHIFT_VARIANTS = {
    clear: ['partly'], partly: ['clear', 'overcast'], overcast: ['partly'], drizzle: ['overcast', 'partly'],
    rain: ['drizzle', 'overcast'], storm: ['rain', 'overcast'], fog: ['overcast', 'partly', 'clear'],
    snow: ['overcast', 'partly'], heavysnow: ['snow', 'overcast'], blizzard: ['heavysnow', 'snow'],
    hail: ['rain', 'overcast'], haze: ['clear'], sandstorm: ['haze', 'clear'],
    still: ['damp'], damp: ['still'], drafty: ['still'], dust: ['drafty', 'still'],
    flicker: ['nominal'], redalert: ['flicker'], blackout: ['redalert', 'flicker'], ionstorm: ['flicker', 'nominal'],
    radiation: ['nominal'], flare: ['nominal'], debris: ['nominal'],
  };
  // Which shift the forecast peaks in: storms, hail, haze and dust build in the afternoon heat; fog is thickest at dawn.
  // Indexes here run Overnight, Dawn, Midday, Dusk (the order before Dawn became the first shift), so the
  // same day still rolls the same weather; shiftWeather() hands the result back in Dawn-first order.
  const SHIFT_PEAK = { storm: [2, 3], hail: [2], haze: [2], sandstorm: [2, 3], fog: [1] };
  // Temperature at each shift as a share of the day's high-to-low swing below the high (Midday holds the high).
  const SHIFT_COOL = [0.9, 0.5, 0, 0.35];
  // Chance each shift away from the peak eases off a step (fog lifting by Midday and after), and that the wind
  // drops a level overnight or in the other shifts away from the peak.
  const SHIFT_EASE = { ease: 0.4, fogLift: 0.85, calmNight: 0.6, calmDay: 0.35 };

  /** Typical difference between the daytime high and the overnight low, in °C, before cloud cover. */
  function diurnalRange(clim, sea) {
    // Mean daily maximum minus mean daily minimum across the stations in tools/climate-normals.json
    // (`node tools/climate-baselines.js` prints them), rounded to the nearest half degree.
    if (clim === CLIMATES.underground || clim === CLIMATES.ship || clim === CLIMATES.vacuum) return 0;
    const k = clim.koppen || '';
    if (k) {
      const g = k[0];
      if (g === 'B') return k[1] === 'W' ? 12.5 : 14.5;
      if (g === 'E') return 6.5;
      if (g === 'A') return 8;
      if (k[1] === 's' && sea === 'summer') return 11.5; // dry-summer stations swing more in summer
      return g === 'D' ? 10.5 : 8.5;
    }
    const R = { temperate: 8.5, arctic: 6, desert: 10.5, tropical: 9, mountain: 10, maritime: 6, swamp: 8 };
    for (const key in R) if (clim === CLIMATES[key]) return R[key];
    return 9;
  }
  // Cloud and rain keep the night warm and the day cool, so they shrink the swing.
  const CLOUD_DAMP = { clear: 1, haze: 1, partly: 0.85, sandstorm: 0.7, rain: 0.45, storm: 0.45, heavysnow: 0.45, blizzard: 0.45, hail: 0.45 };

  /**
   * Weather for each of the 4 shifts of absolute day d, worked out from that day's weather w.
   * Deterministic for the same day and forecast, so nothing extra is stored. Returns [] when w is empty.
   * Without a seed (a player who may not see future weather isn't sent it) it is the copy of the shifts the
   * GM's browser saved with w, when that was saved in the calendar's current shift order; failing that, a split
   * of the same forecast rolled without the seed, which only spreads out a day the player can already see.
   */
  function shiftWeather(cal, seed, region, d, w) {
    if (!w || !w.type) return [];
    if (seed === undefined || seed === null) {
      if (Array.isArray(w.shifts) && w.shifts.length === 4 && w.shift_order === (cal.shiftOrder || 'overnight')) return w.shifts.slice();
      seed = 'unseeded';
    }
    const clim = climateFor(region);
    const sea = season(cal, d, region && region.settings && region.settings.hemisphere);
    const rng = rngFor(`${seed}|shifts|${d}|${w.type}|${w.temp}|${w.wind}`);
    const variants = SHIFT_VARIANTS[w.type] || [];
    const peaks = SHIFT_PEAK[w.type] || [0, 1, 2, 3];
    const peak = peaks[Math.floor(rng() * peaks.length)];
    const fogLifts = w.type === 'fog';

    // Walk out from the peak shift: each step may ease off to a milder neighbour, and stays eased once it has.
    const types = [];
    types[peak] = w.type;
    for (const dir of [-1, 1]) {
      let cur = w.type;
      for (let i = peak + dir; i >= 0 && i < 4; i += dir) {
        const ease = fogLifts && i >= 2 ? SHIFT_EASE.fogLift : SHIFT_EASE.ease;
        if (variants.length && rng() < ease) {
          const pool = cur === w.type ? variants : variants.slice(variants.indexOf(cur));
          cur = pool[Math.min(pool.length - 1, Math.floor(rng() * rng() * pool.length))] || cur;
        }
        types[i] = cur;
      }
    }

    const hasTemp = typeof w.temp === 'number';
    const range = diurnalRange(clim, sea.type) * (CLOUD_DAMP[w.type] ?? 0.55) * (w.wind >= 2 ? 0.8 : 1);
    const calm = range === 0;
    const out = types.map((type, i) => {
      let temp = null;
      if (hasTemp) temp = Math.min(w.temp, Math.round(w.temp - range * SHIFT_COOL[i] + (calm || i === 2 ? 0 : rng() * 2 - 1)));
      const def = WEATHER[type] || {};
      // a colder shift can turn the day's rain to snow (a thunderstorm only as far as heavy snow)
      if (temp !== null && def.precip === 'rain' && temp <= 0 && def.snowAs) type = type === 'storm' ? 'heavysnow' : def.snowAs;
      if (temp !== null && def.precip === 'snow' && temp >= 3 && def.rainAs) type = def.rainAs;
      let wind = w.wind || 0;
      if (i !== peak && wind > 0 && rng() < (i === 0 ? SHIFT_EASE.calmNight : SHIFT_EASE.calmDay)) wind -= 1; // nights are calmer
      if ((WEATHER[type] || {}).wind) wind = Math.max(wind, WEATHER[type].wind);
      return { type, temp, wind: Math.min(wind, Math.max(w.wind || 0, (WEATHER[type] || {}).wind || 0)) };
    });
    return withOverrides([out[1], out[2], out[3], out[0]], w.overrides);
  }
  /**
   * A general outlook for day d (whose forecast is w) and the `days - 1` days after it, as a weather service gives one:
   * [{ d, type, hi, lo, wind }], hi and lo in °C (null where the weather has no temperature). The days after are rolled
   * the way passing time will roll them, from the region's climate and the day before, so it holds unless the GM re-rolls
   * the weather or the party moves on. Today's GM overrides count in its own entry.
   */
  function outlook(cal, seed, region, d, w, days = 3) {
    const out = [];
    let cur = w && w.type ? w : null;
    for (let k = 0; k < days; k++) {
      if (k) cur = genWeather(cal, seed, region, d + k, cur, 0);
      if (!cur || !cur.type) break;
      const sh = shiftWeather(cal, seed, region, d + k, cur);
      const temps = sh.map(x => x && x.temp).filter(t => typeof t === 'number');
      // the forecast is the worst the day brings, unless the GM has set a shift worse by hand
      const type = k ? cur.type : sh.reduce((a, x) => (x && worse(x.type, a) ? x.type : a), cur.type);
      out.push({ d: d + k, type, hi: temps.length ? Math.max(...temps) : null, lo: temps.length ? Math.min(...temps) : null,
        wind: Math.max(cur.wind || 0, ...sh.map(x => (x && x.wind) || 0)) });
    }
    return out;
  }
  /** Whether weather type a is worse (lower daytime visibility, then more wind) than b, for picking a day's headline. */
  function worse(a, b) {
    const A = WEATHER[a] || {}, B = WEATHER[b] || {};
    return (A.day || 0) < (B.day || 0) || ((A.day || 0) === (B.day || 0) && (A.wind || 0) > (B.wind || 0));
  }
  // The outlook in words, by weather type: what a forecaster would say of a day that brings it at its worst.
  const OUTLOOK_WORDS = {
    clear: 'Fair and dry', partly: 'Fair, some cloud', overcast: 'Cloudy', drizzle: 'Showers likely', rain: 'Rain likely',
    storm: 'Thunderstorms likely', fog: 'Fog likely', snow: 'Light snow likely', heavysnow: 'Heavy snow likely',
    blizzard: 'Blizzard warning', hail: 'Hail possible', haze: 'Hot and hazy', sandstorm: 'Sandstorm warning',
  };
  /** One outlook day in words, e.g. 'Rain likely', falling back to the weather's own label (caves, ships). */
  const outlookWords = type => OUTLOOK_WORDS[type] || (WEATHER[type] || {}).label || '';

  /** The GM's own conditions for some quarters of a day (Dawn, Midday, Dusk, Overnight), laid over the shifts worked out
   * from the forecast: each override may set the type, temp (°C), wind (0–3) or ground (a GROUND_PRESETS key), and
   * whatever it leaves out stays as worked out. The ground goes in the quarter's entry, where groundConditions reads it. */
  function withOverrides(shifts, overrides) {
    if (!Array.isArray(overrides)) return shifts;
    return shifts.map((q, i) => {
      const o = overrides[i];
      if (!q || !o || typeof o !== 'object') return q;
      const x = { ...q };
      if (o.type && WEATHER[o.type]) x.type = o.type;
      if (typeof o.temp === 'number' && Number.isFinite(o.temp)) x.temp = o.temp;
      if (Number.isInteger(o.wind) && o.wind >= 0 && o.wind < WIND.length) x.wind = o.wind;
      if (o.ground && GROUND_PRESETS[o.ground]) x.ground = o.ground;
      return x;
    });
  }

  // ---------------------------------------------------------------- ground conditions
  // Snow cover and how wet the ground is, worked out by walking the weather of the days before, quarter by quarter.
  // Nothing is stored: stored days give their weather, and days with none are rolled from the region's climate the
  // same way passing time would roll them. The figures are the app's own game tuning, not measurements.
  const GROUND_DAYS = 60; // how far back the walk starts
  const SNOWFALL = { snow: 0.6, heavysnow: 2.5, blizzard: 4 }; // cm of fresh snow a quarter
  // Totals over a whole quarter, far below PRECIP_RATES' hourly rates: it seldom falls the whole six hours, and these
  // keep each Köppen class's monthly totals near its station's.
  const RAINFALL = { drizzle: 1, rain: 5, storm: 8, hail: 2, damp: 0.3 }; // mm of water a quarter
  const SUNSHINE = { clear: 1.5, haze: 1.6, partly: 1.2, overcast: 0.6, fog: 0.3, sandstorm: 1.3, hail: 0.3 };
  const QUARTER_SUN = [0.6, 1, 0.8, 0.3]; // Dawn, Midday, Dusk, Overnight: how much each dries the ground
  // How fast snow melts (cm a quarter per °C above freezing), how fast the ground dries, and the water (mm) the topsoil holds.
  const GROUND_RATES = { melt: 0.35, drying: 0.035, fieldCapacity: 30 };
  // Wetness (mm of water held in the topsoil, 0–60) -> label and the going, worst first.
  const GROUND_WET = [
    [48, 'Waterlogged', 'Standing water and deep mud: wheeled travel off the roads is close to impossible and low ground floods.'],
    [35, 'Muddy', 'Slow going: carts and wagons bog down, and travel off the roads is slow and tiring.'],
    [25, 'Soft', 'Heavy going for wagons and horses; boots sink in and leave clear tracks.'],
    [15, 'Damp', 'Good going; tracks show clearly.'],
    [5, 'Firm', 'Good going.'],
    [-1, 'Dry', 'Good going; tracks are hard to follow.'],
  ];
  const GROUND_SNOW = [
    [60, 'Very deep snow', 'Barely passable without snowshoes or skis; wagons need runners.'],
    [30, 'Deep snow', 'Very slow going on foot; wagons need runners.'],
    [10, 'Snow cover', 'Slow going on foot without snowshoes or skis.'],
    [2, 'Thin snow cover', 'Slightly slower going; tracks show clearly.'],
    [0.5, 'Dusting of snow', 'Tracks show clearly.'],
  ];
  const noGround = clim => clim === CLIMATES.underground || clim === CLIMATES.ship || clim === CLIMATES.vacuum;
  /** Whether region is out in the open air, with wind and ground underfoot (not a cave, a ship or open space). */
  const openAir = region => !noGround(climateFor(region));
  // The ground a GM can set by hand for a quarter (see withOverrides): the snow (cm) and water (mm) it holds, and whether
  // it is frozen, each in the middle of its GROUND_SNOW or GROUND_WET band, so groundLabel names it back. The days after
  // carry on from it as the weather comes.
  const GROUND_PRESETS = {
    dry: { label: 'Dry', snow: 0, wet: 2 },
    firm: { label: 'Firm', snow: 0, wet: 10 },
    damp: { label: 'Damp', snow: 0, wet: 20 },
    soft: { label: 'Soft', snow: 0, wet: 30 },
    muddy: { label: 'Muddy', snow: 0, wet: 41 },
    waterlogged: { label: 'Waterlogged', snow: 0, wet: 54 },
    frozen: { label: 'Frozen hard', snow: 0, wet: 10, frozen: true },
    icyruts: { label: 'Frozen, icy ruts', snow: 0, wet: 30, frozen: true },
    dusting: { label: 'Dusting of snow', snow: 1, wet: 20, frozen: true },
    thinsnow: { label: 'Thin snow cover', snow: 5, wet: 20, frozen: true },
    snow: { label: 'Snow cover', snow: 18, wet: 20, frozen: true },
    deepsnow: { label: 'Deep snow', snow: 42, wet: 20, frozen: true },
    verydeepsnow: { label: 'Very deep snow', snow: 80, wet: 20, frozen: true },
  };

  /**
   * The ground at the end of each quarter (Dawn, Midday, Dusk, Overnight) of absolute day d in region.
   * history: Map(abs day -> that day's weather in this region, as stored or as the server hands it a player). A day
   * missing from the map is rolled from the climate; a null entry is a day nobody may know, which the walk passes over.
   * A partial day (w.partial) counts only the quarters it has. Returns [] where weather has no ground (caves, ships,
   * space), else 4 entries, null for quarters not known: { snow (cm), wet (mm), frozen, melting, temp, lastSnow
   * (abs day of the last snowfall or null), wetDays (days of the last 7 with rain or melt) }.
   */
  function groundConditions(cal, seed, region, d, history, opts) {
    const clim = climateFor(region);
    if (noGround(clim)) return [];
    const days = (opts && opts.days) || GROUND_DAYS;
    let snow = 0, wet = 20, soil = null, lastSnow = null, prev = null;
    const wetLog = [];
    let out = [];
    for (let day = d - days; day <= d; day++) {
      let w = history && history.has(day) ? history.get(day) : undefined, quarters;
      // a day with nothing stored is rolled from the seed; without one it is a day nobody knows
      if (w === undefined) w = seed === undefined || seed === null ? null : genWeather(cal, seed, region, day, prev, 0);
      if (!w) quarters = [null, null, null, null];
      else if (w.partial) quarters = [0, 1, 2, 3].map(i => (w.shifts && w.shifts[i]) || null);
      else quarters = shiftWeather(cal, seed, region, day, w);
      prev = w && !w.partial ? w : null;
      let wetToday = false;
      out = quarters.map((q, i) => {
        if (!q) return null;
        const t = typeof q.temp === 'number' ? q.temp : typeof w.temp === 'number' ? w.temp : 10;
        soil = soil === null ? t : soil * 0.8 + t * 0.2; // the ground follows the air slowly
        const frozen = soil < 0;
        const fresh = SNOWFALL[q.type] || 0, rain = RAINFALL[q.type] || 0;
        if (fresh) { snow += fresh; lastSnow = day; }
        const sun = SUNSHINE[q.type] ?? (rain || fresh ? 0.2 : 0.8);
        let melt = 0;
        if (snow > 0 && t > 0) melt = Math.min(snow, t * GROUND_RATES.melt + rain * 0.15 + (i === 1 ? 0.2 * sun : 0));
        snow -= melt;
        if (snow < 0.05) snow = 0;
        const water = rain + melt * 2; // settled snow holds about 2 mm of water per cm
        if (water >= 1) wetToday = true;
        // water above what the soil holds drains away; below it, sun, warmth and wind dry it, slower as it dries out
        const covered = snow > 1;
        const cap = GROUND_RATES.fieldCapacity;
        const drain = frozen ? 0 : Math.max(0, wet - cap) * 0.06;
        const dry = frozen || covered ? 0 : Math.max(0, t) * GROUND_RATES.drying * sun * QUARTER_SUN[i] * (1 + 0.2 * (q.wind || 0)) * Math.min(1, wet / cap);
        wet = Math.min(60, Math.max(0, wet + water - drain - dry));
        // the GM set this quarter's ground by hand: it is that, and the quarters after carry on from it
        const set = q.ground && GROUND_PRESETS[q.ground];
        if (set) {
          snow = set.snow; wet = set.wet; melt = 0;
          soil = set.frozen ? Math.min(soil, -1) : Math.max(soil, 1);
          if (set.snow) lastSnow = lastSnow ?? day;
          return { snow, wet, frozen: !!set.frozen, melting: false, temp: t, lastSnow, set: true };
        }
        return { snow: Math.round(snow * 10) / 10, wet: Math.round(wet * 10) / 10, frozen, melting: melt > 0.3, temp: t, lastSnow };
      });
      wetLog.push(wetToday);
    }
    const wetDays = wetLog.slice(-7).filter(Boolean).length;
    return out.map(g => g && { ...g, wetDays });
  }

  /** {icon, label, going}: the ground in a word or two, with snow depth in cm, or inches for Imperial (see isImperial). */
  function groundLabel(g, unit) {
    if (!g) return null;
    if (g.snow >= 0.5) {
      const [, label, going] = GROUND_SNOW.find(([min]) => g.snow >= min);
      const depth = isImperial(unit) ? `${Math.max(1, Math.round(g.snow / 2.54))} in` : `${Math.max(1, Math.round(g.snow))} cm`;
      return { icon: '⛄', label: `${label}, ${depth}${g.melting ? ', melting' : ''}`, going: g.melting ? `${going} Slush and meltwater make it slippery.` : going };
    }
    const [, wl, wgo] = GROUND_WET.find(([min]) => g.wet >= min);
    const soft = GROUND_WET.find(r => r[1] === 'Soft')[0]; // past this, frozen ground is ruts and ice
    if (g.frozen) return { icon: '🧊', label: g.wet >= soft ? 'Frozen, icy ruts' : 'Frozen hard', going: g.wet >= soft ? 'Hard going over frozen ruts and ice; slippery. It turns to mud when it thaws.' : 'Hard, fast going.' };
    return { icon: '🥾', label: wl, going: wgo };
  }

  // Temperatures are stored in °C; these convert for display and input.
  const TEMP_UNITS = {
    C: { label: 'Celsius', sym: '°C', from: c => c, to: v => v },
    F: { label: 'Fahrenheit', sym: '°F', from: c => c * 9 / 5 + 32, to: v => (v - 32) * 5 / 9 },
    K: { label: 'Kelvin', sym: ' K', from: c => c + 273.15, to: v => v - 273.15 },
    R: { label: 'Rankine', sym: '°R', from: c => (c + 273.15) * 9 / 5, to: v => v * 5 / 9 - 273.15 },
    Re: { label: 'Réaumur', sym: '°Ré', from: c => c * 4 / 5, to: v => v * 5 / 4 },
  };
  const tempDef = unit => TEMP_UNITS[unit] || TEMP_UNITS.C;
  /** °C -> the unit's value, rounded to `dp` decimals. */
  function toTempUnit(c, unit, dp = 0) { const f = 10 ** dp; return Math.round(tempDef(unit).from(c) * f) / f; }
  /** A value in the unit -> °C. */
  function fromTempUnit(v, unit) { return tempDef(unit).to(v); }
  // How a temperature feels, coldest first: [below this many °C, word]. Game tuning, not from a source.
  const TEMP_WORDS = [[-25, 'Bitter cold'], [-10, 'Freezing'], [0, 'Frosty'], [8, 'Cold'], [14, 'Chilly'], [20, 'Mild'], [26, 'Warm'], [32, 'Hot'], [38, 'Sweltering'], [Infinity, 'Scorching']];
  function tempWord(c) { return typeof c === 'number' ? TEMP_WORDS.find(([below]) => c < below)[1] : ''; }
  /**
   * A temperature for the page. unit is a temperature unit ('C', 'F'…) for the number alone, 'none' for nothing,
   * 'words' for the word alone ("Hot"), or a unit and ':words' for both ("Hot, 31°C").
   */
  function fmtTemp(c, unit) {
    if (unit === 'none' || typeof c !== 'number') return '';
    const [u, words] = String(unit).split(':');
    if (u === 'words') return tempWord(c);
    const n = `${toTempUnit(c, u)}${tempDef(u).sym}`;
    return words === 'words' ? `${tempWord(c)}, ${n}` : n;
  }
  function weatherLabel(w, unit) {
    if (!w) return '';
    const def = WEATHER[w.type] || { label: w.type, icon: '' };
    const parts = [def.label];
    const t = fmtTemp(w.temp, unit);
    if (t) parts.push(t);
    if (w.wind) parts.push(WIND[w.wind] || '');
    return parts.filter(Boolean).join(', ');
  }

  // ---------------------------------------------------------------- visibility
  /**
   * Visibility 0–5 for one slot (shift or hour). Returns {score, label, parts[]} where parts explain the math.
   * lighting: 'natural' (sun + moons), 'artificial' (fixed light levels per quarter of the day), 'none' (total darkness).
   */
  function visibility(cal, region, weather, d, slot, override) {
    const rs = (region && region.settings) || {};
    const lighting = rs.lighting || cal.lighting || 'natural';
    const name = shiftNames(cal)[slot], shift = slotQuarter(cal, slot);
    const parts = [];
    // sunrise and sunset, when the seasons give them, light natural shifts; moonlight helps from dusk, most overnight
    const sun = lighting === 'natural' ? sunTimes(cal, d, rs.hemisphere) : null;
    let score, night = shift === 3, moonCap = shift === 3 ? 2 : shift === 2 ? 1 : 0;

    if (lighting === 'none') {
      score = 0; parts.push('No natural light (0)');
    } else if (lighting === 'artificial') {
      const lv = rs.light_levels || cal.lightLevels || [4, 5, 4, 2];
      score = Number(lv[shift] ?? 4);
      parts.push(`${name} lighting (${score})`);
    } else if (sun && timeMode(cal) === 'hours') {
      // an hour takes the light of the sun at its middle
      score = sunLight(cal, sun, (slot + 0.5) * slotHours(cal));
      parts.push(`${name} ${{ 0: 'night', 2: 'twilight', 4: 'low sun', 5: 'daylight' }[score]} (${score})`);
      night = score === 0; moonCap = { 0: 2, 2: 1 }[score] || 0;
    } else {
      // Dusk runs from sunset into the evening, so it sits nearer night than dawn
      score = [3, 5, 1, 0][shift];
      parts.push(`${name} base (${score})`);
      const ds = sun ? sunShift(cal, sun, shift) : 0;
      if (ds) { score += ds; parts.push(`sun ${fmtClock(sun.sunrise)}–${fmtClock(sun.sunset)} ${ds > 0 ? '+' : ''}${ds}`); }
    }

    const def = weather ? (WEATHER[weather.type] || {}) : null;
    if (lighting === 'natural' && moonCap) {
      const ms = allMoons(cal, d, region);
      let light = ms.reduce((s, m, i) => s + m.illum * Number((cal.moons[i].brightness ?? 1)), 0);
      if (def) light *= def.moon ?? 1;
      const bonus = Math.min(moonCap, Math.round(light * 2));
      if (bonus) { score += bonus; parts.push(`moonlight +${bonus}`); }
    }
    if (def) {
      const m = night ? def.night : def.day;
      if (m) { score += m; parts.push(`${def.label.toLowerCase()} ${m > 0 ? '+' : ''}${m}`); }
    }
    const tm = Number(rs.terrain_mod || 0);
    if (tm && lighting !== 'none') { score += tm; parts.push(`terrain ${tm > 0 ? '+' : ''}${tm}`); }

    score = clamp(Math.round(score), 0, 5);
    if (override !== null && override !== undefined && override !== '') {
      score = clamp(Number(override), 0, 5);
      parts.push(`GM override → ${score}`);
    }
    return { score, label: VIS_LABELS[score], parts };
  }


  // ---------------------------------------------------------------- per-campaign tuning
  // The game tuning above (storm, fog and dust in each Köppen class, the simple climates' weather mix, how weather
  // changes visibility, how the shifts ease off, and the ground model) can be changed for one campaign under
  // Settings. A campaign stores only what it changed (settings.tuning), so values it leaves alone follow the
  // built-in ones. setTuning() puts the built-in values back and lays a campaign's changes over them.
  // The steps of GROUND_WET (all but Dry, which starts at nothing) and GROUND_SNOW by their labels, mildest first.
  const GROUND_WET_STEPS = { firm: 'Firm', damp: 'Damp', soft: 'Soft', muddy: 'Muddy', waterlogged: 'Waterlogged' };
  const GROUND_SNOW_STEPS = { dusting: 'Dusting of snow', thin: 'Thin snow cover', cover: 'Snow cover', deep: 'Deep snow', veryDeep: 'Very deep snow' };
  const GROUND_WET_KEYS = Object.keys(GROUND_WET_STEPS), GROUND_SNOW_KEYS = Object.keys(GROUND_SNOW_STEPS);
  const groundRow = (rows, label) => rows.find(r => r[1] === label);
  const OUTDOOR_WEATHER = ['clear', 'partly', 'overcast', 'drizzle', 'rain', 'storm', 'fog', 'snow', 'heavysnow', 'blizzard', 'hail', 'haze', 'sandstorm'];
  /** The built-in tuning, as one plain object (a fresh copy each call). */
  function readTuning() {
    const koppen = {}, climates = {}, visibility = {};
    for (const [code, k] of Object.entries(KOPPEN)) {
      koppen[code] = {};
      KOPPEN_SEASONS.forEach((s, i) => { const p = k.s[i]; koppen[code][s] = { storm: p.storm, fog: p.fog, dust: p.dust }; });
    }
    for (const [key, c] of Object.entries(CLIMATES)) {
      climates[key] = {};
      for (const [s, sd] of Object.entries(c.seasons)) climates[key][s] = { ...sd.w };
    }
    for (const [type, w] of Object.entries(WEATHER)) visibility[type] = { day: w.day, night: w.night, moon: w.moon };
    const variants = {};
    for (const [k, v] of Object.entries(SHIFT_VARIANTS)) variants[k] = v.slice();
    const wet = {}, snow = {};
    for (const k of GROUND_WET_KEYS) wet[k] = groundRow(GROUND_WET, GROUND_WET_STEPS[k])[0];
    for (const k of GROUND_SNOW_KEYS) snow[k] = groundRow(GROUND_SNOW, GROUND_SNOW_STEPS[k])[0];
    return {
      koppen, climates, visibility,
      shifts: { ...SHIFT_EASE, variants },
      ground: { snowfall: { ...SNOWFALL }, rainfall: { ...RAINFALL }, sunshine: { ...SUNSHINE }, ...GROUND_RATES, wet, snow },
    };
  }
  let TUNING_DEFAULTS = null; // taken on first use, before any campaign's changes
  const tuningDefaults = () => JSON.parse(JSON.stringify(TUNING_DEFAULTS || (TUNING_DEFAULTS = readTuning())));
  // Allowed range for each kind of value; anything outside is pulled back in, anything not a number is ignored.
  const TUNING_RANGES = {
    koppen: [0, 3], weight: [0, 100], vis: [-5, 5], moon: [0, 1], chance: [0, 1],
    snowfall: [0, 50], rainfall: [0, 100], sunshine: [0, 5], melt: [0, 5], drying: [0, 1], fieldCapacity: [5, 55],
    wet: [0, 59], snow: [0.1, 1000],
  };
  const num = (v, kind) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    const [lo, hi] = TUNING_RANGES[kind];
    return clamp(n, lo, hi);
  };
  const isObj = o => o && typeof o === 'object' && !Array.isArray(o);

  /** Built-in tuning with a campaign's changes laid over it, every value checked (see TUNING_RANGES). */
  function mergeTuning(over) {
    const t = tuningDefaults();
    if (!isObj(over)) return t;
    if (isObj(over.koppen)) for (const [code, ss] of Object.entries(over.koppen)) {
      if (!t.koppen[code] || !isObj(ss)) continue;
      for (const [s, p] of Object.entries(ss)) {
        if (!t.koppen[code][s] || !isObj(p)) continue;
        for (const f of ['storm', 'fog', 'dust']) { const n = num(p[f], 'koppen'); if (n !== undefined) t.koppen[code][s][f] = n; }
      }
    }
    if (isObj(over.climates)) for (const [key, ss] of Object.entries(over.climates)) {
      if (!t.climates[key] || !isObj(ss)) continue;
      for (const [s, w] of Object.entries(ss)) {
        if (!t.climates[key][s] || !isObj(w)) continue;
        for (const [type, v] of Object.entries(w)) {
          if (!WEATHER[type]) continue;
          const n = num(v, 'weight'); if (n !== undefined) t.climates[key][s][type] = n;
        }
      }
    }
    if (isObj(over.visibility)) for (const [type, v] of Object.entries(over.visibility)) {
      if (!t.visibility[type] || !isObj(v)) continue;
      for (const f of ['day', 'night']) { const n = num(v[f], 'vis'); if (n !== undefined) t.visibility[type][f] = n; }
      const m = num(v.moon, 'moon'); if (m !== undefined) t.visibility[type].moon = m;
    }
    if (isObj(over.shifts)) {
      for (const f of ['ease', 'fogLift', 'calmNight', 'calmDay']) { const n = num(over.shifts[f], 'chance'); if (n !== undefined) t.shifts[f] = n; }
      if (isObj(over.shifts.variants)) for (const [type, list] of Object.entries(over.shifts.variants)) {
        if (!WEATHER[type] || !Array.isArray(list)) continue;
        t.shifts.variants[type] = [...new Set(list.filter(k => typeof k === 'string' && WEATHER[k] && k !== type))];
      }
    }
    if (isObj(over.ground)) {
      const g = over.ground;
      for (const table of ['snowfall', 'rainfall', 'sunshine']) {
        if (!isObj(g[table])) continue;
        for (const [type, v] of Object.entries(g[table])) {
          if (!WEATHER[type]) continue;
          const n = num(v, table); if (n !== undefined) t.ground[table][type] = n;
        }
      }
      for (const f of ['melt', 'drying', 'fieldCapacity']) { const n = num(g[f], f); if (n !== undefined) t.ground[f] = n; }
      for (const [keys, table] of [[GROUND_WET_KEYS, 'wet'], [GROUND_SNOW_KEYS, 'snow']]) {
        if (!isObj(g[table])) continue;
        for (const k of keys) { const n = num(g[table][k], table); if (n !== undefined) t.ground[table][k] = n; }
      }
    }
    return t;
  }

  /** What in a full tuning object differs from the built-in values: the part a campaign stores. Empty means none. */
  function tuningChanges(full) {
    const t = mergeTuning(full), d = tuningDefaults();
    const diff = (a, b) => {
      if (Array.isArray(a) || !isObj(a)) return JSON.stringify(a) === JSON.stringify(b) ? undefined : a;
      const out = {};
      for (const k of Object.keys(a)) { const v = diff(a[k], b ? b[k] : undefined); if (v !== undefined) out[k] = v; }
      return Object.keys(out).length ? out : undefined;
    };
    return diff(t, d) || {};
  }
  /** Does the tuning (as stored) put the steps between ground labels in the wrong order? Returns a message or ''. */
  function tuningProblem(over) {
    const g = mergeTuning(over).ground;
    for (const [keys, table, what] of [[GROUND_WET_KEYS, 'wet', 'wetness'], [GROUND_SNOW_KEYS, 'snow', 'snow depth']]) {
      for (let i = 1; i < keys.length; i++) if (!(g[table][keys[i]] > g[table][keys[i - 1]])) return `The ground's ${what} steps must each be higher than the one before`;
    }
    return '';
  }

  let tuningKey = '';
  /** Use a campaign's tuning (settings.tuning) from now on, or the built-in tuning for none. */
  function setTuning(over) {
    const key = JSON.stringify(over || {});
    if (key === tuningKey) return;
    const t = mergeTuning(over);
    tuningKey = key;
    for (const [code, ss] of Object.entries(t.koppen)) KOPPEN_SEASONS.forEach((s, i) => Object.assign(KOPPEN[code].s[i], ss[s]));
    for (const [key, ss] of Object.entries(t.climates)) for (const [s, w] of Object.entries(ss)) CLIMATES[key].seasons[s].w = { ...w };
    for (const [type, v] of Object.entries(t.visibility)) Object.assign(WEATHER[type], v);
    const { variants, ...ease } = t.shifts;
    Object.assign(SHIFT_EASE, ease);
    for (const k of Object.keys(SHIFT_VARIANTS)) delete SHIFT_VARIANTS[k];
    Object.assign(SHIFT_VARIANTS, variants);
    const g = t.ground;
    for (const [live, vals] of [[SNOWFALL, g.snowfall], [RAINFALL, g.rainfall], [SUNSHINE, g.sunshine]]) {
      for (const k of Object.keys(live)) delete live[k];
      Object.assign(live, vals);
    }
    Object.assign(GROUND_RATES, { melt: g.melt, drying: g.drying, fieldCapacity: g.fieldCapacity });
    for (const k of GROUND_WET_KEYS) groundRow(GROUND_WET, GROUND_WET_STEPS[k])[0] = g.wet[k];
    for (const k of GROUND_SNOW_KEYS) groundRow(GROUND_SNOW, GROUND_SNOW_STEPS[k])[0] = g.snow[k];
    // label lookups take the first row the value reaches, so keep the rows worst first
    GROUND_WET.sort((a, b) => b[0] - a[0]);
    GROUND_SNOW.sort((a, b) => b[0] - a[0]);
    for (const k of Object.keys(_kCache)) delete _kCache[k];
  }

  // ---------------------------------------------------------------- sources
  // Where the app's reference figures come from, shown on the About page. Data entries below name their source
  // by key. Wikipedia text is CC BY-SA 4.0; NASA, JPL and US government pages are public domain; GOV.UK
  // statistics are under the Open Government Licence v3.0. Open sources come first; a source that is not openly
  // licensed is used only when nothing open has the figure, is credited here, and also goes in the gitignored
  // SOURCES-TO-LICENSE.md so its owner can be asked for permission.
  const wp = (page, title) => ({ title: title || page.replace(/_/g, ' ').replace(/ \(.*\)$/, ''), by: 'Wikipedia', licence: 'CC BY-SA 4.0',
    url: `https://en.wikipedia.org/wiki/${page}` });
  const nasa = (title, url, by = 'NASA') => ({ title, by, licence: 'Public domain (US government work)', url });
  const SOURCES = {
    walk: wp('Preferred_walking_speed'), jog: wp('Jogging'), horse: wp('Horse_gait'), stage: wp('Stagecoach'),
    camel: wp('Dromedary'), oxen: wp('Oregon_Trail'), bike: wp('Bicycle_performance'),
    dft: { title: 'Vehicle speed compliance statistics for Great Britain: 2024 (average free-flow speeds)', by: 'Department for Transport',
      licence: 'Open Government Licence v3.0', url: 'https://www.gov.uk/government/statistics/vehicle-speed-compliance-statistics-for-great-britain-2024/vehicle-speed-compliance-statistics-for-great-britain-2024' },
    acela: wp('Acela'), shinkansen: wp('Shinkansen'), maglev: wp('Shanghai_maglev_train'), lrv: wp('Lunar_Roving_Vehicle'),
    percy: nasa('Map a Mars rover driving route (Perseverance top speed)', 'https://www.jpl.nasa.gov/edu/learn/project/map-a-mars-rover-driving-route/', 'NASA JPL'),
    galley: wp('Galley'), longship: wp('Longship'), clipper: wp('Clipper'), titanic: wp('Titanic'), container: wp('Container_ship'),
    carrier: wp('Nimitz-class_aircraft_carrier'), hydrofoil: wp('Hydrofoil'),
    eagle: wp('Golden_eagle'), pigeon: wp('Homing_pigeon'), zeppelin: wp('LZ_129_Hindenburg'), heli: wp('Bell_206'),
    cessna: wp('Cessna_172'), b787: wp('Boeing_787_Dreamliner'), concorde: wp('Concorde'),
    jplPlanets: nasa('Approximate positions of the planets (Table 1, semi-major axes)', 'https://ssd.jpl.nasa.gov/planets/approx_pos.html', 'NASA JPL Solar System Dynamics'),
    jplSats: nasa('Planetary satellite mean elements', 'https://ssd.jpl.nasa.gov/sats/elem/sep.html', 'NASA JPL Solar System Dynamics'),
    jplConst: nasa('Astrodynamic parameters (GM, au, speed of light)', 'https://ssd.jpl.nasa.gov/astro_par.html', 'NASA JPL Solar System Dynamics'),
    pluto: nasa('Pluto fact sheet', 'https://nssdc.gsfc.nasa.gov/planetary/factsheet/plutofact.html', 'NASA NSSDCA'),
    moonFacts: nasa('Moon fact sheet', 'https://nssdc.gsfc.nasa.gov/planetary/factsheet/moonfact.html', 'NASA NSSDCA'),
    ceres: wp('Ceres_(dwarf_planet)'), geo: wp('Geostationary_orbit'),
    l2: nasa("Webb's orbit at Sun–Earth Lagrange point 2", 'https://science.nasa.gov/asset/webb/webbs-orbit-at-sun-earth-lagrange-point-2-l2/'),
    helio: wp('Heliopause_(astronomy)', 'Heliopause'), oort: nasa('Oort Cloud facts', 'https://science.nasa.gov/solar-system/oort-cloud/facts'),
    nearStars: wp('List_of_nearest_stars'), g0: wp('Standard_gravity'), ly: wp('Light-year'),
    altair: wp('Altair'), vega: wp('Vega'), pollux: wp('Pollux_(star)'), arcturus: wp('Arcturus'), trappist: wp('TRAPPIST-1'),
    aldebaran: wp('Aldebaran'), polaris: wp('Polaris'), betelgeuse: wp('Betelgeuse'), sgra: wp('Sagittarius_A*'),
    // climate
    beck: { title: 'Present and future Köppen-Geiger climate classification maps at 1-km resolution (Beck et al., Scientific Data 5, 180214, 2018)',
      by: 'Scientific Data', licence: 'CC BY 4.0', url: 'https://doi.org/10.1038/sdata.2018.214' },
    cave: nasa('Mammoth Cave weather (cave air a constant 12 °C)', 'https://home.nps.gov/maca/planyourvisit/weather.htm', 'US National Park Service'),
    room: wp('Room_temperature'),
    beaufort: wp('Beaufort_scale'), rain: wp('Rain'), snowfall: wp('Snow'), hail: wp('Hail'),
    // calendars
    gregorian: wp('Gregorian_calendar'), sunrise: wp('Sunrise_equation'),
    usno: nasa('Earth’s seasons and apsides (equinox and solstice dates)', 'https://aa.usno.navy.mil/data/Earth_Seasons', 'US Naval Observatory'),
    phases: { title: 'Six Millennium Catalog of Phases of the Moon (mean synodic month 29.530588 days; moon phase predictions by Fred Espenak, NASA/GSFC)',
      by: 'NASA Goddard', licence: 'Free to reproduce with acknowledgment', url: 'https://eclipse.gsfc.nasa.gov/phase/phasecat.html' },
    usHolidays: nasa('5 U.S.C. § 6103, federal holidays (New Year’s Day, Thanksgiving, Christmas Day)', 'https://www.govinfo.gov/link/uscode/5/6103', 'US Code'),
    xmasEve: wp('Christmas_Eve'),
    imperial: { title: 'Imperial Calendar', by: 'Warhammer Fantasy Lexicanum (fan wiki)', licence: 'CC BY-NC (wiki text, non-commercial use only); setting © Games Workshop',
      url: 'https://whfb.lexicanum.com/wiki/Imperial_Calendar' },
    imperialMoons: { title: 'Mannslieb & Morrslieb', by: 'Warhammer Fantasy Lexicanum (fan wiki)', licence: 'CC BY-NC (wiki text, non-commercial use only); setting © Games Workshop',
      url: 'https://whfb.lexicanum.com/wiki/Moon' },
    shire: { title: 'Shire Calendar', by: 'Tolkien Gateway (fan wiki)', licence: 'CC BY-SA 4.0 (wiki text); the setting © the Tolkien Estate',
      url: 'https://tolkiengateway.net/wiki/Shire_Calendar' },
    letter294: { title: 'Tolkien, Letters no. 294: Hobbiton at about the latitude of Oxford, Minas Tirith of Florence, Pelargir of ancient Troy (quoted in a Tolkien FAQ)',
      by: 'Aarhus University (Tolkien FAQ)', licence: 'Quotation; © the Tolkien Estate', url: 'https://cs.au.dk/~clemens/au15572/tolkien/actuallyeurope.html' },
    imaginarymaps: { title: 'Köppen climate map of Middle-earth (r/imaginarymaps, post c5mzt9)', by: 'Reddit user post', licence: 'Not openly licensed',
      url: 'https://www.reddit.com/r/imaginarymaps/comments/c5mzt9/' },
    orlanthi: { title: 'Orlanthi Calendar', by: 'Glorantha Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Moon Design Publications / Chaosium',
      url: 'https://glorantha.fandom.com/wiki/Orlanthi_Calendar' },
    balazar: { title: 'Gloranthan Calendar spreadsheet (seasons, weeks and weekdays)', by: 'Back to Balazar', licence: 'Not openly licensed',
      url: 'http://www.backtobalazar.com' },
    runequestCults: { title: 'Gods of Glorantha: each cult’s holy days and high holy day (from RuneQuest: Roleplaying in Glorantha)', by: 'Journey of the Heroes (fan wiki)',
      licence: 'Not openly licensed; setting © Chaosium', url: 'https://journeyoftheheroes.wikidot.com/gods' },
    gloranthaWeather: { title: 'Weather in Glorantha', by: 'Well of Daliath (Chaosium)', licence: 'Not openly licensed; © Chaosium',
      url: 'https://wellofdaliath.chaosium.com/weather-in-glorantha/' },
    redMoonForum: { title: 'Phases of the Red Moon (which phase each land sees, and the weekday table from the Guide to Glorantha)', by: 'BRP Central forum thread (Chaosium community)',
      licence: 'Not openly licensed; setting © Chaosium', url: 'https://basicroleplaying.org/topic/5571-phases-of-the-red-moon/' },
    gloranthaGeo: { title: 'Geography of Glorantha', by: 'Glorantha Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Moon Design Publications / Chaosium',
      url: 'https://glorantha.fandom.com/wiki/Geography' },
    harptos: { title: 'Calendar of Harptos (months, festivals, Shieldmeet, tendays)', by: 'Forgotten Realms Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Wizards of the Coast',
      url: 'https://forgottenrealms.fandom.com/wiki/Calendar' },
    selune: { title: 'Selûne (moon): full every 30 days 10½ hours, full at midnight on Hammer 1, 1372 DR', by: 'Forgotten Realms Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Wizards of the Coast',
      url: 'https://forgottenrealms.fandom.com/wiki/Sel%C3%BBne_(moon)' },
    galifar: { title: 'Galifar Calendar month pages (months, weekdays and each month’s holidays; e.g. Sypheros)', by: 'Eberron Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Wizards of the Coast',
      url: 'https://eberron.fandom.com/wiki/Sypheros' },
    galifarHolidays: { title: 'The Calendar of Khorvaire (holidays of the Sovereign Host, the Silver Flame and the Five Nations)', by: 'LegendKeeper (fan world)', licence: 'Not openly licensed; setting © Wizards of the Coast',
      url: 'https://www.legendkeeper.com/p/cmo8thuxo0zxs0jk97fcrg8zk/juswys5i' },
    exandria: { title: 'Calendar of Exandria (months, weekdays, seasons and holidays)', by: 'Critical Role Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Critical Role',
      url: 'https://criticalrole.fandom.com/wiki/Calendar_of_Exandria' },
    catha: { title: 'Catha (30 to 40 days to wax and wane)', by: 'Critical Role Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Critical Role',
      url: 'https://criticalrole.fandom.com/wiki/Catha' },
    ruidus: { title: 'Ruidus (always full when up, flares at random, a near six-month cycle)', by: 'Critical Role Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © Critical Role',
      url: 'https://criticalrole.fandom.com/wiki/Ruidus' },
    absalom: { title: 'Absalom Reckoning (months, weekdays, Leap Day every four years)', by: 'PathfinderWiki', licence: 'CC BY-SA 3.0 (wiki text); the setting © Paizo',
      url: 'https://pathfinderwiki.com/wiki/Absalom_Reckoning' },
    golarionHolidays: { title: 'Holidays and festivals', by: 'PathfinderWiki', licence: 'CC BY-SA 3.0 (wiki text); the setting © Paizo',
      url: 'https://pathfinderwiki.com/wiki/Holidays_and_festivals' },
    gsc: { title: 'Galactic standard calendar (ten 35-day months of five-day weeks, the three festival weeks; from Build the Millennium Falcon 61)', by: 'Wookieepedia (fandom), read via the Archivum mirror',
      licence: 'CC BY-SA 3.0 (wiki text); Star Wars © Lucasfilm', url: 'https://starwars.archivum.wiki/article/galactic_standard_calendar' },
    gscWeek: { title: 'Standard week (Primeday, Centaxday, Taungsday, Zhellday, Benduday)', by: 'Wookieepedia (fandom)', licence: 'CC BY-SA 3.0 (wiki text); Star Wars © Lucasfilm',
      url: 'https://starwars.fandom.com/wiki/Standard_week/Legends' },
    gscYear: { title: 'Standard year (a 368-day Coruscant year in some sources, 24-hour standard days)', by: 'Wookieepedia (fandom)', licence: 'CC BY-SA 3.0 (wiki text); Star Wars © Lucasfilm',
      url: 'https://starwars.fandom.com/wiki/Standard_year/Legends' },
    wookPlanets: { title: 'Planets (the worlds listed as regions, and where in the galaxy each lies)', by: 'Wookieepedia (fandom)', licence: 'CC BY-SA 3.0 (wiki text); Star Wars © Lucasfilm',
      url: 'https://starwars.fandom.com/wiki/Category:Planets' },
    falcon: { title: 'Millennium Falcon (stock Class 1 SSP05 hyperdrive, modified to Class 0.5)', by: 'Wookieepedia (fandom)', licence: 'CC BY-SA 3.0 (wiki text); Star Wars © Lucasfilm',
      url: 'https://starwars.fandom.com/wiki/Millennium_Falcon' },
    greyhawkCal: { title: 'Greyhawk Calendar (twelve 28-day months, the four seven-day festivals, the weekdays, Luna and Celene)', by: 'Calendars Wiki (fandom)', licence: 'CC BY-SA (wiki text, from Wikipedia); the setting © Wizards of the Coast',
      url: 'https://calendars.fandom.com/wiki/Greyhawk_Calendar' },
    greyhawkMonth: { title: 'Greyhawk calendar (the festivals, seasons, and the full moons of Luna and Celene on Richfest 4)', by: 'Greyhawk Online wiki', licence: 'Not openly licensed; the setting © Wizards of the Coast',
      url: 'https://greyhawkonline.com/greyhawkwiki/Month' },
    ikCalendar: { title: 'Calendar (thirteen 28-day months, the four named weeks, the equinoxes, solstices and holidays)', by: 'Iron Kingdoms wiki (Wikidot)', licence: 'CC BY-SA 3.0 (wiki text); the setting © Privateer Press',
      url: 'http://iron-kingdoms.wikidot.com/calendar' },
    ikLongestNight: { title: 'Iron Kingdoms Festival and Lunar Calendar (the Longest Night every third year, the seasons and holidays by month)', by: 'Tom Jensen, on the Privateer Press forums', licence: 'Free use and distribution; the setting © Privateer Press',
      url: 'http://daveceaser.synthasite.com/resources/IKcalender.pdf' },
    athasCalendar: { title: 'The Merchant’s Calendar (375-day year, 30-day months, festival weeks, six-day weeks, the Free Calendar)', by: 'Neil Clennan (Dark Sun fan page)', licence: 'Not openly licensed; the setting © Wizards of the Coast',
      url: 'https://www.neilclennan.net/oldsite/Athas/Merchants_Calendar.html' },
    athasMoons: { title: 'Updated Athasian Moon Calendar (Ral 33 days, Guthay 125 days)', by: 'Athas.org forum', licence: 'Not openly licensed; the setting © Wizards of the Coast',
      url: 'https://arena.athas.org/t/updated-athasian-moon-calendar/3028' },
    rokuganTime: { title: 'Time (the twelve months and their lengths, the seasons, how years are counted) and the Setsuban Festival', by: 'Legend of the Five Rings Wiki (fandom)', licence: 'CC BY-SA 3.0 (wiki text); the setting © Fantasy Flight Games / Asmodee',
      url: 'https://l5r.fandom.com/wiki/Time' },
    travellerCal: { title: 'Imperial Calendar (365 days, Holiday, 52 seven-day weeks, the weekday names) and Holiday', by: 'Traveller Wiki', licence: 'CC BY-NC 3.0 (wiki text, non-commercial use only); the setting © Mongoose Publishing',
      url: 'https://wiki.travellerrpg.com/Imperial_Calendar/en' },
    elvenCalendar: { title: 'Elven calendar (the eight savaeds, their dates and opening holidays, the leap day)', by: 'The Official Witcher Wiki (fandom)', licence: 'CC BY-SA (wiki text); the setting © CD Projekt / Andrzej Sapkowski',
      url: 'https://witcher-games.fandom.com/wiki/Elven_calendar' },
    // rules
    yze: { title: 'Year Zero Engine Standard Reference Document (journeys: four shifts a day, travel tasks, terrain)', by: 'Free League Publishing',
      licence: 'Year Zero Engine Free Tabletop License (royalty-free, commercial use allowed)', url: 'https://freeleaguepublishing.com/community-content/free-tabletop-licenses/' },
    // software and fonts bundled with the app
    quill: { title: 'Quill 2 rich text editor (static/vendor/quill)', by: 'Slab and the Quill contributors', licence: 'BSD 3-Clause',
      url: 'https://github.com/slab/quill' },
    owlbear: { title: 'Owlbear Rodeo SDK 3.1.0 (static/vendor/owlbear)', by: 'Owlbear Rodeo', licence: 'MIT',
      url: 'https://github.com/owlbear-rodeo/sdk' },
    leaflet: { title: 'Leaflet 1.9.4 map viewer (static/vendor/leaflet)', by: 'Volodymyr Agafonkin and the Leaflet contributors', licence: 'BSD 2-Clause',
      url: 'https://github.com/Leaflet/Leaflet' },
    tesseract: { title: 'Tesseract.js 7.0.0 and tesseract.js-core 7.0.0 text recognition (static/vendor/tesseract)', by: 'Jerome Wu, Balearica and the Tesseract.js contributors; the Tesseract OCR engine by Google and its contributors',
      licence: 'Apache 2.0', url: 'https://github.com/naptha/tesseract.js' },
    tessdata: { title: 'Tesseract English model (tessdata_best, 4.0.0_best_int, via @tesseract.js-data/eng)', by: 'Google and the Tesseract OCR contributors',
      licence: 'Apache 2.0', url: 'https://github.com/tesseract-ocr/tessdata_best' },
    pdfjs: { title: 'PDF.js 6.4.299 PDF reader, for drafting a sheet template from a PDF (static/vendor/pdfjs)', by: 'Mozilla and the PDF.js contributors',
      licence: 'Apache 2.0', url: 'https://github.com/mozilla/pdf.js' },
    three: { title: 'three.js 0.186.1 3D graphics, for the 3D dice (static/vendor/three)', by: 'Ricardo Cabello (mrdoob) and the three.js authors',
      licence: 'MIT', url: 'https://github.com/mrdoob/three.js' },
    diceSkins: { title: 'Themed Dice Skins, a Baldur\'s Gate 3 mod (inspiration only)', by: 'Sir William Snugglepuff, on Nexus Mods',
      licence: 'Ideas only, nothing copied; the mod lets its assets be used with credit, but not in anything sold', url: 'https://www.nexusmods.com/baldursgate3/mods/2118' },
    htmlToImage: { title: 'html-to-image 1.11.13, the Report button\'s screenshot of the page (static/vendor/html-to-image)', by: 'W.Y. and the html-to-image contributors',
      licence: 'MIT', url: 'https://github.com/bubkoo/html-to-image' },
    spectral: { title: 'Spectral typeface (via Fontsource), the headings', by: 'Production Type', licence: 'SIL Open Font License 1.1',
      url: 'https://fonts.google.com/specimen/Spectral' },
    atkinson: { title: 'Atkinson Hyperlegible typeface (via Fontsource), the body text', by: 'the Braille Institute of America',
      licence: 'SIL Open Font License 1.1', url: 'https://fonts.google.com/specimen/Atkinson+Hyperlegible' },
  };

  // ---------------------------------------------------------------- travel planner
  // Physical constants: c and the au from JPL (jplConst), standard gravity (g0) and the IAU light-year (ly).
  const C = 299792458, G0 = 9.80665, AU = 1.495978707e11, LY = 9.4607304725808e15;
  const DIST_UNITS = { km: 1e3, mi: 1609.344, AU, LY, ls: C, lm: C * 60 };
  // Central bodies (GM in m³/s², from jplConst; Jupiter and Saturn are their whole systems) and the bodies orbiting
  // them (mean orbit radius in AU or km, from jplPlanets, jplSats, pluto and ceres; low orbit adds 400 km to Earth's
  // 6,371 km mean radius, and geostationary is from geo).
  const SYSTEMS = {
    sun: { label: 'Sol', gm: 1.32712440041e20, unit: 'AU', bodies: {
      Mercury: 0.387, Venus: 0.723, Earth: 1.0, Mars: 1.524, Ceres: 2.77, Jupiter: 5.203,
      Saturn: 9.537, Uranus: 19.19, Neptune: 30.07, Pluto: 39.48 } },
    jupiter: { label: 'Jupiter system', gm: 1.267127641e17, unit: 'km', bodies: {
      Io: 421800, Europa: 671100, Ganymede: 1070400, Callisto: 1882700 } },
    saturn: { label: 'Saturn system', gm: 3.79405848418e16, unit: 'km', bodies: {
      Enceladus: 238400, Tethys: 295000, Dione: 377700, Rhea: 527200, Titan: 1221900, Iapetus: 3561700 } },
    earth: { label: 'Earth–Moon', gm: 3.98600435507e14, unit: 'km', bodies: {
      'Low orbit (400 km)': 6771, 'Geostationary': 42164, Moon: 384400 } },
  };

  // Genres limit which travel modes and sample figures the Travel tab offers. A campaign with no genre saved
  // (made before genres existed) counts as Sci-Fi, which shows every mode, so nothing disappears on it.
  const GENRES = { fantasy: 'Fantasy', modern: 'Modern', scifi: 'Sci-Fi' };
  // Overland, sea and air all use the speed × shifts maths ('ground'); the rest are the space modes.
  const SPEED_MODES = ['overland', 'sea', 'air'];
  const GENRE_MODES = {
    fantasy: ['overland', 'sea', 'air'],
    modern: ['overland', 'sea', 'air', 'hohmann'],
    scifi: ['overland', 'sea', 'air', 'hohmann', 'brachistochrone', 'relativistic', 'ftl', 'hyperspace'],
  };
  const genreOf = settings => (settings && GENRES[settings.genre] ? settings.genre : 'scifi');
  // Real-world speeds in km/h, by speed mode: [label, km/h, genres, source key]. Each figure is the one its source
  // states (converted from mph or knots where it gives those); the label says when it is a top or cruising speed.
  const F = ['fantasy', 'modern', 'scifi'], M = ['modern', 'scifi'], SF = ['scifi'];
  const SPEEDS = {
    overland: [
      { group: 'On foot', items: [
        ['Walking (typical adult, 1.4 m/s)', 5, F, 'walk'], ['Slow walker or tired group (1.1 m/s)', 4, F, 'walk'],
        ['Jogging (6.4–9.7 km/h)', 8, F, 'jog']] },
      { group: 'Animals and carts', items: [
        ['Ox-drawn wagon (up to 2 mph)', 3.2, F, 'oxen'], ['Camel caravan, walking', 4, F, 'camel'], ['Horseback, at a walk', 7, F, 'horse'],
        ['Horseback, at a trot', 13, F, 'horse'], ['Stagecoach, before the late 1700s', 8, F, 'stage'],
        ['Fast stagecoach of the 1830s (horses changed at each stage)', 16, F, 'stage']] },
      { group: 'Road and rail', items: [
        ['Bicycle (Copenhagen average)', 15.5, M, 'bike'], ['Car on a 30 mph town road, free-flowing', 48, M, 'dft'],
        ['Car on a rural road, free-flowing', 82, M, 'dft'], ['Car on a motorway / highway, free-flowing', 109, M, 'dft'],
        ['Intercity train (Acela, average with stops)', 113, M, 'acela'], ['Maglev (Shanghai, average)', 224, M, 'maglev'],
        ['High-speed train (Shinkansen, Tokyo–Osaka)', 239, M, 'shinkansen']] },
      { group: 'Off-world vehicles', items: [
        ['Apollo Lunar Roving Vehicle (design top speed)', 10, SF, 'lrv'], ['Mars rover (Perseverance, top speed)', 0.152, SF, 'percy']] },
    ],
    sea: [
      { group: 'Under oar and sail', items: [
        ['Medieval oared galley, cruising', 5, F, 'galley'], ['Viking longship (5–10 kn)', 14, F, 'longship'],
        ['Ancient trireme, cruising (Olympias trials)', 14, F, 'galley'], ['Medieval galley under sail, fair wind', 15, F, 'galley'],
        ['Clipper ship, 1866 tea race average (6.6 kn)', 12.2, M, 'clipper']] },
      { group: 'Engines', items: [
        ['Ocean liner, 1912 (Titanic service speed, 21 kn)', 39, M, 'titanic'], ['Container ship, slow steaming (21 kn)', 39, M, 'container'],
        ['Aircraft carrier (Nimitz class, 30+ kn)', 56, M, 'carrier'], ['Hydrofoil ferry (Hong Kong–Macau, 45 kn)', 83, M, 'hydrofoil']] },
    ],
    air: [
      { group: 'Wings', items: [
        ['Golden eagle, unhurried soaring', 48, F, 'eagle'], ['Homing pigeon, long-distance average', 97, F, 'pigeon']] },
      { group: 'Powered flight', items: [
        ['Airship (Hindenburg, cruise)', 122, M, 'zeppelin'], ['Helicopter (Bell 206 JetRanger, cruise)', 220, M, 'heli'],
        ['Light aircraft (Cessna 172, cruise)', 226, M, 'cessna'], ['Airliner at cruise (Boeing 787, Mach 0.85)', 903, M, 'b787'],
        ['Concorde (Mach 2.02 cruise)', 2154, M, 'concorde']] },
    ],
  };
  /** The sample speed groups for a speed mode and genre, without the empty ones. */
  function speedSamples(mode, genre) {
    return (SPEEDS[mode] || []).map(g => ({ group: g.group, items: g.items.filter(i => i[2].includes(genre)).map(([label, kmh]) => ({ label, kmh })) }))
      .filter(g => g.items.length);
  }
  // Solar-system distances for thrust burns: [label, distance, unit, source key]. Planet pairs come from the mean
  // orbit radii in SYSTEMS, so a real closest approach can differ a little (Mars ranges 0.37–0.68 AU at opposition).
  function spaceDistances() {
    const b = SYSTEMS.sun.bodies;
    const r = x => +x.toFixed(2);
    const pair = (a, z) => [[`${a} to ${z}, closest (${r(Math.abs(b[z] - b[a]))} AU)`, r(Math.abs(b[z] - b[a])), 'AU', 'jplPlanets'],
      [`${a} to ${z}, farthest (${r(b[z] + b[a])} AU)`, r(b[z] + b[a]), 'AU', 'jplPlanets']];
    return [
      { group: 'Near Earth', items: [['Earth to geostationary orbit (35,786 km)', 35786, 'km', 'geo'], ['Earth to the Moon (384,400 km)', 384400, 'km', 'jplSats'],
        ['Earth to the Sun–Earth L2 point (1.5 million km)', 1.5e6, 'km', 'l2'], ['Sun to Earth (1 AU, 8.3 light-minutes)', 1, 'AU', 'jplConst']] },
      { group: 'From Earth', items: ['Mercury', 'Venus', 'Mars', 'Ceres', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'].flatMap(z => pair('Earth', z)) },
      { group: 'Between other bodies', items: [...pair('Mars', 'Ceres'), ...pair('Mars', 'Jupiter'), ...pair('Jupiter', 'Saturn'), ...pair('Saturn', 'Uranus')] },
      { group: 'The outer system', items: [['Sun to the heliopause (Voyager 1 crossed it at 121 AU)', 121, 'AU', 'helio'],
        ['Sun to the inner Oort cloud (about 2,000 AU)', 2000, 'AU', 'oort'], ['Sol to Proxima Centauri (4.25 LY)', 4.25, 'LY', 'nearStars']] },
    ];
  }
  // Star systems near Sol (and a few landmarks), by J2000 right ascension (hours), declination (degrees) and
  // distance from Sol (light-years), so the distance between any two can be worked out; the last field is the source.
  const STARS = [
    ['Sol', 0, 0, 0], ['Proxima Centauri', 14.4953, -62.6794, 4.25, 'nearStars'], ['Alpha Centauri A/B', 14.6601, -60.8339, 4.34, 'nearStars'],
    ["Barnard's Star", 17.9635, 4.6933, 5.96, 'nearStars'], ['Wolf 359', 10.9414, 7.0147, 7.86, 'nearStars'], ['Lalande 21185', 11.0556, 35.97, 8.30, 'nearStars'],
    ['Sirius', 6.7525, -16.7161, 8.71, 'nearStars'], ['Epsilon Eridani', 3.5488, -9.4583, 10.47, 'nearStars'], ['Procyon', 7.655, 5.225, 11.46, 'nearStars'],
    ['61 Cygni', 21.115, 38.7494, 11.40, 'nearStars'], ['Epsilon Indi', 22.056, -56.7861, 11.87, 'nearStars'], ['Tau Ceti', 1.7345, -15.9375, 11.91, 'nearStars'],
    ['Altair', 19.8464, 8.8683, 16.73, 'altair'], ['Vega', 18.6157, 38.7837, 25.04, 'vega'], ['Pollux', 7.7553, 28.0262, 33.78, 'pollux'],
    ['Arcturus', 14.261, 19.1822, 36.7, 'arcturus'], ['TRAPPIST-1', 23.1082, -5.0414, 40.66, 'trappist'], ['Aldebaran', 4.5987, 16.5093, 67, 'aldebaran'],
    ['Polaris', 2.5303, 89.2641, 446.5, 'polaris'], ['Betelgeuse', 5.9195, 7.4071, 548, 'betelgeuse'],
    ['Galactic centre (Sagittarius A*)', 17.7611, -29.0078, 26996, 'sgra'],
  ];
  /** Straight-line distance in light-years between two STARS entries (by index), to the nearest 0.01 LY. */
  function starDistance(i, j) {
    const xyz = ([, ra, dec, d]) => {
      const a = ra * Math.PI / 12, b = dec * Math.PI / 180;
      return [d * Math.cos(b) * Math.cos(a), d * Math.cos(b) * Math.sin(a), d * Math.sin(b)];
    };
    const p = xyz(STARS[i]), q = xyz(STARS[j]);
    return Math.round(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 100) / 100;
  }

  // Star Wars hyperspace. A hyperdrive's class multiplies the trip time: a Class 1 drive is the stock SSP05 and
  // the Millennium Falcon's jury-rigged Class 0.5 runs twice as fast (falcon). The other classes, the route
  // multipliers and the sample trips (hours for a Class 1 drive on a main hyperlane) are the app's own game
  // guidance, since the films and books leave trip times loose.
  const HYPERDRIVE_CLASSES = [
    [0.5, 'Class 0.5 (the Millennium Falcon, modified)'], [0.75, 'Class 0.75 (a tuned racer or courier)'],
    [1, 'Class 1 (stock SSP05, fast freighters and starfighters)'], [2, 'Class 2 (warships and liners)'],
    [3, 'Class 3 (bulk freighters)'], [4, 'Class 4 (old or cheap drives)'], [10, 'Class 10 (a backup hyperdrive)'],
    [15, 'Class 15 (a failing backup)']];
  const HYPER_ROUTES = [[1, 'Major hyperlane ×1'], [2, 'Minor or unmapped route ×2'], [4, 'Uncharted, jump by jump ×4']];
  const HYPER_TRIPS = [
    { group: 'Short jumps', items: [['Micro-jump within a star system', 0.25], ['Neighbouring system, same sector', 4], ['Across a sector', 12]] },
    { group: 'Across the galaxy', items: [['Across a region (the Mid Rim, the Colonies)', 30], ['Core Worlds to the Mid Rim', 48],
      ['Core Worlds to the Outer Rim (Coruscant to Tatooine)', 96], ['One side of the Outer Rim to the other', 168],
      ['Into the Unknown Regions', 336]] },
  ];

  /**
   * Compute a travel duration. Returns {hours, worldHours?, lines[]}.
   * modes: 'ground' (or 'overland' | 'sea' | 'air') | 'hohmann' | 'brachistochrone' | 'relativistic' | 'ftl' | 'hyperspace'
   */
  function travel(mode, q) {
    if (SPEED_MODES.includes(mode)) mode = 'ground';
    const n = k => Number(q[k]);
    const lines = [];
    const fmtH = h => fmtDuration(h);
    if (mode === 'ground') {
      // A day has slots_per_day slots (4 shifts by default, 2, or its hours) of shift_hours each; the party
      // travels `shifts` of them and rests the others.
      const spd = n('slots_per_day') > 0 ? Math.round(n('slots_per_day')) : 4, word = q.slot === 'hour' ? 'hour' : 'shift';
      const dist = n('distance'), speed = n('speed'), perDay = Math.min(spd, Math.max(1, Math.round(n('shifts')) || Math.min(2, spd)));
      const shiftH = n('shift_hours') > 0 ? n('shift_hours') : 24 / spd;
      if (!(dist > 0 && speed > 0)) throw new Error('Enter a distance and a speed');
      const moving = dist / speed * (n('terrain') || 1);
      const travelShifts = moving / shiftH;
      const terr0 = n('terrain') && n('terrain') !== 1 ? ` (terrain ×${n('terrain')})` : '';
      if (q.shifts === 'auto') {
        // "Determine shifts": just the whole slots of travel the trip needs (a part slot counts as one), back to back.
        const need = Math.max(1, Math.ceil(travelShifts - 1e-9));
        lines.push(word === 'hour' && shiftH === 1 ? `${moving.toFixed(2)} hours moving at ${speed}/h${terr0}`
          : `${moving.toFixed(1)} hours moving at ${speed}/h${terr0} = ${+travelShifts.toFixed(2)} ${word}s of ${+shiftH.toFixed(2)} h`);
        lines.push(`→ ${need} ${word}${need === 1 ? '' : 's'} of travel, a part ${word} counting as a whole one`);
        return { hours: need * shiftH, shifts: need, word, lines };
      }
      // Whole days of travel, then the last day's remaining slots: arrival comes at the end of the last moving slot.
      const fullDays = Math.max(0, Math.ceil(travelShifts / perDay) - 1);
      const elapsed = fullDays * spd + (travelShifts - fullDays * perDay);
      const terr = n('terrain') && n('terrain') !== 1 ? ` (terrain ×${n('terrain')})` : '';
      lines.push(word === 'hour' && shiftH === 1 ? `${moving.toFixed(1)} hours moving at ${speed}/h${terr}`
        : `${moving.toFixed(1)} hours moving at ${speed}/h${terr} = ${travelShifts.toFixed(1)} ${word}s of ${+shiftH.toFixed(2)} h`);
      lines.push(`${perDay} ${word}${perDay === 1 ? '' : 's'} on the move a day → ${(elapsed / spd).toFixed(1)} days`);
      return { hours: elapsed * shiftH, lines };
    }
    if (mode === 'hohmann') {
      const sys = SYSTEMS[q.system] || SYSTEMS.sun;
      const toM = r => r * (sys.unit === 'AU' ? AU : 1e3);
      const r1 = toM(n('r1')), r2 = toM(n('r2'));
      if (!(r1 > 0 && r2 > 0) || r1 === r2) throw new Error('Pick two different orbits');
      const a = (r1 + r2) / 2;
      const t = Math.PI * Math.sqrt(a ** 3 / sys.gm);
      const v1 = Math.sqrt(sys.gm / r1), v2 = Math.sqrt(sys.gm / r2);
      const dv1 = Math.abs(Math.sqrt(sys.gm / r1) * (Math.sqrt(2 * r2 / (r1 + r2)) - 1));
      const dv2 = Math.abs(Math.sqrt(sys.gm / r2) * (1 - Math.sqrt(2 * r1 / (r1 + r2))));
      const T1 = 2 * Math.PI * Math.sqrt(r1 ** 3 / sys.gm), T2 = 2 * Math.PI * Math.sqrt(r2 ** 3 / sys.gm);
      const syn = 1 / Math.abs(1 / T1 - 1 / T2);
      lines.push(`Minimum-energy transfer around ${sys.label}: ${fmtH(t / 3600)}`);
      lines.push(`Δv ≈ ${(dv1 / 1000).toFixed(2)} + ${(dv2 / 1000).toFixed(2)} = ${((dv1 + dv2) / 1000).toFixed(2)} km/s (orbit to orbit, ignoring escaping each body's gravity)`);
      lines.push(`Launch windows repeat every ${fmtH(syn / 3600)} (synodic period)`);
      void v1; void v2;
      return { hours: t / 3600, lines };
    }
    if (mode === 'brachistochrone' || mode === 'relativistic') {
      const d = n('distance') * (DIST_UNITS[q.unit] || 1e3);
      const a = n('g') * G0;
      if (!(d > 0 && a > 0)) throw new Error('Enter a distance and an acceleration');
      const vmax = n('max_speed_c') > 0 ? n('max_speed_c') * C : Infinity;
      if (mode === 'brachistochrone') {
        // accelerate to midpoint (or cruise cap), coast, flip and decelerate
        let tAcc = Math.sqrt(d / a), coast = 0, peak = a * tAcc;
        if (peak > vmax) { tAcc = vmax / a; peak = vmax; coast = (d - a * tAcc * tAcc) / vmax; }
        const t = 2 * tAcc + coast;
        lines.push(`Burn at ${n('g')} g, flip at ${coast ? 'cruise' : 'midpoint'}: ${fmtH(t / 3600)}`);
        lines.push(`Peak speed ${(peak / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 })} km/s (${(peak / C * 100).toFixed(2)}% of light)`);
        if (coast) lines.push(`Includes ${fmtH(coast / 3600)} coasting`);
        if (peak / C > 0.1) lines.push('Above ~10% of light speed — consider the relativistic mode.');
        return { hours: t / 3600, lines };
      }
      // relativistic: constant proper acceleration, flip at midpoint (optional cruise cap as max rapidity)
      const half = d / 2;
      let tauHalf = (C / a) * Math.acosh(1 + a * half / (C * C));
      let tHalf = (C / a) * Math.sinh(a * tauHalf / C);
      let coastT = 0, coastTau = 0;
      if (vmax < C) {
        const phiMax = Math.atanh(vmax / C);
        if (a * tauHalf / C > phiMax) {
          tauHalf = phiMax * C / a;
          const dAcc = (C * C / a) * (Math.cosh(phiMax) - 1);
          tHalf = (C / a) * Math.sinh(phiMax);
          coastT = (d - 2 * dAcc) / vmax;
          coastTau = coastT / Math.cosh(phiMax);
        }
      }
      const world = 2 * tHalf + coastT, ship = 2 * tauHalf + coastTau;
      const peakBeta = Math.tanh(a * tauHalf / C);
      lines.push(`Ship (crew) time: ${fmtH(ship / 3600)}`);
      lines.push(`Outside-world time: ${fmtH(world / 3600)}`);
      lines.push(`Peak speed ${(peakBeta * 100).toFixed(3)}% of light`);
      return { hours: ship / 3600, worldHours: world / 3600, lines };
    }
    if (mode === 'ftl') {
      if (q.ftl_kind === 'fixed') {
        const h = n('fixed_hours');
        if (!(h > 0)) throw new Error('Enter the jump duration');
        lines.push(`Fixed-duration jump: ${fmtH(h)}`);
        return { hours: h, lines };
      }
      const dist = n('distance'), rate = n('rate');
      if (!(dist > 0 && rate > 0)) throw new Error('Enter a distance and an FTL speed');
      const days = dist / rate;
      lines.push(`${dist} LY at ${rate} LY/day: ${fmtH(days * 24)}`);
      return { hours: days * 24, lines };
    }
    if (mode === 'hyperspace') {
      // the trip's time for a Class 1 drive on a main hyperlane, times the drive's class and the route's multiplier
      const base = n('base_hours'), cls = n('hyperdrive_class'), route = n('route') || 1;
      if (!(base > 0 && cls > 0)) throw new Error('Enter the trip time and a hyperdrive class');
      const h = base * cls * route;
      lines.push(`${fmtH(base)} at Class 1 × Class ${cls} drive${route !== 1 ? ` × route ×${route}` : ''} = ${fmtH(h)} in hyperspace`);
      if (cls >= 10) lines.push('A backup drive: fine for limping to the nearest port, slow for anything farther.');
      return { hours: h, lines };
    }
    throw new Error('Unknown travel mode');
  }
  function fmtDuration(h) {
    if (!isFinite(h)) return '∞';
    if (h < 1) return `${Math.round(h * 60)} min`;
    if (h < 48) return `${h.toFixed(1)} h`;
    const d = h / 24;
    if (d < 365 * 2) return `${d.toFixed(1)} days`;
    return `${(d / 365.25).toFixed(2)} years (${Math.round(d).toLocaleString()} days)`;
  }
  /** hours -> number of slots (shifts or hours), using the calendar's day length (default 24 h) */
  function hoursToShifts(cal, h) {
    return Math.max(0, Math.round(h / slotHours(cal)));
  }

  // ---------------------------------------------------------------- presets
  // Astronomical seasons: the usual equinox and solstice dates (usno). Month indexes are 0-based. Sunrise and sunset
  // are local solar time (no daylight saving) on those dates at about 45° latitude, the middle of the preset's regions
  // (sunrise).
  const GREGORIAN_SEASONS = {
    north: [
      { name: 'Spring', type: 'spring', month: 2, day: 20, sunrise: '06:00', sunset: '18:10' }, { name: 'Summer', type: 'summer', month: 5, day: 21, sunrise: '04:25', sunset: '19:35' },
      { name: 'Autumn', type: 'autumn', month: 8, day: 22, sunrise: '05:50', sunset: '18:00' }, { name: 'Winter', type: 'winter', month: 11, day: 21, sunrise: '07:40', sunset: '16:20' }],
    south: [
      { name: 'Autumn', type: 'autumn', month: 2, day: 20, sunrise: '06:00', sunset: '18:10' }, { name: 'Winter', type: 'winter', month: 5, day: 21, sunrise: '07:40', sunset: '16:20' },
      { name: 'Spring', type: 'spring', month: 8, day: 22, sunrise: '05:50', sunset: '18:00' }, { name: 'Summer', type: 'summer', month: 11, day: 21, sunrise: '04:25', sunset: '19:35' }],
  };
  /** Preset regions from [name, Köppen code, terrain visibility modifier] rows; the first is where the party starts. */
  const koppenRegions = (hemisphere, rows) => rows.map(([name, code, terrain = 0], i) => ({
    name, ...(i ? {} : { current: true }),
    settings: { climate: `koppen:${code}`, hemisphere, lighting: 'natural', terrain_mod: terrain },
  }));
  /** Regions placed around the Red Moon: each named one's bearing from it (redMoonBearing), or 'full' under it. */
  const redMoonPlaces = (regions, places) => regions.map(r => (r.name in places
    ? { ...r, settings: { ...r.settings, ...(places[r.name] === 'full' ? { moon_shift: 'full' } : { moon_bearing: places[r.name] }) } } : r));
  // Real-world regions for the Gregorian presets, each listed under the hemisphere it lies in. Regions that
  // straddle the equator (the Amazon and Congo basins, the East African highlands) sit with the south, where most of them lie.
  const EARTH_REGIONS = {
    north: [
      ['Central Europe (Germany, the Low Countries)', 'Cfb'], ['British Isles & northern France', 'Cfb'],
      ['Mediterranean Europe (Spain, Italy, Greece)', 'Csa'], ['Eastern Europe (Poland, Ukraine, western Russia)', 'Dfb'],
      ['Southern Scandinavia (Oslo, Stockholm)', 'Dfb'], ['Northern Scandinavia & the Siberian taiga', 'Dfc'],
      ['Eastern Siberia (Yakutsk)', 'Dfd'], ['Arctic tundra (Svalbard, northern Canada, Alaska North Slope)', 'ET', 1],
      ['Eastern US: Northeast & Midwest (Boston, Chicago)', 'Dfa'], ['Eastern US: Mid-Atlantic & Southeast (Washington, Atlanta)', 'Cfa'],
      ['Southern Florida', 'Am'], ['Great Plains & Rocky Mountain foothills (Denver)', 'BSk'],
      ['US Southwest deserts (Phoenix, Mojave)', 'BWh', 1], ['US West Coast (coastal California, Pacific Northwest)', 'Csb'],
      ['Southern Canada (Toronto, Montreal, the Prairies)', 'Dfb'], ['Canadian boreal forest & interior Alaska', 'Dfc'],
      ['Mexican highlands (Mexico City)', 'Cwb'], ['Caribbean & Central America', 'Aw'],
      ['Sahara', 'BWh', 1], ['Sahel (Mali, Niger, Chad)', 'BSh'], ['West Africa (Lagos, Accra)', 'Aw'],
      ['Ethiopian Highlands', 'Cwb'], ['Arabian Peninsula', 'BWh', 1], ['Iranian plateau & Anatolian interior', 'BSk'],
      ['Central Asian steppe (Kazakhstan)', 'BSk'], ['Northern India (Delhi, the Ganges plain)', 'Cwa'],
      ['Southern India', 'Aw'], ['Tibetan Plateau', 'Dwc'], ['Mongolia', 'Dwc'],
      ['Northern China & Korea (Beijing, Seoul)', 'Dwa'], ['Eastern China (Shanghai, the Yangtze valley)', 'Cfa'],
      ['Southern China (Guangzhou, Hong Kong)', 'Cwa'], ['Japan (Honshu, Kyushu)', 'Cfa'],
      ['Mainland Southeast Asia (Thailand, Vietnam, Myanmar)', 'Aw'], ['Malay Peninsula & Singapore', 'Af', -2]],
    south: [
      ['Southeast Australia (Melbourne, Tasmania)', 'Cfb'], ['Eastern Australia (Sydney, Brisbane)', 'Cfa'],
      ['Southwest Australia (Perth)', 'Csa'], ['Northern Australia (Darwin, the Top End)', 'Aw'],
      ['Australian Outback', 'BWh', 1], ['New Zealand', 'Cfb'], ['Java & Bali', 'Am'], ['New Guinea', 'Af', -2],
      ['Amazon Basin', 'Af', -2], ['Brazilian Cerrado & Rio de Janeiro', 'Aw'],
      ['Southern Brazil, Uruguay & the Pampas (Buenos Aires)', 'Cfa'], ['Andean Altiplano (La Paz, Lake Titicaca)', 'Cwc'],
      ['Central Chile (Santiago)', 'Csb'], ['Patagonia', 'BWk'], ['Tierra del Fuego', 'Cfc'],
      ['Congo Basin', 'Af', -2], ['East African Highlands (Nairobi, Lake Victoria)', 'Cwb'],
      ['Southern African savanna (Zambia, Zimbabwe, Mozambique)', 'Aw'], ['Highveld (Johannesburg)', 'Cwb'],
      ['Kalahari', 'BSh', 1], ['Western Cape (Cape Town)', 'Csb'], ['Antarctica', 'EF', 1]],
  };
  function gregorianPreset(hemisphere) {
    const north = hemisphere === 'north';
    return {
      label: `Gregorian (real-world, ${north ? 'Northern' : 'Southern'} Hemisphere)`,
      calendar: {
        name: 'Gregorian', epochYear: 1, yearSuffix: '', weekdayOffset: 1, lighting: 'natural', hemisphere,
        weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        months: [
          { name: 'January', days: 31 }, { name: 'February', days: 28, leapDays: 1 }, { name: 'March', days: 31 },
          { name: 'April', days: 30 }, { name: 'May', days: 31 }, { name: 'June', days: 30 },
          { name: 'July', days: 31 }, { name: 'August', days: 31 }, { name: 'September', days: 30 },
          { name: 'October', days: 31 }, { name: 'November', days: 30 }, { name: 'December', days: 31 }],
        leap: { every: 4, skip: 100, unskip: 400 },
        // no year 0: the year before 1 is 1 BCE
        eras: [{ name: 'Common Era', abbr: '', start: 1 }, { name: 'Before the Common Era', abbr: 'BCE', start: 1, before: true }],
        seasons: GREGORIAN_SEASONS[hemisphere],
        // mean synodic month, and reference = a known new moon (6 Jan 2000, 18:14 UTC) as an absolute day (phases)
        moons: [{ name: 'Moon', cycle: 29.530588, ref: 730124.76, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 2026, month: 9, day: 16 },
      regions: koppenRegions(hemisphere, EARTH_REGIONS[hemisphere]),
      holidays: [
        { name: "New Year's Day", color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 1 } },
        { name: 'Thanksgiving (US)', color: '#c0632b', rule: { type: 'nth_weekday', month: 10, weekday: 4, n: 4, span: 1 } },
        { name: 'Christmas Eve & Day', color: '#2e8b57', rule: { type: 'fixed', month: 11, day: 24, span: 2 } },
      ],
      settings: { genre: 'modern', time_unit: 'day', units: north ? 'imperial' : 'metric' },
    };
  }

  // Glorantha: the eight weeks of each season, the seasons in calendar order, and the cults' holy days.
  const GLORANTHA_WEEKS = ['Disorder', 'Harmony', 'Death', 'Fertility', 'Stasis', 'Movement', 'Illusion', 'Truth'];
  const GLORANTHA_SEASONS = ['Sea', 'Fire', 'Earth', 'Dark', 'Storm'];
  const GLORANTHA_DAYS = ['Freezeday', 'Waterday', 'Clayday', 'Windsday', 'Fireday', 'Wildday', 'Godsday'];
  /** One holy day of a god: a weekday of a named week in one season, or that god's high holy day. */
  function gloranthaDay(god, color, season, week, weekday, high = false) {
    const day = GLORANTHA_WEEKS.indexOf(week) * GLORANTHA_DAYS.length + GLORANTHA_DAYS.indexOf(weekday) + 1;
    return { name: `${god} ${high ? 'High Holy Day' : 'holy day'}`, color, rule: { type: 'fixed', month: GLORANTHA_SEASONS.indexOf(season), day, span: 1 },
      description: `${weekday} of ${week} Week, ${season} Season${high ? ': the high holy day' : ''}.` };
  }
  /** A god's holy day in every season (weekday may differ by season), the one in the high holy season named as such. */
  function gloranthaHolyDays(god, color, weekday, week, highSeason) {
    return GLORANTHA_SEASONS.map(s => gloranthaDay(god, color, s, week, typeof weekday === 'string' ? weekday : weekday[s], s === highSeason));
  }

  /** The presets as [key, label] rows for a drop-down: alphabetical by label, with Custom last. */
  // ---------------------------------------------------------------- a random calendar
  const NAME_STARTS = ['Al', 'Bel', 'Cor', 'Dur', 'El', 'Fen', 'Gal', 'Har', 'Il', 'Jor', 'Kel', 'Lun', 'Mar', 'Nor', 'Or', 'Pel', 'Quel', 'Ras', 'Sol', 'Tor', 'Ul', 'Var', 'Wen', 'Yl', 'Zan'];
  const NAME_MIDS = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'en', 'ar', 'il', 'or', ''];
  const NAME_ENDS = ['dor', 'mir', 'neth', 'ras', 'tide', 'vane', 'wyn', 'this', 'mont', 'gard', 'len', 'rien', 'os', 'ath', 'ember'];
  /**
   * A made-up calendar in the shape of a preset ({ label, calendar, start, regions, holidays, settings }): eight to
   * fourteen months of about the same length, a week of five to ten days, four seasons with sunrise and sunset, one to
   * three moons and sometimes a leap day. The same seed always gives the same calendar. The names are built from the
   * syllables above, which are the app's own.
   */
  function randomCalendar(seed) {
    const r = rngFor(`random-calendar|${seed}`), int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)), pick = a => a[Math.floor(r() * a.length)];
    const used = new Set();
    const name = end => {
      for (let i = 0; i < 50; i++) {
        const n = pick(NAME_STARTS) + pick(NAME_MIDS) + (end ?? pick(NAME_ENDS));
        if (!used.has(n)) { used.add(n); return n; }
      }
      return `Name ${used.size + 1}`;
    };
    const monthCount = int(8, 14), base = int(24, 36), even = r() < 0.5;
    const months = Array.from({ length: monthCount }, () => ({ name: name(), days: even ? base : base + int(-2, 2) }));
    const leap = r() < 0.4 ? { every: int(3, 8), skip: 0, unskip: 0 } : null;
    if (leap) months[int(0, monthCount - 1)].leapDays = 1;
    const weekdays = Array.from({ length: int(5, 10) }, () => name('day'));
    const q = monthCount / 4, at = i => Math.min(monthCount - 1, Math.round(i * q + q / 2));
    const seasons = [['Spring', 'spring', '06:00', '18:00'], ['Summer', 'summer', '04:30', '19:30'], ['Autumn', 'autumn', '06:00', '18:00'], ['Winter', 'winter', '07:30', '16:30']]
      .map(([n, type, sunrise, sunset], i) => ({ name: n, type, month: at(i), day: 1, sunrise, sunset }));
    const moonColors = ['#e8e4d8', '#c8513a', '#7fa8d9', '#9fd0a0', '#d9c26a'];
    const moons = Array.from({ length: int(1, 3) }, (_, i) => ({ name: name(), cycle: int(9, 45), ref: int(0, 40), brightness: i ? 0.5 : 1, color: moonColors[i ? int(1, moonColors.length - 1) : 0] }));
    const year = int(100, 2400);
    const calendar = { name: `${name('')} Reckoning`, epochYear: 1, yearSuffix: (pick(NAME_STARTS)[0] + 'R').toUpperCase(), weekdayOffset: 0, lighting: 'natural',
      weekdays, months, leap, seasons, moons, shiftNames: DEFAULT_SHIFT_NAMES };
    return { label: `Random: ${calendar.name}`, calendar, start: { year, month: 0, day: 1 },
      regions: [{ name: 'Home region', current: true, settings: { climate: 'temperate', hemisphere: 'north', lighting: 'natural', terrain_mod: 0 } }],
      holidays: [{ name: `${months[0].name} Day`, color: '#b8860b', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'The first day of the year.' }],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'metric' } };
  }

  const presetOptions = () => Object.entries(PRESETS).map(([k, p]) => [k, p.label])
    .sort((a, b) => (a[0] === 'custom') - (b[0] === 'custom') || a[1].localeCompare(b[1]));
  const PRESETS = {
    gregorian: gregorianPreset('north'),
    gregorian_south: gregorianPreset('south'),

    imperial: {
      label: 'Imperial Calendar (Warhammer Fantasy)',
      calendar: {
        name: 'Imperial Calendar', epochYear: 0, yearSuffix: 'IC', weekdayOffset: 0, lighting: 'natural',
        weekdays: ['Wellentag', 'Aubentag', 'Marktag', 'Backertag', 'Bezahltag', 'Konistag', 'Angestag', 'Festag'],
        months: [
          { name: 'Hexenstag', days: 1, intercalary: true },
          { name: 'Nachexen', days: 32 }, { name: 'Jahrdrung', days: 33 },
          { name: 'Mitterfruhl', days: 1, intercalary: true },
          { name: 'Pflugzeit', days: 33 }, { name: 'Sigmarzeit', days: 33 }, { name: 'Sommerzeit', days: 33 },
          { name: 'Sonnstill', days: 1, intercalary: true },
          { name: 'Vorgeheim', days: 33 },
          { name: 'Geheimnistag', days: 1, intercalary: true },
          { name: 'Nachgeheim', days: 32 }, { name: 'Erntezeit', days: 33 },
          { name: 'Mittherbst', days: 1, intercalary: true },
          { name: 'Brauzeit', days: 33 }, { name: 'Kaldezeit', days: 33 }, { name: 'Ulriczeit', days: 33 },
          { name: 'Mondstille', days: 1, intercalary: true },
          { name: 'Vorhexen', days: 33 }],
        leap: null,
        hemisphere: 'north',
        // first days of the seasons per the Imperial Calendar: Nachexen 17, Sigmarzeit 18, Nachgeheim 17, Kaldezeit 18
        seasons: [
          { name: 'Spring', type: 'spring', month: 1, day: 17 }, { name: 'Summer', type: 'summer', month: 5, day: 18 },
          { name: 'Autumn', type: 'autumn', month: 10, day: 17 }, { name: 'Winter', type: 'winter', month: 14, day: 18 }],
        moons: [
          { name: 'Mannslieb', cycle: 25, ref: 0, brightness: 1, color: '#e8e4d8' },
          { name: 'Morrslieb', cycle: 31, ref: 7, brightness: 0.5, color: '#9fd27a', erratic: true }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 2522, month: 4, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate (beck) of its real-world
      // analogue, a judgement call: the Empire is Germany shading into
      // Poland and Romania eastward, Bretonnia France, Estalia Spain, Tilea Italy, Kislev Russia and Ukraine.
      // Regions marked * are judgement calls where the analogue isn't settled or the region spans a climate border.
      regions: koppenRegions('north', [
        ['Reikland', 'Cfb'], ['Middenland', 'Cfb'], ['Drakwald Forest', 'Cfb', -1], ['Nordland', 'Cfb'],
        ['Wasteland & Marienburg', 'Cfb'], ['Wissenland', 'Cfb'],
        ['Hochland', 'Dfb'], // *
        ['Talabecland', 'Dfb'], // *
        ['Great Forest', 'Dfb', -1], // *
        ['Middle Mountains', 'Dfc'], // * uplands colder than the lowlands around them
        ['Ostland', 'Dfb'],
        ['Averland', 'Dfb'], // * Bavaria and Austria sit on the Cfb/Dfb line
        ['Stirland', 'Dfb'], ['The Moot', 'Dfb'], ['Sylvania', 'Dfb'], ['Ostermark', 'Dfb'],
        ['Kislev', 'Dfb'], ['Troll Country', 'Dfc'], ['Northern Wastes', 'ET', 1],
        ["Bretonnia: Couronne & the north (L'Anguille, Lyonesse, Artois)", 'Cfb'],
        ['Bretonnia: Bordeleaux & Aquitaine', 'Cfb'],
        ['Bretonnia: Brionne, Quenelles & Carcassonne', 'Csa'], // * Provence and Languedoc
        ['Grey Mountains', 'Dfc'], // * the Alps below the snowline
        ['Black Mountains', 'Dfc'], // *
        ["World's Edge Mountains (high passes)", 'ET'], // *
        ['Estalia', 'Csa'], ['Tilea', 'Csa'],
        ['Border Princes', 'Cfa'], // * the Balkans
        ['Badlands', 'BSk'], // *
      ]),
      // the Important Dates list on the Imperial Calendar sheet; month indexes count the intercalary days
      holidays: [
        { name: 'Hexenstag (Witching Day)', color: '#7b4fa0', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'Morr. Start of the New Year.' },
        { name: 'Year Blessing', color: '#4a90d9', rule: { type: 'fixed', month: 1, day: 1, span: 1 }, description: 'Verena.' },
        { name: 'Mitterfruhl (Spring Equinox)', color: '#2e8b57', rule: { type: 'fixed', month: 3, day: 1, span: 1 }, description: 'Manaan, Taal, Ulric.' },
        { name: 'First Quaff', color: '#8b5a2b', rule: { type: 'fixed', month: 4, day: 33, span: 1 }, description: 'Dwarf Gods.' },
        { name: 'Sigmarsfest', color: '#b8860b', rule: { type: 'fixed', month: 5, day: 18, span: 1 }, description: 'Sigmar.' },
        { name: 'Sonnstill (Summer Solstice)', color: '#2e8b57', rule: { type: 'fixed', month: 7, day: 1, span: 1 }, description: 'Taal, Rhya, Elf Gods.' },
        { name: 'Saga', color: '#8b5a2b', rule: { type: 'fixed', month: 8, day: 33, span: 1 }, description: 'Dwarf Gods.' },
        { name: 'Geheimnisnacht (Mystery Night)', color: '#7b4fa0', rule: { type: 'fixed', month: 8, day: 33, span: 1 }, description: 'The night before Geheimnistag.' },
        { name: 'Geheimnistag (Day of Mystery)', color: '#7b4fa0', rule: { type: 'fixed', month: 9, day: 1, span: 1 }, description: 'Morr.' },
        { name: 'Pie Week', color: '#c0632b', rule: { type: 'fixed', month: 11, day: 1, span: 8 }, description: 'Halfling Gods.' },
        { name: 'Mittherbst (Autumn Equinox)', color: '#2e8b57', rule: { type: 'fixed', month: 12, day: 1, span: 1 }, description: 'Rhya, Taal, Ulric.' },
        { name: 'Second Breech', color: '#8b5a2b', rule: { type: 'fixed', month: 13, day: 33, span: 1 }, description: 'Dwarf Gods.' },
        { name: 'Mondstille (Winter Solstice)', color: '#2e8b57', rule: { type: 'fixed', month: 16, day: 1, span: 1 }, description: 'Ulric, Taal, Rhya.' },
        { name: 'Keg End', color: '#8b5a2b', rule: { type: 'fixed', month: 17, day: 33, span: 1 }, description: 'Dwarf Gods.' },
        { name: 'Hexensnacht (Witching Night)', color: '#7b4fa0', rule: { type: 'fixed', month: 17, day: 33, span: 1 }, description: 'The night before Hexenstag; both moons are said to be full.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'metric' },
    },

    middleearth: {
      label: 'Middle-earth (Shire Reckoning, Third Age)',
      calendar: {
        // Shire Reckoning (LotR Appendix D). S.R. year + 1600 = Third Age year (1418 S.R. = T.A. 3018).
        // 2 Yule is always Sterday: Mid-year's Day and Overlithe sit outside the week, so every date keeps its weekday.
        name: 'Shire Reckoning', epochYear: 1, yearSuffix: 'S.R.', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Sterday', 'Sunday', 'Monday', 'Trewsday', 'Hevensday', 'Mersday', 'Highday'],
        months: [
          { name: '2 Yule', days: 1, intercalary: true, keepWeekday: true },
          { name: 'Afteryule', days: 30 }, { name: 'Solmath', days: 30 }, { name: 'Rethe', days: 30 },
          { name: 'Astron', days: 30 }, { name: 'Thrimidge', days: 30 }, { name: 'Forelithe', days: 30 },
          { name: '1 Lithe', days: 1, intercalary: true, keepWeekday: true },
          { name: "Mid-year's Day", days: 1, intercalary: true },
          { name: 'Overlithe', days: 0, leapDays: 1, intercalary: true },
          { name: '2 Lithe', days: 1, intercalary: true, keepWeekday: true },
          { name: 'Afterlithe', days: 30 }, { name: 'Wedmath', days: 30 }, { name: 'Halimath', days: 30 },
          { name: 'Winterfilth', days: 30 }, { name: 'Blotmath', days: 30 }, { name: 'Foreyule', days: 30 },
          { name: '1 Yule', days: 1, intercalary: true, keepWeekday: true }],
        // Overlithe every fourth year, except the last year of a century
        leap: { every: 4, skip: 100, unskip: 0 },
        // Shire dates run about ten days ahead of ours: Rethe 29 ≈ 20 March, Mid-year's Day ≈ 21 June, Winterfilth 2 ≈ 22 September, 1 Yule ≈ 20 December
        seasons: [
          { name: 'Spring', type: 'spring', month: 3, day: 29 }, { name: 'Summer', type: 'summer', month: 8, day: 1 },
          { name: 'Autumn', type: 'autumn', month: 14, day: 2 }, { name: 'Winter', type: 'winter', month: 17, day: 1 }],
        // a real-world synodic month; the phases are not matched to the dates in the books
        moons: [{ name: 'Moon', cycle: 29.530588, ref: 0, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1418, month: 13, day: 23 }, // Frodo leaves Bag End
      // No open data exists for a fictional world. Climates were first taken from a fan Köppen map of Middle-earth
      // (imaginarymaps, not openly licensed) and fit Tolkien's own latitude anchors (letter294): the Shire at
      // Oxford's latitude (Cfb), Minas Tirith at Florence's. Umbar and Far Harad lie south of that map, so theirs are inferred.
      regions: koppenRegions('north', [
        ['The Shire', 'Cfb', 0], ['Bree-land', 'Cfb', 0], ['Old Forest', 'Cfb', -1], ['Lindon & the Grey Havens', 'Cfb', 0],
        ['Eriador wilds (Lone-lands, Weathertop)', 'Cfb', 0], ['Dunland', 'Cfb', 0],
        ['Rhudaur & the Trollshaws', 'Dfb', 0], ['Rivendell', 'Dfb', -1],
        ['Misty Mountains (high passes)', 'ET', 0], ['Angmar & the Ettenmoors', 'Dfc', 0], ['Forodwaith', 'ET', 1],
        ['Lothlórien', 'Dfb', -1], ['Fangorn Forest', 'Dfb', -1], ['Rohan', 'Dfb', 0], ['Mirkwood', 'Dfb', -2],
        ['Dale & Erebor', 'Dfc', 0], ['Iron Hills', 'Dfc', 0], ['Rhûn', 'BSk', 0],
        ['Anórien', 'Dfa', 0], ['Minas Tirith & Lossarnach', 'Csa', 0], ['Ithilien', 'Csa', -1],
        ['Lebennin & Belfalas (Dol Amroth)', 'Csa', 0], ['South Gondor (Harondor)', 'BSh', 0],
        ['Mordor: Gorgoroth', 'BWk', 0], ['Mordor: Nurn', 'BWk', 0], ['Umbar', 'BWh', 0],
        ['Near Harad', 'BWh', 1], ['Far Harad', 'Aw', 0],
      ]),
      holidays: [
        { name: 'Yule', color: '#2e8b57', rule: { type: 'fixed', month: 17, day: 1, span: 2 }, description: 'The two Yuledays: the old year ends on 1 Yule and the new one begins on 2 Yule.' },
        // Lithe is two entries so 2 Lithe is covered whether or not an Overlithe falls before it
        { name: 'Lithe', color: '#d9a441', rule: { type: 'fixed', month: 7, day: 1, span: 2 }, description: 'Midsummer holiday: 1 Lithe, Mid-year\'s Day, Overlithe in leap years, and 2 Lithe. The Free Fair is held on the White Downs.' },
        { name: 'Lithe', color: '#d9a441', rule: { type: 'fixed', month: 10, day: 1, span: 1 }, description: 'Midsummer holiday: 1 Lithe, Mid-year\'s Day, Overlithe in leap years, and 2 Lithe. The Free Fair is held on the White Downs.' },
        { name: 'Overlithe', color: '#d9a441', rule: { type: 'fixed', month: 9, day: 1, span: 1 }, description: 'The leap day, a special holiday added after Mid-year\'s Day.' },
        { name: 'Birthday of Bilbo and Frodo', color: '#c0632b', rule: { type: 'fixed', month: 13, day: 22, span: 1 } },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'metric' },
    },

    glorantha: {
      label: 'Glorantha (Orlanthi calendar, Solar Time)',
      calendar: {
        // 5 seasons of 8 named weeks, then the 2 weeks of Sacred Time: 294 days, which is exactly 42 weeks,
        // so every season and every year starts on Freezeday. Weekday and week names follow the calendar sheet.
        name: 'Gloranthan', epochYear: 1, yearSuffix: 'ST', dateFormat: '{W}, {w}, {M}, {Y}', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Freezeday', 'Waterday', 'Clayday', 'Windsday', 'Fireday', 'Wildday', 'Godsday'],
        months: [
          ...['Sea', 'Fire', 'Earth', 'Dark', 'Storm'].map(s => ({ name: `${s} Season`, days: 56, weeks: GLORANTHA_WEEKS.map(w => `${w} Week`) })),
          { name: 'Sacred Time', days: 14, weeks: ['First Week', 'Second Week'] }],
        leap: null,
        // the year opens in spring with Sea Season; Storm Season and Sacred Time close it in late winter
        seasons: [
          { name: 'Sea Season', type: 'spring', month: 0, day: 1 }, { name: 'Fire Season', type: 'summer', month: 1, day: 1 },
          { name: 'Earth Season', type: 'autumn', month: 2, day: 1 }, { name: 'Dark Season', type: 'winter', month: 3, day: 1 },
          { name: 'Storm Season', type: 'winter', month: 4, day: 1 }, { name: 'Sacred Time', type: 'winter', month: 5, day: 1 }],
        // the Red Moon turns through its phases once a week, Black on Clayday and Full on Wildday from Dragon Pass,
        // and other lands see other phases (moonPhase)
        moons: [{ name: 'Red Moon', cycle: 7, ref: 0, brightness: 0.5, color: '#c8513a', kind: 'red_moon' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1625, month: 0, day: 1 },
      // No open data exists for a fictional world. Glorantha is flat and its seasons are the same everywhere, so
      // every region sits in the north; it runs cold toward Valind's Glacier and hot toward Pamaltela (gloranthaGeo).
      // Each region takes the Köppen climate of what it reads like, a judgement call: Sartar and Dragon Pass as
      // snowy uplands, Prax and Pent as cold steppe, Peloria warmed by the Glowline, Kralorela as China, Teshnos as India.
      // Each region lies at a bearing from the Red Moon over Glamour (gloranthaGeo), which sets the phase it sees; those the
      // Red Moon thread names fall in its bands (redMoonForum), and Glamour, under it, always sees it Full.
      regions: redMoonPlaces(koppenRegions('north', [
        ['Sartar (Jonstown, Boldhome, the Colymar lands)', 'Dfb'], ['Old Woods & the Stinking Forest', 'Dfb', -1],
        ['Grazelands & Beast Valley', 'BSk'], ['Tarsh & Dragon Pass lowlands', 'Dfb'],
        ['Storm Mountains & Kero Fin', 'ET'], ['Dagori Inkarth & the Shadows Dance', 'Dfc'],
        ['Esrolia (Nochet)', 'Cfa'], ['Heortland', 'Cfb'], ['Caladraland', 'Cfa'],
        ['Prax & the River of Cradles (Pavis)', 'BSk'], ['The Wastelands', 'BWk', 1],
        ['Peloria: the Lunar heartland & Glamour', 'Cfa'], ['Pent', 'BSk'],
        ['Fronela', 'Dfb'], ['Rockwood Mountains', 'Dfc'], ["Valind's Glacier", 'EF', 1],
        ['Ralios', 'Cfb'], ['Seshnela', 'Cfb'], ['Maniria', 'Cfa', -1],
        ['Kralorela', 'Cwa'], ['Teshnos', 'Am'], ['East Isles', 'Af'],
        ['Fonrit', 'Aw'], ['Errinoru Jungle & the Maslo Coast', 'Af', -2], ['Pamaltelan plains (Agimori)', 'BSh'],
      ]), {
        'Sartar (Jonstown, Boldhome, the Colymar lands)': 172, 'Old Woods & the Stinking Forest': 165, 'Grazelands & Beast Valley': 167,
        'Tarsh & Dragon Pass lowlands': 182, 'Storm Mountains & Kero Fin': 160, 'Dagori Inkarth & the Shadows Dance': 140,
        'Esrolia (Nochet)': 193, 'Heortland': 186, 'Caladraland': 176, 'Prax & the River of Cradles (Pavis)': 153, 'The Wastelands': 128,
        'Peloria: the Lunar heartland & Glamour': 'full', 'Pent': 70, 'Fronela': 290, 'Rockwood Mountains': 268, "Valind's Glacier": 0,
        'Ralios': 240, 'Seshnela': 252, 'Maniria': 215, 'Kralorela': 100, 'Teshnos': 117, 'East Isles': 108,
        'Fonrit': 205, 'Errinoru Jungle & the Maslo Coast': 196, 'Pamaltelan plains (Agimori)': 186 }),
      // the cults' holy days (runequestCults): a weekday of a named week in every season, and a high holy day once a year
      holidays: [
        { name: 'Sacred Time', color: '#7b4fa0', rule: { type: 'fixed', month: 5, day: 1, span: 14 }, description: 'The two weeks between the years, when the gods are near and the coming year\'s fortunes are set in the great rites.' },
        ...gloranthaHolyDays('Orlanth', '#4a90d9', 'Windsday', 'Movement', 'Storm'),
        { name: 'Orlanth (Sacred Time)', color: '#4a90d9', rule: { type: 'fixed', month: 5, day: 4, span: 1 }, description: 'The Windsdays of Sacred Time are holy to Orlanth.' },
        { name: 'Orlanth (Sacred Time)', color: '#4a90d9', rule: { type: 'fixed', month: 5, day: 11, span: 1 }, description: 'The Windsdays of Sacred Time are holy to Orlanth.' },
        ...gloranthaHolyDays('Ernalda', '#2e8b57', 'Clayday', 'Fertility', 'Earth'),
        gloranthaDay('Ernalda', '#2e8b57', 'Sea', 'Harmony', 'Waterday'), gloranthaDay('Ernalda', '#2e8b57', 'Dark', 'Illusion', 'Freezeday'),
        ...gloranthaHolyDays('Humakt', '#6b6b6b', { Sea: 'Waterday', Fire: 'Fireday', Earth: 'Clayday', Dark: 'Freezeday', Storm: 'Windsday' }, 'Death', 'Storm'),
        ...gloranthaHolyDays('Storm Bull', '#8b3a3a', { Sea: 'Freezeday', Fire: 'Waterday', Earth: 'Clayday', Dark: 'Windsday', Storm: 'Fireday' }, 'Stasis'),
        gloranthaDay('Storm Bull', '#8b3a3a', 'Storm', 'Stasis', 'Wildday', true),
        ...gloranthaHolyDays('Yelmalio', '#d9a441', 'Fireday', 'Truth', 'Fire'),
        ...gloranthaHolyDays('Eiritha', '#8b5a2b', 'Clayday', 'Fertility', 'Earth'),
        ...gloranthaHolyDays('Chalana Arroy', '#9aa7b4', 'Wildday', 'Fertility'),
        { name: 'Chalana Arroy High Holy Day', color: '#9aa7b4', rule: { type: 'fixed', month: 5, day: 8, span: 7 }, description: 'High holy day: a festival through the second week of Sacred Time.' },
        ...gloranthaHolyDays('Issaries', '#c0632b', 'Wildday', 'Movement'),
        { name: 'Issaries High Holy Day', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 6, span: 1 }, description: 'High holy day: each Wildday of Sacred Time.' },
        { name: 'Issaries High Holy Day', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 13, span: 1 }, description: 'High holy day: each Wildday of Sacred Time.' },
        ...gloranthaHolyDays('Lhankor Mhy', '#4b6b8b', 'Godsday', 'Truth'),
        { name: 'Lhankor Mhy High Holy Day', color: '#4b6b8b', rule: { type: 'fixed', month: 5, day: 7, span: 1 }, description: 'High holy day: each Godsday of Sacred Time.' },
        { name: 'Lhankor Mhy High Holy Day', color: '#4b6b8b', rule: { type: 'fixed', month: 5, day: 14, span: 1 }, description: 'High holy day: each Godsday of Sacred Time.' },
        gloranthaDay('Babeester Gor', '#a0522d', 'Dark', 'Disorder', 'Wildday'), gloranthaDay('Babeester Gor', '#a0522d', 'Earth', 'Death', 'Freezeday', true),
        { ...gloranthaDay('Argan Argar', '#3b3b5c', 'Dark', 'Harmony', 'Waterday', true), rule: { type: 'fixed', month: 3, day: 9, span: 2 }, description: 'High holy days: Waterday and Clayday of Harmony Week in Dark Season.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'metric' },
    },

    harptos: {
      label: 'Forgotten Realms (Calendar of Harptos, Dale Reckoning)',
      calendar: {
        // 12 months of three tendays each, with five festival days between months that sit outside the tendays,
        // and Shieldmeet after Midsummer every fourth year: 365 days, 366 in a Shieldmeet year (harptos).
        // The days of a tenday have no names, so they are counted (the fourth day of the first tenday of Flamerule).
        name: 'Calendar of Harptos', epochYear: 1, yearSuffix: 'DR', dateFormat: '{d} {M}, {Y}', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['First day', 'Second day', 'Third day', 'Fourth day', 'Fifth day', 'Sixth day', 'Seventh day', 'Eighth day', 'Ninth day', 'Tenth day'],
        months: [
          { name: 'Hammer', days: 30 }, { name: 'Midwinter', days: 1, intercalary: true },
          { name: 'Alturiak', days: 30 }, { name: 'Ches', days: 30 }, { name: 'Tarsakh', days: 30 },
          { name: 'Greengrass', days: 1, intercalary: true },
          { name: 'Mirtul', days: 30 }, { name: 'Kythorn', days: 30 }, { name: 'Flamerule', days: 30 },
          { name: 'Midsummer', days: 1, intercalary: true }, { name: 'Shieldmeet', days: 0, leapDays: 1, intercalary: true },
          { name: 'Eleasis', days: 30 }, { name: 'Eleint', days: 30 },
          { name: 'Highharvestide', days: 1, intercalary: true },
          { name: 'Marpenoth', days: 30 }, { name: 'Uktar', days: 30 },
          { name: 'Feast of the Moon', days: 1, intercalary: true },
          { name: 'Nightal', days: 30 }].map(m => m.intercalary ? m : { ...m, weeks: ['First Tenday', 'Second Tenday', 'Third Tenday'] }),
        leap: { every: 4, skip: 0, unskip: 0 },
        // the equinoxes and solstices: Ches 19, Kythorn 20, Eleint 21 and Nightal 20
        seasons: [
          { name: 'Spring', type: 'spring', month: 3, day: 19 }, { name: 'Summer', type: 'summer', month: 7, day: 20 },
          { name: 'Autumn', type: 'autumn', month: 12, day: 21 }, { name: 'Winter', type: 'winter', month: 17, day: 20 }],
        // Selûne is full every 30 days 10½ hours, 48 times in four years, and was full at midnight on Hammer 1, 1372 DR
        // (selune): ref is that day (absolute day 500757) less half a cycle
        moons: [{ name: 'Selûne', cycle: 30.4375, ref: 500741.78125, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1492, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: the Sword Coast as Atlantic Europe, Amn and Tethyr as Spain, Calimshan as North Africa,
      // the North and the Dalelands as Scandinavia and Poland, Thay and Mulhorand as Anatolia and Egypt.
      regions: koppenRegions('north', [
        ['Waterdeep', 'Cfb'], ['Neverwinter & the Sword Coast North', 'Cfb'], ['Neverwinter Wood', 'Cfb', -1],
        ["Baldur's Gate & the Western Heartlands", 'Cfa'], ['The High Forest', 'Cfb', -1], ['Silver Marches (Silverymoon)', 'Dfb'],
        ['Icewind Dale', 'ET', 1], ['Spine of the World', 'ET'], ['The Moonshae Isles', 'Cfb'],
        ['Cormyr (Suzail)', 'Cfb'], ['The Dalelands', 'Dfb'], ['Moonsea (Phlan, Zhentil Keep)', 'Dfb'], ['Sembia', 'Cfa'],
        ['Anauroch', 'BWk', 1], ['Damara & Vaasa', 'Dfc'], ['Rashemen', 'Dfb'], ['Impiltur', 'Dfb'],
        ['Aglarond', 'Cfa'], ['Thay', 'BSk'], ['Mulhorand', 'BWh', 1],
        ['Amn (Athkatla)', 'Csa'], ['Tethyr', 'Csa'], ['Calimshan', 'BSh'], ['Lake of Steam', 'Cfa'],
        ['The Shaar', 'BSh'], ['Halruaa', 'Cfa'], ['Luiren', 'Am'], ['Chult', 'Af', -2],
      ]),
      // the festival days between the months, and Shieldmeet (harptos)
      holidays: [
        { name: 'Midwinter', color: '#4a90d9', rule: { type: 'fixed', month: 1, day: 1, span: 1 }, description: 'Deadwinter Day: the festival between Hammer and Alturiak.' },
        { name: 'Greengrass', color: '#2e8b57', rule: { type: 'fixed', month: 5, day: 1, span: 1 }, description: 'The spring festival between Tarsakh and Mirtul.' },
        { name: 'Midsummer', color: '#d9a441', rule: { type: 'fixed', month: 9, day: 1, span: 1 }, description: 'The summer festival between Flamerule and Eleasis.' },
        { name: 'Shieldmeet', color: '#b8860b', rule: { type: 'fixed', month: 10, day: 1, span: 1 }, description: 'The day after Midsummer, once every four years: a day of open council and the renewing of pacts.' },
        { name: 'Highharvestide', color: '#c0632b', rule: { type: 'fixed', month: 13, day: 1, span: 1 }, description: 'The harvest festival between Eleint and Marpenoth.' },
        { name: 'Feast of the Moon', color: '#7b4fa0', rule: { type: 'fixed', month: 16, day: 1, span: 1 }, description: 'The festival between Uktar and Nightal, when the dead are remembered.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'imperial' },
    },

    eberron: {
      label: 'Eberron (Galifar Calendar, Year of the Kingdom)',
      calendar: {
        // 12 months of four weeks: 336 days, exactly 48 weeks, so every month starts on Sul (galifar). No leap years.
        name: 'Galifar Calendar', epochYear: 1, yearSuffix: 'YK', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Sul', 'Mol', 'Zol', 'Wir', 'Zor', 'Far', 'Sar'],
        months: ['Zarantyr', 'Olarune', 'Therendor', 'Eyre', 'Dravago', 'Nymm', 'Lharvion', 'Barrakas', 'Rhaan', 'Sypheros', 'Aryth', 'Vult']
          .map(name => ({ name, days: 28 })),
        leap: null,
        // Zarantyr is mid-winter and Vult early winter, so each season opens on the first of its first month
        seasons: [
          { name: 'Spring', type: 'spring', month: 2, day: 1 }, { name: 'Summer', type: 'summer', month: 5, day: 1 },
          { name: 'Autumn', type: 'autumn', month: 8, day: 1 }, { name: 'Winter', type: 'winter', month: 11, day: 1 }],
        // the twelve moons, each named for the month it is closest in; the setting gives no cycles, so they are
        // the app's own: Zarantyr, the nearest, every 28 days, and each farther moon a week slower
        moons: [
          ['Zarantyr', '#f2f2f2'], ['Olarune', '#f0a95c'], ['Therendor', '#c9c9c9'], ['Eyre', '#d9d9d9'], ['Dravago', '#c8a2c8'], ['Nymm', '#f5d76e'],
          ['Lharvion', '#f4f1e0'], ['Barrakas', '#bfc7d1'], ['Rhaan', '#a9c4e8'], ['Sypheros', '#7a7a7a'], ['Aryth', '#e0857a'], ['Vult', '#a8a8a8'],
        ].map(([name, color], i) => ({ name, cycle: 28 + 7 * i, ref: 0, brightness: i ? 0.5 : 1, color })),
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 998, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: the Five Nations as temperate Europe with Karrnath colder, Q'barra and Xen'drik as jungle,
      // Talenta as steppe, the Demon Wastes as cold desert. The Mournland's weather is magical; it is given Cyre's old climate.
      regions: koppenRegions('north', [
        ['Breland (Sharn, Wroat)', 'Cfb'], ['Aundair (Fairhaven)', 'Cfb'], ['Thrane (Flamekeep)', 'Cfb'], ['Karrnath (Korth)', 'Dfb'],
        ['The Mournland', 'Cfb', 1], ['Zilargo', 'Cfa'], ['Darguun', 'Cfa'], ['Droaam', 'Csb'], ['The Shadow Marches', 'Cfa', -1],
        ['The Eldeen Reaches', 'Cfb', -1], ['The Talenta Plains', 'BSk'], ['Valenar', 'BSh'], ['The Mror Holds', 'Dfc'],
        ['Lhazaar Principalities', 'Cfb'], ["Q'barra", 'Af', -2], ['The Demon Wastes', 'BWk', 1], ['The Frostfell', 'EF', 1],
        ["Xen'drik", 'Af', -2], ['Aerenal', 'Am', -1], ['Sarlona (Riedra)', 'Dwa'], ['Argonnessen', 'Aw'],
      ]),
      // the Sovereign Host's and the Silver Flame's high holy days, and the Five Nations' secular days (galifarHolidays)
      holidays: [
        { name: 'Crystalfall', color: '#9aa7b4', rule: { type: 'fixed', month: 1, day: 9, span: 1 }, description: 'Sharn remembers the ice that brought down the Glass Tower.' },
        { name: 'Bright Souls\' Day', color: '#d9a441', rule: { type: 'fixed', month: 1, day: 18, span: 1 }, description: 'Silver Flame: honours the faithful who gave their lives.' },
        { name: 'The Day of Mourning', color: '#6b6b6b', rule: { type: 'fixed', month: 1, day: 20, span: 1 }, description: 'The day Cyre became the Mournland, in 994 YK.' },
        { name: 'Sun\'s Blessing', color: '#d9a441', rule: { type: 'fixed', month: 2, day: 15, span: 1 }, description: 'Sovereign Host: Dol Arrah. A day of peace.' },
        { name: 'Aureon\'s Crown', color: '#4b6b8b', rule: { type: 'fixed', month: 4, day: 26, span: 1 }, description: 'Sovereign Host: Aureon. Lectures and graduations.' },
        { name: 'Brightblade', color: '#8b3a3a', rule: { type: 'fixed', month: 5, day: 12, span: 1 }, description: 'Sovereign Host: Dol Dorn. Contests of arms.' },
        { name: 'First Dawn', color: '#d9a441', rule: { type: 'fixed', month: 5, day: 21, span: 1 }, description: 'Silver Flame (Thrane): the founding of the theocracy.' },
        { name: 'Silvertide', color: '#d9a441', rule: { type: 'fixed', month: 6, day: 14, span: 1 }, description: 'Silver Flame: its holiest day, the binding of the Lords of Dust.' },
        { name: 'The Hunt', color: '#2e8b57', rule: { type: 'fixed', month: 7, day: 4, span: 1 }, description: 'Sovereign Host: Balinor.' },
        { name: 'Boldrei\'s Feast', color: '#c0632b', rule: { type: 'fixed', month: 8, day: 9, span: 1 }, description: 'Sovereign Host: Boldrei. A feast of community.' },
        { name: 'The Ascension', color: '#d9a441', rule: { type: 'fixed', month: 9, day: 1, span: 1 }, description: 'Silver Flame: Tira Miron\'s sacrifice.' },
        { name: 'Wildnight', color: '#7b4fa0', rule: { type: 'fixed', month: 9, day: 18, span: 2 }, description: 'The Fury\'s nights, when tempers run hot.' },
        { name: 'Thronehold', color: '#4a90d9', rule: { type: 'fixed', month: 10, day: 11, span: 1 }, description: 'The Treaty of Thronehold that ended the Last War, 996 YK.' },
        { name: 'Long Shadows', color: '#3b3b5c', rule: { type: 'fixed', month: 11, day: 26, span: 3 }, description: 'The Shadow\'s nights at the year\'s end.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'imperial' },
    },

    exandria: {
      label: 'Exandria (Critical Role, Post-Divergence)',
      calendar: {
        // 11 months of 27 to 32 days, 328 days with no leap years, and a seven-day week (exandria).
        name: 'Exandrian calendar', epochYear: 0, yearSuffix: 'P.D.', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Miresen', 'Grissen', 'Whelsen', 'Conthsen', 'Folsen', 'Yulisen', "Da'leysen"],
        months: [
          { name: 'Horisal', days: 29 }, { name: 'Misuthar', days: 30 }, { name: 'Dualahei', days: 30 }, { name: 'Thunsheer', days: 31 },
          { name: 'Unndilar', days: 28 }, { name: 'Brussendar', days: 31 }, { name: 'Sydenstar', days: 32 }, { name: 'Fessuran', days: 29 },
          { name: "Quen'pillar", days: 27 }, { name: 'Cuersaar', days: 29 }, { name: 'Duscar', days: 32 }],
        leap: null,
        // the Northern Hemisphere's seasons: Dualahei 13, Unndilar 26, Fessuran 3 and Duscar 2
        seasons: [
          { name: 'Spring', type: 'spring', month: 2, day: 13 }, { name: 'Summer', type: 'summer', month: 4, day: 26 },
          { name: 'Autumn', type: 'autumn', month: 7, day: 3 }, { name: 'Winter', type: 'winter', month: 10, day: 2 }],
        // Catha waxes and wanes over 30 to 40 days (catha); Ruidus shows full whenever it is up, flares at random and
        // circles in about six months (ruidus). The exact cycles are the app's choice.
        moons: [
          { name: 'Catha', cycle: 33, ref: 0, brightness: 1, color: '#e8e4d8' },
          { name: 'Ruidus', cycle: 164, ref: 0, brightness: 0.3, color: '#a33a2a', erratic: true }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 835, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: Tal'Dorei and the Dwendalian Empire as temperate Europe, the Menagerie Coast as the
      // Mediterranean, Eiselcross as the polar north, Marquet as North Africa and Arabia.
      regions: koppenRegions('north', [
        ['Emon & the Kingsbrook', 'Cfb'], ['Westruun & the Dividing Plains', 'Dfa'], ['Whitestone', 'Dfb'], ['Stilben', 'Cfa'],
        ['Kymal', 'BSk'], ['The Cliffkeep Mountains', 'Dfc'], ['The Alabaster Sierras', 'ET'], ['Rifenmist Peninsula', 'Cfb'],
        ['Ashkeeper Peaks', 'BSk'], ['The Verdant Expanse', 'Cfa', -2], ['Rexxentrum', 'Dfb'], ['Zadash & the Marrow Valley', 'Cfb'],
        ['Trostenwald', 'Cfb'], ['The Greying Wildlands', 'Dfc'], ['Nicodranas & the Menagerie Coast', 'Csa'], ['Port Damali', 'Csa'],
        ['Xhorhas (Rosohna)', 'Dfb'], ['The Barbed Fields', 'BSk'], ['Eiselcross', 'ET', 1], ['Issylra (Vasselheim)', 'Dfb'],
        ['Marquet (Ank\'Harel)', 'BWh', 1], ['The Hellcatch Valley', 'BWh', 1], ['The Lucidian Coast', 'Af', -2],
      ]),
      // the holy days of the Prime Deities and the common holidays (exandria)
      holidays: [
        { name: 'New Dawn', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'Avandra, the Changebringer. The first day of the new year.' },
        { name: 'Hillsgold', color: '#b8860b', rule: { type: 'fixed', month: 0, day: 27, span: 1 } },
        { name: 'Day of Challenging', color: '#8b3a3a', rule: { type: 'fixed', month: 1, day: 7, span: 1 }, description: 'Kord, the Stormlord.' },
        { name: 'Renewal Festival', color: '#2e8b57', rule: { type: 'fixed', month: 2, day: 13, span: 1 }, description: 'The first day of spring.' },
        { name: 'Wild\'s Grandeur', color: '#2e8b57', rule: { type: 'fixed', month: 2, day: 20, span: 1 }, description: 'Melora, the Wildmother.' },
        { name: 'Harvest\'s Rise', color: '#c0632b', rule: { type: 'fixed', month: 3, day: 11, span: 1 } },
        { name: 'Merryfrond\'s Day', color: '#2e8b57', rule: { type: 'fixed', month: 3, day: 31, span: 1 } },
        { name: 'Deep Solace', color: '#8b5a2b', rule: { type: 'fixed', month: 4, day: 18, span: 1 }, description: 'Moradin, the All-Hammer.' },
        { name: 'Artisan\'s Faire', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 15, span: 1 } },
        { name: 'Elvendawn (Midsummer)', color: '#9fd27a', rule: { type: 'fixed', month: 5, day: 20, span: 1 }, description: 'Corellon, the Arch Heart.' },
        { name: 'Morn of Largesse', color: '#b8860b', rule: { type: 'fixed', month: 6, day: 14, span: 1 } },
        { name: 'Highsummer', color: '#d9a441', rule: { type: 'fixed', month: 6, day: 15, span: 1 }, description: 'Pelor, the Dawnfather.' },
        { name: 'Harvest\'s Close', color: '#c0632b', rule: { type: 'fixed', month: 7, day: 3, span: 1 } },
        { name: 'Hazel Festival', color: '#8b5a2b', rule: { type: 'fixed', month: 8, day: 10, span: 1 } },
        { name: 'Civilization\'s Dawn', color: '#4b6b8b', rule: { type: 'fixed', month: 8, day: 22, span: 1 }, description: 'Erathis, the Lawbearer.' },
        { name: 'Night of Ascension', color: '#3b3b5c', rule: { type: 'fixed', month: 9, day: 13, span: 1 }, description: 'The Raven Queen.' },
        { name: 'Zan\'s Cup', color: '#c0632b', rule: { type: 'fixed', month: 9, day: 21, span: 1 } },
        { name: 'Barren Eve', color: '#6b6b6b', rule: { type: 'fixed', month: 10, day: 2, span: 1 } },
        { name: 'Bahamut\'s day of remembrance', color: '#9aa7b4', rule: { type: 'fixed', month: 10, day: 5, span: 1 }, description: 'Bahamut, the Platinum Dragon.' },
        { name: 'Day of Heart and Hearth', color: '#c0632b', rule: { type: 'fixed', month: 10, day: 16, span: 1 } },
        { name: 'Winter\'s Crest', color: '#4a90d9', rule: { type: 'fixed', month: 10, day: 20, span: 1 } },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'imperial' },
    },

    golarion: {
      label: 'Golarion (Pathfinder, Absalom Reckoning)',
      calendar: {
        // Gregorian-length months and Leap Day at the end of Calistril every fourth year, with no century rule
        // (4724 AR was a leap year; absalom). Weekdays line up with the real year 2700 years earlier, so
        // 1 Abadius 4725 AR is a Wealday as 1 January 2025 was a Wednesday.
        name: 'Absalom Reckoning', epochYear: 1, yearSuffix: 'AR', weekdayOffset: 5, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Moonday', 'Toilday', 'Wealday', 'Oathday', 'Fireday', 'Starday', 'Sunday'],
        months: [
          { name: 'Abadius', days: 31 }, { name: 'Calistril', days: 28, leapDays: 1 }, { name: 'Pharast', days: 31 },
          { name: 'Gozran', days: 30 }, { name: 'Desnus', days: 31 }, { name: 'Sarenith', days: 30 },
          { name: 'Erastus', days: 31 }, { name: 'Arodus', days: 31 }, { name: 'Rova', days: 30 },
          { name: 'Lamashan', days: 31 }, { name: 'Neth', days: 30 }, { name: 'Kuthona', days: 31 }],
        leap: { every: 4, skip: 0, unskip: 0 },
        // the Inner Sea's seasons are Earth's: equinoxes and solstices in Pharast, Sarenith, Rova and Kuthona, on the usual days
        seasons: GREGORIAN_SEASONS.north,
        // Somal, given Earth's moon's mean synodic month; the starting phase is the app's choice
        moons: [{ name: 'Somal', cycle: 29.530588, ref: 0, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 4725, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: the Inner Sea as the Mediterranean, Varisia and Ustalav as northern Europe, Osirion and
      // Qadira as Egypt and Arabia, the Mwangi Expanse as the Congo. Irrisen's winter is magical, so it is given tundra.
      regions: koppenRegions('north', [
        ['Absalom & the Isle of Kortos', 'Csa'], ['Andoran', 'Cfa'], ['Cheliax (Westcrown, Egorian)', 'Csa'], ['Taldor (Oppara)', 'Csa'],
        ['Varisia: Magnimar & the Lost Coast', 'Csb'], ['Varisia: Korvosa & the Cinderlands', 'Cfb'], ['Isger & Druma', 'Cfb'], ['Galt', 'Cfb'],
        ['Nirmathas & the Fangwood', 'Dfb', -1], ['Molthune', 'Dfb'], ['Lastwall & the Gravelands', 'Dfb'], ['Ustalav', 'Dfb'],
        ['Brevoy & the River Kingdoms', 'Dfb'], ['Numeria', 'BSk'], ['Mendev', 'Dfc'], ['Sarkoris Scar', 'Dfc'],
        ['Irrisen', 'ET', 1], ['Realm of the Mammoth Lords', 'ET'], ['Lands of the Linnorm Kings', 'Dfc'], ['Crown of the World', 'EF', 1],
        ['Nidal', 'Dfb'], ['Belkzen (Hold of Belkzen)', 'BSk'], ['Qadira', 'BWh', 1], ['Osirion (Sothis)', 'BWh', 1],
        ['Thuvia & Rahadoum', 'BWh', 1], ['Katapesh', 'BSh'], ['Nex', 'BSh'], ['Geb', 'BWk'],
        ['The Mwangi Expanse', 'Af', -2], ['Vidrian & the Shackles', 'Am'], ['Minkai (Tian Xia)', 'Cfa'],
      ]),
      // the best known of the Inner Sea's holidays (golarionHolidays); the equinox and solstice ones take the seasons' days
      holidays: [
        { name: 'Foundation Day', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'Absalom and Milani: Aroden founds the city. The first day of the year.' },
        { name: 'Day of Bones', color: '#6b6b6b', rule: { type: 'fixed', month: 2, day: 5, span: 1 }, description: 'Pharasma: the recently dead are paraded, then buried free.' },
        { name: 'Old-Mage Day', color: '#4b6b8b', rule: { type: 'fixed', month: 4, day: 13, span: 1 }, description: 'Nantambu: Old-Mage Jatembe, father of Garundi magic.' },
        { name: 'Breaching Festival', color: '#7b4fa0', rule: { type: 'nth_weekday', month: 4, weekday: 6, n: -1, span: 1 }, description: 'Korvosa, the last Sunday of Desnus: contestants try to break the Acadamae\'s wards.' },
        { name: 'Burning Blades', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 10, span: 1 }, description: 'Sarenrae: dances with flaming blades.' },
        { name: 'Sunwrought Festival', color: '#d9a441', rule: { type: 'fixed', month: 5, day: 21, span: 1 }, description: 'Sarenrae and Brigh, at the summer solstice: Sarenrae\'s defeat of Rovagug, with kites and fireworks.' },
        { name: 'Crusader Memorial Day', color: '#8b3a3a', rule: { type: 'fixed', month: 7, day: 6, span: 1 }, description: 'Mendev: the crusades against the Worldwound.' },
        { name: 'Armasse', color: '#b8860b', rule: { type: 'fixed', month: 7, day: 16, span: 1 }, description: 'Aroden, Iomedae and Milani: commoners train to fight.' },
        { name: 'Swallowtail Festival', color: '#9fd27a', rule: { type: 'fixed', month: 8, day: 22, span: 1 }, description: 'Desna, at the autumn equinox: stories, feasting and butterflies released.' },
        { name: 'Ascendance Day', color: '#d9a441', rule: { type: 'fixed', month: 9, day: 6, span: 1 }, description: 'Iomedae\'s ascension through the Test of the Starstone.' },
        { name: 'Kraken Carnival', color: '#4a90d9', rule: { type: 'fixed', month: 9, day: 15, span: 1 }, description: 'Absalom: kite battles.' },
        { name: 'Seven Veils', color: '#c8a2c8', rule: { type: 'fixed', month: 10, day: 7, span: 1 }, description: 'Sivanah: masquerades celebrating unity among ancestries.' },
        { name: 'Abjurant Day', color: '#4b6b8b', rule: { type: 'fixed', month: 10, day: 8, span: 1 }, description: 'Nethys: defences strengthened and magic taught to children.' },
        { name: 'Crystalhue', color: '#c8a2c8', rule: { type: 'fixed', month: 11, day: 21, span: 1 }, description: 'Shelyn, at the winter solstice: art and courtship.' },
        { name: 'Night of the Pale', color: '#3b3b5c', rule: { type: 'fixed', month: 11, day: 31, span: 1 }, description: 'The year\'s last night, when the ghosts of the year\'s dead pass by.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', units: 'imperial' },
    },

    galactic: {
      label: 'Star Wars (Galactic Standard Calendar, BBY/ABY)',
      calendar: {
        // Ten months of seven five-day weeks, with the New Year Fete Week before the first month, the Festival of
        // Life after the sixth and the Festival of Stars after the ninth (gsc): 365 days, which is 73 weeks, so every
        // year starts on Primeday. The festival weeks are whole weeks, so the weekdays run through them. Wookieepedia
        // gives the months numbers, not names. Years count from the Battle of Yavin, 0 BBY (also 0 ABY).
        name: 'Galactic Standard Calendar', epochYear: 0, yearSuffix: 'ABY', dateFormat: '{W}, {M}, Day {d}, {Y}', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Primeday', 'Centaxday', 'Taungsday', 'Zhellday', 'Benduday'],
        months: [
          { name: 'New Year Fete Week', days: 5, intercalary: true, keepWeekday: true },
          ...[1, 2, 3, 4, 5, 6].map(n => ({ name: `Month ${n}`, days: 35 })),
          { name: 'Festival of Life', days: 5, intercalary: true, keepWeekday: true },
          ...[7, 8, 9].map(n => ({ name: `Month ${n}`, days: 35 })),
          { name: 'Festival of Stars', days: 5, intercalary: true, keepWeekday: true },
          { name: 'Month 10', days: 35 }],
        leap: null,
        eras: [{ name: 'After the Battle of Yavin', abbr: 'ABY', start: 0 }, { name: 'Before the Battle of Yavin', abbr: 'BBY', start: 0, before: true }],
        // a standard calendar for a whole galaxy: every world keeps its own seasons and moons, so it has none,
        // and each region's weather is its climate's year-round average
        seasons: [], moons: [],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 0, month: 0, day: 1 },
      // No open data exists for a fictional galaxy. Each world takes the Köppen climate of how Wookieepedia
      // describes it (wookPlanets), a judgement call: Tatooine, Jakku and Geonosis as hot desert, Hoth and Ilum as
      // ice cap, the forest moon of Endor, Kashyyyk and Yavin 4 as rainforest, Kamino as stormy subpolar ocean.
      // Mustafar's lava fields are given hot desert. Two ship regions follow for time spent in transit.
      regions: [
        ...koppenRegions('north', [
          ['Coruscant (Core Worlds)', 'Cfb'], ['Alderaan (Core Worlds)', 'Cfb'], ['Corellia (Core Worlds)', 'Csb'],
          ['Chandrila (Core Worlds)', 'Cfb'], ['Naboo (Mid Rim)', 'Cfb'], ['Kashyyyk (Mid Rim)', 'Af', -2],
          ['Takodana (Mid Rim)', 'Cfb', -1], ['Bespin, Cloud City (Outer Rim)', 'Cfb'], ['Tatooine (Outer Rim)', 'BWh', 1],
          ['Hoth (Outer Rim)', 'EF', 1], ['Dagobah (Outer Rim)', 'Af', -2], ['Endor, the forest moon (Outer Rim)', 'Cfb', -2],
          ['Yavin 4 (Outer Rim)', 'Af', -2], ['Geonosis (Outer Rim)', 'BWh', 1], ['Kamino (Wild Space)', 'Cfc'],
          ['Mustafar (Outer Rim)', 'BWh', 1], ['Mandalore (Outer Rim)', 'BWk', 1], ['Ryloth (Outer Rim)', 'BWh', 1],
          ['Lothal (Outer Rim)', 'BSk'], ['Dantooine (Outer Rim)', 'BSk'], ['Felucia (Outer Rim)', 'Af', -2],
          ['Utapau (Outer Rim)', 'BSk'], ['Jakku (Western Reaches)', 'BWh', 1], ['Scarif (Outer Rim)', 'Aw'],
          ['Jedha (Mid Rim)', 'BWk', 1], ['Ilum (Unknown Regions)', 'EF', 1], ['Ahch-To (Unknown Regions)', 'Cfc'],
          ['Crait (Outer Rim)', 'BWk', 1], ['Kessel (Outer Rim)', 'BWk'], ['Dathomir (Outer Rim)', 'Cfa', -1],
        ]),
        { name: 'Starship interior (hyperspace)', settings: { climate: 'ship', lighting: 'artificial', light_levels: [4, 5, 4, 2], terrain_mod: 0 } },
        { name: 'Open space / EVA', settings: { climate: 'vacuum', lighting: 'artificial', light_levels: [1, 1, 1, 1], terrain_mod: 0 } }],
      // the three festival weeks (gsc); the holidays each world keeps on top of them vary too much to list
      holidays: [
        { name: 'New Year Fete Week', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 5 }, description: 'The first five days of the year, before the first month.' },
        { name: 'Festival of Life', color: '#2e8b57', rule: { type: 'fixed', month: 7, day: 1, span: 5 }, description: 'The festival week between the sixth and seventh months.' },
        { name: 'Festival of Stars', color: '#7b4fa0', rule: { type: 'fixed', month: 11, day: 1, span: 5 }, description: 'The festival week between the ninth and tenth months.' },
      ],
      settings: { genre: 'scifi', time_unit: 'week', units: 'metric' },
    },

    greyhawk: {
      label: 'Greyhawk (Common Year, Dozenmonth of Luna)',
      calendar: {
        // Twelve months of four seven-day weeks (28 days) with a seven-day festival before every third month: 364 days,
        // exactly 52 weeks, so every month and every festival starts on Starday (greyhawkCal). Festivals are whole weeks,
        // so the weekdays run through them. The sources give no leap rule and the common reckoning is CY.
        name: 'Common Year', epochYear: 0, yearSuffix: 'CY', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Starday', 'Sunday', 'Moonday', 'Godsday', 'Waterday', 'Earthday', 'Freeday'],
        months: [
          { name: 'Needfest', days: 7, intercalary: true, keepWeekday: true },
          { name: 'Fireseek', days: 28 }, { name: 'Readying', days: 28 }, { name: 'Coldeven', days: 28 },
          { name: 'Growfest', days: 7, intercalary: true, keepWeekday: true },
          { name: 'Planting', days: 28 }, { name: 'Flocktime', days: 28 }, { name: 'Wealsun', days: 28 },
          { name: 'Richfest', days: 7, intercalary: true, keepWeekday: true },
          { name: 'Reaping', days: 28 }, { name: 'Goodmonth', days: 28 }, { name: 'Harvester', days: 28 },
          { name: 'Brewfest', days: 7, intercalary: true, keepWeekday: true },
          { name: 'Patchwall', days: 28 }, { name: "Ready'reat", days: 28 }, { name: 'Sunsebb', days: 28 }],
        leap: null,
        // five seasons: winter (Fireseek, Sunsebb), spring (Readying, Coldeven), low summer (Planting to Wealsun),
        // high summer (Reaping to Harvester) and autumn (Patchwall, Ready'reat); the festivals take the season they follow
        seasons: [
          { name: 'Spring', type: 'spring', month: 2, day: 1 }, { name: 'Low Summer', type: 'summer', month: 4, day: 1 },
          { name: 'High Summer', type: 'summer', month: 8, day: 1 }, { name: 'Autumn', type: 'autumn', month: 13, day: 1 },
          { name: 'Winter', type: 'winter', month: 15, day: 1 }],
        // Luna's 28-day cycle matches the months, and Celene's 91 days put it full on the fourth day of every festival;
        // both are full on Richfest 4, Midsummer Night (greyhawkMonth). The references are the new moons that put both full on Richfest 4, 576 CY (and every year, as 364 days is 13 Lunas and 4 Celenes).
        moons: [
          { name: 'Luna', cycle: 28, ref: 3, brightness: 1, color: '#e8e4d8' },
          { name: 'Celene', cycle: 91, ref: 48.5, brightness: 0.5, color: '#9fc2e8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 576, month: 1, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: the Flanaess as medieval Europe, the Sea of Dust and the Bright Desert as hot desert.
      regions: koppenRegions('north', [
        ['City of Greyhawk & the Wild Coast', 'Cfb'], ['Furyondy', 'Cfb'], ['Veluna', 'Cfb'], ['Nyrond', 'Cfb'], ['Keoland', 'Cfa'],
        ['Gran March', 'Cfb'], ['Ket', 'BSk'], ['Perrenland', 'Dfb'], ['Highfolk & the Vesve Forest', 'Dfb', -1],
        ['Dyvers & the Nyr Dyv', 'Cfb'], ['Urnst & Verbobonc', 'Cfb'], ['Iuz & the Land of Iuz', 'Dfc'],
        ['Bone March', 'Dfc'], ['Pomarj', 'Cfa'], ['Sheldomar Valley', 'Cfa'], ['Yeomanry & the Hool Marshes', 'Cfa', -1],
        ['Duchy of Tenh & Ratik', 'Dfc'], ['Frost, Ice & Snow Barbarians', 'ET', 1], ['Rift Canyon & the Crystalmist Mountains', 'ET'],
        ['Sea of Dust', 'BWh', 1], ['Bright Desert', 'BWh', 1], ['Amedio Jungle & the Hepmonaland', 'Af', -2],
        ['Aerdy: Great Kingdom', 'Cfb'], ['Sunndi & the Vast Swamp', 'Cfa', -1], ['Tilvanot Peninsula', 'Cfb'],
      ]),
      holidays: [
        { name: 'Needfest', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 7 }, description: 'The midwinter festival week, before Fireseek.' },
        { name: 'Growfest', color: '#2e8b57', rule: { type: 'fixed', month: 4, day: 1, span: 7 }, description: 'The spring festival week, before Planting.' },
        { name: 'Richfest (Midsummer)', color: '#d9a441', rule: { type: 'fixed', month: 8, day: 1, span: 7 }, description: 'The midsummer festival week, before Reaping. Both moons are full on its fourth day, Midsummer Night.' },
        { name: 'Brewfest', color: '#c0632b', rule: { type: 'fixed', month: 12, day: 1, span: 7 }, description: 'The autumn festival week, before Patchwall.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', temp_unit: 'F' },
    },

    ironkingdoms: {
      label: 'Iron Kingdoms (Western Immoren, Morrowan calendar)',
      calendar: {
        // Thirteen months of four named weeks of seven days: 364 days, exactly 52 weeks, so every month starts on the
        // first day of Vendarl week. The Longest Night is an extra day at the end of Ashtoven every third year
        // (ikCalendar, ikLongestNight). Months take their Morrowan names; the weekdays are numbered, as the sources name none.
        name: 'Morrowan calendar', epochYear: 1, yearSuffix: 'AR', dateFormat: '{w}, {d} {M}, {Y}', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['First day', 'Second day', 'Third day', 'Fourth day', 'Fifth day', 'Sixth day', 'Seventh day'],
        months: ['Glaceus', 'Casteus', 'Trineus', 'Tempen', 'Cinten', 'Rowen', 'Solesh', 'Octesh', 'Katesh', 'Goloven', 'Doloven', 'Khadoven', 'Ashtoven']
          .map(name => ({ name, days: 28, weeks: ['Vendarl', 'Malleus', 'Donard', 'Gorim'] })).map(m => m.name === 'Ashtoven' ? { ...m, leapDays: 1 } : m),
        leap: { every: 3, skip: 0, unskip: 0 },
        // the equinoxes and solstices: Tempen 7, Solesh 14, Goloven 21 and Ashtoven 28
        seasons: [
          { name: 'Spring', type: 'spring', month: 3, day: 7 }, { name: 'Summer', type: 'summer', month: 6, day: 14 },
          { name: 'Autumn', type: 'autumn', month: 9, day: 21 }, { name: 'Winter', type: 'winter', month: 12, day: 28 }],
        // Calder and Laris are full on Katesh 28 and Khadoven 28 (ikCalendar), but no cycle is given, so there are no moons
        moons: [],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 604, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: Cygnar and Llael as western Europe, Khador as Russia, Ord as Spain, the Bloodstone Marches as steppe.
      regions: koppenRegions('north', [
        ['Caspia (Cygnar)', 'Cfb'], ['Cygnar: Corvis & the Black River', 'Cfb'], ['Cygnar: Fharin & the Gnarls', 'Cfb', -1],
        ['Ord', 'Csa'], ['Llael (Leryn)', 'Cfb'], ['Khador: Korsk & Ohk', 'Dfb'], ['Khador: Volningrad & the Thornwood', 'Dfb', -1],
        ['Umbrey & the Bloodstone Marches', 'BSk'], ['Cryx: Skell Islands', 'Cfb'], ['Cryx: Blackwater Bay & the Sea of Bones', 'Cfb'],
        ['Rhul: Ghord & the Gnarls', 'Dfb'], ['Ios', 'Cfb'], ['Scharde Islands', 'Cfb'], ['Immoren Mountains (high passes)', 'ET'],
        ['Cygnaran Highlands & Wyrmwall', 'Dfc'], ['Midlunds', 'Cfb'], ['Thornwood Forest', 'Dfb', -1], ['Skorne: Mesopotamian Plains', 'BWh', 1],
        ['Cygnaran Marches & the Widowwood', 'Cfb', -1], ['Northern Khador (Khadoran Tundra)', 'ET', 1],
      ]),
      // the dates the Morrowan calendar sheet marks (ikCalendar): equinoxes and solstices, the Founding Days and the moons' full nights
      holidays: [
        { name: 'Founding Day (Merin)', color: '#4a90d9', rule: { type: 'fixed', month: 1, day: 2, span: 1 } },
        { name: 'Dolethfest', color: '#8b5a2b', rule: { type: 'fixed', month: 1, day: 4, span: 1 } },
        { name: 'Day of Accord (Sulonsphar)', color: '#b8860b', rule: { type: 'fixed', month: 1, day: 28, span: 1 } },
        { name: 'Day of Markus', color: '#4a90d9', rule: { type: 'fixed', month: 2, day: 3, span: 1 } },
        { name: 'Founding Day (Corvis)', color: '#4a90d9', rule: { type: 'fixed', month: 2, day: 25, span: 1 } },
        { name: 'Vernal Equinox', color: '#2e8b57', rule: { type: 'fixed', month: 3, day: 7, span: 1 } },
        { name: 'Tempenfest', color: '#2e8b57', rule: { type: 'fixed', month: 3, day: 8, span: 1 } },
        { name: 'Founding Day (Caspia)', color: '#4a90d9', rule: { type: 'fixed', month: 3, day: 20, span: 1 } },
        { name: 'Warpnight', color: '#7b4fa0', rule: { type: 'fixed', month: 3, day: 28, span: 1 } },
        { name: 'Wurmsglare', color: '#7b4fa0', rule: { type: 'fixed', month: 4, day: 1, span: 1 } },
        { name: 'Shroudfall', color: '#3b3b5c', rule: { type: 'fixed', month: 4, day: 7, span: 1 } },
        { name: "Blight's Eve", color: '#3b3b5c', rule: { type: 'fixed', month: 4, day: 13, span: 1 } },
        { name: 'Tidesebb', color: '#4a90d9', rule: { type: 'fixed', month: 5, day: 13, span: 2 } },
        { name: 'Firelight Jubilee', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 20, span: 3 } },
        { name: 'Summer Solstice', color: '#d9a441', rule: { type: 'fixed', month: 6, day: 14, span: 1 } },
        { name: 'Summerfaire', color: '#d9a441', rule: { type: 'fixed', month: 6, day: 1, span: 1 }, description: 'In southern Cygnar, the first, eighth, fifteenth and twenty-second of Solesh.' },
        { name: "Captain's Rest", color: '#4a90d9', rule: { type: 'fixed', month: 7, day: 15, span: 1 } },
        { name: "Governor's Rest", color: '#4a90d9', rule: { type: 'fixed', month: 8, day: 15, span: 1 } },
        { name: 'Calderfull', color: '#e8e4d8', rule: { type: 'fixed', month: 8, day: 28, span: 1 }, description: 'Calder is full.' },
        { name: "The Dragon's Chase", color: '#8b3a3a', rule: { type: 'fixed', month: 9, day: 1, span: 1 } },
        { name: 'Tenfest (Black Sail Day)', color: '#c0632b', rule: { type: 'fixed', month: 9, day: 14, span: 1 } },
        { name: 'Autumnal Equinox', color: '#2e8b57', rule: { type: 'fixed', month: 9, day: 21, span: 1 } },
        { name: 'Lorgskon Day', color: '#c0632b', rule: { type: 'fixed', month: 9, day: 28, span: 1 } },
        { name: 'Dark Ascension', color: '#7b4fa0', rule: { type: 'fixed', month: 10, day: 14, span: 1 } },
        { name: 'Ascension Mass', color: '#9aa7b4', rule: { type: 'fixed', month: 11, day: 21, span: 1 } },
        { name: 'Larisfull', color: '#c8a2c8', rule: { type: 'fixed', month: 11, day: 28, span: 1 }, description: 'Laris is full.' },
        { name: 'Founding Day (Merywyn)', color: '#4a90d9', rule: { type: 'fixed', month: 12, day: 10, span: 1 } },
        { name: 'Winter Solstice (Giving Day, Longest Night)', color: '#4a90d9', rule: { type: 'fixed', month: 12, day: 28, span: 1 } },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', temp_unit: 'F' },
    },

    darksun: {
      label: 'Dark Sun (Athas, Calendar of Kings)',
      calendar: {
        // Twelve months of five six-day weeks (30 days) with a five-day festival week closing each of the three
        // seasons: 375 days. The year starts in the middle of the Season of High Sun, with Dominary (athasCalendar).
        // The festival weeks sit outside the six-day week. The years are named by pairing the stages of two cycles
        // within a 77-year King's Age; here they are counted in Free Years, from the death of King Kalak (Priest's
        // Defiance, 190th King's Age).
        name: 'Calendar of Kings', epochYear: 1, yearSuffix: 'FY', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Oneday', 'Twosday', 'Threesday', 'Foursday', 'Fiveday', 'Sixday'],
        months: [
          { name: 'Dominary', days: 30 }, { name: 'Sedulous', days: 30 }, { name: 'Fortuary', days: 30 }, { name: 'Macro', days: 30 },
          { name: 'Dessalia', days: 5, intercalary: true },
          { name: 'Fifthover', days: 30 }, { name: 'Hexameron', days: 30 }, { name: 'Morrow', days: 30 }, { name: 'Octavus', days: 30 },
          { name: 'Assalia', days: 5, intercalary: true },
          { name: 'Thaumast', days: 30 }, { name: 'Anabasis', days: 30 }, { name: 'Hoard', days: 30 }, { name: 'Flagstaad', days: 30 },
          { name: 'Zenalia', days: 5, intercalary: true }],
        leap: null,
        // High Sun from Hoard to Sedulous, Sun Descending from Fortuary to Hexameron, Sun Ascending from Morrow to Anabasis;
        // the app reads them as summer, autumn and spring since Athas has no winter
        seasons: [
          { name: 'Sun Descending', type: 'autumn', month: 2, day: 1 }, { name: 'Sun Ascending', type: 'spring', month: 7, day: 1 },
          { name: 'High Sun', type: 'summer', month: 12, day: 1 }],
        // Ral turns in 33 days and Guthay in 125 (athasMoons); the phase on the first day is the app's choice
        moons: [
          { name: 'Ral', cycle: 33, ref: 0, brightness: 0.4, color: '#7fbf7a' },
          { name: 'Guthay', cycle: 125, ref: 0, brightness: 0.8, color: '#e8d27a' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1, month: 0, day: 1 },
      // No open data exists for a fictional world. Athas is a dying desert world, so most regions take hot desert or
      // steppe, a judgement call: the Tyr Valley and the Forest Ridge a little wetter, the Ringing Mountains cooler.
      regions: koppenRegions('north', [
        ['Tyr & the Tyr Valley', 'BSh'], ['Urik', 'BWh', 1], ['Balic', 'BSh'], ['Draj', 'BSh'], ['Raam', 'BWh', 1],
        ['Gulg & the Crescent Forest', 'Aw', -1], ['Nibenay', 'BSh'], ['Altaruk & the Silver Spring', 'BWh'],
        ['Tablelands', 'BWh', 1], ['Forest Ridge', 'Cwa', -1], ['Ringing Mountains', 'BSk'], ['Sea of Silt', 'BWh', 1],
        ['Hinterlands', 'BSh'], ['Verdant Belt', 'Aw'], ['Dragon\'s Crown & the Pristine Tower', 'BWh', 1], ['Salt Flats', 'BWh', 1],
      ]),
      holidays: [
        { name: 'Festival Week of Dessalia', color: '#d9a441', rule: { type: 'fixed', month: 4, day: 1, span: 5 }, description: 'The festival week closing the Season of Sun Descending.' },
        { name: 'Festival Week of Assalia', color: '#2e8b57', rule: { type: 'fixed', month: 9, day: 1, span: 5 }, description: 'The festival week closing the Season of Sun Ascending.' },
        { name: 'Festival Week of Zenalia', color: '#c0632b', rule: { type: 'fixed', month: 14, day: 1, span: 5 }, description: 'The festival week closing the Season of High Sun, just before the new year.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', temp_unit: 'F' },
    },

    rokugan: {
      label: 'Rokugan (Legend of the Five Rings, Isawa Calendar)',
      calendar: {
        // Twelve lunar months named for the zodiac animals, 28 days each: 336 days. The sources name no weekdays and
        // give no leap rule. Years count from the founding of Gisei Toshi (the Isawa Calendar, IC), though the
        // reign of the Emperor is the official count (rokuganTime).
        name: 'Isawa Calendar', epochYear: 1, yearSuffix: 'IC', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: [],
        months: ['Hare', 'Dragon', 'Serpent', 'Horse', 'Goat', 'Monkey', 'Rooster', 'Dog', 'Boar', 'Rat', 'Ox', 'Tiger'].map(name => ({ name, days: 28 })),
        leap: null,
        // by climate, not astronomy: spring Hare to Serpent, summer Horse to Monkey, autumn Rooster and Dog, winter Boar to Tiger
        seasons: [
          { name: 'Spring', type: 'spring', month: 0, day: 1 }, { name: 'Summer', type: 'summer', month: 3, day: 1 },
          { name: 'Autumn', type: 'autumn', month: 6, day: 1 }, { name: 'Winter', type: 'winter', month: 8, day: 1 }],
        moons: [],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1123, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: Rokugan as Japan and China, the Crab lands as the cold north, the Scorpion and Unicorn as steppe.
      regions: koppenRegions('north', [
        ['Crane lands & Otosan Uchi', 'Cfa'], ['Lion lands', 'Cfa'], ['Phoenix lands', 'Cfa'], ['Dragon mountains', 'Dwb', -1],
        ['Crab lands & the Kaiu Wall', 'Dwa'], ['Scorpion lands', 'Cfa'], ['Unicorn plains & the Burning Sands', 'BSk'],
        ['Mantis islands', 'Cfa'], ['Shadowlands', 'BWk', -1], ['Spine of the World', 'ET', 1], ['Ivory Kingdoms', 'Cwa'],
        ['Rokugani Imperial Court', 'Cfa'],
      ]),
      holidays: [
        { name: 'Setsuban Festival', color: '#c0632b', rule: { type: 'fixed', month: 5, day: 8, span: 1 }, description: 'Held on the eighth day of the Month of the Monkey, a lucky day.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', temp_unit: 'C' },
    },

    traveller: {
      label: 'Traveller (Third Imperium, Imperial Calendar)',
      calendar: {
        // 365 days: Holiday, the Imperium's New Year (day 001, outside the weeks), then 52 seven-day weeks, so days 002
        // to 365 run from Wonday of Week 1. The weeks stand in for months, which the sources do not have.
        // Years count from the founding of the Imperium in year 0 (travellerCal). No leap days.
        name: 'Imperial Calendar', epochYear: 0, yearSuffix: 'IC', dateFormat: '{W}, {M}, {Y}', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: ['Wonday', 'Tuday', 'Thirday', 'Forday', 'Fiday', 'Sixday', 'Senday'],
        months: [{ name: 'Holiday', days: 1, intercalary: true }, ...Array.from({ length: 52 }, (_, i) => ({ name: `Week ${i + 1}`, days: 7 }))],
        leap: null,
        // a calendar for a whole empire: every world keeps its own seasons and moons
        seasons: [], moons: [],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1105, month: 0, day: 1 },
      // No open data exists for a fictional setting. The regions are kinds of world rather than named ones, since a
      // campaign visits many; two ship regions follow for time spent in transit.
      regions: [
        ...koppenRegions('north', [
          ['Garden world', 'Cfb'], ['Desert world', 'BWh', 1], ['Ice world', 'EF', 1], ['Jungle world', 'Af', -2],
          ['Ocean world', 'Cfb'], ['Arid highlands', 'BSk'], ['Frozen tundra world', 'ET', 1],
        ]),
        { name: 'Starship interior (jump space)', settings: { climate: 'ship', lighting: 'artificial', light_levels: [4, 5, 4, 2], terrain_mod: 0 } },
        { name: 'Open space / vacuum', settings: { climate: 'vacuum', lighting: 'artificial', light_levels: [1, 1, 1, 1], terrain_mod: 0 } }],
      holidays: [
        { name: 'Holiday (Imperial New Year)', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'Day 001, the day the Third Imperium was founded: the Imperial Moot holds commemorative rituals and citizens have a day of leisure.' },
      ],
      settings: { genre: 'scifi', time_unit: 'day', temp_unit: 'C' },
    },

    witcher: {
      label: 'The Witcher (Elven calendar, the eight savaeds)',
      calendar: {
        // The elves divide the year into eight savaeds, each opening with a holiday, running from 1 November: 365
        // days, with the extra day of a leap year added to Imbaelk (elvenCalendar). The sources give no weekdays and no era.
        name: 'Elven calendar', epochYear: 0, yearSuffix: '', weekdayOffset: 0, lighting: 'natural', hemisphere: 'north',
        weekdays: [],
        months: [
          { name: 'Saovine', days: 50 }, { name: 'Yule', days: 43 }, { name: 'Imbaelk', days: 47, leapDays: 1 }, { name: 'Birke', days: 41 },
          { name: 'Blathe', days: 51 }, { name: 'Feainn', days: 41 }, { name: 'Lammas', days: 53 }, { name: 'Velen', days: 39 }],
        // the year counts by the savaed it ends in: Saovine opens on 1 November of the year before. Leap years follow the Gregorian rule.
        leap: { every: 4, skip: 100, unskip: 400 },
        // the solstices and equinoxes the savaeds open on: Birke on 21 March, Feainn on 21 June, Velen on 23 September, Yule on 21 December
        seasons: [
          { name: 'Spring', type: 'spring', month: 3, day: 1 }, { name: 'Summer', type: 'summer', month: 5, day: 1 },
          { name: 'Autumn', type: 'autumn', month: 7, day: 1 }, { name: 'Winter', type: 'winter', month: 1, day: 1 }],
        // four of the holidays follow new moons, but the sources do not say which; a real-world synodic month, phase the app's choice
        moons: [{ name: 'Moon', cycle: 29.530588, ref: 0, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1272, month: 0, day: 1 },
      // No open data exists for a fictional world. Each region takes the Köppen climate of what it reads like, a
      // judgement call: the Northern Kingdoms as central and eastern Europe, Skellige as the Scottish isles, Nilfgaard as Italy and Spain.
      regions: koppenRegions('north', [
        ['Novigrad & Velen', 'Cfb'], ['Temeria (Vizima)', 'Cfb'], ['Redania (Oxenfurt)', 'Dfb'], ['Kaedwen', 'Dfb'], ['Aedirn', 'Dfb'],
        ['Kovir & Poviss', 'Dfc'], ['Skellige', 'Cfb'], ['Cintra', 'Cfb'], ['Brokilon Forest', 'Dfb', -1], ['Mahakam', 'Dfc'],
        ['Mountains of Blue (high passes)', 'ET'], ['Toussaint', 'Csb'], ['Nilfgaard (Nilfgaardian heartland)', 'Csa'], ['Cidaris', 'Csa'],
        ['Zerrikania', 'BWh', 1], ['Ard Skellig', 'Cfb'], ['White Orchard', 'Cfb'], ['Kaer Morhen', 'Dfc'],
      ]),
      holidays: [
        { name: 'Saovine', color: '#7b4fa0', rule: { type: 'fixed', month: 0, day: 1, span: 1 }, description: 'The elven New Year, 1 November, opening the savaed Saovine.' },
        { name: 'Midinváerne (Yule)', color: '#4a90d9', rule: { type: 'fixed', month: 1, day: 1, span: 1 }, description: 'The winter solstice, 21 December, opening the savaed Yule.' },
        { name: 'Imbaelk', color: '#4b6b8b', rule: { type: 'fixed', month: 2, day: 1, span: 1 }, description: '2 February, opening the savaed Imbaelk and heralding the end of winter.' },
        { name: 'Birke', color: '#2e8b57', rule: { type: 'fixed', month: 3, day: 1, span: 1 }, description: 'The spring equinox, 21 March, opening the savaed Birke.' },
        { name: 'Belleteyn', color: '#c8a2c8', rule: { type: 'fixed', month: 4, day: 1, span: 1 }, description: '1 May (May Eve), opening the savaed Blathe.' },
        { name: 'Midaëte', color: '#d9a441', rule: { type: 'fixed', month: 5, day: 1, span: 1 }, description: 'The summer solstice, 21 June, opening the savaed Feainn.' },
        { name: 'Lammas', color: '#c0632b', rule: { type: 'fixed', month: 6, day: 1, span: 1 }, description: '1 August, opening the savaed Lammas.' },
        { name: 'Velen', color: '#8b5a2b', rule: { type: 'fixed', month: 7, day: 1, span: 1 }, description: 'The autumn equinox, 23 September, opening the savaed Velen.' },
      ],
      settings: { genre: 'fantasy', time_unit: 'day', temp_unit: 'C' },
    },

    shipclock: {
      label: 'Starship clock (Standard Ship Time)',
      calendar: {
        name: 'Standard Ship Time', epochYear: 1, yearSuffix: '', dateFormat: '{W} · {M}, Day {d} · Mission Year {Y}', weekdayOffset: 0, lighting: 'artificial',
        lightLevels: [4, 5, 4, 2],
        weekdays: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'],
        months: Array.from({ length: 10 }, (_, i) => ({ name: `Cycle ${i + 1}`, days: 36 })),
        leap: null, seasons: [], moons: [],
        shiftNames: ['Morning Watch', 'Day Watch', 'Evening Watch', 'Night Watch'],
      },
      start: { year: 1, month: 0, day: 1 },
      regions: [
        { name: 'Ship interior', current: true, settings: { climate: 'ship', lighting: 'artificial', light_levels: [4, 5, 4, 2], terrain_mod: 0 } },
        { name: 'EVA / hull exterior', settings: { climate: 'vacuum', lighting: 'artificial', light_levels: [1, 1, 1, 1], terrain_mod: 0 } }],
      holidays: [
        { name: 'Launch Day', color: '#4a90d9', rule: { type: 'fixed', month: 0, day: 1, span: 1 } },
        { name: 'Shore leave rotation', color: '#2e8b57', rule: { type: 'every_n', start: 30, interval: 60, span: 3 } }],
      settings: { genre: 'scifi', time_unit: 'week', units: 'metric' },
    },

    custom: {
      label: 'Custom (choose your own months and their lengths)',
      calendar: {
        name: 'Custom calendar', epochYear: 1, yearSuffix: '', weekdayOffset: 0, lighting: 'natural',
        weekdays: ['Firstday', 'Seconday', 'Thirdday', 'Fourthday', 'Fifthday', 'Sixthday', 'Restday'],
        months: Array.from({ length: 12 }, (_, i) => ({ name: `Month ${i + 1}`, days: 30 })),
        leap: null,
        seasons: [
          { name: 'Spring', type: 'spring', month: 2, day: 1 }, { name: 'Summer', type: 'summer', month: 5, day: 1 },
          { name: 'Autumn', type: 'autumn', month: 8, day: 1 }, { name: 'Winter', type: 'winter', month: 11, day: 1 }],
        moons: [{ name: 'Moon', cycle: 28, ref: 0, brightness: 1, color: '#e8e4d8' }],
        shiftNames: DEFAULT_SHIFT_NAMES,
      },
      start: { year: 1, month: 0, day: 1 },
      regions: [{ name: 'Home region', current: true, settings: { climate: 'temperate', hemisphere: 'north', lighting: 'natural', terrain_mod: 0 } }],
      holidays: [],
      settings: { time_unit: 'day', units: 'metric' },
    },
  };

  const Engine = {
    SHIFT_KEYS, SHIFT_ACTIONS, SHIFT_ACTION_GROUPS, addShiftAction, isOnTheMove, VIS_LABELS, WEATHER, WIND, CLIMATES, PRESETS, presetOptions,
    ownWeek, monthWeek, weekdayName, weekBounds, prep, shiftNames, quarterNames, TIME_MODES, timeMode, slotsPerDay, slotHours, slotWord, slotQuarter, slotsFromQuarters, isLeap, monthLeaps, leapTerms, calendarStats, yearNumber, yearFromNumber, cycleList, cyclesOf, yearStart, yearLength, monthLength, fromAbs, toAbs, weekday, weekLength, maxWeekdaysInMonth, ordinal,
    eraList, eraOf, eraYear, yearLabel, fmtDate, parseDate, fmtShift, addMonths, SEASON_TYPES, season, seasonStarts, monthSeasons, parseClock, fmtClock, sunTimes, sunLight, moons, allMoons, moonPhase, MOON_PHASES, sunEvents, sunEventsOn, SUN_EVENTS, holidayStartsOn, randomCalendar, tempWord, TEMP_WORDS, moonPhaseDay, isRedMoon, redMoonBearing, RED_MOON_POINTS, holidaysOn, holidayActive,
    seasonsDrift, seasonSpan, seasonRound, genWeather, yearProfile, slotSpan, moonSteps, moonPattern, MOON_STEPS_MIN, MOON_STEPS_MAX, shiftWeather, weatherLabel, WIND_SPEEDS, windSpeed, PRECIP_RATES, precipRate, GROUND_DAYS, GROUND_PRESETS, groundConditions, groundLabel, openAir, withOverrides, outlook, outlookWords, TEMP_UNITS, isImperial, fmtTemp, toTempUnit, fromTempUnit, visibility, climateFor, mod,
    KOPPEN, KOPPEN_GROUPS, KOPPEN_LETTERS, KOPPEN_SEASONS, WET_LABELS, koppenBase, koppenClimate, koppenCode, buildClimate, baselineWeights, describeBaseline,
    tuningDefaults, mergeTuning, tuningChanges, tuningProblem, setTuning, OUTDOOR_WEATHER, GROUND_WET_STEPS, GROUND_SNOW_STEPS,
    travel, fmtDuration, hoursToShifts, HYPERDRIVE_CLASSES, HYPER_ROUTES, HYPER_TRIPS, SOURCES, SPEEDS, SYSTEMS, DIST_UNITS, AU, LY, GENRES, SPEED_MODES, GENRE_MODES, genreOf, speedSamples, spaceDistances, STARS, starDistance,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
