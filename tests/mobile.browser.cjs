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
// A neutral sample home for the screenshots: Sydney, generic appliances and prices.
const config = {
  lat: -33.87, lon: 151.21, systemKw: 6.6, inverterKw: 5, pr: .8, tilt: 22.5, azimuth: 180, forecastDays: 7,
  baseKw: .4, exportLimitKw: 3, gridCents: 30, feedInCents: 4, locationName: 'Sydney, NSW', configured: true,
  loads: [
    { kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1.5, from: 9, to: 18 },
    { kind: 'fixed', name: 'Washing machine', kw: 1, hours: 1.5, from: 8, to: 18 },
    { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 18, kmPerKwh: 6 },
  ],
};
// The same home with a load name that would run script if it were ever treated as markup.
const attackConfig = { ...config, loads: [...config.loads, { kind: 'fixed', name: ATTACK, kw: 1, hours: 1, from: 9, to: 18 }] };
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
async function newContext(browser, options = {}, now = fixedNow, settings = config) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await clockAt(context, now);
  await context.addInitScript(c => { if (!localStorage.getItem('solar-forecast-config')) localStorage.setItem('solar-forecast-config', JSON.stringify(c)); }, settings);
  const outside = [];
  await context.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1') return route.continue();
    if (u.hostname === 'api.open-meteo.com') return route.fulfill({ json: fixture(), headers: { 'access-control-allow-origin': '*' } });
    if (u.hostname === 'photon.komoot.io') return route.fulfill({ json: { features: [{ properties: { name: ATTACK, state: 'NSW', country: 'Australia' }, geometry: { coordinates: [151.209876, -33.868765] } }] }, headers: { 'access-control-allow-origin': '*' } });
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
    assert.equal(await page.locator('.plan-item').count(), 3);
    assert.equal(await page.locator('#chart svg').count(), 1);
    assert.ok(await page.locator('#valueNote').isVisible(), 'savings note shows with prices set');
    assert.ok(await page.locator('#capNote').isVisible(), 'export cap note shows with a limit set');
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
    await page.locator('#addressInput').fill('Sydney');
    await page.locator('.ac-name').waitFor();
    assert.equal(await page.locator('.ac-name').textContent(), `${ATTACK}, NSW, Australia`, 'place labels are text, not markup');
    await page.locator('.ac-name').click();
    await page.locator('#addLoadSelect').selectOption('Dryer');
    assert.equal(await page.locator('.load-card').count(), 4);
    await page.locator('#applyBtn').click();
    await page.locator('#configPanel').waitFor({ state: 'hidden' });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')));
    assert.equal(saved.lat, -33.87); assert.equal(saved.lon, 151.21);
    assert.equal(saved.loads.length, 4);
    await page.locator('.plan-item').nth(3).waitFor();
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

    // Backup: save the setup and log to a file, then load it into a fresh browser
    await night.locator('#headerGear').click();
    await night.locator('#backupSettings summary').click();
    const [download] = await Promise.all([night.waitForEvent('download'), night.locator('#backupSave').click()]);
    assert.match(download.suggestedFilename(), /^solar-forecast-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const backupPath = path.join(os.tmpdir(), 'pv-forecast-backup-test.json');
    await download.saveAs(backupPath);
    const file = JSON.parse(require('node:fs').readFileSync(backupPath, 'utf8'));
    assert.equal(file.log['2026-12-23'].a, 31.5);
    assert.equal(file.config.loads.length, config.loads.length);
    await night.locator('#configClose').click();
    assert.deepEqual(nightProblems, []);
    await evening.context.close();

    const restore = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    await clockAt(restore, '2026-12-23T10:30:00Z');
    await restore.route('**/*', r => { const h = new URL(r.request().url()).hostname; return h === '127.0.0.1' ? r.continue() : h === 'api.open-meteo.com' ? r.fulfill({ json: fixture(), headers: { 'access-control-allow-origin': '*' } }) : r.abort(); });
    const restorePage = await restore.newPage();
    const restoreProblems = watch(restorePage);
    await restorePage.goto(url);
    await restorePage.locator('#configPanel[open]').waitFor();
    await restorePage.locator('#backupSettings summary').click();
    // A file that isn't a backup is refused with a message
    const junkPath = path.join(os.tmpdir(), 'pv-forecast-not-a-backup.json');
    require('node:fs').writeFileSync(junkPath, JSON.stringify({ app: 'solar-forecast', version: 1, config: { lat: 1, lon: 1, configured: true }, extra: '<img src=x onerror=globalThis.pwned=1>' }));
    await restorePage.locator('#backupFile').setInputFiles(junkPath);
    await restorePage.locator('#backupMessage', { hasText: "isn't a Solar Forecast backup" }).waitFor();
    restorePage.once('dialog', d => d.accept());
    await restorePage.locator('#backupFile').setInputFiles(backupPath);
    await restorePage.locator('#backupMessage', { hasText: 'Restored your setup' }).waitFor();
    const restored = await restorePage.evaluate(() => [JSON.parse(localStorage.getItem('solar-forecast-config')), JSON.parse(localStorage.getItem('solar-forecast-log'))]);
    assert.equal(restored[0].lat, -33.87); assert.equal(restored[0].loads.length, config.loads.length);
    assert.equal(restored[1]['2026-12-23'].a, 31.5);
    assert.equal(await restorePage.locator('#cfgSystem').inputValue(), String(config.systemKw));
    await restorePage.locator('#configClose').click();
    await restorePage.locator('.plan-item').first().waitFor();
    assert.equal(await restorePage.evaluate(() => globalThis.pwned), undefined);

    // Cancelling keeps what's there; a valid backup with markup in its names shows it as text, also after a reload
    const before = await restorePage.evaluate(() => localStorage.getItem('solar-forecast-config'));
    const hostileFile = JSON.parse(require('node:fs').readFileSync(backupPath, 'utf8'));
    hostileFile.config.locationName = ATTACK; hostileFile.config.loads[0].name = ATTACK.slice(0, 40);
    const hostilePath = path.join(os.tmpdir(), 'pv-forecast-hostile-backup.json');
    require('node:fs').writeFileSync(hostilePath, JSON.stringify(hostileFile));
    await restorePage.locator('#headerGear').click();
    await restorePage.evaluate(() => { document.getElementById('backupSettings').open = true; });
    const asked = restorePage.waitForEvent('dialog');
    await restorePage.locator('#backupFile').setInputFiles(hostilePath);
    await (await asked).dismiss();
    await restorePage.locator('#backupMessage').evaluate(el => el.textContent);
    assert.equal(await restorePage.evaluate(() => localStorage.getItem('solar-forecast-config')), before, 'cancel changes nothing');
    restorePage.once('dialog', d => d.accept());
    await restorePage.locator('#backupFile').setInputFiles([]);
    await restorePage.locator('#backupFile').setInputFiles(hostilePath);
    await restorePage.locator('#backupMessage', { hasText: 'Restored your setup' }).waitFor();
    await restorePage.locator('#configClose').click();
    await restorePage.reload();
    await restorePage.locator('.plan-item').first().waitFor();
    assert.equal(await restorePage.locator('#locationLabel').textContent(), ATTACK.slice(0, 80));
    assert.equal(await restorePage.locator('.plan-name').first().textContent(), ATTACK.slice(0, 40));
    assert.equal(await restorePage.locator('#locationLabel img, .plan-name img').count(), 0);
    assert.equal(await restorePage.evaluate(() => globalThis.pwned), undefined);
    assert.deepEqual(restoreProblems, []);
    await restore.close();

    // Desktop
    const desk = await newContext(browser, { viewport: { width: 1280, height: 900 } });
    const deskPage = await desk.context.newPage();
    const deskProblems = watch(deskPage);
    await deskPage.goto(url);
    await deskPage.locator('.plan-item').first().waitFor();
    await deskPage.screenshot({ path: path.join(screenshotDir, 'desktop.png'), fullPage: true });
    assert.deepEqual(deskProblems, []);
    await desk.context.close();

    // A load with a start-up surge gets a switch-on time
    const surgeConfig = { ...config, loads: [{ kind: 'fixed', name: 'Air conditioner', kw: 2.5, hours: 3, from: 9, to: 17, startKw: 7, startHours: 0.5 }] };
    const surge = await newContext(browser, { viewport: { width: 390, height: 844 } }, fixedNow, surgeConfig);
    const surgePage = await surge.context.newPage();
    const surgeProblems = watch(surgePage);
    await surgePage.goto(url);
    await surgePage.locator('.plan-item').first().waitFor();
    assert.match(await surgePage.locator('.plan-detail').first().textContent(), /^Switch on .+ · 7 kW for 30m, then 2\.5 kW until /);
    await surgePage.locator('#headerGear').click();
    assert.equal(await surgePage.locator('.load-card input[data-key="startKw"]').inputValue(), '7');
    await surgePage.locator('.load-card input[data-key="startHours"]').fill('5');
    await surgePage.locator('#applyBtn').click();
    assert.match(await surgePage.locator('#settingsError').textContent(), /Start-up kW must be more than kW/);
    await surgePage.locator('.load-card input[data-key="startHours"]').fill('0.5');
    await surgePage.locator('#applyBtn').click();
    await surgePage.locator('#configPanel').waitFor({ state: 'hidden' });
    const surgeSaved = await surgePage.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')).loads[0]);
    assert.equal(surgeSaved.startKw, 7); assert.equal(surgeSaved.startHours, 0.5);
    await surgePage.screenshot({ path: path.join(screenshotDir, 'phone-surge.png'), fullPage: true });
    assert.deepEqual(surgeProblems, []);
    await surge.context.close();

    // Heating and cooling on hot days only, and a weekly car target
    const homeConfig = { ...config, loads: [
      { kind: 'climate', name: 'Heat pump', kw: 7.5, hotAboveC: 25, hotFrom: 10, hotTo: 16, coldBelowC: 15, coldFrom: 8, coldTo: 15 },
      { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 9, to: 17, kmPerKwh: 6, weeklyKwh: 35 }] };
    const home = await newContext(browser, { viewport: { width: 390, height: 844 } }, '2026-12-22T21:30:00Z', homeConfig);
    const homePage = await home.context.newPage();
    const homeProblems = watch(homePage);
    await homePage.goto(url);
    await homePage.locator('.plan-item').first().waitFor();
    assert.match(await homePage.locator('.plan-detail').first().textContent(), /^Likely off: the forecast stays between 15° and 25°/);
    assert.match(await homePage.locator('#weekAdvice').textContent(), /Best days to charge Car for your 35 kWh a week: /);
    assert.match(await homePage.locator('#weekAdvice').textContent(), /Heat pump likely on tomorrow/);
    await homePage.locator('.day-chip').nth(1).click();
    assert.match(await homePage.locator('.plan-detail').first().textContent(), /^Hot day, \d+°: likely on 10 am to 4 pm · 7\.5 kW\. About [\d.]+ kWh from the grid/);
    await homePage.screenshot({ path: path.join(screenshotDir, 'phone-climate-hot-day.png'), fullPage: true });
    await homePage.locator('#headerGear').click();
    assert.equal(await homePage.locator('.load-card input[data-key="hotAboveC"]').inputValue(), '25');
    await homePage.locator('.load-card input[data-key="coldBelowC"]').fill('');
    await homePage.locator('#applyBtn').click();
    await homePage.locator('#configPanel').waitFor({ state: 'hidden' });
    const homeSaved = await homePage.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')).loads);
    assert.equal(homeSaved[0].coldBelowC, null); assert.equal(homeSaved[0].hotAboveC, 25); assert.equal(homeSaved[1].weeklyKwh, 35);
    assert.deepEqual(homeProblems, []);
    await home.context.close();

    // A load name with markup in it stays text
    const hostile = await newContext(browser, { viewport: { width: 390, height: 844 } }, fixedNow, attackConfig);
    const hostilePage = await hostile.context.newPage();
    const hostileProblems = watch(hostilePage);
    await hostilePage.goto(url);
    await hostilePage.locator('.plan-item').nth(3).waitFor();
    assert.equal(await hostilePage.locator('.plan-name').nth(3).textContent(), ATTACK);
    assert.equal(await hostilePage.evaluate(() => globalThis.pwned), undefined);
    assert.deepEqual(hostileProblems, []);
    await hostile.context.close();

    // A damaged forecast cache doesn't stop the app
    const damaged = await newContext(browser, { viewport: { width: 390, height: 844 } });
    await damaged.context.addInitScript(() => {
      const key = JSON.stringify([-33.87, 151.21, 6.6, 5, .8, 22.5, 180, 7]);
      localStorage.setItem('solar-forecast-cache', JSON.stringify({ ts: 1, key, data: { utc_offset_seconds: 1e15, hourly: { time: ['2026-12-23T10:00'], global_tilted_irradiance: [5] }, daily: { time: ['2026-12-23'] } } }));
    });
    const damagedPage = await damaged.context.newPage();
    const damagedProblems = watch(damagedPage);
    await damagedPage.goto(url);
    await damagedPage.locator('.plan-item').first().waitFor();
    assert.deepEqual(damagedProblems, []);
    await damaged.context.close();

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
