// Browser checks with sample weather data: phone and desktop layouts, the plan, the setup sheet,
// the content security policy, and untrusted labels shown as text.
//   npm install --no-save --package-lock=false playwright && npx playwright install chromium
//   node tests/mobile.browser.cjs
// CHROMIUM_PATH points at another Chromium; SCREENSHOT_DIR keeps the screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const { fixture } = require('./fixture.cjs');

const root = path.resolve(__dirname, '..');
const screenshotDir = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), 'pv-forecast-preview');
fs.mkdirSync(screenshotDir, { recursive: true });
const fixedNow = '2026-12-22T23:40:00Z'; // 10:40 am on 23 Dec at the sample site (UTC+11)
const ATTACK = '<img src=x onerror="globalThis.pwned=1">';
const config = {
  lat: -35.2809, lon: 149.1301, systemKw: 6.6, inverterKw: 5, pr: .8, tilt: 22.5, azimuth: 180, forecastDays: 7,
  baseKw: .4, exportLimitKw: 3, gridCents: 30, feedInCents: 4, locationName: 'Canberra, ACT', configured: true,
  loads: [
    { kind: 'fixed', name: 'Pool pump', kw: 1.1, hours: 6, from: 8, to: 18 },
    { kind: 'fixed', name: 'Hot water heat pump', kw: 1, hours: 3, from: 9, to: 17 },
    { kind: 'fixed', name: ATTACK, kw: 1, hours: 1.5, from: 9, to: 18 },
    { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 18, kmPerKwh: 6 },
  ],
};
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname.replace(/^\/pv-forecast\//, '/');
  const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
});

function clockAt(context, iso) {
  return context.addInitScript(t => {
    const Original = Date;
    globalThis.Date = class extends Original { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return new Original(t).getTime(); } };
  }, iso);
}
async function newContext(browser, options = {}, now = fixedNow) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await clockAt(context, now);
  await context.addInitScript(c => { if (!localStorage.getItem('solar-forecast-config')) localStorage.setItem('solar-forecast-config', JSON.stringify(c)); }, config);
  const outside = [];
  await context.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1') return route.continue();
    if (u.hostname === 'api.open-meteo.com') return route.fulfill({ json: fixture(), headers: { 'access-control-allow-origin': '*' } });
    if (u.hostname === 'photon.komoot.io') return route.fulfill({ json: { features: [{ properties: { name: ATTACK, state: 'ACT', country: 'Australia' }, geometry: { coordinates: [149.130123, -35.280987] } }] }, headers: { 'access-control-allow-origin': '*' } });
    outside.push(u.href);
    return route.abort();
  });
  return { context, outside };
}
function watch(page) {
  const problems = [];
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', e => problems.push(e.message));
  return problems;
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/pv-forecast/`;
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {}) });
  try {
    // Phone
    const { context, outside } = await newContext(browser, { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const problems = watch(page);
    await page.goto(url);
    await page.locator('.plan-item').first().waitFor();
    assert.match(await page.locator('#heroTitle').textContent(), /big loads/);
    assert.match(await page.locator('#dailyRange').textContent(), /likely/);
    assert.equal(await page.locator('.day-chip').count(), 7);
    assert.equal(await page.locator('.plan-item').count(), 4);
    assert.equal(await page.locator('#chart svg').count(), 1);
    assert.ok(await page.locator('#valueNote').isVisible(), 'savings note shows with prices set');
    assert.ok(await page.locator('#capNote').isVisible(), 'export cap note shows with a limit set');
    assert.equal(await page.evaluate(() => globalThis.pwned), undefined);
    assert.equal(await page.locator('.plan-name').nth(2).textContent(), ATTACK, 'load names are text, not markup');
    await page.screenshot({ path: path.join(screenshotDir, 'phone.png'), fullPage: true });

    // Chart readout by touch and by keyboard
    const box = await page.locator('#chart svg').boundingBox();
    await page.touchscreen.tap(box.x + box.width * .5, box.y + box.height * .4);
    assert.match(await page.locator('#chartReadout').textContent(), /kW/);
    await page.locator('#chart').focus(); await page.keyboard.press('ArrowRight');
    assert.match(await page.locator('#chartReadout').textContent(), /kW/);

    // A cloudy day
    await page.locator('.day-chip').nth(2).click();
    assert.equal(await page.locator('.day-chip').nth(2).getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: path.join(screenshotDir, 'phone-cloudy-day.png'), fullPage: true });

    // Setup sheet: search, rounding, loads, save
    await page.locator('#headerGear').click();
    await page.locator('#configPanel[open]').waitFor();
    await page.screenshot({ path: path.join(screenshotDir, 'phone-setup.png') });
    await page.locator('#addressInput').fill('Canberra');
    await page.locator('.ac-name').waitFor();
    assert.equal(await page.locator('.ac-name').textContent(), `${ATTACK}, ACT, Australia`);
    await page.locator('.ac-name').click();
    await page.locator('#addLoadSelect').selectOption('Dryer');
    assert.equal(await page.locator('.load-card').count(), 5);
    await page.locator('#applyBtn').click();
    await page.locator('#configPanel').waitFor({ state: 'hidden' });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')));
    assert.equal(saved.lat, -35.28); assert.equal(saved.lon, 149.13);
    assert.equal(saved.loads.length, 5);
    await page.locator('.plan-item').nth(4).waitFor();
    assert.equal(await page.evaluate(() => globalThis.pwned), undefined);

    // An impossible load is refused with a message
    await page.locator('#headerGear').click();
    await page.locator('.load-card').last().locator('input[data-key="hours"]').fill('30');
    await page.locator('#applyBtn').click();
    assert.ok(await page.locator('#settingsError').isVisible());
    await page.locator('#configClose').click();

    assert.deepEqual(problems, [], 'no console errors or CSP violations');
    assert.deepEqual(outside, [], 'no requests to other sites');
    await context.close();

    // Evening in dark mode: opens on tomorrow, and asks how today went
    const evening = await newContext(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark' }, '2026-12-23T10:30:00Z');
    const night = await evening.context.newPage();
    const nightProblems = watch(night);
    await night.goto(url);
    await night.locator('.plan-item').first().waitFor();
    assert.equal(await night.locator('.day-chip[aria-pressed=true] .day-name').textContent(), 'Tomorrow');
    assert.ok(await night.locator('#logCard').isVisible());
    await night.locator('#actualInput').fill('31.5');
    await night.locator('#saveActual').click();
    const log = await night.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-log')));
    assert.equal(log['2026-12-23'].a, 31.5);
    await night.screenshot({ path: path.join(screenshotDir, 'phone-evening-dark.png'), fullPage: true });
    assert.deepEqual(nightProblems, []);
    await evening.context.close();

    // Desktop
    const desk = await newContext(browser, { viewport: { width: 1280, height: 900 } });
    const deskPage = await desk.context.newPage();
    const deskProblems = watch(deskPage);
    await deskPage.goto(url);
    await deskPage.locator('.plan-item').first().waitFor();
    await deskPage.screenshot({ path: path.join(screenshotDir, 'desktop.png'), fullPage: true });
    assert.deepEqual(deskProblems, []);
    await desk.context.close();

    // First run with nothing saved opens setup
    const fresh = await browser.newContext({ serviceWorkers: 'block' });
    await fresh.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const freshPage = await fresh.newPage();
    await freshPage.goto(url);
    await freshPage.locator('#configPanel[open]').waitFor();
    await fresh.close();
    console.log(`browser checks passed; screenshots in ${screenshotDir}`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
