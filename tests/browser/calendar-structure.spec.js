// Calendar structure beyond one leap rule: a month with a leap rule of its own, a month only some years have, weeks
// that start again each month, cycles of years, a calendar without a year 0, and the figures the editor shows.
const { test, expect } = require("@playwright/test");
const path = require("path");
const Engine = require(path.join(__dirname, "..", "..", "static", "engine.js"));
const { calToText, textToCal } = require(path.join(__dirname, "..", "..", "static", "calendar-text.js"));
const { watchErrors, expectNoErrors, person, signIn, approve, api, makeCampaign } = require("./helpers");

const fresh = cal => Engine.prep(JSON.parse(JSON.stringify(cal)));
const form = (boxes, extra = {}) => ({ cal_name: "Reckoning", epochYear: "1", yearSuffix: "", weekdayOffset: "0", dateFormat: "",
  hoursPerDay: "24", cal_lighting: "", leap_every: "0", leap_skip: "0", leap_unskip: "0", cal_hemisphere: "north", ...boxes, ...extra });

test("months with leap rules of their own: several leap days on different counts", () => {
  const cal = fresh({ epochYear: 1, weekdays: ["A", "B", "C", "D", "E", "F", "G"], leap: { every: 4, skip: 0, unskip: 0 },
    months: [{ name: "One", days: 30, leapDays: 1 }, { name: "Two", days: 30, leapDays: 2, leapRule: [{ every: 10, offset: 3 }] }, { name: "Three", days: 30 }] });
  expect([1, 3, 4, 8, 13, 20, 23].map(y => Engine.yearLength(cal, y))).toEqual([90, 92, 91, 91, 92, 91, 92]);
  expect(Engine.monthLength(cal, 3, 0)).toBe(30);
  expect(Engine.monthLength(cal, 3, 1)).toBe(32);
  expect(Engine.monthLength(cal, 4, 0)).toBe(31);
  // every day is its own date, in order, and the weekday never skips
  let last = null;
  const wrong = [];
  for (let d = -5000; d < 20000; d++) {
    const p = Engine.fromAbs(cal, d), w = Engine.weekday(cal, d);
    if (Engine.toAbs(cal, p.year, p.month, p.day) !== d || (last !== null && w !== (last + 1) % 7)) wrong.push(d);
    last = w;
  }
  expect(wrong).toEqual([]);
  expect(Engine.calendarStats(cal)).toMatchObject({ period: 20, minYear: 90, maxYear: 92, avgYear: 90.45 });
});

test("a month only some years have", () => {
  // a 19-year round with seven long years, like a lunisolar calendar
  const rule = [3, 6, 8, 11, 14, 17, 0].map(offset => ({ every: 19, offset }));
  const months = Array.from({ length: 12 }, (_, i) => ({ name: `M${i + 1}`, days: i % 2 ? 29 : 30 }));
  months.splice(6, 0, { name: "Second Sixth", days: 0, leapDays: 30, leapRule: rule });
  const cal = fresh({ epochYear: 1, weekdays: [], months });
  expect([1, 2, 3, 6, 8, 19, 22].map(y => Engine.yearLength(cal, y))).toEqual([354, 354, 384, 384, 384, 384, 384]);
  expect(Engine.fmtDate(cal, Engine.toAbs(cal, 3, 6, 30))).toBe("30 Second Sixth 3");
  // in a short year the day after the sixth month's last is the seventh month's first
  expect(Engine.fmtDate(cal, Engine.toAbs(cal, 2, 5, 29) + 1)).toBe("1 M7 2");
  const st = Engine.calendarStats(cal);
  expect(st.period).toBe(19);
  expect(st.monthsPerYear).toBeCloseTo(12 + 7 / 19, 9);
});

test("leap rules that never line up are refused with a reason", () => {
  expect(() => fresh({ months: [{ name: "A", days: 30, leapDays: 1, leapRule: [{ every: 9973 }, { every: 9967 }] }] })).toThrow(/too long to work out/);
});

test("every month starts on the first weekday", () => {
  const cal = fresh({ epochYear: 1, weekReset: true, weekdays: ["A", "B", "C", "D", "E", "F", "G"],
    months: [{ name: "One", days: 30 }, { name: "Feast", days: 1, intercalary: true }, { name: "Two", days: 30 }] });
  expect(Engine.weekday(cal, Engine.toAbs(cal, 1, 0, 1))).toBe(0);
  expect(Engine.weekday(cal, Engine.toAbs(cal, 1, 0, 30))).toBe(1);
  expect(Engine.weekday(cal, Engine.toAbs(cal, 1, 1, 1))).toBeNull();
  expect(Engine.weekday(cal, Engine.toAbs(cal, 1, 2, 1))).toBe(0);
  expect(Engine.weekday(cal, Engine.toAbs(cal, 7, 2, 9))).toBe(1);
});

