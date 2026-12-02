// GMs manage the events' tags on the Events tab: rename, recolour, delete, and pick the tags a new event starts with.
const { test, expect } = require("@playwright/test");
const { watchErrors, expectNoErrors, person, signIn, api, approve, makeCampaign, closeContexts } = require("./helpers");
test.afterEach(closeContexts);
const SHOTS = process.env.SHOTS;

test("a GM renames, recolours and deletes tags, and a default tag starts on new events", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Tam");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Tags ${gm.id}`);
  await page.addLocatorHandler(page.locator("dialog.noun-dialog"), async dlg => { await dlg.getByRole("button", { name: "Not now" }).click(); });
  await api(page, "event_save", { abs_day: 1, title: "the muster", tags: [{ name: "Skirmish", color: "#b91c1c" }] }, cid);
  await api(page, "event_save", { abs_day: 2, title: "the rout", tags: [{ name: "Skirmish" }, { name: "Omen", color: "#7c3aed" }] }, cid);

  await page.goto(`index.html#/c/${cid}/events`);
  await page.getByRole("button", { name: "Manage tags" }).click();
  const dlg = page.locator("dialog.tag-dialog");
  const row = name => dlg.locator(".tagrow").filter({ has: page.locator(`input[aria-label="Name of ${name}"]`) });
  await expect(row("Skirmish")).toContainText("2 events");
  await expect(row("Omen")).toContainText("1 event");

  // rename and recolour: the tag stays on its events
  await row("Skirmish").getByLabel("Name of Skirmish").fill("Battle royal");
  await row("Skirmish").getByLabel("Name of Skirmish").blur();
  await expect(page.getByText("Tag saved").first()).toBeVisible();
  await dlg.getByLabel("Colour of Skirmish").fill("#0f766e");
  // Omen starts on new events
  await row("Omen").getByRole("checkbox").check();
  // a new tag, saved once it has a name
  await dlg.getByRole("button", { name: "+ New tag" }).click();
  await dlg.getByLabel("Name of the new tag").fill("Rumour");
  await dlg.getByLabel("Name of the new tag").blur();
  await expect(dlg.locator(".tagrow").last()).toContainText("0 events");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tag-manager-${info.project.name}.png` });
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);

  const tags = (await api(page, "campaign", undefined, cid)).json.tags;
  expect(tags.find(t => t.name === "Battle royal")).toMatchObject({ color: "#0f766e", uses: 2, is_default: 0 });
  expect(tags.find(t => t.name === "Omen")).toMatchObject({ is_default: 1 });
  expect(tags.find(t => t.name === "Rumour")).toMatchObject({ uses: 0 });
  expect(tags.find(t => t.name === "Skirmish")).toBeUndefined();
  await expect(page.locator(".event, .evrow, .card").filter({ hasText: "the muster" }).first()).toContainText("Battle royal");

  // a new event starts with Omen picked; an old one opens with its own tags
  await page.goto(`index.html#/c/${cid}/day/5`);
  // the Events tab has a + New event of its own: wait for the day before pressing the day's
  await expect(page.locator(".daybox").first()).toBeVisible();
  await page.getByRole("button", { name: "+ New event" }).click();
  await expect(page.locator("form.event .tagfold-picked")).toHaveText("Omen");
  await page.locator("form.event").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("form.event")).toHaveCount(0);
  await page.goto(`index.html#/c/${cid}/day/1`);
  await page.locator(".event", { hasText: "the muster" }).getByRole("button", { name: "Edit" }).click();
  await expect(page.locator("form.event .tagfold-picked")).toHaveText("Battle royal");

  // delete: the tag comes off its events, which stay
  await page.goto(`index.html#/c/${cid}/events`);
  await page.getByRole("button", { name: "Manage tags" }).click();
  await row("Battle royal").getByRole("button", { name: "Delete" }).click();
  await page.locator("dialog.kit-dialog").last().getByRole("button", { name: "Delete" }).click();
  await expect(row("Battle royal")).toHaveCount(0);
  await dlg.getByRole("button", { name: "Done" }).click();
  const after = (await api(page, "events", undefined, cid)).json.events;
  expect(after.map(e => e.title).sort()).toEqual(["the muster", "the rout"]);
  expect(after.find(e => e.title === "the muster").tags).toEqual([]);
  expectNoErrors(errors);
});

test("a tag name can't be taken twice, a bad colour is refused, and another campaign's tag is out of reach", async ({ page, browser }) => {
  const gm = person("Una");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const a = await makeCampaign(page, `TagA ${gm.id}`);
  const b = await makeCampaign(page, `TagB ${gm.id}`);
  const one = (await api(page, "tag_save", { name: "Feast", color: "#16a34a" }, a)).json;
  expect(one.id).toBeGreaterThan(0);
  const two = (await api(page, "tag_save", { name: "Fast", color: "#16a34a" }, a)).json;
  expect((await api(page, "tag_save", { id: two.id, name: "Feast", color: "#16a34a" }, a)).status).toBe(400);
  expect((await api(page, "tag_save", { name: "Bad", color: "red" }, a)).status).toBe(400);
  expect((await api(page, "tag_save", { id: one.id, name: "Stolen", color: "#16a34a" }, b)).status).toBe(404);
  expect((await api(page, "tag_delete", { id: one.id }, b)).status).toBe(404);
  expect((await api(page, "tag_delete", { id: one.id }, a)).status).toBe(200);
});
