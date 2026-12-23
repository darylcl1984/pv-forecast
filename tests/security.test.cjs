const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const app = readFileSync(join(__dirname, '../app.js'), 'utf8');
const theme = readFileSync(join(__dirname, '../theme.js'), 'utf8');
const css = readFileSync(join(__dirname, '../app.css'), 'utf8');
const workerSource = readFileSync(join(__dirname, '../sw.js'), 'utf8');
const scope = 'https://example.test/pv-forecast/';
const cacheName = `solar-forecast:${scope}:v15`;

// Reject markup sinks in the real autocomplete renderer. Only DOM-created
// elements and text assignments may handle attacker-controlled place labels.
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.classList = { remove() {} }; }
  set innerHTML(value) {
    assert.equal(value, '', 'Untrusted autocomplete content must never be parsed as HTML');
    this.children = [];
  }
  setAttribute(name, value) { this[name] = value; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this.children = children; }
}

for (const payload of ['<img src=x onerror="globalThis.pwned=1">', '</span><svg onload="globalThis.pwned=1">', 'A&B "C" <D>']) {
  test(`place labels remain text: ${payload}`, () => {
    const list = new Element('div');
    const context = vm.createContext({ document: { createElement: tag => new Element(tag) }, $: () => list });
    const start = app.indexOf('function showAcEmpty(');
    const end = app.indexOf('function updateAcHighlight(', start);
    vm.runInContext(`let acResults, acHighlight; ${app.slice(start, end)}`, context);
    context.results = [{ name: payload, admin1: payload, country: payload, latitude: -33.86, longitude: 151.2, elevation: 12 }];
    vm.runInContext('showAcList(results)', context);
    assert.equal(list.children.length, 1);
    assert.equal(list.children[0].children[0].tag, 'span');
    assert.equal(list.children[0].children[0].textContent, `${payload}, ${payload}, ${payload}`);
    assert.equal(list.children[0].children[1].textContent, '-33.86°, 151.20°');
    context.payload = payload;
    vm.runInContext('showAcEmpty(payload)', context);
    assert.equal(list.children[0].textContent, payload);
  });
}

function worker() {
  const listeners = {}, stores = new Map(), added = [], deleted = [], fetched = [];
  let network = async () => new Response('network');
  const key = request => typeof request === 'string' ? request : request.url;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        async match(request) { return entries.get(key(request))?.clone(); },
        async put(request, response) { entries.set(key(request), response.clone()); },
        async add(request) { added.push(request); entries.set(key(request), new Response('precache')); }
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { deleted.push(name); return stores.delete(name); }
    // No global caches.match: the worker must only read its own named cache.
  };
  vm.runInNewContext(workerSource, {
    self: { registration: { scope }, addEventListener: (name, fn) => { listeners[name] = fn; },
      skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches, URL, Request, Response,
    fetch: async request => { fetched.push(request); return network(request); }
  });
  return {
    caches, added, deleted, fetched,
    setNetwork(fn) { network = fn; },
    async lifecycle(name) {
      let pending;
      listeners[name]({ waitUntil(promise) { pending = promise; } });
      await pending;
    },
    fetch(url, options = {}) {
      let pending;
      listeners.fetch({ request: new Request(url, options), respondWith(promise) { pending = promise; } });
      return pending;
    }
  };
}

test('activation preserves other apps and removes only old app caches', async () => {
  const w = worker();
  for (const name of ['another-app-v1', 'solar-forecast:https://example.test/other/:v6', 'solar-forecast-v5', `solar-forecast:${scope}:v5`]) {
    await w.caches.open(name);
  }
  await w.lifecycle('install');
  await w.lifecycle('activate');
  assert.deepEqual((await w.caches.keys()).sort(), ['another-app-v1', 'solar-forecast:https://example.test/other/:v6', cacheName].sort());
});

test('activation does not discard an old cache when no new shell was saved', async () => {
  const w = worker();
  await w.caches.open('solar-forecast-v5');
  await w.lifecycle('activate');
  assert.deepEqual(w.deleted, []);
});

for (const url of [
  `${scope}private.json`, `${scope}index.html?token=secret`, 'https://example.test/other/index.html',
  'https://api.open-meteo.com/v1/forecast', 'https://photon.komoot.io/api/',
  'https://fonts.gstatic.com.evil.test/font.woff2', 'https://evil.test/payload.js'
]) {
  test(`does not cache unrelated or sensitive requests: ${url}`, () => {
    assert.equal(worker().fetch(url), undefined);
  });
}

test('does not intercept non-GET requests', () => {
  assert.equal(worker().fetch(scope, { method: 'POST', body: 'private' }), undefined);
});

test('documents are network-first and remain available offline', async () => {
  const w = worker();
  await w.lifecycle('install');
  assert.equal(await (await w.fetch(scope)).text(), 'network');
  w.setNetwork(async () => { throw new Error('offline'); });
  assert.equal(await (await w.fetch(scope)).text(), 'network');
});

test('offline navigation awaits the index fallback when the exact URL is missing', async () => {
  const w = worker();
  const cache = await w.caches.open(cacheName);
  await cache.put(`${scope}index.html`, new Response('index fallback'));
  w.setNetwork(async () => { throw new Error('offline'); });
  assert.equal(await (await w.fetch(scope)).text(), 'index fallback');
});

test('offline navigation cannot read an unrelated cache', async () => {
  const w = worker();
  const other = await w.caches.open('another-app-v1');
  await other.put(scope, new Response('unrelated cached document'));
  w.setNetwork(async () => { throw new Error('offline'); });
  assert.equal((await w.fetch(scope)).type, 'error');
});

