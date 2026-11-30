// A month with a week of its own: its own day names and length, starting on its first weekday, while the calendar's
// week waits and carries on after it.
const { test, expect } = require("@playwright/test");
const path = require("path");
const Engine = require(path.join(__dirname, "..", "..", "static", "engine.js"));
const { calToText, textToCal } = require(path.join(__dirname, "..", "..", "static", "calendar-text.js"));
const { watchErrors, expectNoErrors, person, signIn, approve, api } = require("./helpers");

// three 10-day months under a 4-day week; the middle one counts a 3-day week of its own
const CAL = {
  epochYear: 1, weekdays: ["Ash", "Birch", "Cedar", "Dogwood"],
  months: [{ name: "Thaw", days: 10 }, { name: "Revel", days: 10, week: ["Feast", "Dance", "Rest"] }, { name: "Fall", days: 10 }],
  seasons: [],
};
const fresh = (extra = {}) => Engine.prep(JSON.parse(JSON.stringify({ ...CAL, ...extra })));

test("engine: a month's own week runs inside it, and the calendar's week carries on after", () => {
  const c = fresh();
  const names = (from, n) => Array.from({ length: n }, (_, i) => Engine.weekdayName(c, from + i));
  expect(names(0, 10)).toEqual(["Ash", "Birch", "Cedar", "Dogwood", "Ash", "Birch", "Cedar", "Dogwood", "Ash", "Birch"]);
  // Revel starts on its first weekday and counts in threes
  expect(names(10, 10)).toEqual(["Feast", "Dance", "Rest", "Feast", "Dance", "Rest", "Feast", "Dance", "Rest", "Feast"]);
  // Fall picks the calendar's week up where Thaw left it
  expect(names(20, 4)).toEqual(["Cedar", "Dogwood", "Ash", "Birch"]);
  expect(Engine.weekday(c, 13)).toBe(0);
  expect(Engine.monthWeek(c, 1)).toEqual(["Feast", "Dance", "Rest"]);
  expect(Engine.monthWeek(c, 0)).toEqual(CAL.weekdays);
  // the next year carries on too: 20 days of the calendar's week a year
  expect(Engine.weekdayName(c, 30)).toBe("Ash");
  expect(Engine.fmtDate(c, 11)).toBe("Dance, 2 Revel 1");
  // weeks stop at the month's edges
  expect(Engine.weekBounds(c, 9)).toEqual({ from: 8, to: 9 });
  expect(Engine.weekBounds(c, 10)).toEqual({ from: 10, to: 12 });
  expect(Engine.weekBounds(c, 19)).toEqual({ from: 19, to: 19 });
  expect(Engine.weekBounds(c, 21)).toEqual({ from: 20, to: 21 });
  expect(Engine.weekBounds(c, 23)).toEqual({ from: 22, to: 25 });
  // a holiday on the nth weekday of the month counts that month's week
  const h = { name: "Second Dance", rule: { type: "nth_weekday", month: 1, weekday: 1, n: 2 } };
  expect(Array.from({ length: 30 }, (_, d) => d).filter(d => Engine.holidayActive(c, h, d))).toEqual([14]);
  expect(Engine.maxWeekdaysInMonth(c)).toBe(4);
  // a calendar with no week of its own can still give one month a week
  const bare = fresh({ weekdays: [] });
  expect(Engine.weekdayName(bare, 3)).toBe("");
  expect(Engine.weekdayName(bare, 12)).toBe("Rest");
  expect(Engine.weekBounds(bare, 3)).toEqual({ from: 3, to: 9 });
  expect(Engine.weekBounds(bare, 14)).toEqual({ from: 13, to: 15 });
});

test("engine: other calendars keep their weeks as they were", () => {
  for (const key of ["gregorian", "harptos", "glorantha", "warhammer"].filter(k => Engine.PRESETS[k])) {
    const c = Engine.prep(JSON.parse(JSON.stringify(Engine.PRESETS[key].calendar)));
    const start = Engine.toAbs(c, c.epochYear + 3, 0, 1);
    for (let d = start; d < start + 400; d += 37) {
      const b = Engine.weekBounds(c, d);
      expect(b.from).toBeLessThanOrEqual(d);
      expect(b.to).toBeGreaterThanOrEqual(d);
      expect(Engine.weekBounds(c, b.to + 1).from).toBe(b.to + 1);
      const counted = Array.from({ length: b.to - b.from + 1 }, (_, i) => Engine.weekday(c, b.from + i)).filter(x => x !== null);
      if (c.weekdays.length) expect(counted.length).toBeLessThanOrEqual(c.weekdays.length);
    }
  }
});

