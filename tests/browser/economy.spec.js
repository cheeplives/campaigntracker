// The Economy tab: a GM picks how the campaign pays for things (coins, barter, wealth, favours), fills in everyday
// prices and uploads a price book; prices shift by region; "Can the party afford it?" pays from Party Funds; the ledger
// keeps what was gained and spent, regular costs come off as time passes, and favours stay open until settled. A
// deleted ledger line can put back what it changed, a character's Personal Funds keep their own lines, Travel says what
// the regular costs will take on the way, and favours show on the Encyclopedia entry and sheet they are about.
const { test, expect } = require("@playwright/test");
const { watchErrors, expectNoErrors, person, signIn, api, approve, makeCampaign, newContext, closeContexts, goTab, sql, makeXlsx } = require("./helpers");
test.afterEach(closeContexts);

const CONFIG = {
  coins: { on: true, base: { name: "Silver mark", abbr: "sm" }, units: [{ name: "Gold crown", abbr: "", worth: 20 }, { name: "Copper bit", abbr: "bits", worth: 0.1 }] },
  barter: { on: true, unit: "Day's food", goods: [{ name: "Lamp oil", worth: 2 }] },
  wealth: { on: true, levels: ["Destitute", "Poor", "Modest", "Comfortable", "Rich"] },
  favours: { on: true },
};

async function gmAndPlayer(page, browser, label, config = CONFIG) {
  const gm = person("Gwen"), player = person("Pip");
  await signIn(page, gm);
  await approve(browser, gm.email);
  const cid = await makeCampaign(page, `${label} ${gm.id}`);
  const pctx = await newContext(browser);
  const pp = await pctx.newPage();
  await signIn(pp, player);
  await approve(browser, player.email);
  expect((await api(page, "member_add", { email: player.email, role: "player" }, cid)).status).toBe(200);
  if (config) expect((await api(page, "economy_config_save", { config }, cid)).status).toBe(200);
  return { cid, pp };
}
const ok = async (page, action, body, cid) => { const r = await api(page, action, body, cid); expect(r.status, JSON.stringify(r.json)).toBe(200); return r.json; };

