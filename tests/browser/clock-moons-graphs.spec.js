// A second round from the calendar backlog: holidays limited to a cycle's year, the spans of the day a clock face
// draws, moons with coarser or hand-written phases, and a region's year of temperature, rain, snow and daylight.
const { test, expect } = require("@playwright/test");
const path = require("path");
const Engine = require(path.join(__dirname, "..", "..", "static", "engine.js"));
const { calToText, textToCal } = require(path.join(__dirname, "..", "..", "static", "calendar-text.js"));
const { watchErrors, expectNoErrors, person, signIn, approve, api } = require("./helpers");

const CAL = {
  epochYear: 1, weekdays: ["One", "Two", "Three", "Four", "Five"],
  months: ["Thaw", "High", "Fall", "Deep"].map(name => ({ name, days: 30 })),
  seasons: [
    { name: "Spring", type: "spring", month: 0, day: 1, sunrise: "06:00", sunset: "18:00" },
    { name: "Summer", type: "summer", month: 1, day: 1, sunrise: "04:00", sunset: "20:00" },
    { name: "Autumn", type: "autumn", month: 2, day: 1, sunrise: "06:00", sunset: "18:00" },
    { name: "Winter", type: "winter", month: 3, day: 1, sunrise: "08:00", sunset: "16:00" }],
  moons: [{ name: "Pale", cycle: 28, ref: 0, brightness: 1, color: "#e8e4d8" }],
  cycles: [{ name: "Zodiac", start: 1, names: ["Rat", "Ox", "Tiger"] }],
};
const fresh = (extra = {}) => Engine.prep(JSON.parse(JSON.stringify({ ...CAL, ...extra })));

test("engine: a holiday limited to a cycle's year falls only in those years", () => {
  const c = fresh();
  // years 1, 4, 7 are Rat; 2, 5 Ox; 3, 6 Tiger
  const h = { name: "Ox Fair", rule: { type: "fixed", month: 0, day: 5, cycle: 0, cycle_at: 1 } };
  const on = y => Engine.holidayActive(c, h, Engine.toAbs(c, y, 0, 5));
  expect([1, 2, 3, 4, 5, 6, 8].map(on)).toEqual([false, true, false, false, true, false, true]);
  // it works with the other limits, and a cycle the calendar no longer has never matches
  const limited = { name: "Ox Fair", rule: { ...h.rule, from_year: 4 } };
  expect([2, 5].map(y => Engine.holidayActive(c, limited, Engine.toAbs(c, y, 0, 5)))).toEqual([false, true]);
  expect(Engine.holidayActive(fresh({ cycles: [] }), h, Engine.toAbs(c, 2, 0, 5))).toBe(false);
  // every N days and moon phases take the limit too
  const market = { name: "Market", rule: { type: "every_n", start: 0, interval: 10, cycle: 0, cycle_at: 0 } };
  expect([0, 10, 120, 130, 360].map(d => Engine.holidayActive(c, market, d))).toEqual([true, true, false, false, true]);
});

test("engine: the part of the day each shift or hour covers", () => {
  const four = fresh(), two = fresh({ timeMode: "shifts2" }), hours = fresh({ timeMode: "hours" }), ten = fresh({ timeMode: "hours", hoursPerDay: 10 });
  expect([0, 1, 2, 3].map(s => Engine.slotSpan(four, s))).toEqual([[6, 12], [12, 18], [18, 24], [0, 6]]);
  // Day is the light half and Night the dark half, which runs past midnight
  expect([0, 1].map(s => Engine.slotSpan(two, s))).toEqual([[6, 18], [18, 30]]);
  expect([0, 7, 23].map(s => Engine.slotSpan(hours, s))).toEqual([[0, 1], [7, 8], [23, 24]]);
  expect(Engine.slotSpan(ten, 9)).toEqual([9, 10]);
  // each span falls in the quarter whose weather and light the slot takes
  for (const c of [four, two, hours]) for (let s = 0; s < Engine.slotsPerDay(c); s++) {
    const [from, to] = Engine.slotSpan(c, s), mid = Engine.mod((from + to) / 2, 24);
    expect(Engine.mod(Math.floor(mid / 6) + 3, 4)).toBe(Engine.slotQuarter(c, s));
  }
});

