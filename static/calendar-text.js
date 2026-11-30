/* calendar-text.js — a calendar as the Settings tab's text boxes show it, and back: weekdays on one line, a month, moon
 * era or cycle per line with its fields after commas. textToCal throws an Error with a message for the person when a box
 * can't be read.
 *
 * Plain script, no build step, and no page needed: it needs only the engine, so the same file runs under Node in the
 * tests (tests/browser/calendar-text.spec.js). */
(function (root) {
  'use strict';
  const E = root.Engine || (typeof require !== 'undefined' ? require('./engine.js') : null);

  /** A month's own leap rules as words: "every 4 except 100 unless 400", "every 19 from 3 or every 19 from 6". */
  function ruleToText(rule) {
    return (Array.isArray(rule) ? rule : []).filter(t => t && Number(t.every) > 0).map(t =>
      `every ${Number(t.every)}${Number(t.offset) ? ` from ${Number(t.offset)}` : ''}${Number(t.skip) ? ` except ${Number(t.skip)}${Number(t.unskip) ? ` unless ${Number(t.unskip)}` : ''}` : ''}`).join(' or ');
  }
  /** The words back as rules. "from" names any year the rule picks, so "every 19 from 3" and "every 19 from 22" are the same. */
  function textToRule(text, month) {
    return String(text).trim().split(/\s+or\s+/i).map(part => {
      const m = /^every\s+(\d+)(?:\s+years?)?(?:\s+from\s+(-?\d+))?(?:\s+except\s+(\d+)(?:\s+unless\s+(\d+))?)?$/i.exec(part.trim());
      if (!m || !(Number(m[1]) > 0)) throw new Error(`${month}: can't read the leap rule "${part.trim()}". Write it like "every 4", "every 4 except 100 unless 400" or "every 19 from 3".`);
      const every = Number(m[1]), t = { every };
      if (m[2] !== undefined && E.mod(Number(m[2]), every)) t.offset = E.mod(Number(m[2]), every);
      if (m[3]) t.skip = Number(m[3]);
      if (m[4]) t.unskip = Number(m[4]);
      return t;
    });
  }

  function calToText(c) {
    return {
      weekdays: (c.weekdays || []).join(', '),
      months: c.months.map(m => [m.name, m.days, m.leapDays || 0, m.intercalary ? (m.keepWeekday ? 'festival weekday' : 'festival') : '', ruleToText(m.leapRule), Array.isArray(m.week) && m.week.length ? `week ${m.week.join(' / ')}` : ''].filter((x, i) => i < 3 || x).join(', ')).join('\n'),
      cycles: E.cycleList(c).map(y => [y.name, y.start, ...y.names].join(', ')).join('\n'),
      moons: (c.moons || []).map(m => [m.name, m.cycle, m.ref || 0, m.brightness ?? 1, m.color || '#e8e4d8', m.erratic ? 'erratic' : '', m.kind === 'red_moon' ? 'red moon' : '', m.hidden ? 'hidden' : '', m.shadow ? `shadow ${m.shadow}` : '',
        Number(m.phases) ? `phases ${m.phases}` : '', Array.isArray(m.pattern) && m.pattern.length ? `pattern ${m.pattern.join(' ')}` : ''].filter((x, i) => i < 5 || x).join(', ')).join('\n'),
      shiftNames: E.quarterNames({ ...c, timeMode: 'shifts4' }).join(', '),
      eras: (c.eras || []).map(e => [e.name, e.abbr || '', e.start || 0, e.restart ? 'restart' : e.before ? 'before' : ''].filter((x, i) => i < 3 || x).join(', ')).join('\n'),
    };
  }
  /** A moon's "phases 8" (how many steps it shows in a cycle) and "pattern 0 0 4 4" (its phases written out) flags. */
  function moonShape(name, flags) {
    const out = {};
    for (const f of flags) {
      const steps = /^phases\s+(\S+)$/i.exec(f), pattern = /^pattern\s+(.+)$/i.exec(f);
      if (steps) {
        const n = Number(steps[1]);
        if (!Number.isInteger(n) || n < 4 || n > 40) throw new Error(`Moon "${name}": phases must be a whole number between 4 and 40.`);
        out.phases = n;
      }
      if (pattern) {
        const p = pattern[1].trim().split(/\s+/).map(Number);
        if (p.some(x => !Number.isInteger(x) || x < 0 || x > 7)) throw new Error(`Moon "${name}": a pattern is a row of phase numbers, each 0 (new) to 7 (waning crescent), with 4 for full.`);
        out.pattern = p;
      }
    }
    return out;
  }
  function textToCal(v, base, seasons) {
    const lines = s => s.split('\n').map(l => l.trim()).filter(Boolean).map(l => l.split(',').map(x => x.trim()));
    const c = { ...base };
    c.name = v.cal_name; c.epochYear = Number(v.epochYear) || 0; c.yearSuffix = v.yearSuffix;
    c.weekdayOffset = Number(v.weekdayOffset) || 0; c.dateFormat = v.dateFormat || undefined;
    c.hoursPerDay = Number(v.hoursPerDay) || 24; c.lighting = v.cal_lighting;
    c.weekdays = v.weekdays.split(',').map(x => x.trim()).filter(Boolean);
    c.months = lines(v.months).map(([name, days, leap, ...rest]) => {
      // after the leap days, in either order: "festival" or "festival weekday", and the month's own leap rule ("every 19 from 3")
      // and "week Firstday / Secondday / Thirdday" gives the month a week of its own
      const week = rest.find(x => /^week\s/i.test(x)), fest = rest.find(x => x !== week && /fest|inter/i.test(x)), rule = rest.find(x => /^every\b/i.test(x));
      const odd = rest.find(x => x && x !== fest && x !== rule && x !== week);
      if (odd) throw new Error(`${name}: can't read "${odd}". After the leap days a month takes "festival", "festival weekday", a leap rule like "every 4", or a week of its own like "week Firstday / Secondday".`);
      // a month may have no days outside leap years (like Overlithe)
      const m = { name, days: Math.max(Number(leap) > 0 ? 0 : 1, Number(days) || 0) };
      if (Number(leap)) m.leapDays = Number(leap);
      if (fest && /fest|inter/i.test(fest)) m.intercalary = true;
      if (m.intercalary && /week/i.test(fest)) m.keepWeekday = true;
      if (rule) { if (!m.leapDays) throw new Error(`${name} has a leap rule but no leap days. Give it leap days, like "${name}, ${m.days}, 1, ${rule}".`); m.leapRule = textToRule(rule, name); }
      if (week) {
        m.week = week.replace(/^week\s+/i, '').split('/').map(x => x.trim()).filter(Boolean);
        if (!m.week.length) throw new Error(`${name}: give the days of its week after "week", like "week Firstday / Secondday / Thirdday".`);
      }
      // week names have no field of their own here, so a month keeps the ones it had under the same name
      const was = (base.months || []).find(o => o.name === name);
      if (was && was.weeks) m.weeks = was.weeks;
      return m;
    });
    if (!c.months.length) throw new Error('Add at least one month');
    const every = Number(v.leap_every);
    c.leap = every > 0 ? { every, skip: Number(v.leap_skip) || 0, unskip: Number(v.leap_unskip) || 0 } : null;
    c.hemisphere = v.cal_hemisphere; c.seasons = seasons;
    if (v.season_mode === 'length') { c.seasonMode = 'length'; c.seasonStart = Math.trunc(Number(v.season_start)) || 0; } else { delete c.seasonMode; delete c.seasonStart; }
    // both are off unless ticked, and a calendar without them keeps no key for either
    if (v.week_reset && c.weekdays.length) c.weekReset = true; else delete c.weekReset;
    if (v.no_year_zero) c.noYearZero = true; else delete c.noYearZero;
    if (v.season_tint) c.seasonTint = true; else delete c.seasonTint;
    if (v.clock_face) c.clockFace = true; else delete c.clockFace;
    if (v.month_numbers) c.monthNumbers = true; else delete c.monthNumbers;
    if (v.day_of_year) c.dayOfYear = true; else delete c.dayOfYear;
    c.cycles = lines(v.cycles || '').map(([name, start, ...names]) => {
      names = names.filter(Boolean);
      if (start === undefined || start === '' || !Number.isFinite(Number(start))) throw new Error(`Cycle "${name}" needs a first year after its name, like "${name}, 1, Rat, Ox, Tiger".`);
      if (names.length < 2) throw new Error(`Cycle "${name}" needs at least two names after its first year.`);
      return { name, start: Math.trunc(Number(start)), names };
    });
    if (!c.cycles.length) delete c.cycles;
    // after the color, "erratic" wobbles the cycle and "red moon" makes it Glorantha's Red Moon (phases by weekday and region)
    c.moons = lines(v.moons).map(([name, cycle, ref, bright, color, ...flags]) => ({ name, cycle: Number(cycle) || 28, ref: Number(ref) || 0, brightness: bright === undefined ? 1 : Number(bright), color: color || '#e8e4d8',
      erratic: flags.some(f => /err/i.test(f)), ...(flags.some(f => /red\s*moon/i.test(f)) ? { kind: 'red_moon' } : {}),
      // "hidden" keeps the moon from players; "shadow #223344" colours its dark side
      ...(flags.some(f => /^hidden$/i.test(f)) ? { hidden: true } : {}),
      ...(flags.map(f => /^shadow\s+(#[0-9a-f]{6})$/i.exec(f)).filter(Boolean).slice(0, 1).map(m => ({ shadow: m[1].toLowerCase() }))[0] || {}),
      ...moonShape(name, flags) }));
    c.shiftNames = v.shiftNames.split(',').map(x => x.trim()).slice(0, 4);
    c.eras = lines(v.eras).map(([name, abbr, start, kind]) => {
      if (!Number.isFinite(Number(start)) || start === undefined || start === '') throw new Error(`Era "${name}" needs a first year`);
      const e = { name, abbr: abbr || '', start: Number(start) };
      if (/restart/i.test(kind || '')) e.restart = true;
      if (/before/i.test(kind || '')) e.before = true;
      return e;
    });
    if (c.eras.filter(e => e.before).length > 1) throw new Error('Only one era can count the years before');
    if (!c.eras.length) delete c.eras;
    return c;
  }

  const CalendarText = { calToText, textToCal, ruleToText, textToRule };
  if (typeof module !== 'undefined' && module.exports) module.exports = CalendarText;
  else root.CalendarText = CalendarText;
})(typeof window !== 'undefined' ? window : globalThis);
