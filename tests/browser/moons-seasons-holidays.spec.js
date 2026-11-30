// More of the calendar: a moon hidden from players, a moon's shadow colour, days tinted by season, the solstices and
// equinoxes, temperatures as words, and holidays by solstice, by chance, or set from another holiday.
const { test, expect } = require("@playwright/test");
const path = require("path");
const Engine = require(path.join(__dirname, "..", "..", "static", "engine.js"));
const { calToText, textToCal } = require(path.join(__dirname, "..", "..", "static", "calendar-text.js"));
const { watchErrors, expectNoErrors, person, signIn, approve, api, newContext } = require("./helpers");

// four months of 30 days; spring from day 1, the longest day at the start of summer
const CAL = {
  epochYear: 1, weekdays: ["One", "Two", "Three", "Four", "Five"],
  months: ["Thaw", "High", "Fall", "Deep"].map(name => ({ name, days: 30 })),
  seasons: [
    { name: "Spring", type: "spring", month: 0, day: 1, sunrise: "06:00", sunset: "18:00" },
    { name: "Summer", type: "summer", month: 1, day: 1, sunrise: "04:00", sunset: "20:00" },
    { name: "Autumn", type: "autumn", month: 2, day: 1, sunrise: "06:00", sunset: "18:00" },
    { name: "Winter", type: "winter", month: 3, day: 1, sunrise: "08:00", sunset: "16:00" }],
  moons: [{ name: "Pale", cycle: 28, ref: 0, brightness: 1, color: "#e8e4d8" }, { name: "Veil", cycle: 9, ref: 0, brightness: 1, color: "#8040a0", hidden: true, shadow: "#1b2a4a" }],
};
const fresh = (extra = {}) => Engine.prep(JSON.parse(JSON.stringify({ ...CAL, ...extra })));

test("engine: the longest and shortest day and the equinoxes come from the sun times", () => {
  const c = fresh();
  const ev = Engine.sunEvents(c, 2).map(e => [Engine.fmtDate(c, e.day, { noWeekday: true }), e.kind]);
  expect(ev).toEqual([["1 Thaw 2", "equinox_rising"], ["1 High 2", "longest"], ["1 Fall 2", "equinox_falling"], ["1 Deep 2", "shortest"]]);
  expect(Engine.sunEventsOn(c, Engine.toAbs(c, 2, 1, 1))).toMatchObject([{ kind: "longest", label: "Longest day" }]);
  expect(Engine.sunEventsOn(c, Engine.toAbs(c, 2, 1, 2))).toEqual([]);
  // no sun times, or days all the same length: no turning points
  expect(Engine.sunEvents(fresh({ seasons: CAL.seasons.map(({ sunrise, sunset, ...s }) => s) }), 2)).toEqual([]);
  expect(Engine.sunEvents(fresh({ seasons: CAL.seasons.map(s => ({ ...s, sunrise: "06:00", sunset: "18:00" })) }), 2)).toEqual([]);
  // a holiday on the longest day, every other year
  const h = { name: "Midsummer", rule: { type: "sun", event: "longest", span: 2, every_years: 2, from_year: 2 } };
  const on = (y, m, d) => Engine.holidayActive(c, h, Engine.toAbs(c, y, m, d));
  expect([on(2, 1, 1), on(2, 1, 2), on(2, 1, 3), on(3, 1, 1), on(4, 1, 1)]).toEqual([true, true, false, false, true]);
});

test("engine: a hidden moon is listed for the GM, never for a player, and lights the night for both", () => {
  const gm = fresh();
  // what the server sends a player: the hidden moon with only what its light needs
  const player = fresh({ moons: [CAL.moons[0], { cycle: 9, ref: 0, brightness: 1, unseen: true, name: "" }] });
  expect(Engine.moons(gm, 4).map(m => [m.name, m.hidden])).toEqual([["Pale", false], ["Veil", true]]);
  expect(Engine.moons(player, 4).map(m => m.name)).toEqual(["Pale"]);
  expect(Engine.moons(gm, 4)[1].shadow).toBe("#1b2a4a");
  const region = { settings: { climate: "temperate", lighting: "natural" } };
  for (const d of [0, 4, 5, 14, 23]) expect(Engine.visibility(player, region, null, d, 3, null)).toEqual(Engine.visibility(gm, region, null, d, 3, null));
  // with the Veil full and the Pale new, the night is brighter than the Pale alone would make it
  const alone = fresh({ moons: [CAL.moons[0]] });
  expect(Engine.visibility(gm, region, null, 4, 3, null).score).toBeGreaterThan(Engine.visibility(alone, region, null, 4, 3, null).score);
});

