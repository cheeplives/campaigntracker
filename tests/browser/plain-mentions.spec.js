// @ in the plain boxes: shift notes, event details, descriptions and the rest list the Encyclopedia's names as the
// rich text editors do. Picking one writes the name in place of what was typed; the last line adds a new entry.
const { test, expect } = require("@playwright/test");
const { watchErrors, expectNoErrors, person, signIn, api, approve, makeCampaign, closeContexts, goTab } = require("./helpers");
test.afterEach(closeContexts);

test("a shift note lists the Encyclopedia's names after @, and can add a new one", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Gwen");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Plain mentions ${gm.id}`);
  await api(page, "entry_save", { name: "Gunther Holz", aliases: ["The Innkeeper"] }, cid);

  await page.goto(`index.html#/c/${cid}/day/2`);
  const card = page.locator(".shiftcard").first();
  await card.getByRole("button", { name: "+ Note" }).click();
  const box = card.locator(".shiftnotes textarea");
  await box.pressSequentially("Paid @gun");
  const list = page.locator(".rt-mentions-float");
  await expect(list.locator("li").first()).toContainText("Gunther Holz");
  // an alias finds the entry too, and says which name matched
  await box.press("Backspace"); await box.press("Backspace"); await box.press("Backspace");
  await box.pressSequentially("inn");
  await expect(list.locator("li").first()).toContainText("Gunther Holz (The Innkeeper)");
  // Enter picks it rather than doing anything else the box does with Enter
  await box.press("Enter");
  await expect(box).toHaveValue("Paid Gunther Holz ");
  await expect(list).toBeHidden();

  // a name the Encyclopedia doesn't have yet: the last line adds it
  await box.pressSequentially("for a room near @Reikwald Crossing");
  await expect(list.locator("li").last()).toContainText('Add "Reikwald Crossing" to the Encyclopedia');
  await list.locator("li").last().click();
  await expect(box).toHaveValue("Paid Gunther Holz for a room near Reikwald Crossing ");
  await expect.poll(async () => (await api(page, "encyclopedia", undefined, cid)).json.entries.map(e => e.name)).toContain("Reikwald Crossing");

  // Escape leaves the @ as typed
  await box.pressSequentially("@Gu");
  await expect(list.locator("li").first()).toBeVisible();
  await box.press("Escape");
  await expect(list.locator("li")).toHaveCount(0);
  await expect(box).toHaveValue("Paid Gunther Holz for a room near Reikwald Crossing @Gu");
  // an email address is not an @ mention
  await box.fill("");
  await box.pressSequentially("Wrote to gun@example.com");
  await expect(list.locator("li")).toHaveCount(0);
  expectNoErrors(errors);
});

test("the list works inside a dialog, under the caret", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const gm = person("Gwen");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Plain mentions dialog ${gm.id}`);
  await api(page, "entry_save", { name: "The Crimson Hand" }, cid);
  await page.goto(`index.html#/c/${cid}/table`);
  await goTab(page, "Clocks");
  await page.getByRole("button", { name: "+ New clock" }).click();
  const d = page.locator(".clock-dialog");
  await d.getByLabel("Name").fill("The ritual");
  const desc = d.getByLabel("Description");
  await desc.pressSequentially("Fills when @Crim");
  const list = d.locator(".rt-mentions-float");
  await expect(list).toBeVisible();
  await expect(list.locator("li").first()).toContainText("The Crimson Hand");
  // it hangs just under the box's text, not off somewhere else on the page
  const b = await desc.boundingBox(), l = await list.boundingBox();
  expect(l.y).toBeGreaterThan(b.y);
  expect(l.y).toBeLessThan(b.y + b.height + 8);
  expect(l.x).toBeGreaterThanOrEqual(b.x - 1);
  await desc.press("Tab");
  await expect(desc).toHaveValue("Fills when The Crimson Hand ");
  await d.getByRole("button", { name: "Add clock" }).click();
  await expect(page.locator(".clock-card")).toContainText("Fills when The Crimson Hand");
  expectNoErrors(errors);
});
