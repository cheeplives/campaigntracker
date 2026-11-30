// The month view as a list of days, and the month saved as a PNG that holds only what every player may see.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const { watchErrors, expectNoErrors, person, signIn, approve, api, makeCampaign } = require("./helpers");

test("the month view switches between a grid and a list, and remembers which", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Maren");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `List ${gm.id}`);
  // makeCampaign starts on shift 8: day 2, the 3rd of Firstmonth
  expect((await api(page, "event_save", { title: "Council at dawn", abs_day: 4, description: "" }, cid)).status).toBe(200);
  expect((await api(page, "event_save", { title: "The vault opens", abs_day: 4, description: "", is_secret: true }, cid)).status).toBe(200);
  expect((await api(page, "holiday_save", { name: "Founding Day", rule: { type: "fixed", month: 0, day: 5, span: 1 }, color: "#b8860b" }, cid)).status).toBe(200);

  await page.goto(`./#/c/${cid}/calendar`);
  await expect(page.locator(".daycell").first()).toBeVisible();
  const layout = page.getByRole("group", { name: "Month layout" });
  await expect(layout.getByRole("button", { name: "Grid" })).toHaveAttribute("aria-pressed", "true");
  await layout.getByRole("button", { name: "List" }).click();
  const rows = page.locator(".monthlist .mlrow");
  await expect(rows).toHaveCount(30);
  await expect(page.locator(".daycell")).toHaveCount(0);
  // a line per day: its number and weekday, and what is on it written out
  await expect(rows.nth(4)).toContainText("5");
  await expect(rows.nth(4)).toContainText("Five");
  await expect(rows.nth(4)).toContainText("Founding Day");
  await expect(rows.nth(4)).toContainText("Council at dawn");
  await expect(rows.nth(4)).toContainText("The vault opens");
  await expect(rows.nth(2)).toHaveClass(/today/);
  // nothing runs off the side
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-month-list.png` });
  // a row opens its day
  await rows.nth(4).click();
  await expect(page).toHaveURL(new RegExp(`#/c/${cid}/day/4$`));
  // the list is remembered, and the week and year views have no such switch
  await page.goto(`./#/c/${cid}/calendar`);
  await expect(page.locator(".monthlist")).toBeVisible();
  await page.getByRole("group", { name: "Calendar view" }).getByRole("button", { name: "Year" }).click();
  await expect(page.getByRole("group", { name: "Month layout" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save as PNG" })).toHaveCount(0);
  await page.getByRole("group", { name: "Calendar view" }).getByRole("button", { name: "Month" }).click();
  await page.getByRole("group", { name: "Month layout" }).getByRole("button", { name: "Grid" }).click();
  await expect(page.locator(".daycell").first()).toBeVisible();
  await expect(page.locator(".monthlist")).toHaveCount(0);
  expectNoErrors(errors);
});

test("Save as PNG downloads a picture of the month without its secrets", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Maren");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Picture ${gm.id}`);
  expect((await api(page, "event_save", { title: "Council at dawn", abs_day: 4, description: "" }, cid)).status).toBe(200);
  expect((await api(page, "event_save", { title: "The vault opens", abs_day: 4, description: "", is_secret: true }, cid)).status).toBe(200);
  await page.goto(`./#/c/${cid}/calendar`);
  await expect(page.locator(".daycell").first()).toBeVisible();
  // what the picture writes is watched as it is drawn, since a PNG can't be read back as text
  await page.evaluate(() => {
    window.__drawn = [];
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) { window.__drawn.push(String(t)); return fill.call(this, t, ...rest); };
  });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save as PNG" }).click()]);
  expect(download.suggestedFilename()).toBe(`Picture ${gm.id} Firstmonth 1.png`);
  const file = await download.path();
  const png = fs.readFileSync(file);
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  // five weekdays across, drawn at twice the size
  expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(1440);
  expect(png.readUInt32BE(20)).toBeGreaterThan(800);
  if (process.env.SHOTS) fs.copyFileSync(file, `${process.env.SHOTS}/${info.project.name}-month.png`);
  const drawn = await page.evaluate(() => window.__drawn);
  expect(drawn).toContain("Firstmonth 1");
  expect(drawn).toEqual(expect.arrayContaining(["One", "Five", "30", "• Council at dawn"]));
  expect(drawn.join("\n")).not.toContain("vault");
  expectNoErrors(errors);
});