test("a GM sets the economy up: ways to pay, everyday prices, then a price book from a CSV file", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy setup", null);
  await page.goto(`index.html#/c/${cid}/table`);
  await goTab(page, "Economy");
  const tabs = await page.locator("nav.tabs a").allTextContents();
  expect(tabs.indexOf("Economy")).toBe(tabs.indexOf("Library") + 1);
  await expect(page.locator(".econ-empty")).toContainText("Nothing is set up yet");
  // a player is told to wait for the GM, and has no Setup
  await pp.goto(`index.html#/c/${cid}/economy`);
  await expect(pp.locator(".econ-empty")).toContainText("The GM hasn't set up");
  await expect(pp.locator(".econ-head .subtabs a")).toHaveText(["Price book", "Ledger", "Favours"]);

  await page.getByRole("link", { name: "Set up the economy" }).click();
  const coins = page.locator(".econ-way[data-way=coins]"), barter = page.locator(".econ-way[data-way=barter]");
  await coins.getByLabel("Use coins").check();
  await coins.getByLabel("Main coin").fill("Silver mark");
  await coins.getByLabel("Short name").fill("sm");
  await coins.getByRole("button", { name: "+ Coin" }).click();
  await coins.getByLabel("Coin, e.g. Gold crown").fill("Gold crown");
  await coins.getByLabel("Worth in main coins").fill("20");
  await barter.getByLabel("Use barter").check();
  await barter.getByLabel("Measured in").fill("Day's food");
  await page.locator(".econ-way[data-way=wealth]").getByLabel("Use wealth").check();
  await page.locator(".econ-way[data-way=favours]").getByLabel("Use favours").check();
  await page.getByRole("button", { name: "Save and go on" }).click();

  // step 2: the everyday items are there with no prices; a price typed in the campaign's coins is kept in the main coin
  const lodging = page.locator(".econ-every-row").filter({ has: page.getByLabel("Coins: Private lodging, 1 night") });
  await expect(lodging).toHaveCount(1);
  await lodging.getByLabel("Coins: Private lodging, 1 night").fill("1 crown 2 sm");
  await lodging.getByLabel("Barter: Private lodging, 1 night").fill("3");
  await lodging.getByLabel("Wealth level: Private lodging, 1 night").selectOption("2");
  await expect.poll(async () => (await api(page, "economy", undefined, cid)).json.items.find(i => i.name === "Private lodging, 1 night")).toMatchObject({ coin_cost: 22, barter_cost: 3, wealth_level: 2, is_everyday: true });
  await expect(lodging.getByLabel("Coins: Private lodging, 1 night")).toHaveValue("1 Gold crown 2 sm");
  await page.getByLabel("New everyday item").fill("Stabling, 1 night");
  await page.getByRole("button", { name: "+ Add" }).click();
  await expect(page.getByLabel("Coins: Stabling, 1 night")).toHaveCount(1);
  await page.getByRole("button", { name: "Next: price book" }).click();

  // step 3: a CSV with a bad row; what was read is shown before anything is added
  const csv = 'Item,Category,Coins,Barter,Wealth,Favour,Availability\n"Rope, 50 ft",Gear,3 sm,2,Poor,,Scarce\nRiding horse,Animals,12 crowns,,Rich,Significant,\nPrivate lodging, 1 night,Lodging,2 sm,,,,\nBroken,Gear,lots,,,,\n';
  await page.getByLabel("Price book file").setInputFiles({ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const d = page.locator(".econ-dialog");
  await expect(d).toContainText("2 items read from prices.csv: 2 new, 0 already in the book");
  await expect(d).toContainText('Row 4: "2 sm" isn\'t a barter price');   // an unquoted comma shifts the row's columns
  await expect(d).toContainText('Row 5: "lots" isn\'t a price in coins');
  await d.getByRole("button", { name: "Add 2 items" }).click();
  await expect(page.locator("#toast")).toContainText("2 added, 0 changed");
  await page.getByRole("link", { name: "Open the price book" }).click();
  const horse = page.locator(".econ-table tr").filter({ hasText: "Riding horse" });
  await expect(horse).toContainText("12 Gold crowns");
  await expect(horse).toContainText("Significant");
  await expect(page.locator(".econ-table tr").filter({ hasText: "Rope, 50 ft" })).toContainText("Scarce");
  // the player now reads the same book, with nothing to change it
  await pp.reload();
  await expect(pp.locator(".econ-table tr").filter({ hasText: "Riding horse" })).toContainText("12 Gold crowns");
  await expect(pp.getByRole("button", { name: "+ New item" })).toHaveCount(0);
  expect((await api(pp, "economy_item_save", { name: "Sneaky" }, cid)).status).toBe(403);
  expect((await api(pp, "economy_config_save", { config: CONFIG }, cid)).status).toBe(403);
  expectNoErrors(errors);
});

test("a shift changes prices in a region, and Can the party afford it? pays from Party Funds into the ledger", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy prices");
  const region = Number(sql(`SELECT id FROM regions WHERE campaign_id=${cid}`).trim());
  const meal = (await ok(page, "economy_item_save", { name: "Roast goose dinner", category: "Food and drink", coin_cost: 1, barter_cost: 2, wealth_level: 3 }, cid)).item;
  await ok(page, "economy_item_save", { name: "Forged papers", category: "Services", coin_cost: 160, favour_size: 2, is_secret: true }, cid);
  const fund = (await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 10 }, cid)).id;
  await ok(page, "funds_save", { currency: "Gold crowns", location: "Strongbox", amount: 1 }, cid);

  await page.goto(`index.html#/c/${cid}/economy`);
  const row = page.locator(".econ-table tr").filter({ hasText: "Roast goose dinner" });
  await expect(row).toContainText("1 sm");
  await expect(page.locator(".econ-shifts")).toContainText("Shifts in Home");
  await page.getByRole("button", { name: "+ New shift" }).click();
  const d = page.locator(".econ-dialog");
  await expect(d.getByLabel("Where")).toHaveValue(String(region));   // the region the party is in
  await d.getByLabel("What").selectOption({ label: "Food and drink" });
  await d.getByLabel("Prices times").fill("1.5");
  await d.getByLabel("Availability").selectOption("scarce");
  await d.getByLabel("Why").fill("Winter famine");
  await d.getByLabel("Lasts until").fill("12 Secondmonth");
  await d.getByRole("button", { name: "Add shift" }).click();
  await expect(page.locator(".econ-shift")).toContainText("Food and drink × 1.5, and Scarce");
  await expect(page.locator(".econ-shift")).toContainText("Winter famine · until 12 Secondmonth 1");
  await expect(row).toContainText("1 sm 5 bits");
  await expect(row).toContainText("usually 1 sm");
  await expect(row.locator(".econ-badge")).toHaveText("Scarce");
  // elsewhere the book's own price stands
  await page.getByLabel("Prices in", { exact: true }).selectOption({ label: "Everywhere" });
  await expect(row).not.toContainText("usually");
  await page.getByLabel("Prices in", { exact: true }).selectOption(String(region));

  // the party has 10 sm and a crown (30 sm in all): enough for the meal, and paying takes it off the funds line
  await row.getByRole("button", { name: "Roast goose dinner" }).click();
  const afford = page.locator(".econ-afford");
  await expect(afford).toContainText("Party coins: 1 Gold crown 10 sm");
  await expect(afford.locator(".econ-badge.on").first()).toHaveText("Enough");
  await expect(afford).toContainText("Trade goods: worth 0 Day's food");
  await afford.getByRole("button", { name: "Pay in coins…" }).click();
  await expect(d.getByLabel("Amount")).toHaveValue("1.5");
  await expect(d.getByLabel("What for")).toHaveValue("Roast goose dinner");
  await d.getByRole("button", { name: "Save entry" }).click();
  await expect(afford).toContainText("Party coins: 1 Gold crown 8 sm 5 bits");
  expect((await api(page, "holdings", undefined, cid)).json.funds.find(f => f.id === fund).amount).toBe(8.5);
  await page.locator(".econ-head .subtabs").getByRole("link", { name: "Ledger" }).click();
  const line = page.locator(".econ-entry").first();
  await expect(line.locator(".econ-amt")).toHaveText("− 1.5 sm");
  await expect(line).toContainText("Roast goose dinner");
  await expect(line).toContainText("Party Funds · Strongbox");

  // a player sees the shifted price but not the GM-only item, and can't add a shift
  await pp.goto(`index.html#/c/${cid}/economy`);
  await expect(pp.locator(".econ-table tr").filter({ hasText: "Roast goose dinner" })).toContainText("1 sm 5 bits");
  await expect(pp.locator(".econ-table")).not.toContainText("Forged papers");
  await expect(pp.getByRole("button", { name: "+ New shift" })).toHaveCount(0);
  expect((await api(pp, "economy_shift_save", { multiplier: 2 }, cid)).status).toBe(403);
  expect((await api(pp, "economy_item_delete", { id: meal.id }, cid)).status).toBe(403);
  await expect(page.locator(".econ-table tr.secret")).toHaveCount(0);   // the GM is on the Ledger
  expectNoErrors(errors);
});