test("the months box reads and writes a month's own week", () => {
  const t = calToText(CAL);
  expect(t.months.split("\n")).toEqual(["Thaw, 10, 0", "Revel, 10, 0, week Feast / Dance / Rest", "Fall, 10, 0"]);
  const form = { cal_name: "", epochYear: "1", yearSuffix: "", weekdayOffset: "0", dateFormat: "", hoursPerDay: "24", cal_lighting: "", leap_every: "0", leap_skip: "0",
    leap_unskip: "0", cal_hemisphere: "north", ...t };
  expect(textToCal(form, CAL, []).months).toEqual(CAL.months);
  expect(() => textToCal({ ...form, months: "Thaw, 10, 0, week /" }, CAL, [])).toThrow(/days of its week/);
  // a festival month marked to keep the weekday is still read as that
  expect(textToCal({ ...form, months: "Thaw, 10, 0\nYule, 2, 0, festival weekday" }, CAL, []).months[1]).toMatchObject({ intercalary: true, keepWeekday: true });
});

test("the calendar shows a month's own week in the month, week, list and year views", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Maren");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const r = await api(page, "campaign_create", {
    name: `Weeks ${gm.id}`, description: "", current_shift: 44, calendar: { ...CAL, months: CAL.months.map(({ week, ...m }) => m) },
    settings: {}, regions: [{ name: "Home", settings: { climate: "temperate" }, current: true }], holidays: [],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const cid = r.json.id;

  // give Revel its week in Settings
  await page.goto(`./#/c/${cid}/settings/calendar`);
  await page.locator('textarea[name="months"]').fill("Thaw, 10, 0\nRevel, 10, 0, week Feast / Dance / Rest\nFall, 10, 0");
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();

  // the clock is on day 11, the 2nd of Revel: a Dance
  await page.goto(`./#/c/${cid}/calendar`);
  await expect(page.getByRole("heading", { name: "Revel 1" })).toBeVisible();
  await expect(page.locator(".grid-head > div")).toHaveText(["Fea", "Dan", "Res"]);
  await expect(page.locator(".grid .daycell")).toHaveCount(10);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-own-week.png` });
  // the month before has the calendar's four days, ending part way through a week
  await page.getByRole("button", { name: "◀", exact: true }).click();
  await expect(page.locator(".grid-head > div")).toHaveText(["Ash", "Bir", "Ced", "Dog"]);
  await page.getByRole("button", { name: "Today" }).click();
  // the list names each day by the month's week
  await page.getByRole("group", { name: "Month layout" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".mlrow .ml-wd").first()).toHaveText("Feast");
  await expect(page.locator(".mlrow .ml-wd").nth(4)).toHaveText("Dance");
  await page.getByRole("group", { name: "Month layout" }).getByRole("button", { name: "Grid" }).click();
  // the week view shows the three days of Revel's first week, then steps to the next three
  await page.getByRole("group", { name: "Calendar view" }).getByRole("button", { name: "Week" }).click();
  await expect(page.locator(".weekrow")).toHaveCount(3);
  await expect(page.locator(".weekrow").first()).toContainText("Feast, 1 Revel 1");
  await page.getByRole("button", { name: "▶", exact: true }).click();
  await expect(page.locator(".weekrow").first()).toContainText("Feast, 4 Revel 1");
  // the year view gives Revel three columns and the others four
  await page.getByRole("group", { name: "Calendar view" }).getByRole("button", { name: "Year" }).click();
  await expect(page.locator(".ymonth").nth(1).locator(".ygrid-head > span")).toHaveText(["Fe", "Da", "Re"]);
  await expect(page.locator(".ymonth").nth(0).locator(".ygrid-head > span")).toHaveCount(4);

  // a holiday on a weekday of Revel picks from Revel's days
  await page.goto(`./#/c/${cid}/holidays`);
  await page.getByRole("button", { name: "+ New holiday" }).click();
  const form = page.locator("form.card").filter({ hasText: "New holiday" });
  await form.locator("input[name=name]").fill("Second Dance");
  await form.locator("select[name=type]").selectOption("nth_weekday");
  await expect(form.locator("select[name=weekday] option")).toHaveText(["Ash", "Birch", "Cedar", "Dogwood"]);
  await form.locator("select[name=month]").selectOption({ label: "Revel" });
  await expect(form.locator("select[name=weekday] option")).toHaveText(["Feast", "Dance", "Rest"]);
  await form.locator("select[name=weekday]").selectOption({ label: "Dance" });
  await form.locator("select[name=n]").selectOption("2");
  await form.getByRole("button", { name: "Save holiday" }).click();
  await expect(page.locator(".listrow").filter({ hasText: "Second Dance" })).toContainText("Every year: 2nd Dance of Revel");
  expectNoErrors(errors);
});