test("engine: a holiday by chance is the same for everyone and comes up about as often as it says", () => {
  const c = fresh(), h = { name: "Market", rule: { type: "chance", percent: 10, seed: 42 } };
  const days = Array.from({ length: 4000 }, (_, d) => d).filter(d => Engine.holidayActive(c, h, d));
  expect(days.length).toBeGreaterThan(320);
  expect(days.length).toBeLessThan(480);
  expect(Array.from({ length: 4000 }, (_, d) => d).filter(d => Engine.holidayActive(fresh(), h, d))).toEqual(days);
  // another seed gives other days, and 0% never comes up
  expect(Array.from({ length: 4000 }, (_, d) => d).filter(d => Engine.holidayActive(c, { ...h, rule: { ...h.rule, seed: 43 } }, d))).not.toEqual(days);
  expect(Engine.holidayActive(c, { name: "Never", rule: { type: "chance", percent: 0 } }, 5)).toBe(false);
  // a two-day run covers the day after each hit
  expect(Engine.holidayActive(c, { ...h, rule: { ...h.rule, span: 2 } }, days[0] + 1)).toBe(true);
});

test("engine: a holiday set from another follows it, and a ring of them is nobody's day", () => {
  const c = fresh();
  const harvest = { id: 1, name: "Harvest", rule: { type: "fixed", month: 2, day: 10, span: 3 } };
  const after = { id: 2, name: "Gleaning", rule: { type: "relative", to: 1, offset: 3, span: 2 } };
  const before = { id: 3, name: "Eve", rule: { type: "relative", to: 1, offset: -1 } };
  const all = [harvest, after, before];
  const names = (m, d) => Engine.holidaysOn(c, all, Engine.toAbs(c, 5, m, d)).map(h => h.name);
  expect([names(2, 9), names(2, 10), names(2, 12), names(2, 13), names(2, 14), names(2, 15)])
    .toEqual([["Eve"], ["Harvest"], ["Harvest"], ["Gleaning"], ["Gleaning"], []]);
  // without the other holiday (a player who can't see it), it never falls
  expect(Engine.holidaysOn(c, [after], Engine.toAbs(c, 5, 2, 13))).toEqual([]);
  const ring = [{ id: 1, name: "A", rule: { type: "relative", to: 2, offset: 1 } }, { id: 2, name: "B", rule: { type: "relative", to: 1, offset: 1 } }];
  expect(Engine.holidaysOn(c, ring, 50)).toEqual([]);
});

test("engine: temperatures as words", () => {
  expect([-30, -12, -3, 5, 10, 17, 23, 29, 35, 44].map(Engine.tempWord))
    .toEqual(["Bitter cold", "Freezing", "Frosty", "Cold", "Chilly", "Mild", "Warm", "Hot", "Sweltering", "Scorching"]);
  expect(Engine.fmtTemp(29, "C")).toBe("29°C");
  expect(Engine.fmtTemp(29, "C:words")).toBe("Hot, 29°C");
  expect(Engine.fmtTemp(29, "F:words")).toBe("Hot, 84°F");
  expect(Engine.fmtTemp(29, "words")).toBe("Hot");
  expect(Engine.fmtTemp(29, "none")).toBe("");
  expect(Engine.weatherLabel({ type: "clear", temp: 29, wind: 0 }, "words")).toContain("Hot");
});

test("the moons box reads and writes hidden and shadow", () => {
  const t = calToText(CAL);
  expect(t.moons.split("\n")).toEqual(["Pale, 28, 0, 1, #e8e4d8", "Veil, 9, 0, 1, #8040a0, hidden, shadow #1b2a4a"]);
  const form = { cal_name: "", epochYear: "1", yearSuffix: "", weekdayOffset: "0", dateFormat: "", hoursPerDay: "24", cal_lighting: "", leap_every: "0", leap_skip: "0",
    leap_unskip: "0", cal_hemisphere: "north", season_tint: true, ...t };
  const back = textToCal(form, CAL, CAL.seasons);
  expect(back.moons[1]).toMatchObject({ name: "Veil", hidden: true, shadow: "#1b2a4a" });
  expect("hidden" in back.moons[0] || "shadow" in back.moons[0]).toBe(false);
  expect(back.seasonTint).toBe(true);
});