test('the script and styles are network-first, so updates arrive together', async () => {
  const w = worker();
  await w.lifecycle('install');
  assert.equal(await (await w.fetch(`${scope}app.js`)).text(), 'network');
});

test('static assets are cache-first', async () => {
  const w = worker();
  await w.lifecycle('install');
  w.setNetwork(async () => { throw new Error('offline'); });
  assert.equal(await (await w.fetch(`${scope}icons/icon-192.png`)).text(), 'precache');
  assert.equal(w.fetched.length, 0);
});

test('redirected documents are not persisted', async () => {
  const w = worker();
  w.setNetwork(async () => {
    const response = new Response('redirect target');
    Object.defineProperty(response, 'redirected', { value: true });
    return response;
  });
  assert.equal(await (await w.fetch(scope)).text(), 'redirect target');
  const cache = await w.caches.open(cacheName);
  assert.equal(await cache.match(scope), undefined);
});

test('the page loads only its own files and allows no inline code', () => {
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /style-src 'self';/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /require-trusted-types-for 'script'; trusted-types sw/);
  assert.match(csp, /img-src 'self';/);
  const connect = csp.match(/connect-src ([^;]+)/)[1].split(' ');
  assert.deepEqual(connect.sort(), ["'self'", 'https://api.open-meteo.com', 'https://geocoding-api.open-meteo.com', 'https://photon.komoot.io'].sort());
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc="(?:app|theme)\.js")[^>]*>/, 'only its own scripts are loaded');
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/i, 'no inline styles or handlers');
  assert.doesNotMatch(html + css, /https?:\/\/(?!open-meteo\.com"|api\.open-meteo|geocoding-api\.open-meteo|photon\.komoot)/, 'nothing from other sites');
  assert.doesNotMatch(css, /@import|url\(/);
});

test('the script has no HTML or code-string sinks', () => {
  for (const sink of [/\.innerHTML\s*=/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function/, /setTimeout\(\s*['"`]/, /setAttribute\(\s*['"]on/]) {
    assert.doesNotMatch(app + theme, sink, String(sink));
  }
});

test('requests to other sites send no cookies or referrer', () => {
  assert.match(app, /referrerPolicy: 'no-referrer', credentials: 'omit'/);
});

async function presetWith({ content, origin = 'https://example.test', body = {}, ok = true }) {
  const fetched = [];
  const context = vm.createContext({
    URL, location: { href: 'https://example.test/solar/', origin: 'https://example.test', protocol: 'https:' },
    document: { querySelector: () => (content == null ? null : { content }) },
    fetch: async (url, options) => { fetched.push({ url: String(url), options }); return { ok, json: async () => body }; },
    Intl, Date, Math, JSON, Number, Object, Array, String,
  });
  const core = app.slice(0, app.indexOf('// ==== UI'));
  const loader = app.slice(app.indexOf('async function loadPreset('), app.indexOf('// ==== Setup sheet'));
  vm.runInContext(core + loader, context);
  return { result: await vm.runInContext('loadPreset()', context), fetched };
}

test('a preset is read only from the same site, without sending it elsewhere', async () => {
  for (const content of ['https://evil.test/settings.json', '//evil.test/x.json', '']) {
    const { result, fetched } = await presetWith({ content });
    assert.equal(result, null); assert.equal(fetched.length, 0);
  }
  const { result, fetched } = await presetWith({ content: 'settings.json', body: { lat: -37.81234, lon: 144.96789, systemKw: 13.2, loads: [{ kind: 'fixed', name: '<b>x</b>', kw: 1, hours: 2, from: 9, to: 17 }] } });
  assert.equal(fetched[0].url, 'https://example.test/solar/settings.json');
  assert.equal(fetched[0].options.credentials, 'same-origin');
  assert.equal(fetched[0].options.mode, 'same-origin'); assert.equal(fetched[0].options.redirect, 'error');
  assert.equal(result.lat, -37.81); assert.equal(result.lon, 144.97); assert.equal(result.systemKw, 13.2);
  assert.equal(result.loads[0].name, '<b>x</b>', 'kept as text; the page shows it with textContent');
  assert.equal((await presetWith({ content: 'settings.json', body: { lat: 'x' } })).result, null);
});

test('the service worker caches the app shell and nothing from other sites', async () => {
  const w = worker();
  await w.lifecycle('install');
  const added = w.added.map(r => typeof r === 'string' ? r : r.url);
  assert.ok(added.every(u => u.startsWith(scope)));
  for (const file of ['index.html', 'theme.js', 'app.js', 'app.css']) assert.ok(added.includes(scope + file), file);
});

test('a saved theme can only be light or dark, and light is the default', () => {
  const themeFor = saved => {
    const dataset = {};
    vm.runInNewContext(theme, { document: { documentElement: { dataset } }, localStorage: { getItem() { if (saved instanceof Error) throw saved; return saved; } } });
    return dataset.theme;
  };
  assert.equal(themeFor('dark'), 'dark');
  for (const saved of [null, 'light', 'x"><img src=x>', new Error('blocked')]) assert.equal(themeFor(saved), 'light');
});

test('every file the page needs is in the package a host installs', () => {
  const { files } = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8'));
  for (const [, file] of html.matchAll(/(?:src|href)="([a-z0-9]+\.(?:js|css|json))"/g)) assert.ok(files.includes(file), file);
});