test("the ledger keeps coins, goods, wealth and notes; a regular cost comes off as time passes; a player adds and deletes their own", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy ledger");
  const fund = (await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 50 }, cid)).id;
  await page.goto(`index.html#/c/${cid}/economy/ledger`);
  await expect(page.locator(".econ-ledger")).toContainText("Nothing in the ledger yet");

  // goods: a trade good the party hasn't got yet becomes a Gear and Loot row
  await page.getByRole("button", { name: "+ New entry" }).click();
  const d = page.locator(".econ-dialog");
  await d.getByLabel("Trade goods").check();
  await d.getByLabel("Gained", { exact: true }).check();
  await d.getByLabel("Amount").fill("12");
  await d.getByLabel("What for").fill("Bought rations in Altdorf");
  await d.getByRole("button", { name: "Save entry" }).click();
  await expect(page.locator(".econ-entry").first().locator(".econ-amt")).toHaveText("+ 12 Day's food");
  await expect(page.locator(".econ-goods")).toContainText("Day's food 12");
  expect((await api(page, "holdings", undefined, cid)).json.gear.find(g => g.item === "Day's food").amount).toBe(12);

  // an amount changed by hand on Party Funds is noted too
  await ok(page, "funds_save", { id: fund, currency: "Silver marks", location: "Strongbox", amount: 42 }, cid);
  // wealth: the party's own level, set and then changed
  await page.reload();
  await page.locator(".econ-wealth").getByRole("button", { name: "The party: not set" }).click();
  await d.getByLabel("Level").selectOption("3");
  await d.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".econ-wealth")).toContainText("The party: 3 Comfortable");
  await ok(page, "economy_wealth_set", { character_id: 0, level: 2, description: "Lost the lawsuit" }, cid);

  // a regular cost: 5 sm every 2 days from tomorrow; four days on, it has come off twice
  await page.locator(".econ-costs").getByRole("button", { name: "+ Regular cost" }).click();
  await d.getByLabel("What", { exact: true }).fill("Upkeep: the watchtower");
  await d.getByLabel("Amount each time").fill("5");
  await d.getByLabel("Every how many days").fill("2");
  await d.getByRole("button", { name: "Add regular cost" }).click();
  await expect(page.locator(".econ-cost")).toContainText("− 5 sm Upkeep: the watchtower");
  await expect(page.locator(".econ-cost")).toContainText("in 1 day · every 2 days");
  await ok(page, "set_time", { current_shift: 8 + 4 * 4 }, cid);
  await page.reload();
  const upkeep = page.locator(".econ-entry").filter({ hasText: "Upkeep: the watchtower" });
  await expect(upkeep).toHaveCount(2);
  await expect(upkeep.first().locator(".econ-amt")).toHaveText("− 5 sm");
  await expect(upkeep.first().locator(".econ-who")).toContainText("Regular cost");
  await expect(page.locator(".econ-funds")).toContainText("32");
  await expect(page.locator(".econ-cost")).toContainText("in 1 day");
  await expect(page.locator(".econ-entry").filter({ hasText: "Changed on Party Funds" }).locator(".econ-amt")).toHaveText("− 8 sm");
  await expect(page.locator(".econ-entry").filter({ hasText: "Lost the lawsuit" }).locator(".econ-amt")).toHaveText("Wealth 3 → 2");
  // the filter keeps to one kind
  await page.locator(".econ-filters").getByRole("button", { name: "Wealth" }).click();
  await expect(page.locator(".econ-entry")).toHaveCount(2);
  await page.locator(".econ-filters").getByRole("button", { name: "All" }).click();

  // a player writes a note and deletes it; the GM's lines are not theirs to delete
  await pp.goto(`index.html#/c/${cid}/economy/ledger`);
  await pp.getByRole("button", { name: "+ New entry" }).click();
  const pd = pp.locator(".econ-dialog");
  await pd.getByLabel("Note", { exact: true }).check();
  await pd.getByLabel("What for").fill("Pip owes the party a round");
  await pd.getByRole("button", { name: "Save entry" }).click();
  const note = pp.locator(".econ-entry").filter({ hasText: "Pip owes the party a round" });
  await expect(note.locator(".econ-amt")).toHaveText("Note");
  await expect(pp.locator(".econ-entry").filter({ hasText: "Upkeep" }).first().getByRole("button")).toHaveCount(0);
  const theirs = (await api(page, "economy_ledger", undefined, cid)).json.entries.find(e => e.description === "Bought rations in Altdorf").id;
  expect((await api(pp, "economy_entry_delete", { id: theirs }, cid)).status).toBe(403);
  await note.getByRole("button").click();
  await pp.locator("dialog[open]").getByRole("button", { name: "Delete" }).click();
  await expect(note).toHaveCount(0);
  expectNoErrors(errors);
});

