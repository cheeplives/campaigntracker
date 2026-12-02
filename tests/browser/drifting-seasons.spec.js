// Seasons set by length, which follow one another in a round of their own and so drift across the years.
const { test, expect } = require("@playwright/test");
const path = require("path");
const Engine = require(path.join(__dirname, "..", "..", "static", "engine.js"));
const { watchErrors, expectNoErrors, person, signIn, approve, api } = require("./helpers");

// a 120-day year with a 100-day round of seasons: each year the seasons come 20 days earlier
const CAL = {
  epochYear: 1, weekdays: ["One", "Two", "Three", "Four", "Five"],
  months: ["Thaw", "High", "Fall", "Deep"].map(name => ({ name, days: 30 })),
  seasonMode: "length", seasonStart: 0,
  seasons: [
    { name: "Spring", type: "spring", month: 0, day: 1, length: 25, sunrise: "06:00", sunset: "18:00" },
    { name: "Summer", type: "summer", month: 1, day: 1, length: 25, sunrise: "04:00", sunset: "20:00" },
    { name: "Autumn", type: "autumn", month: 2, day: 1, length: 25, sunrise: "06:00", sunset: "18:00" },
    { name: "Winter", type: "winter", month: 3, day: 1, length: 25, sunrise: "08:00", sunset: "16:00" }],
};
const fresh = (extra = {}) => Engine.prep(JSON.parse(JSON.stringify({ ...CAL, ...extra })));

test("engine: seasons by length follow their own round and drift against the year", () => {
  const c = fresh();
  expect(Engine.seasonsDrift(c)).toBe(true);
  const name = d => Engine.season(c, d).name;
  expect([0, 24, 25, 49, 50, 75, 99, 100, 124].map(name)).toEqual(["Spring", "Spring", "Summer", "Summer", "Autumn", "Winter", "Winter", "Spring", "Spring"]);
  // the first day of year 2 is day 120: twenty days into spring's second round
  expect(Engine.seasonSpan(c, 120)).toEqual({ index: 0, from: 100, to: 125 });
  // days before the round's first day count back through it
  expect(name(-1)).toBe("Winter");
  // the year's season starts are where the round puts them: spring twice in year 1
  expect(Engine.seasonStarts(c, 1).map(x => [x.s.name, x.doy])).toEqual([["Spring", 0], ["Summer", 25], ["Autumn", 50], ["Winter", 75], ["Spring", 100]]);
  expect(Engine.seasonStarts(c, 2).map(x => [x.s.name, x.month, x.day])).toEqual([["Summer", 0, 6], ["Autumn", 1, 1], ["Winter", 1, 26], ["Spring", 2, 21], ["Summer", 3, 16]]);
  // months show the seasons as they fall that year
  expect(Engine.monthSeasons(c, 1)[0].seasons).toEqual([{ name: "Spring", type: "spring", from: 1, to: 25 }, { name: "Summer", type: "summer", from: 26, to: 30 }]);
  expect(Engine.monthSeasons(c, 2)[0].seasons[0]).toMatchObject({ name: "Spring", from: 1, to: 5 });
  // a start day moves the whole round
  expect(Engine.season(fresh({ seasonStart: 10 }), 9).name).toBe("Winter");
  expect(Engine.season(fresh({ seasonStart: 10 }), 10).name).toBe("Spring");
});

test("engine: lengths may be fractions, and the other hemisphere and the sun follow the round", () => {
  // a round of 91.25 days a season: the starts creep a quarter day a round
  const c = fresh({ seasons: CAL.seasons.map(s => ({ ...s, length: 91.25 })) });
  expect(Engine.seasonRound(c)).toBe(365);
  expect([91, 92, 182, 183].map(d => Engine.season(c, d).name)).toEqual(["Spring", "Summer", "Summer", "Autumn"]);
  const d = fresh();
  // the other hemisphere has the opposite season, and the sun half a round away
  expect(Engine.season(d, 30, "south")).toEqual({ name: "Winter", type: "winter" });
  expect(Engine.sunTimes(d, 25).daylight).toBe(16);
  expect(Engine.sunTimes(d, 75).daylight).toBe(8);
  expect(Engine.sunTimes(d, 25, "south").daylight).toBe(8);
  expect(Engine.sunTimes(d, 125).daylight).toBe(16);
  // between two starts the times blend
  expect(Engine.sunTimes(d, 37.5).daylight).toBeCloseTo(14, 9);
  // the longest day moves with the round
  const longest = y => Engine.sunEvents(d, y).filter(e => e.kind === "longest").map(e => e.day - Engine.yearStart(d, y));
  expect(longest(1)).toEqual([25]);
  expect(longest(2)).toEqual([5]);
  // the weather takes the drifting season's climate
  const region = { id: 1, settings: { climate: "koppen:Dfb" } };
  expect(Engine.yearProfile(d, region, 2).days[0].type).toBe("spring");
  expect(Engine.yearProfile(d, region, 2).days[5].type).toBe("summer");
});