test("engine: a moon with fewer phase steps, and one with a hand-written pattern", () => {
  const smooth = { name: "Pale", cycle: 28, ref: 0 }, four = { ...smooth, phases: 4 };
  const c = fresh({ moons: [smooth, four] });
  // four steps: only new, first quarter, full and last quarter, each held for a quarter of the cycle
  const labels = Array.from({ length: 28 }, (_, d) => Engine.moons(c, d)[1].label);
  expect([...new Set(labels)]).toEqual(["New", "First quarter", "Full", "Last quarter"]);
  expect(Engine.moons(c, 13)[1]).toMatchObject({ phase: 0.5, illum: 1, steps: 4 });
  expect(Engine.moons(c, 13)[0].phase).toBeCloseTo(13.5 / 28, 9);
  // a silly number of steps is kept within 4 to 40
  expect(Engine.moonPhase({ ...smooth, phases: 2 }, 3, c).steps).toBe(4);
  expect(Engine.moonPhase({ ...smooth, phases: 400 }, 3, c).steps).toBe(40);
  // a phase holiday still falls on the day the real moon is nearest the phase, once a cycle
  const fullDays = m => Array.from({ length: 56 }, (_, d) => d).filter(d => Engine.moonPhaseDay(m, d, 4, c));
  expect(fullDays(four)).toEqual(fullDays(smooth));
  expect(fullDays(smooth).length).toBe(2);

  // a pattern: each entry is a phase (0 new to 7 waning crescent) held for an equal share of the cycle
  const odd = { name: "Wyrd", cycle: 12, ref: 0, pattern: [0, 0, 4, 4, 4, 6] };
  const seq = Array.from({ length: 12 }, (_, d) => Engine.moonPhase(odd, d, c).label);
  expect(seq).toEqual(["New", "New", "New", "New", "Full", "Full", "Full", "Full", "Full", "Full", "Last quarter", "Last quarter"]);
  expect(Engine.moonPhase(odd, 16, c)).toMatchObject({ label: "Full", illum: 1 });
  // a phase holiday falls on the first day of each run of that phase, and never for a phase the pattern lacks
  const days = ph => Array.from({ length: 24 }, (_, d) => d).filter(d => Engine.moonPhaseDay(odd, d, ph, c));
  expect(days(4)).toEqual([4, 16]);
  expect(days(0)).toEqual([0, 12]);
  expect(days(2)).toEqual([]);
  // junk in a pattern is skipped, and an empty one is no pattern at all
  expect(Engine.moonPhase({ ...smooth, pattern: ["x", 9, -1] }, 13, c).phase).toBeCloseTo(13.5 / 28, 9);
});

test("the moons box reads and writes phases and a pattern", () => {
  const cal = { ...CAL, moons: [{ name: "Pale", cycle: 28, ref: 0, brightness: 1, color: "#e8e4d8", erratic: false, phases: 4 },
    { name: "Wyrd", cycle: 12, ref: 0, brightness: 1, color: "#8040a0", erratic: false, pattern: [0, 0, 4, 4, 4, 6] }] };
  const t = calToText(cal);
  expect(t.moons.split("\n")).toEqual(["Pale, 28, 0, 1, #e8e4d8, phases 4", "Wyrd, 12, 0, 1, #8040a0, pattern 0 0 4 4 4 6"]);
  const form = { cal_name: "", epochYear: "1", yearSuffix: "", weekdayOffset: "0", dateFormat: "", hoursPerDay: "24", cal_lighting: "", leap_every: "0", leap_skip: "0",
    leap_unskip: "0", cal_hemisphere: "north", ...t };
  expect(textToCal(form, cal, cal.seasons).moons).toEqual(cal.moons);
  expect(() => textToCal({ ...form, moons: "Pale, 28, 0, 1, #e8e4d8, phases 3" }, cal, [])).toThrow(/between 4 and 40/);
  expect(() => textToCal({ ...form, moons: "Pale, 28, 0, 1, #e8e4d8, pattern 0 9" }, cal, [])).toThrow(/0 \(new\) to 7/);
});