test("favours: owed to the party and by it, a secret one only the GM sees until revealed, called in with a note", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy favours");
  await page.goto(`index.html#/c/${cid}/economy/favours`);
  await expect(page.locator(".econ-favcol").first()).toContainText("No one owes the party a favour");

  await page.getByRole("button", { name: "+ New favour" }).click();
  const d = page.locator(".econ-dialog");
  await d.getByLabel("With").fill("Captain Aldric Voss");
  await d.getByLabel("Major").check();
  await d.getByLabel("What for").fill("they brought his daughter back");
  await d.getByRole("button", { name: "Add favour" }).click();
  const voss = page.locator(".econ-favour").filter({ hasText: "Captain Aldric Voss" });
  await expect(voss).toContainText("Owes the party: they brought his daughter back");
  await expect(voss.locator(".econ-badge")).toHaveText("Major");

  await page.getByRole("button", { name: "+ New favour" }).click();
  await d.getByLabel("The party owes").check();
  await d.getByLabel("With").fill("Baron von Keller");
  await d.getByLabel("Significant").check();
  await d.getByLabel("GM only").check();
  await d.getByRole("button", { name: "Add favour" }).click();
  const baron = page.locator(".econ-favour").filter({ hasText: "Baron von Keller" });
  await expect(baron).toHaveClass(/secret/);
  await expect(baron).toContainText("The party owes them");

  // the player sees the open favour, not the secret one or its ledger line, and can't make a secret one
  await pp.goto(`index.html#/c/${cid}/economy/favours`);
  await expect(pp.locator(".econ-favour")).toHaveCount(1);
  await expect(pp.locator(".econ-favour")).toContainText("Captain Aldric Voss");
  const seen = (await api(pp, "economy_ledger", undefined, cid)).json.entries.map(e => e.description);
  expect(seen).toEqual(["Major favour owed to the party by Captain Aldric Voss: they brought his daughter back"]);
  expect((await api(pp, "economy_favour_save", { other_name: "Nobody", is_secret: true }, cid)).status).toBe(403);
  // the player calls the captain's favour in
  await pp.locator(".econ-favour").getByRole("button", { name: "Call in…" }).click();
  await pp.locator("dialog[open] input").fill("an escort through the Reikwald");
  await pp.locator("dialog[open]").getByRole("button", { name: "Call in" }).click();
  await expect(pp.locator(".econ-favour")).toHaveCount(0);
  await pp.locator(".econ-settled summary").click();
  await expect(pp.locator(".econ-settled")).toContainText("Captain Aldric Voss owed the party");
  await expect(pp.locator(".econ-settled")).toContainText("an escort through the Reikwald");

  // the GM reveals the baron's; the player then sees it and its history
  await page.reload();
  await page.locator(".econ-favour").filter({ hasText: "Baron von Keller" }).getByRole("button", { name: "Reveal to players" }).click();
  await expect(page.locator(".econ-favour.secret")).toHaveCount(0);
  await pp.reload();
  await expect(pp.locator(".econ-favour")).toContainText("Baron von Keller");
  expect((await api(pp, "economy_ledger", undefined, cid)).json.entries.map(e => e.description)).toContain("Significant favour owed to Baron von Keller by the party");
  // deleting a favour takes its ledger lines with it; a player can't delete the GM's
  const id = (await api(page, "economy", undefined, cid)).json.favours.find(f => f.other_name === "Baron von Keller").id;
  expect((await api(pp, "economy_favour_delete", { id }, cid)).status).toBe(403);
  await ok(page, "economy_favour_delete", { id }, cid);
  expect((await api(page, "economy_ledger", undefined, cid)).json.entries.map(e => e.description).join()).not.toContain("Baron");
  expectNoErrors(errors);
});