test("a GM hides a moon, tints the seasons and adds the new holidays; a player never gets the moon", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Maren"), player = person("Pip");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const r = await api(page, "campaign_create", {
    name: `Moons ${gm.id}`, description: "", current_shift: 8, calendar: { ...CAL, moons: [CAL.moons[0]] },
    settings: {}, regions: [{ name: "Home", settings: { climate: "temperate" }, current: true }], holidays: [],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const cid = r.json.id;

  await page.goto(`./#/c/${cid}/settings/calendar`);
  await page.locator('textarea[name="moons"]').fill("Pale, 28, 0, 1, #e8e4d8\nVeil, 9, 0, 1, #8040a0, hidden, shadow #1b2a4a");
  await page.locator('input[name="season_tint"]').check();
  await page.getByRole("button", { name: "Save calendar" }).click();
  await expect(page.getByText("Calendar saved")).toBeVisible();
  await page.goto(`./#/c/${cid}/settings`);
  await page.locator('select[name="temp_style"]').selectOption("words_players");
  await page.getByRole("button", { name: "Save campaign settings" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  // holidays: the longest day, a day after it, and a market by chance
  await page.goto(`./#/c/${cid}/holidays`);
  const add = async (name, fill) => {
    await page.getByRole("button", { name: "+ New holiday" }).click();
    const form = page.locator("form.card").filter({ hasText: "New holiday" });
    await form.locator("input[name=name]").fill(name);
    await fill(form);
    await form.getByRole("button", { name: "Save holiday" }).click();
    await expect(page.locator(".listrow").filter({ hasText: name })).toBeVisible();
  };
  await add("Midsummer", async form => {
    await form.locator("select[name=type]").selectOption("sun");
    await form.locator("select[name=sun_event]").selectOption("longest");
    await expect(form.locator("select[name=month]")).toBeHidden();
  });
  await expect(page.locator(".listrow").filter({ hasText: "Midsummer" })).toContainText("Every year: longest day");
  await add("Ashes", async form => {
    await form.locator("select[name=type]").selectOption("relative");
    await form.locator("select[name=rel_to]").selectOption({ label: "Midsummer" });
    await form.locator("input[name=rel_days]").fill("2");
  });
  await expect(page.locator(".listrow").filter({ hasText: "Ashes" })).toContainText("2 days after Midsummer");
  await add("Market", async form => {
    await form.locator("select[name=type]").selectOption("chance");
    await form.locator("input[name=percent]").fill("25");
  });
  await expect(page.locator(".listrow").filter({ hasText: "Market" })).toContainText("A 25% chance each day");

  // the calendar: High's first day is the longest, tinted summer, with Midsummer on it and Ashes two days on
  await page.goto(`./#/c/${cid}/calendar`);
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: "▶" }).click();
  await expect(page.locator(".calbar h2")).toContainText("High");
  const first = page.locator('a.daycell[href$="/day/30"]');
  await expect(first).toHaveClass(/tint-summer/);
  await expect(first).toContainText("Midsummer");
  await expect(first.locator('[data-tip="Longest day"]')).toBeVisible();
  await expect(page.locator('a.daycell[href$="/day/32"]')).toContainText("Ashes");
  // the GM's day page names the hidden moon and says who can't see it
  await page.goto(`./#/c/${cid}/day/4`);
  await expect(page.getByText("Veil: Full")).toBeVisible();
  await expect(page.getByText("hidden from players")).toBeVisible();

  // a player: the moon reaches them with no name, and the page never shows it
  expect((await api(page, "member_add", { email: player.email, role: "player" }, cid)).status).toBe(200);
  const pctx = await newContext(browser);
  const pp = await pctx.newPage();
  const perrors = watchErrors(pp);
  await signIn(pp, player);
  await approve(browser, player.email);
  const { json } = await api(pp, "campaign", undefined, cid);
  expect(json.campaign.calendar.moons).toEqual([{ ...CAL.moons[0], erratic: false }, { cycle: 9, ref: 0, brightness: 1, erratic: false, unseen: true, name: "" }]);
  expect(JSON.stringify(json)).not.toContain("Veil");
  await pp.goto(`./#/c/${cid}/day/4`);
  await expect(pp.getByText("Pale:")).toBeVisible();
  await expect(pp.getByText("Veil")).toHaveCount(0);
  await expect(pp.getByText("hidden from players")).toHaveCount(0);
  await pctx.close();
  expectNoErrors(perrors);
  expectNoErrors(errors);
});
