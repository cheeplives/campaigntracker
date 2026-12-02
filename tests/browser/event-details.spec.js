// An event's Details are rich text, like a day's notes: written in the editor, cleaned by the server, shown formatted
// on the day, and read as plain text by the Events list, the search and the exports. Events saved before stay plain.
const { test, expect } = require("@playwright/test");
const { watchErrors, expectNoErrors, person, signIn, api, approve, makeCampaign, closeContexts } = require("./helpers");
test.afterEach(closeContexts);
const SHOTS = process.env.SHOTS;

test("an event's details are written and shown as rich text", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Rix");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Details ${gm.id}`);
  // an event as saved before: plain text, shown as typed
  await api(page, "event_save", { abs_day: 2, title: "Old muster", body: "Line one\n<b>not bold</b>" }, cid);

  // saving an event can offer its names to the Encyclopedia; that is not what this test is about
  await page.addLocatorHandler(page.locator("dialog.noun-dialog"), async dlg => { await dlg.getByRole("button", { name: "Not now" }).click(); });
  await page.goto(`index.html#/c/${cid}/day/2`);
  const old = page.locator(".event", { hasText: "Old muster" });
  await expect(old.locator("p.pre")).toHaveText("Line one\n<b>not bold</b>");
  await expect(old.locator("b")).toHaveCount(0);

  await page.getByRole("button", { name: "+ New event" }).click();
  const form = page.locator("form.event");
  await form.getByLabel("Title", { exact: true }).fill("Council at the keep");
  const area = form.locator(".ev-details .ql-editor");
  await expect(area).toBeVisible();
  await expect(form.locator(".ev-details").getByRole("button", { name: /GM only/ })).toHaveCount(0);   // no secret paragraphs in an event
  await area.click();
  await page.keyboard.type("The duke spoke ");
  await form.locator(".ev-details button.ql-bold").click();
  await page.keyboard.type("plainly");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/event-form-${info.project.name}.png`, fullPage: true });
  await form.getByRole("button", { name: "Add event" }).click();

  const card = page.locator(".event", { hasText: "Council at the keep" });
  await expect(card.locator(".ev-body strong")).toHaveText("plainly");
  await expect(card.locator(".ev-body")).toHaveText("The duke spoke plainly");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/event-card-${info.project.name}.png`, fullPage: true });

  // editing opens what was saved, formatting and all; the old plain event opens as its text
  await card.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator("form.event .ev-details .ql-editor strong")).toHaveText("plainly");
  await page.locator("form.event").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("form.event")).toHaveCount(0);   // Cancel redraws the day; wait for it before the next click
  await old.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator("form.event .ev-details .ql-editor")).toContainText("<b>not bold</b>");
  await page.locator("form.event").getByRole("button", { name: "Save event" }).click();
  await expect(page.locator(".event", { hasText: "Old muster" }).locator(".ev-body")).toContainText("<b>not bold</b>");
  await expect(page.locator(".event", { hasText: "Old muster" }).locator(".ev-body b")).toHaveCount(0);

  // the Events list and its search read the details as text
  const list = await api(page, "events", undefined, cid);
  const council = list.json.events.find(e => e.title === "Council at the keep");
  expect(council.body).toBe("The duke spoke plainly");
  expect(council.body_format).toBeUndefined();
  await page.goto(`index.html#/c/${cid}/events`);
  await expect(page.locator("body")).toContainText("The duke spoke plainly");
  await expect(page.locator("body")).not.toContainText("<strong>");
  expectNoErrors(errors);
});

test("the server cleans an event's rich text and drops secret paragraphs", async ({ page, browser }) => {
  const gm = person("Sel");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Clean ${gm.id}`);
  const dirty = '<p onclick="x()">Hello <strong>there</strong><script>alert(1)</script></p><aside><p>hidden plan</p></aside><p><a href="javascript:alert(1)">link</a></p>';
  await api(page, "event_save", { abs_day: 1, title: "Dirty", body: dirty, body_format: "html" }, cid);
  await api(page, "event_save", { abs_day: 1, title: "Empty", body: "<p><br></p>", body_format: "html" }, cid);
  await api(page, "event_save", { abs_day: 1, title: "Typed", body: "<i>as typed</i>" }, cid);
  const day = await (await page.request.get(`api/index.php?a=day&cid=${cid}&d=1`)).json();
  const by = Object.fromEntries(day.events.map(e => [e.title, e]));
  expect(by.Dirty.body_format).toBe("html");
  expect(by.Dirty.body).toContain("<strong>there</strong>");
  expect(by.Dirty.body).not.toMatch(/script|onclick|javascript:|hidden plan/);
  expect(by.Empty.body).toBeNull();
  expect(by.Typed.body_format).toBe("plain");
  expect(by.Typed.body).toBe("<i>as typed</i>");
});