test("the economy is copied with a campaign, its ledger pointing at the copy's own funds", async ({ page, browser }) => {
  const { cid } = await gmAndPlayer(page, browser, "Economy copy");
  const fund = (await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 20 }, cid)).id;
  await ok(page, "economy_item_save", { name: "Rope", coin_cost: 3 }, cid);
  await ok(page, "economy_entry_save", { kind: "coins", amount: -3, fund_id: fund, description: "Rope" }, cid);
  await ok(page, "economy_cost_save", { name: "Wages", amount: 2, fund_id: fund, every_days: 7 }, cid);
  await ok(page, "economy_favour_save", { other_name: "Old Petra", size: 1 }, cid);
  const copy = (await ok(page, "campaign_copy", { name: "Economy copied" }, cid)).id;
  const e = (await api(page, "economy", undefined, copy)).json;
  expect(e.config.coins.base.name).toBe("Silver mark");
  expect(e.items.map(i => i.name)).toContain("Rope");
  expect(e.favours.map(f => f.other_name)).toEqual(["Old Petra"]);
  expect(e.funds).toHaveLength(1);
  expect(e.funds[0].id).not.toBe(fund);
  expect(e.costs[0].fund_id).toBe(e.funds[0].id);
  expect((await api(page, "economy_ledger", undefined, copy)).json.entries).toHaveLength(2);
  expect(sql(`SELECT COUNT(*) FROM economy_ledger l JOIN party_funds f ON f.id=l.fund_id WHERE l.campaign_id=${copy} AND f.campaign_id=${copy}`).trim()).toBe("1");
  // a copy of the setup alone takes the ways to pay and the price book, not the ledger or the favours
  const setup = (await ok(page, "campaign_copy", { name: "Economy setup only", setup: true }, cid)).id;
  const s = (await api(page, "economy", undefined, setup)).json;
  expect(s.items.map(i => i.name)).toContain("Rope");
  expect(s.favours).toEqual([]);
  expect((await api(page, "economy_ledger", undefined, setup)).json.entries).toEqual([]);
});

/** A template whose sheet has a Holdings page, and a character on it made by whoever p is signed in as. */
async function characterOf(gm, p, cid, name) {
  const layout = { sections: [{ key: "stats", title: "Stats", fields: [{ key: "str", label: "Strength", type: "number" }] }, { key: "personal_holdings", title: "Personal Holdings", page: "Holdings", holdings: true, fields: [] }] };
  const tpl = (await ok(gm, "template_save", { name: `Economy sheet ${cid} ${name}`, game: "Test RPG", layout })).template;
  return (await ok(p, "character_create", { template_id: tpl.id, name }, cid)).character;
}