test("engine: without lengths on every season, the dates are used as before", () => {
  const some = fresh({ seasons: CAL.seasons.map((s, i) => (i ? s : { ...s, length: 0 })) });
  expect(Engine.seasonsDrift(some)).toBe(false);
  expect(Engine.season(some, 100).name).toBe("Winter");
  const dated = fresh({ seasonMode: undefined });
  expect(Engine.seasonsDrift(dated)).toBe(false);
  expect(Engine.season(dated, 130).name).toBe("Spring");
});

test("a GM sets the seasons by length in Settings, and the calendar follows them year by year", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Maren");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const { seasonMode, seasonStart, ...dated } = CAL;
  const r = await api(page, "campaign_create", {
    name: `Drift ${gm.id}`, description: "", current_shift: 8, calendar: { ...dated, seasons: CAL.seasons.map(({ length, ...s }) => s) },
    settings: {}, regions: [{ name: "Home", settings: { climate: "temperate" }, current: true }], holidays: [],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const cid = r.json.id;

  await page.goto(`./#/c/${cid}/settings/calendar`);
  const ed = page.locator(".seasoned");
  // by date: the month and day show, the lengths don't
  await expect(ed.locator('[data-k="month"]').first()).toBeVisible();
  await expect(ed.locator('[data-k="length"]').first()).toBeHidden();
  await ed.locator('select[name="season_mode"]').selectOption("length");
  await expect(ed.locator('[data-k="month"]').first()).toBeHidden();
  await expect(ed.locator(".season-drift-note")).toHaveText("Give every season a length in days.");
  // saving without the lengths is refused, in words
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Every season needs a length in days")).toBeVisible();
  for (const box of await ed.locator('[data-k="length"]').all()) await box.fill("25");
  await expect(ed.locator(".season-drift-note")).toContainText("One round of seasons is 100 days and the year averages 120. The seasons come 20 days earlier each year.");
  // the table of months follows as the lengths are typed: Thaw has spring to the 25th, then summer
  await expect(ed.locator(".seasonmap tr").first()).toContainText("Spring 1–25");
  await expect(ed.locator(".seasonmap tr").first()).toContainText("Summer 26–30");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-drift-settings.png`, fullPage: true });
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();
  const cal = (await api(page, "campaign", undefined, cid)).json.campaign.calendar;
  expect(cal).toMatchObject({ seasonMode: "length", seasonStart: 0 });
  expect(cal.seasons.map(s => s.length)).toEqual([25, 25, 25, 25]);

  // year 1's first month has spring to the 25th; a year on, summer begins on the 6th
  await page.goto(`./#/c/${cid}/calendar`);
  await expect(page.locator(".seasonline")).toContainText("Summer begins on day 26");
  // one month at a time, each waited for, so no click lands on a month that is being redrawn
  for (const month of ["High 1", "Fall 1", "Deep 1", "Thaw 2"]) {
    await page.getByRole("button", { name: "▶", exact: true }).click();
    await expect(page.getByRole("heading", { name: month })).toBeVisible();
  }
  await expect(page.locator(".seasonline")).toContainText("Summer begins on day 6");

  // back to dates: the lengths are kept on the seasons but no longer used
  await page.goto(`./#/c/${cid}/settings/calendar`);
  await expect(page.locator('.seasoned select[name="season_mode"]')).toHaveValue("length");
  await page.locator('.seasoned select[name="season_mode"]').selectOption("");
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();
  const back = (await api(page, "campaign", undefined, cid)).json.campaign.calendar;
  expect(back.seasonMode).toBeUndefined();
  expectNoErrors(errors);
});
