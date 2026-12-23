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
  baseKw: .4, exportLimitKw: 3, gridCents: 30, feedInCents: 4, prices: [{ from: 11, to: 15, cents: 12 }, { from: 16, to: 21, cents: 45 }], locationName: 'Sydney, NSW', configured: true,
  loads: [
    { kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1.5, from: 9, to: 18 },
    { kind: 'fixed', name: 'Washing machine', kw: 1, hours: 1.5, from: 8, to: 18 },
    { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 18, kmPerKwh: 6 },
  ],
};
// A host's page: no Setup, no service worker, and its own settings file (see README).
let hostSettings = { ...config, locationName: 'Host', systemKw: 9.9 };
const hosted = html => html.replace('data-sw="on" data-setup="on"', 'data-sw="off" data-setup="off"').replace('name="pv-preset" content=""', 'name="pv-preset" content="settings.json"')
  .replace('class="back hidden" href="./"', 'class="back" href="../"');
// The same home with a load name that would run script if it were ever treated as markup.
const attackConfig = { ...config, loads: [...config.loads, { kind: 'fixed', name: ATTACK, kw: 1, hours: 1, from: 9, to: 18 }] };
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const asked = new URL(req.url, 'http://localhost').pathname, host = asked.startsWith('/hosted/');
  const pathname = asked.replace(/^\/(?:pv-forecast|hosted)\//, '/');
  if (host && pathname === '/settings.json') {
    res.writeHead(hostSettings ? 200 : 403, { 'Content-Type': 'application/json' }); res.end(hostSettings ? JSON.stringify(hostSettings) : '{}'); return;
  }
  const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  const body = fs.readFileSync(file);
  res.end(host && file.endsWith('index.html') ? hosted(body.toString('utf8')) : body);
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
    assert.match(await page.locator('#dayTitle').textContent(), /^Today, /);
    assert.match(await page.locator('#dailyRange').textContent(), /likely/);
    assert.ok(await page.locator('#spareStat').isVisible());
    assert.equal(await page.locator('.day-chip').count(), 7);
    assert.equal(await page.locator('.plan-item').count(), 3);
    assert.equal(await page.locator('#chart svg').count(), 1);
    assert.deepEqual(await page.locator('.c-price').allTextContents(), ['30¢', '12¢', '45¢']);
    assert.match(await page.locator('.plan-hours').first().textContent(), /^11 am to 3 pm$/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'no sideways scroll');
    // Each bar sits under the same hours of the chart
    const lined = await page.evaluate(() => {
      const cheap = document.querySelector('.price-low').getBoundingClientRect(), bar = document.querySelector('.plan-bar span').getBoundingClientRect();
      return Math.max(Math.abs(cheap.left - bar.left), Math.abs(cheap.right - bar.right));
    });
    assert.ok(lined < 3, `the 11 to 3 bar lines up with the 11 to 3 price (${lined} px out)`);
    await page.screenshot({ path: path.join(screenshotDir, 'phone.png'), fullPage: true });
    await page.locator('#more summary').click();
    assert.match(await page.locator('#moreList').textContent(), /saves you about \$\d+\.\d\d\..*lost to your 3 kW export limit/);
    await page.locator('#more summary').click();

    // Light by default, dark at a tap, and the choice is remembered
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, document.querySelector('meta[name="theme-color"]').content]);
    assert.deepEqual(await theme(), ['light', '#fbf5e9']);
    await page.locator('#themeBtn').click();
    await page.reload(); await page.locator('.plan-item').first().waitFor();
    assert.deepEqual(await theme(), ['dark', '#1f1813']);
    assert.equal(await page.locator('#themeBtn').innerText(), 'Light');
    await page.locator('#themeBtn').click();
    assert.deepEqual(await theme(), ['light', '#fbf5e9']);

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
    assert.equal(await page.locator('#loadList .load-card').count(), 4);
    await page.locator('#applyBtn').click();
    await page.locator('#configPanel').waitFor({ state: 'hidden' });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')));
    assert.equal(saved.lat, -33.87); assert.equal(saved.lon, 151.21);
    assert.equal(saved.loads.length, 4);
    await page.locator('.plan-item').nth(3).waitFor();
    assert.equal(await page.evaluate(() => globalThis.pwned), undefined);

    // Prices by time of day: a clash is refused, a good one is saved
    await page.locator('#headerGear').click();
    assert.equal(await page.locator('.price-card').count(), 2);
    await page.locator('#addPrice').click();
    await page.locator('#applyBtn').click();
    assert.match(await page.locator('#settingsError').textContent(), /can't overlap/);
    await page.locator('.price-card').last().locator('select[data-key="from"]').selectOption('0');
    await page.locator('.price-card').last().locator('select[data-key="to"]').selectOption('6');
    await page.locator('.price-card').last().locator('input[data-key="cents"]').fill('20');
    await page.screenshot({ path: path.join(screenshotDir, 'phone-prices.png') });
    await page.locator('#applyBtn').click();
    await page.locator('#configPanel').waitFor({ state: 'hidden' });
    assert.deepEqual((await page.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')).prices)).map(p => p.cents), [20, 12, 45]);

    // An impossible load is refused with a message
    await page.locator('#headerGear').click();
    await page.locator('.load-card').last().locator('input[data-key="hours"]').fill('30');
    await page.locator('#applyBtn').click();
    assert.ok(await page.locator('#settingsError').isVisible());
    await page.locator('#configClose').click();

    assert.deepEqual(problems, [], 'no console errors or CSP violations');
    assert.deepEqual(outside, [], 'no requests to other sites');
    await context.close();

    // Evening, on a phone set to dark: still light, opens on tomorrow, and asks how today went
    const evening = await newContext(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark' }, '2026-12-23T10:30:00Z', { ...config, exportLimitKw: 0 });
    const night = await evening.context.newPage();
    const nightProblems = watch(night);
    await night.goto(url);
    await night.locator('.plan-item').first().waitFor();
    assert.equal(await night.evaluate(() => document.documentElement.dataset.theme), 'light');
    assert.match(await night.locator('#dayTitle').textContent(), /^Tomorrow, /);
    assert.ok(await night.locator('#logCard').isVisible());
    await night.locator('#actualInput').fill('31.5');
    await night.locator('#saveActual').click();
    const log = await night.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-log')));
    assert.equal(log['2026-12-23'].a, 31.5);
    await night.screenshot({ path: path.join(screenshotDir, 'phone-evening.png'), fullPage: true });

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

    // A day the export limit cuts short is no use for tuning, so it isn't asked about
    const capped = await newContext(browser, { viewport: { width: 390, height: 844 } }, '2026-12-23T10:30:00Z');
    const cappedPage = await capped.context.newPage();
    await cappedPage.goto(url);
    await cappedPage.locator('.plan-item').first().waitFor();
    assert.ok(await cappedPage.locator('#logCard').isHidden());
    assert.equal(await cappedPage.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-log'))['2026-12-23'].x), 1);
    await capped.context.close();

    // Heating and cooling shows only on days that call for it
    const homeConfig = { ...config, loads: [
      { kind: 'climate', name: 'Heat pump', kw: 4, hotAboveC: 25, hotFrom: 10, hotTo: 16, coldBelowC: 15, coldFrom: 8, coldTo: 15 },
      { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 9, to: 17, kmPerKwh: 6 }] };
    const home = await newContext(browser, { viewport: { width: 390, height: 844 } }, '2026-12-22T21:30:00Z', homeConfig);
    const homePage = await home.context.newPage();
    const homeProblems = watch(homePage);
    await homePage.goto(url);
    await homePage.locator('.plan-item').first().waitFor();
    assert.deepEqual(await homePage.locator('.plan-name').allTextContents(), ['Car']);
    await homePage.locator('.day-chip').nth(1).click();
    assert.deepEqual(await homePage.locator('.plan-name').allTextContents(), ['Heat pump', 'Car']);
    assert.equal(await homePage.locator('.plan-hours').first().textContent(), 'Likely 10 am to 4 pm');
    await homePage.locator('#headerGear').click();
    assert.equal(await homePage.locator('.load-card input[data-key="hotAboveC"]').inputValue(), '25');
    await homePage.locator('.load-card input[data-key="coldBelowC"]').fill('');
    await homePage.locator('#applyBtn').click();
    await homePage.locator('#configPanel').waitFor({ state: 'hidden' });
    const homeSaved = await homePage.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')).loads);
    assert.equal(homeSaved[0].coldBelowC, null); assert.equal(homeSaved[0].hotAboveC, 25);
    assert.deepEqual(homeProblems, []);
    await home.context.close();

    // On a host's page its settings always win, and there is no Setup, log or location
    const host = await newContext(browser, { viewport: { width: 390, height: 844 } }, '2026-12-23T10:30:00Z', { ...config, systemKw: 3 });
    const hostPage = await host.context.newPage();
    const hostProblems = watch(hostPage);
    const hostUrl = url.replace('/pv-forecast/', '/hosted/'), systemKw = () => hostPage.evaluate(() => JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw);
    await hostPage.goto(hostUrl);
    await hostPage.locator('.plan-item').first().waitFor();
    assert.equal(await systemKw(), 9.9, 'what the device had saved is replaced');
    for (const id of ['#headerGear', '#logCard', '#locationLabel']) assert.ok(await hostPage.locator(id).isHidden(), id);
    assert.ok(await hostPage.locator('.back').isVisible());
    assert.equal(await hostPage.evaluate(() => localStorage.getItem('solar-forecast-log')), null, 'nothing is logged');
    hostSettings = { ...hostSettings, systemKw: 12 };
    await hostPage.locator('#refreshBtn').click();
    await hostPage.waitForFunction(() => JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw === 12);
    await hostPage.locator('.plan-item').first().waitFor();
    assert.deepEqual(hostProblems, []);
    // When the settings can't be read, the last ones are used; with none saved, it says so
    hostSettings = null;
    await hostPage.reload(); await hostPage.locator('.plan-item').first().waitFor();
    assert.equal(await systemKw(), 12);
    await hostPage.evaluate(() => localStorage.clear());
    const bare = await browser.newContext({ serviceWorkers: 'block' });
    const barePage = await bare.newPage();
    await barePage.goto(hostUrl);
    await barePage.locator('#errorMsg', { hasText: "Couldn't read this site's settings" }).waitFor();
    assert.equal(await barePage.locator('#configPanel[open]').count(), 0);
    await bare.close(); await host.context.close();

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