test("cycles name the years, and {C} puts them in a date", () => {
  const cal = fresh({ epochYear: 1, weekdays: [], dateFormat: "{d} {M} {Y}, {C}", months: [{ name: "One", days: 30 }],
    cycles: [{ name: "Zodiac", start: 4, names: ["Rat", "Ox", "Tiger"] }] });
  expect([3, 4, 5, 6, 7, -2].map(y => Engine.cyclesOf(cal, y)[0].value)).toEqual(["Tiger", "Rat", "Ox", "Tiger", "Rat", "Rat"]);
  expect(Engine.fmtDate(cal, Engine.toAbs(cal, 5, 0, 2))).toBe("2 One 5, Ox");
});

test("a calendar with no year 0", () => {
  const cal = fresh({ epochYear: 1, weekdays: [], noYearZero: true, yearSuffix: "AR", months: [{ name: "One", days: 30 }] });
  expect([2, 1, 0, -1].map(y => Engine.yearLabel(cal, y))).toEqual(["2 AR", "1 AR", "-1 AR", "-2 AR"]);
  expect([2, 1, -1, -2].map(n => Engine.yearFromNumber(cal, n))).toEqual([2, 1, 0, -1]);
  // an era that counts the years before is left as it was
  const eras = fresh({ epochYear: 1, weekdays: [], noYearZero: true, months: [{ name: "One", days: 30 }], eras: [{ name: "Before", abbr: "BR", start: 1, before: true }] });
  expect(Engine.yearLabel(eras, 0)).toBe("1 BR");
});

test("the Settings boxes read and write leap rules and cycles", () => {
  const cal = { weekdays: ["A", "B"], weekReset: true, noYearZero: true,
    months: [{ name: "One", days: 30, leapDays: 1, leapRule: [{ every: 4, skip: 100, unskip: 400 }] },
      { name: "Extra", days: 0, leapDays: 30, intercalary: true, leapRule: [{ every: 19, offset: 3 }, { every: 19, offset: 6 }] }, { name: "Two", days: 30 }],
    cycles: [{ name: "Zodiac", start: 1900, names: ["Rat", "Ox", "Tiger"] }] };
  const t = calToText(cal);
  expect(t.months.split("\n")).toEqual(["One, 30, 1, every 4 except 100 unless 400", "Extra, 0, 30, festival, every 19 from 3 or every 19 from 6", "Two, 30, 0"]);
  expect(t.cycles).toBe("Zodiac, 1900, Rat, Ox, Tiger");
  const back = textToCal(form(t, { week_reset: true, no_year_zero: true }), cal, []);
  expect(back.months).toEqual(cal.months);
  expect(back.cycles).toEqual(cal.cycles);
  expect(back.weekReset).toBe(true);
  expect(back.noYearZero).toBe(true);
  // unticked, and with the box emptied, nothing of them is left
  const off = textToCal(form({ ...t, cycles: "" }), cal, []);
  expect("weekReset" in off || "noYearZero" in off || "cycles" in off).toBe(false);
  // "from" takes any year the rule picks
  expect(textToCal(form({ ...t, months: "One, 30, 1, every 19 from 22" }), cal, []).months[0].leapRule).toEqual([{ every: 19, offset: 3 }]);
  expect(() => textToCal(form({ ...t, months: "One, 30, 1, every now and then" }), cal, [])).toThrow(/can't read the leap rule/);
  expect(() => textToCal(form({ ...t, months: "One, 30, 0, every 4" }), cal, [])).toThrow(/has a leap rule but no leap days/);
  expect(() => textToCal(form({ ...t, months: "One, 30, 1, sometimes" }), cal, [])).toThrow(/can't read "sometimes"/);
  expect(() => textToCal(form({ ...t, cycles: "Zodiac, Rat, Ox" }), cal, [])).toThrow(/needs a first year/);
});

test("Settings: the calendar editor shows the figures, and the calendar shows the cycle and month-start weeks", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Rowan");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Structure ${gm.id}`); // two months of 30 days, a week of five, year 1

  await page.goto(`./#/c/${cid}/settings/calendar`);
  const stats = page.locator(".cal-stats"), note = page.locator(".leap-note");
  await expect(stats).toContainText("Average year: 60 days.");
  await expect(stats).toContainText("Weeks in a year: 12 of 5 days.");
  await page.locator('textarea[name="months"]').fill("Firstmonth, 30, 1, every 4\nLeapmonth, 0, 10, every 3\nLastmonth, 33, 0");
  await expect(stats).toContainText("Average year: 66.5833 days (63 to 74).");
  await expect(stats).toContainText("The leap pattern repeats every 12 years.");
  await expect(note).toContainText("Firstmonth gets +1 in 4, 8, 12, 16");
  await expect(note).toContainText("Leapmonth (10 days) comes in 3, 6, 9, 12");
  await page.locator('input[name="week_reset"]').check();
  await page.locator('textarea[name="cycles"]').fill("Zodiac, 1, Rat, Ox, Tiger");
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();

  const { json } = await api(page, "campaign", undefined, cid);
  expect(json.campaign.calendar.weekReset).toBe(true);
  expect(json.campaign.calendar.months[1].leapRule).toEqual([{ every: 3 }]);
  expect(json.campaign.calendar.cycles).toEqual([{ name: "Zodiac", start: 1, names: ["Rat", "Ox", "Tiger"] }]);
  await expect(page.locator('textarea[name="months"]')).toHaveValue("Firstmonth, 30, 1, every 4\nLeapmonth, 0, 10, every 3\nLastmonth, 33, 0");

  await page.goto(`./#/c/${cid}/calendar`);
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.locator(".cycleline")).toContainText("Zodiac: Rat");
  // Firstmonth has 30 days and the week 5; with 33 in a month the next would start midweek, but here each starts on the first weekday
  await page.getByRole("button", { name: "▶" }).click();
  await expect(page.locator(".calbar h2")).toContainText("Lastmonth");
  await expect(page.locator(".grid .daycell").first()).not.toHaveClass(/empty/);
  await page.getByRole("button", { name: "▶" }).click();
  await expect(page.locator(".calbar h2")).toContainText("Firstmonth 2");
  await expect(page.locator(".grid .daycell").first()).not.toHaveClass(/empty/);
  await expect(page.locator(".cycleline")).toContainText("Zodiac: Ox");
  // year 2 has no Leapmonth, year 3 has
  await page.getByRole("button", { name: "Year", exact: true }).click();
  await expect(page.locator(".ymonth")).toHaveCount(2);
  await page.getByRole("button", { name: "▶" }).click();
  await expect(page.locator(".ymonth")).toHaveCount(3);
  expectNoErrors(errors);
});