test("a price book is uploaded from an Excel file, and other spreadsheet kinds are turned away", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid } = await gmAndPlayer(page, browser, "Economy Excel");
  await page.goto(`index.html#/c/${cid}/economy`);
  const xlsx = makeXlsx([["Item", "Category", "Coins", "Barter", "Wealth", "Availability"], ["Rope, 50 ft", "Gear", 3, 2, "Poor", "Scarce"], ["Riding horse", "Animals", "12 crowns", "", "Rich", ""], ["Broken", "Gear", "lots", "", "", ""]]);
  await page.getByLabel("Price book file").setInputFiles({ name: "prices.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx });
  const d = page.locator(".econ-dialog");
  await expect(d).toContainText("2 items read from prices.xlsx: 2 new, 0 already in the book");
  await expect(d).toContainText('Row 4: "lots" isn\'t a price in coins');
  await d.getByRole("button", { name: "Add 2 items" }).click();
  await expect(page.locator("#toast")).toContainText("2 added, 0 changed");
  const items = (await api(page, "economy", undefined, cid)).json.items;
  expect(items.find(i => i.name === "Rope, 50 ft")).toMatchObject({ category: "Gear", coin_cost: 3, barter_cost: 2, wealth_level: 1, availability: "scarce" });
  expect(items.find(i => i.name === "Riding horse")).toMatchObject({ coin_cost: 240, wealth_level: 4 });
  // an old Excel file, or a file that only claims to be Excel, adds nothing and says why
  await page.getByLabel("Price book file").setInputFiles({ name: "prices.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("old") });
  await expect(page.locator("dialog[open]")).toContainText("Save it as Excel (.xlsx) or CSV");
  await page.locator("dialog[open]").getByRole("button").last().click();
  await page.getByLabel("Price book file").setInputFiles({ name: "notreally.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("Item,Coins\nRope,1\n") });
  await expect(page.locator("dialog[open]")).toContainText("That isn't an Excel (.xlsx) file.");
  expectNoErrors(errors);
});

test("deleting a ledger entry can put back what it changed: coins, goods and a wealth level", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy undo");
  const fund = (await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 50 }, cid)).id;
  const amount = async () => (await api(page, "economy", undefined, cid)).json.funds.find(f => f.id === fund)?.amount;
  const entry = async what => (await api(page, "economy_ledger", undefined, cid)).json.entries.find(e => e.description === what);
  const session = (await ok(page, "session_save", {}, cid)).session;
  await ok(page, "economy_entry_save", { kind: "coins", amount: -8, fund_id: fund, description: "A round for the inn" }, cid);
  await ok(page, "economy_entry_save", { kind: "coins", amount: -5, fund_id: fund, description: "Toll at the bridge" }, cid);
  expect(await amount()).toBe(37);

  // the ledger's day says which session it was, and links to it
  await page.goto(`index.html#/c/${cid}/economy/ledger`);
  const label = page.locator(".econ-day .econ-session");
  await expect(label).toHaveText(`Session ${session.number}`);
  await expect(label).toHaveAttribute("href", `#/c/${cid}/sessions/${session.id}`);

  // put back: the line goes and the 8 returns to the funds line
  const round = page.locator(".econ-entry").filter({ hasText: "A round for the inn" });
  await round.getByRole("button").click();
  const d = page.locator("dialog[open]");
  await expect(d).toContainText("Delete this ledger entry?");
  await expect(d.getByLabel("Put it back as well")).toBeChecked();
  await expect(d.locator(".econ-undo-what")).toHaveText("Putting it back: 8 sm goes back on Party Funds.");
  await d.getByRole("button", { name: "Delete entry" }).click();
  await expect(page.locator("#toast")).toContainText("Entry deleted and put back");
  await expect(round).toHaveCount(0);
  await expect(page.locator(".econ-funds")).toContainText("45");
  expect(await amount()).toBe(45);
  // only the line: the toll stays paid
  await page.locator(".econ-entry").filter({ hasText: "Toll at the bridge" }).getByRole("button").click();
  await d.getByLabel("Only take the line out").check();
  await d.getByRole("button", { name: "Delete entry" }).click();
  await expect(page.locator("#toast")).toContainText("Entry deleted");
  await expect(page.locator(".econ-entry").filter({ hasText: "Toll at the bridge" })).toHaveCount(0);
  expect(await amount()).toBe(45);

  // goods come back out of Gear and Loot
  await ok(page, "economy_entry_save", { kind: "goods", amount: 12, unit: "Day's food", description: "Rations bought" }, cid);
  await ok(page, "economy_entry_save", { kind: "goods", amount: -4, unit: "Day's food", description: "Rations eaten" }, cid);
  const food = async () => (await api(page, "holdings", undefined, cid)).json.gear.find(g => g.item === "Day's food").amount;
  expect(await food()).toBe(8);
  expect((await ok(page, "economy_entry_delete", { id: (await entry("Rations eaten")).id, undo: true }, cid)).undone).toBe(true);
  expect(await food()).toBe(12);
  // a wealth level returns to what it was, and to unset when the entry was the first to set one
  await ok(page, "economy_wealth_set", { character_id: 0, level: 3, description: "A good season" }, cid);
  await ok(page, "economy_wealth_set", { character_id: 0, level: 1, description: "The fire" }, cid);
  await ok(page, "economy_entry_delete", { id: (await entry("The fire")).id, undo: true }, cid);
  expect((await api(page, "economy", undefined, cid)).json.wealth["0"]).toBe(3);
  await ok(page, "economy_entry_delete", { id: (await entry("A good season")).id, undo: true }, cid);
  expect((await api(page, "economy", undefined, cid)).json.wealth["0"]).toBeUndefined();

  // a note changes nothing, and an entry whose funds line is gone has nothing to put back; a player can't undo the GM's
  await ok(page, "economy_entry_save", { kind: "note", description: "Just a note" }, cid);
  expect((await entry("Just a note")).can_undo).toBe(false);
  expect((await api(page, "economy_entry_delete", { id: (await entry("Just a note")).id, undo: true }, cid)).status).toBe(400);
  await ok(page, "economy_entry_save", { kind: "coins", amount: -1, fund_id: fund, description: "A candle" }, cid);
  expect((await entry("A candle")).can_undo).toBe(true);
  expect((await api(pp, "economy_entry_delete", { id: (await entry("A candle")).id, undo: true }, cid)).status).toBe(403);
  await ok(page, "funds_delete", { id: fund }, cid);
  expect((await entry("A candle")).can_undo).toBe(false);
  expect((await api(page, "economy_entry_delete", { id: (await entry("A candle")).id, undo: true }, cid)).status).toBe(400);
  await page.reload();
  await page.locator(".econ-entry").filter({ hasText: "A candle" }).getByRole("button").click();
  await expect(d).toContainText("only the line can be taken out");
  await expect(d.getByLabel("Put it back as well")).toHaveCount(0);
  await d.getByRole("button", { name: "Delete entry" }).click();
  await expect(page.locator(".econ-entry").filter({ hasText: "A candle" })).toHaveCount(0);
  expectNoErrors(errors);
});

test("a character's Personal Funds keep their own ledger lines, seen by its player and the GM only", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy personal");
  const quin = person("Quin");
  const qp = await (await newContext(browser)).newPage();
  await signIn(qp, quin);
  await approve(browser, quin.email);
  await ok(page, "member_add", { email: quin.email, role: "player" }, cid);
  const ch = await characterOf(page, pp, cid, "Brannoc");
  await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 50 }, cid);
  const purse = (await ok(pp, "funds_save", { character_id: ch.id, currency: "Silver marks", location: "Purse", amount: 30 }, cid)).id;

  // Pip spends from Brannoc's purse through the ledger
  await pp.goto(`index.html#/c/${cid}/economy/ledger`);
  const mine = pp.locator(".econ-personal .econ-person");
  await expect(mine).toContainText("Brannoc");
  await expect(mine).toContainText("30");
  await pp.getByRole("button", { name: "+ New entry" }).click();
  const d = pp.locator(".econ-dialog");
  await expect(d.getByLabel("Funds line").locator("optgroup")).toHaveCount(2);
  await d.getByLabel("Funds line").selectOption({ label: "Silver marks · Purse (30)" });
  await d.getByLabel("Amount").fill("4");
  await d.getByLabel("What for").fill("New boots");
  await d.getByRole("button", { name: "Save entry" }).click();
  const boots = pp.locator(".econ-entry").filter({ hasText: "New boots" });
  await expect(boots.locator(".econ-amt")).toHaveText("− 4 sm");
  await expect(boots.locator(".econ-where")).toHaveText("Brannoc · Personal Funds · Purse");
  await expect(mine).toContainText("26");
  await expect(pp.locator(".econ-funds")).toContainText("50");   // the party's money is untouched
  // an amount changed by hand on the sheet's Holdings page is noted against the character too
  await ok(pp, "funds_save", { id: purse, character_id: ch.id, currency: "Silver marks", location: "Purse", amount: 20 }, cid);
  const seenBy = async p => (await api(p, "economy_ledger", undefined, cid)).json.entries.filter(e => e.personal).map(e => [e.description, e.amount, e.character.name]);
  expect(await seenBy(pp)).toEqual([["Changed on Personal Funds", -6, "Brannoc"], ["New boots", -4, "Brannoc"]]);

  // the other player sees none of it, and can neither post to the purse nor delete its lines
  expect(await seenBy(qp)).toEqual([]);
  expect((await api(qp, "economy", undefined, cid)).json.personal).toEqual([]);
  expect((await api(qp, "economy_entry_save", { kind: "coins", amount: -1, fund_id: purse, description: "Not mine" }, cid)).status).toBeGreaterThanOrEqual(400);
  const id = (await api(pp, "economy_ledger", undefined, cid)).json.entries.find(e => e.description === "New boots").id;
  expect((await api(qp, "economy_entry_delete", { id, undo: true }, cid)).status).toBe(404);
  await qp.goto(`index.html#/c/${cid}/economy/ledger`);
  await expect(qp.locator(".econ-ledger")).toBeVisible();
  await expect(qp.locator(".econ-personal")).toHaveCount(0);
  await expect(qp.locator(".econ-entry").filter({ hasText: "New boots" })).toHaveCount(0);

  // the GM sees every character's lines, and picks whose to read
  await ok(page, "economy_entry_save", { kind: "note", description: "The party met a tinker" }, cid);
  await page.goto(`index.html#/c/${cid}/economy/ledger`);
  await expect(page.locator(".econ-entry")).toHaveCount(3);
  await page.getByLabel("Whose").selectOption({ label: "Brannoc" });
  await expect(page.locator(".econ-entry")).toHaveCount(2);
  await page.getByLabel("Whose").selectOption({ label: "The party" });
  await expect(page.locator(".econ-entry")).toHaveCount(1);
  await expect(page.locator(".econ-entry")).toContainText("The party met a tinker");
  await page.getByLabel("Whose").selectOption({ label: "Everyone" });
  // the GM puts the boots back: the 4 returns to the purse
  await page.locator(".econ-entry").filter({ hasText: "New boots" }).getByRole("button").click();
  await expect(page.locator("dialog[open] .econ-undo-what")).toHaveText("Putting it back: 4 sm goes back on Brannoc's Personal Funds.");
  await page.locator("dialog[open]").getByRole("button", { name: "Delete entry" }).click();
  await expect(page.locator(".econ-personal .econ-person")).toContainText("24");
  expectNoErrors(errors);
});