test("engine: a region's year, day by day, as the weather engine has it", () => {
  const c = fresh();
  const region = { id: 1, settings: { climate: "koppen:Dfb", hemisphere: "north" } };
  const clim = Engine.climateFor(region);
  const y = Engine.yearProfile(c, region, 3);
  expect(y.days.length).toBe(120);
  expect(y.start).toBe(Engine.yearStart(c, 3));
  // each day carries its season's range of daytime highs, straight from the climate
  expect(y.days[0]).toMatchObject({ season: "Spring", type: "spring", lo: clim.seasons.spring.t[0], hi: clim.seasons.spring.t[1] });
  expect(y.days[45]).toMatchObject({ season: "Summer", lo: clim.seasons.summer.t[0], hi: clim.seasons.summer.t[1] });
  expect(y.days[119].type).toBe("winter");
  // rain and snow are shares of the season's weather mix, and never more than all of it
  const w = clim.seasons.winter.w, total = Object.values(w).reduce((a, b) => a + b, 0);
  const share = kind => Object.entries(w).filter(([k]) => Engine.WEATHER[k].precip === kind).reduce((a, [, v]) => a + v, 0) / total;
  expect(y.days[100].rain).toBeCloseTo(share("rain"), 9);
  expect(y.days[100].snow).toBeCloseTo(share("snow"), 9);
  expect(y.days[100].snow).toBeGreaterThan(y.days[45].snow);
  for (const d of y.days) { expect(d.rain + d.snow).toBeLessThanOrEqual(1); expect(d.rain).toBeGreaterThanOrEqual(0); }
  // daylight follows the sun times, longest at the start of summer
  expect(y.days[30].daylight).toBe(16);
  expect(y.days[90].daylight).toBe(8);
  expect(y.hasSun).toBe(true);
  expect(y.tempRange).toEqual([Math.min(...y.days.map(d => d.lo)), Math.max(...y.days.map(d => d.hi))]);

  // the other hemisphere has the seasons and the sun half a year away
  const south = Engine.yearProfile(c, { id: 2, settings: { climate: "koppen:Dfb", hemisphere: "south" } }, 3);
  expect(south.days[30].type).toBe("winter");
  expect(south.days[30].daylight).toBe(8);
  // no sun times on the seasons: no daylight to draw
  const dark = Engine.yearProfile(fresh({ seasons: CAL.seasons.map(({ sunrise, sunset, ...s }) => s) }), region, 3);
  expect(dark.hasSun).toBe(false);
  expect(dark.days[0].daylight).toBeNull();
  // a ship has no rain or snow
  const ship = Engine.yearProfile(c, { id: 3, settings: { climate: "ship" } }, 3);
  expect(ship.days.every(d => d.rain === 0 && d.snow === 0)).toBe(true);
  expect(ship.outdoor).toBe(false);
});

