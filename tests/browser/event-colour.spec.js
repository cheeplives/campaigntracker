// An event can have a colour of its own and be highlighted on the calendar. Without its own colour it takes its first
// tag's, as before; a caller that leaves the colour out of an edit keeps what was set.
const { test, expect } = require("@playwright/test");
const { watchErrors, expectNoErrors, person, signIn, api, approve, makeCampaign, closeContexts } = require("./helpers");
test.afterEach(closeContexts);
const SHOTS = process.env.SHOTS;

test("an event's own colour and highlight show on the calendar", async ({ page, browser }, info) => {
  const errors = watchErrors(page);
  const gm = person("Ysa");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Colour ${gm.id}`);
  await page.addLocatorHandler(page.locator("dialog.noun-dialog"), async dlg => { await dlg.getByRole("button", { name: "Not now" }).click(); });
  await api(page, "event_save", { abs_day: 1, title: "tagged muster", tags: [{ name: "Battle", color: "#b91c1c" }] }, cid);

  await page.goto(`index.html#/c/${cid}/day/1`);
  await page.getByRole("button", { name: "+ New event" }).click();
  const form = page.locator("form.event");
  await form.getByLabel("Title", { exact: true }).fill("harvest fair");
  await expect(form.getByRole("checkbox", { name: "Own colour" })).not.toBeChecked();
  await form.getByLabel("Event colour").fill("#0f766e");
  await expect(form.getByRole("checkbox", { name: "Own colour" })).toBeChecked();   // picking a colour turns it on
  await form.getByRole("checkbox", { name: "Highlight on the calendar" }).check();
  if (SHOTS) await form.screenshot({ path: `${SHOTS}/event-colour-form-${info.project.name}.png` });
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(page.locator(".event", { hasText: "harvest fair" })).toBeVisible();

  const day = await (await page.request.get(`api/index.php?a=day&cid=${cid}&d=1`)).json();
  const fair = day.events.find(e => e.title === "harvest fair");
  expect(fair).toMatchObject({ color: "#0f766e", display: "fill" });
  expect(day.events.find(e => e.title === "tagged muster")).toMatchObject({ color: null, display: "dot" });

  // the calendar: the fair's line is filled in its colour; the tagged event keeps its tag's colour on its dot
  await page.goto(`index.html#/c/${cid}/calendar`);
  const fairLine = page.locator(".evline", { hasText: "harvest fair" }).first();
  await expect(fairLine).toHaveClass(/fill/);
  await expect(fairLine).toHaveCSS("border-left-color", "rgb(15, 118, 110)");
  const muster = page.locator(".evline", { hasText: "tagged muster" }).first();
  await expect(muster).not.toHaveClass(/fill/);
  await expect(muster.locator(".evdot")).toHaveCSS("color", "rgb(185, 28, 28)");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/event-colour-month-${info.project.name}.png` });

  // editing shows what was set; taking the colour off goes back to the tag's (none here), and the highlight needs a colour
  await page.goto(`index.html#/c/${cid}/day/1`);
  await page.locator(".event", { hasText: "harvest fair" }).getByRole("button", { name: "Edit" }).click();
  const edit = page.locator("form.event");
  await expect(edit.getByRole("checkbox", { name: "Own colour" })).toBeChecked();
  await expect(edit.getByLabel("Event colour")).toHaveValue("#0f766e");
  await expect(edit.getByRole("checkbox", { name: "Highlight on the calendar" })).toBeChecked();
  await edit.getByRole("checkbox", { name: "Own colour" }).uncheck();
  await edit.getByRole("button", { name: "Save event" }).click();
  await expect(page.locator("form.event")).toHaveCount(0);
  await page.goto(`index.html#/c/${cid}/calendar`);
  await expect(page.locator(".evline", { hasText: "harvest fair" }).first()).not.toHaveClass(/fill/);
  expectNoErrors(errors);
});

test("the server keeps an event's colour when an edit leaves it out, and refuses a bad one", async ({ page, browser }) => {
  const gm = person("Zed");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `Keep ${gm.id}`);
  const made = (await api(page, "event_save", { abs_day: 1, title: "one", color: "#AA00FF", display: "fill" }, cid)).json;
  const read = async () => (await (await page.request.get(`api/index.php?a=day&cid=${cid}&d=1`)).json()).events.find(e => Number(e.id) === Number(made.id));
  expect(await read()).toMatchObject({ color: "#aa00ff", display: "fill" });
  await api(page, "event_save", { id: made.id, abs_day: 1, title: "one, renamed" }, cid);   // a caller from before colours
  expect(await read()).toMatchObject({ title: "one, renamed", color: "#aa00ff", display: "fill" });
  await api(page, "event_save", { id: made.id, abs_day: 1, title: "one", color: "red; background:url(x)", display: "sparkle" }, cid);
  expect(await read()).toMatchObject({ color: null, display: "dot" });
  const cal = (await (await page.request.get(`api/index.php?a=days&cid=${cid}&from=0&to=5`)).json());
  expect(cal.events?.[0]).toHaveProperty("display");
});
