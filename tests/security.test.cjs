const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const workerSource = readFileSync(join(__dirname, '../sw.js'), 'utf8');
const scope = 'https://example.test/pv-forecast/';
const cacheName = `solar-forecast:${scope}:v10`;
const chartUrl = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';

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
    const start = html.indexOf('function showAcEmpty(');
    const end = html.indexOf('function updateAcHighlight(', start);
    vm.runInContext(`let acResults, acHighlight; ${html.slice(start, end)}`, context);
    context.results = [{ name: payload, admin1: payload, country: payload, latitude: -33.86, longitude: 151.2, elevation: 12 }];
    vm.runInContext('showAcList(results)', context);
    assert.equal(list.children.length, 1);
    assert.equal(list.children[0].children[0].tag, 'span');
    assert.equal(list.children[0].children[0].textContent, `${payload}, ${payload}, ${payload}`);
    assert.equal(list.children[0].children[1].textContent, '-33.86°, 151.20° · 12m');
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

test('chart integrity matches the HTML and is used during install and runtime', async () => {
  const tag = html.match(/<script src="https:\/\/cdnjs[^>]+>/)[0];
  const integrity = tag.match(/integrity="([^"]+)"/)[1];
  assert.match(tag, /crossorigin="anonymous"/);
  const w = worker();
  await w.lifecycle('install');
  const chartRequest = w.added.find(request => request.url === chartUrl);
  assert.equal(chartRequest.integrity, integrity);
  assert.equal(chartRequest.mode, 'cors');
  assert.equal(chartRequest.credentials, 'omit');
  const fresh = worker();
  await fresh.fetch(chartUrl);
  assert.equal(fresh.fetched[0].integrity, integrity);
});