test("numbered months and days of the year, and the calendar prints on its own", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Sorrel");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Numbers ${gm.id}`);
  await page.goto(`./#/c/${cid}/settings/calendar`);
  await page.locator('input[name="month_numbers"]').check();
  await page.locator('input[name="day_of_year"]').check();
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();

  await page.goto(`./#/c/${cid}/calendar`);
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: "▶" }).click();
  await expect(page.locator(".calbar h2")).toHaveText("2. Secondmonth 1");
  // the 5th of the second month is day 35 of the year
  await expect(page.locator('a.daycell[href$="/day/34"] .dc-doy')).toHaveText("35");

  // Print leaves the title and the days: the tabs, the campaign bar and the buttons are not printed
  await page.evaluate(() => { window.print = () => { window.printed = document.body.classList.contains("print-calendar"); window.dispatchEvent(new Event("afterprint")); }; });
  await page.getByRole("button", { name: "Print", exact: true }).click();
  expect(await page.evaluate(() => window.printed)).toBe(true);
  await expect(page.locator("body")).not.toHaveClass(/print-calendar/);
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => document.body.classList.add("print-calendar"));
  await expect(page.locator(".calbar h2")).toBeVisible();
  await expect(page.locator('a.daycell[href$="/day/34"]')).toBeVisible();
  for (const hidden of ["nav.tabs", ".nowbar", ".topbar", ".calbar .seg"]) await expect(page.locator(hidden).first()).toBeHidden();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  expectNoErrors(errors);
});

test("a random calendar: the same seed gives the same one, and every one works as a calendar", () => {
  expect(Engine.randomCalendar(7)).toEqual(Engine.randomCalendar(7));
  expect(Engine.randomCalendar(7).calendar.months).not.toEqual(Engine.randomCalendar(8).calendar.months);
  for (let seed = 0; seed < 200; seed++) {
    const p = Engine.randomCalendar(seed), c = fresh(p.calendar);
    expect(c.months.length).toBeGreaterThanOrEqual(8);
    expect(new Set([...c.months.map(m => m.name), ...c.weekdays, ...c.moons.map(m => m.name)]).size).toBe(c.months.length + c.weekdays.length + c.moons.length);
    const d = Engine.toAbs(c, p.start.year, p.start.month, p.start.day);
    expect(Engine.fromAbs(c, d)).toMatchObject({ year: p.start.year, month: 0, day: 1 });
    expect(Engine.season(c, d).name).toBeTruthy();
    expect(Engine.sunEvents(c, p.start.year).map(e => e.kind).sort()).toEqual(["equinox_falling", "equinox_rising", "longest", "shortest"]);
  }
});

test("the new-campaign form rolls a random calendar and starts a campaign on it", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Tansy");
  await signIn(page, gm);
  await approve(browser, gm.email);
  await page.goto("./#/new");
  await page.getByRole("button", { name: "Roll a random calendar" }).click();
  const sel = page.locator("select[name=preset]");
  await expect(sel.locator("option:checked")).toHaveText(/^Random: .+ Reckoning$/);
  const first = await sel.locator("option:checked").textContent();
  // again rolls another, and keeps only the one option
  await page.getByRole("button", { name: "Roll a random calendar" }).click();
  await expect(sel.locator("option[value=random]")).toHaveCount(1);
  const label = await sel.locator("option:checked").textContent();
  await page.locator("input[name=name]").fill(`Random ${gm.id}`);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/#\/c\/\d+/);
  const cid = Number(/#\/c\/(\d+)/.exec(page.url())[1]);
  const { json } = await api(page, "campaign", undefined, cid);
  expect(`Random: ${json.campaign.calendar.name}`).toBe(label);
  expect(json.campaign.calendar.moons.length).toBeGreaterThan(0);
  expect(first).toMatch(/Reckoning/);
  expectNoErrors(errors);
});