test("Travel says what the regular costs will take on the way, and whether the party has it", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid } = await gmAndPlayer(page, browser, "Economy travel");
  const trip = async km => {
    await page.locator("input[name=distance]").fill(String(km));
    await page.getByRole("button", { name: "Calculate" }).click();
  };
  await page.goto(`index.html#/c/${cid}/travel`);
  await page.locator("select.travel-mode").selectOption("overland");
  await page.locator("input[name=speed]").fill("5");
  await page.locator("select[name=shifts]").selectOption("4");
  // with no regular cost yet, it says how to have rations taken off
  await trip(360);
  const note = page.locator(".result .travel-costs");
  await expect(note).toContainText("No regular costs are set");
  await expect(note.getByRole("link", { name: "Add rations as a regular cost" })).toHaveAttribute("href", `#/c/${cid}/economy/ledger`);

  // 360 km at 5 km/h, four 6-hour shifts a day, is three days: rations come off three times, and the party has 4
  await ok(page, "economy_entry_save", { kind: "goods", amount: 4, unit: "Day's food", description: "Rations bought" }, cid);
  const fund = (await ok(page, "funds_save", { currency: "Silver marks", location: "Strongbox", amount: 50 }, cid)).id;
  const costs = (await ok(page, "economy_cost_save", { name: "Rations", amount: 2, good: "Day's food", every_days: 1 }, cid)).costs;
  await ok(page, "economy_cost_save", { name: "Guide's wages", amount: 5, fund_id: fund, every_days: 2 }, cid);
  await ok(page, "economy_cost_save", { name: "Rent", amount: 40, fund_id: fund, every_days: 30, next_day: 400 }, cid);
  await trip(360);
  await expect(note.locator("h4")).toContainText("Regular costs on the way");
  const rations = note.locator(`li[data-cost="${costs[0].id}"]`);
  await expect(rations).toHaveText("6 Day's food for Rations (3 times): the party has 4, which is 2 short");
  await expect(rations.locator(".bad")).toHaveCount(1);
  await expect(note.locator("li").filter({ hasText: "Guide's wages" })).toHaveText("5 Silver marks for Guide's wages: the party has 50");
  await expect(note.locator("li")).toHaveCount(2);   // the rent isn't due on the way
  await expect(note).toContainText("Over 3 days.");
  // with enough food nothing is short
  await ok(page, "economy_entry_save", { kind: "goods", amount: 6, unit: "Day's food", description: "More rations" }, cid);
  await trip(360);
  await expect(rations).toHaveText("6 Day's food for Rations (3 times): the party has 10");
  await expect(note.locator(".bad")).toHaveCount(0);
  // a trip that ends the same day has no note
  await trip(10);
  await expect(page.locator(".result")).toBeVisible();
  await expect(page.locator(".result .travel-costs")).toBeHidden();
  expectNoErrors(errors);
});

