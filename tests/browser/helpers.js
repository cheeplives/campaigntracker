// Shared setup for the cross-browser specs.
const { execFileSync } = require("child_process");
const { expect } = require("@playwright/test");

/* Collect everything that would show up red in a devtools console. Attach
 * before navigating; assert with expectNoErrors() at the end of the test. */
function watchErrors(page) {
  const errors = [];
  // WebKit logs "Fetch API cannot load <url> due to access control checks." for a same-origin request that a reload or
  // navigation cancels mid-flight, and Playwright reports that log line as a page error. It is not a script error (the
  // app's own catch still runs), so it is dropped for this site's API; anything cross-origin or elsewhere still counts.
  const cancelledFetch = /\/127\.0\.0\.1:\d+\/api\/\S+ due to access control checks\.$/;
  page.on("pageerror", e => { if (!cancelledFetch.test(e.message)) errors.push(`pageerror: ${e.message}`); });
  // Firefox logs "downloadable font: download failed ... status=2152398850" (NS_BINDING_ABORTED) for one of this site's
  // own fonts when a click leaves the page while the font is still loading. The page it belonged to is gone, so it is
  // dropped; a font that fails for any other reason (a 404, a bad file) has another status and still counts.
  const cancelledFont = /downloadable font: download failed .*status=2152398850 source: http:\/\/127\.0\.0\.1:\d+\/static\/fonts\//;
  page.on("console", m => {
    // A 401 from the sign-in probe is how a signed-out page learns it is signed out.
    if (m.type() === "error" && !/status of 40[13]/.test(m.text()) && !cancelledFont.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  return errors;
}
function expectNoErrors(errors) {
  expect(errors, "page errors / console errors").toEqual([]);
}

let seq = 0;
/** A fresh identity per call, so parallel tests never share an account. */
function person(name, extra = {}) {
  const id = `${Date.now()}${process.pid}${++seq}`;
  return { provider: "google", id, email: `${name.toLowerCase()}-${id}@example.test`, name, ...extra };
}
/** The admin listed in support/config.test.php's admin_identities. */
const ADMIN = { provider: "google", id: "admin-1", email: "gm@example.test", name: "Gail the GM" };

/** Sign this page's browser context in as `who`, through the same code path as
 * the OAuth callback (tests/support/login.php). Returns the CSRF token. */
async function signIn(page, who) {
  const res = await page.request.post("tests/support/login.php", { data: who });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).csrf;
}
/** Call the campaign API as whoever this page is signed in as. */
async function api(page, action, body, cid) {
  const me = await (await page.request.get("api/auth/me.php")).json();
  const qs = new URLSearchParams({ a: action, ...(cid ? { cid } : {}) });
  const res = body === undefined
    ? await page.request.get(`api/index.php?${qs}`)
    : await page.request.post(`api/index.php?${qs}`, { data: body, headers: { "X-CSRF-Token": me.csrf } });
  return { status: res.status(), json: await res.json() };
}
/** Approve a user by email, as the admin, from a separate context. */
async function approve(browser, email, status = "approved") {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, ADMIN);
  const { json } = await api(page, "users");
  const u = json.users.find(x => x.email === email);
  // Every spec approves through the one admin account, so a full run goes past the admin's
  // 60 changes a minute (and its writes a minute). Start those counts afresh; signin.spec checks the real limits.
  sql("DELETE FROM rate_limits WHERE bucket IN ('admin', 'write')");
  const r = await api(page, "user_status", { id: u.id, status });
  expect(r.status).toBe(200);
  await ctx.close();
}
/** Run SQL against the test database (for setting up migrated accounts). */
function sql(query) {
  const args = ["-h", process.env.DB_HOST || "127.0.0.1", "-P", process.env.DB_PORT || "3306", "-u", process.env.DB_USER || "root", "-N"];
  if (process.env.DB_PASSWORD) args.push(`-p${process.env.DB_PASSWORD}`);
  return execFileSync("mysql", [...args, process.env.DB_NAME || "chronicle_test"], { input: query }).toString();
}
/** Create a small campaign through the API and return its id. */
async function makeCampaign(page, name = "Test campaign") {
  const r = await api(page, "campaign_create", {
    name, description: "", current_shift: 8,
    calendar: { months: [{ name: "Firstmonth", days: 30 }, { name: "Secondmonth", days: 30 }], weekdays: ["One", "Two", "Three", "Four", "Five"], epochYear: 1 },
    settings: {}, regions: [{ name: "Home", settings: { climate: "temperate" }, current: true }], holidays: [],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.id;
}

/** Close the Feature Highlighter's dialog, which a save that names something new opens, without adding anything. */
async function notNow(page) {
  const d = page.locator("dialog.noun-dialog");
  await expect(d).toBeVisible();
  await d.getByRole("button", { name: "Not now" }).click();
  await expect(d).toHaveCount(0);
}

/** A w x h PNG, all one colour. */
/** A w x h PNG: plain grey, or with `gray(x, y)` (0..255) giving each pixel's grey. */
function makePng(w, h, gray) {
  const zlib = require("zlib");
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const t = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(t));
    return Buffer.concat([len, t, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x7f);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    if (gray) for (let x = 0; x < w; x++) raw.fill(gray(x, y), y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/** The grey of pixel (x, y) in a picture of terrain with hex lines of `size` (flat to flat) on it, 'hex_flat' or 'hex_pointy', its
 * pattern starting at (ox, oy): for makePng(w, h, hexGray("hex_flat", 40, 10, 7)). */
function hexGray(type, size, ox, oy) {
  const r = size / Math.sqrt(3), flip = type === "hex_pointy";
  let seed = 5;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return (x, y) => {
    const a = flip ? y - oy : x - ox, b = flip ? x - ox : y - oy;
    let best = 1e9;
    const i0 = Math.floor((a - r) / (1.5 * r));
    for (let i = i0 - 1; i <= i0 + 2; i++) {
      const ca = r + 1.5 * r * i, jj = Math.floor((b - size / 2 - (i & 1) * size / 2) / size);
      for (let j = jj - 1; j <= jj + 2; j++) {
        const cb = size / 2 + size * j + (((i % 2) + 2) % 2) * size / 2, dx = Math.abs(a - ca), dy = Math.abs(b - cb);
        best = Math.min(best, Math.abs(size / 2 - Math.max(dy, dx * Math.sqrt(3) / 2 + dy / 2)));
      }
    }
    return best < 0.8 ? 8 : 60 + rnd() * 20 + ((Math.floor(x / 41) * 7 + Math.floor(y / 53) * 3) % 3) * 25;
  };
}
/** A map (300 x 200) with its picture; returns its id. */
async function mapWithPicture(page, cid, extra = {}) {
  const id = (await api(page, "map_save", { name: "Sartar", ...extra }, cid)).json.map.id;
  const me = await (await page.request.get("api/auth/me.php")).json();
  const up = await page.request.post(`api/index.php?${new URLSearchParams({ a: "file_upload", cid })}`, {
    headers: { "X-CSRF-Token": me.csrf },
    multipart: { parent_type: "map", parent_id: String(id), file: { name: "map.png", mimeType: "image/png", buffer: makePng(300, 200) } },
  });
  expect(up.status()).toBe(200);
  expect((await api(page, "map_save", { id, image_id: (await up.json()).file.id }, cid)).status).toBe(200);
  return id;
}
// Every extra browser a test opens (a player's, a second GM's) is closed after the test: left open, each keeps
// a page process alive for the rest of the worker, and WebKit's runs out of memory before the suite ends.
const openContexts = [];
async function newContext(browser, options = {}) { const ctx = await browser.newContext(options); openContexts.push(ctx); return ctx; }
async function closeContexts() { await Promise.all(openContexts.splice(0).map(c => c.close())); }
/** A locator's box once it has stopped moving (a map that is still panning or fitting moves its markers). */
async function settledBox(locator) {
  let box = null;
  await expect.poll(async () => {
    const b = await locator.boundingBox(), same = box && b && Math.abs(b.x - box.x) < 0.5 && Math.abs(b.y - box.y) < 0.5;
    box = b;
    return same;
  }).toBe(true);
  return box;
}
/** Upload a token picture; returns the token. */
async function tokenUpload(page, cid, name) {
  const me = await (await page.request.get("api/auth/me.php")).json();
  const res = await page.request.post(`api/index.php?${new URLSearchParams({ a: "token_upload", cid })}`, {
    headers: { "X-CSRF-Token": me.csrf },
    multipart: { name, file: { name: "token.png", mimeType: "image/png", buffer: makePng(64, 64) } },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).token;
}

/** Bring out the campaign tabs: on an iPad in portrait the Legend is a drawer, closed until its » is pressed. */
async function openLegend(page) {
  const nav = page.locator("nav.tabs"), tuck = nav.locator(".legend-tuck");
  await nav.waitFor();
  // a page that draws itself again once its data is in draws a closed drawer: wait for that, and open it again if so
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(async () => {
    if (await tuck.isVisible() && await nav.evaluate(n => n.classList.contains("tucked"))) await tuck.click();
    await expect(page.locator("nav.tabs")).not.toHaveClass(/\btucked\b/, { timeout: 1000 });
  }).toPass({ timeout: 10000 });
}
/** Open a campaign tab by name from the Legend (out of its drawer, and out of a folded group, when it has to be). */
async function goTab(page, name) {
  await openLegend(page);
  // by CSS, not by role: a tab folded away is display: none, so it is not in the accessibility tree to be found
  const link = page.locator("nav.tabs a[data-group]").filter({ hasText: new RegExp(`^${name}$`) });
  if (!await link.isVisible()) {
    const group = await link.getAttribute("data-group");
    await page.locator("nav.tabs .tab-group button", { hasText: group }).click();
  }
  await link.click();
}
/** Open the ⋯ menu of a row, card or campaign named `name` (its "More for <name>") and press one of its items. */
async function pressMore(page, name, item) {
  await page.getByLabel(`More for ${name}`, { exact: true }).click();
  await page.locator(".kit-menu[open] .kit-menu-list").getByRole("button", { name: item }).click();
}
/** Open the one ⋯ menu inside `scope` (a row, card or page section) and press one of its items. */
async function moreIn(scope, item) {
  await scope.locator(".kit-menu > summary").click();
  await scope.locator(".kit-menu[open] .kit-menu-list").getByRole("button", { name: item }).click();
}
/** Open a map's ⚙ menu (Map settings) and press one of its items. */
async function gearAction(page, name) {
  await page.getByLabel("Map settings").click();
  await page.locator(".map-gear-menu").getByRole("button", { name }).click();
}
/** Open a map's Routes and Locations drawer, if it is closed (it starts closed on a phone). */
async function openDrawer(page) {
  await expect(page.locator(".map-routes")).toHaveClass(/open|closed/);   // drawn once the map has loaded
  if (/closed/.test(await page.locator(".map-routes").getAttribute("class"))) await page.getByRole("button", { name: "Show routes and locations" }).click();
  await expect(page.locator(".map-routes")).toHaveClass(/open/);
}
/** Opens the Pass time row from the ⏩ button in the bar at the top, unless it is open already. */
async function openPassTime(page) {
  const row = page.locator(".passtime");
  if (await row.isVisible()) return;
  await page.locator(".now-passbtn").click();
  await row.waitFor({ state: "visible" });
}

/** An Excel (.xlsx) file with one sheet, for upload tests: rows of cells (text or numbers). Text goes in the shared
 * strings unless inline is set; deflate (the default, as Excel writes) or stored. */
function makeXlsx(rows, { deflate = true, inline = false } = {}) {
  const zlib = require("zlib");
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const col = n => { let s = ""; for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const strings = [];
  const cell = (v, r, c) => {
    const ref = `${col(c)}${r + 1}`;
    if (v === "" || v === null || v === undefined) return "";
    if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
    if (inline) return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    let i = strings.indexOf(v);
    if (i < 0) i = strings.push(v) - 1;
    return `<c r="${ref}" t="s"><v>${i}</v></c>`;
  };
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const files = {
    "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "xl/workbook.xml": '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
    "xl/sharedStrings.xml": `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map(s => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`,
  };
  const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const parts = [], central = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflate ? zlib.deflateRawSync(raw) : raw, n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt32LE(crc(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(deflate ? 8 : 0, 10);
    dir.writeUInt32LE(crc(raw), 16); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(at, 42);
    parts.push(head, n, data); central.push(dir, n);
    at += 30 + n.length + data.length;
  }
  const dirSize = central.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(dirSize, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...central, end]);
}

module.exports = { makeXlsx, hexGray, openPassTime, openDrawer, gearAction, pressMore, moreIn, openLegend, goTab, newContext, closeContexts, makePng, mapWithPicture, settledBox, tokenUpload, notNow, watchErrors, expectNoErrors, person, ADMIN, signIn, api, approve, sql, makeCampaign };