test("a GM limits a holiday to a cycle's year, turns on the clock face and opens a region's year graph", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Maren");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const r = await api(page, "campaign_create", {
    name: `Dial ${gm.id}`, description: "", current_shift: 8, calendar: CAL,
    settings: {}, regions: [{ name: "Home", settings: { climate: "koppen:Dfb" }, current: true }, { name: "The Hold", settings: { climate: "ship" } }], holidays: [],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const cid = r.json.id;
  const shot = name => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-${name}.png` }) : null);

  // a holiday only in Ox years
  await page.goto(`./#/c/${cid}/holidays`);
  await page.getByRole("button", { name: "+ New holiday" }).click();
  const form = page.locator("form.card").filter({ hasText: "New holiday" });
  await form.locator("input[name=name]").fill("Ox Fair");
  await form.locator("select[name=cycle_year]").selectOption({ label: "Ox" });
  await shot("holiday-form");
  await form.getByRole("button", { name: "Save holiday" }).click();
  const row = page.locator(".listrow").filter({ hasText: "Ox Fair" });
  await expect(row).toContainText("Every year: 1 Thaw, in Ox years");
  // editing it finds the pick again; a one-off date has no such pick
  await row.getByRole("button", { name: "Edit" }).click();
  const edit = page.locator("form.card").filter({ hasText: "Edit Ox Fair" });
  await expect(edit.locator("select[name=cycle_year]")).toHaveValue("0:1");
  await edit.locator("select[name=type]").selectOption("once");
  await expect(edit.locator("select[name=cycle_year]")).toBeHidden();
  const saved = (await api(page, "campaign", undefined, cid)).json.holidays.find(h => h.name === "Ox Fair");
  expect(saved.rule).toMatchObject({ type: "fixed", cycle: 0, cycle_at: 1 });

  // the clock face is off until the calendar asks for it
  await page.goto(`./#/c/${cid}/table`);
  await expect(page.locator(".tv-summary .tv-date")).toBeVisible();
  await expect(page.locator(".day-dial")).toHaveCount(0);
  await page.goto(`./#/c/${cid}/settings/calendar`);
  await page.locator('input[name="clock_face"]').check();
  await page.locator('textarea[name="moons"]').fill("Pale, 28, 0, 1, #e8e4d8, phases 4\nWyrd, 12, 0, 1, #8040a0, pattern 0 0 4 4 4 6");
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();
  await page.goto(`./#/c/${cid}/table`);
  const dial = page.locator(".tv-summary .day-dial");
  // shift 8 is the first shift of the third day: Dawn, with the sun a little on from the first day of spring
  await expect(dial).toHaveAttribute("aria-label", "Dawn: 06:00 to 12:00. Sunrise 05:52, sunset 18:08.");
  await expect(dial.locator(".dd-night")).toHaveCount(1);
  const box = await dial.boundingBox();
  expect(Math.abs(box.width - box.height)).toBeLessThan(1);
  await shot("table");
  // the moons step as the calendar says: day 2 is New for both
  await expect(page.locator(".tv-sky")).toContainText("Pale New");
  await expect(page.locator(".tv-sky")).toContainText("Wyrd New");

  // the year graph: three graphs for a place under the sky, and the day under the pointer read out
  await page.goto(`./#/c/${cid}/regions`);
  await page.locator('.listrow[data-region]').filter({ hasText: "Home" }).getByRole("button", { name: "Year graph" }).click();
  const dlg = page.locator("dialog.year-dialog");
  await expect(dlg.getByRole("heading", { name: "A year in Home" })).toBeVisible();
  const graph = dlg.locator("svg.year-graph");
  await expect(graph.locator(".yg-title")).toHaveText([/^Daytime high/, /^Days with rain or snow/, /^Daylight/]);
  await expect(graph.locator(".yg-today")).toHaveCount(1);
  await graph.focus();
  await page.keyboard.press("Home");
  const tip = dlg.locator(".yg-tip");
  await expect(tip).toContainText("1 Thaw");
  await expect(tip).toContainText("Spring");
  await expect(tip).toContainText("12h 00m");
  await page.keyboard.press("End");
  await expect(tip).toContainText("30 Deep");
  await expect(tip).toContainText("Winter");
  // nothing runs off the dialog
  expect(await dlg.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
  await shot("year-graph");
  await dlg.getByText("The same as a table").click();
  await expect(dlg.locator("table.baseline")).toBeVisible();
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);
  // a ship has no sky to rain from: only its temperatures and the calendar's daylight are drawn
  await page.locator('.listrow[data-region]').filter({ hasText: "The Hold" }).getByRole("button", { name: "Year graph" }).click();
  await expect(dlg.locator(".yg-title")).toHaveText([/^Daytime high/, /^Daylight/]);
  expectNoErrors(errors);
});