test("favours show on the Encyclopedia entry and the character sheet they are about", async ({ page, browser }) => {
  const errors = watchErrors(page);
  const { cid, pp } = await gmAndPlayer(page, browser, "Economy favour boxes");
  const voss = (await ok(page, "entry_save", { name: "Captain Aldric Voss", category: "person", notes: "<p>Captain of the watch</p>" }, cid)).id;
  const plain = (await ok(page, "entry_save", { name: "Old Petra", category: "person", notes: "<p>Sells herbs</p>" }, cid)).id;
  const ch = await characterOf(page, pp, cid, "Brannoc");
  await ok(page, "economy_favour_save", { other_name: "Captain Aldric Voss", owed_to_party: true, size: 3, description: "they brought his daughter back" }, cid);
  await ok(page, "economy_favour_save", { other_name: "Captain Aldric Voss", character_id: ch.id, size: 1, description: "a night's lodging" }, cid);
  await ok(page, "economy_favour_save", { other_name: "Captain Aldric Voss", owed_to_party: true, size: 2, description: "kept quiet about the smuggling", is_secret: true }, cid);
  const done = (await ok(page, "economy_favour_save", { other_name: "Captain Aldric Voss", owed_to_party: true, size: 1, description: "a drink" }, cid));
  const all = (await api(page, "economy", undefined, cid)).json.favours;
  await ok(page, "economy_favour_settle", { id: all.find(f => f.description === "a drink").id, status: "repaid" }, cid);
  expect(done.ok).toBe(true);

  // the GM's page for the captain lists the three open ones, the secret one marked, and counts the settled one
  await page.goto(`index.html#/c/${cid}/encyclopedia/${voss}`);
  const box = page.locator(".econ-favbox");
  await expect(box.locator("h4")).toContainText("Favours");
  await expect(box.locator("li")).toHaveCount(3);
  await expect(box.locator("li").filter({ hasText: "daughter" })).toContainText("Major Captain Aldric Voss owes the party: they brought his daughter back");
  await expect(box.locator("li").filter({ hasText: "lodging" })).toContainText("Small Brannoc owes Captain Aldric Voss: a night's lodging");
  await expect(box.locator("li.secret")).toContainText("kept quiet about the smuggling");
  await expect(box).toContainText("1 settled.");
  await expect(box.getByRole("link", { name: "Open Favours" })).toHaveAttribute("href", `#/c/${cid}/economy/favours`);
  // an entry no favour is about has no box
  await page.goto(`index.html#/c/${cid}/encyclopedia/${plain}`);
  await expect(page.locator("h2, h1").filter({ hasText: "Old Petra" }).first()).toBeVisible();
  await expect(page.locator(".econ-favbox")).toHaveCount(0);

  // the player sees the open ones that aren't secret, on the captain's page and on Brannoc's sheet
  await pp.goto(`index.html#/c/${cid}/encyclopedia/${voss}`);
  await expect(pp.locator(".econ-favbox li")).toHaveCount(2);
  await expect(pp.locator(".econ-favbox")).not.toContainText("smuggling");
  await pp.goto(`index.html#/c/${cid}/characters/${ch.id}`);
  const sheet = pp.locator(".econ-favbox");
  await expect(sheet.locator("li")).toHaveCount(1);
  await expect(sheet.locator("li")).toContainText("Brannoc owes Captain Aldric Voss: a night's lodging");
  await expect(sheet.locator("li a")).toHaveAttribute("href", `#/c/${cid}/encyclopedia/${voss}`);
  // the answers hold only what the asker may see, and nothing once favours are turned off
  const about = async () => (await pp.request.get(`api/index.php?${new URLSearchParams({ a: "economy_favours", cid, entry_id: voss })}`)).json();
  expect((await about()).favours.map(f => f.description).sort()).toEqual(["a drink", "a night's lodging", "they brought his daughter back"]);
  await ok(page, "economy_config_save", { config: { ...CONFIG, favours: { on: false } } }, cid);
  expect(await about()).toMatchObject({ on: false, favours: [] });
  await pp.reload();
  await expect(pp.locator(".sheet-page, .sheet").first()).toBeVisible();
  await expect(pp.locator(".econ-favbox")).toHaveCount(0);
  expectNoErrors(errors);
});
