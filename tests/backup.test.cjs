const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../app.js'), 'utf8');
const core = source.slice(0, source.indexOf('// ==== UI'));
const context = vm.createContext({ Date, Intl, URLSearchParams, Math, JSON, Number, Object, Array, String });
vm.runInContext(core, context);
const run = code => vm.runInContext(code, context);
const cfg = { lat: -33.8712, lon: 151.2093, locationName: 'Sydney', systemKw: 6.6, inverterKw: 5, configured: true,
  prices: [{ from: 11, to: 15, cents: 9.9 }],
  loads: [{ kind: 'appliance', name: 'Dishwasher', kw: 1, hours: 1.5, from: 10, to: 16 }] };
const log = { '2026-12-19': { f: 40, a: 25, pr: 0.8, x: 1 }, '2026-12-20': { f: 30, a: 28, pr: 0.8 }, '2026-12-21': { f: 32, a: null, pr: 0.8 } };
const backup = () => JSON.parse(JSON.stringify(run(`backupData(${JSON.stringify(cfg)}, ${JSON.stringify(log)}, '2026-12-22T01:00:00Z')`)));
const read = value => run(`readBackup(${JSON.stringify(typeof value === 'string' ? value : JSON.stringify(value))})`);

test('a saved backup loads back to the same settings and log, with the location still rounded', () => {
  const file = backup();
  assert.deepEqual(Object.keys(file), ['app', 'version', 'saved', 'config', 'log']);
  assert.equal(file.saved, '2026-12-22');
  assert.equal(file.config.lat, -33.87);
  const result = read(file);
  assert.equal(result.error, undefined);
  assert.equal(result.saved, '2026-12-22');
  assert.deepEqual(JSON.parse(JSON.stringify(result.config)), file.config);
  assert.deepEqual(JSON.parse(JSON.stringify(result.log)), log);
  assert.deepEqual(file.config.prices, cfg.prices);
  // A backup from before prices by time of day still loads
  const older = backup(); delete older.config.prices;
  assert.deepEqual(JSON.parse(JSON.stringify(read(older).config.prices)), []);
});

test('anything that is not exactly a backup is refused', () => {
  const bad = [
    'not json', '[]', 'null', '"text"', JSON.stringify({}),
    { ...backup(), app: 'other' },
    { ...backup(), extra: 1 },
    { ...backup(), config: [] },
    { ...backup(), config: { ...backup().config, script: '<img src=x onerror=alert(1)>' } },
    { ...backup(), log: [1, 2] },
    '{"app":"solar-forecast","version":1,"config":{},"__proto__":{"x":1}}',
  ];
  for (const value of bad) assert.match(read(value).error, /isn't a Solar Forecast backup/, JSON.stringify(value).slice(0, 80));
  assert.match(read({ ...backup(), version: 2 }).error, /different version/);
  assert.match(read({ ...backup(), config: { systemKw: 5 } }).error, /no location/);
  assert.match(read('x'.repeat(256 * 1024 + 1)).error, /too big/);
});

test('values inside a backup are cleaned like saved settings', () => {
  const file = backup();
  file.config.locationName = '<b>Home</b>'.repeat(20);
  file.config.systemKw = 1e9;
  file.config.lat = -33.876543;
  file.config.loads = Array.from({ length: 50 }, () => ({ kind: 'appliance', name: 'x'.repeat(500), kw: 1, hours: 1, from: 9, to: 15, evil: true }));
  file.log = { 'not-a-date': { f: 1, a: 1, pr: 0.8 }, '2026-12-20': { f: -5, a: 1, pr: 0.8 }, '2026-12-19': { f: 20, a: 'x', pr: 0.8, more: 1 } };
  file.saved = '2026-02-31';
  const result = JSON.parse(JSON.stringify(read(file)));
  assert.equal(result.config.locationName.length, 80);
  assert.equal(result.config.systemKw, 6.6);
  assert.equal(result.config.lat, -33.88);
  assert.equal(result.config.loads.length, 8);
  assert.ok(result.config.loads.every(l => l.name.length <= 40 && !('evil' in l)));
  assert.deepEqual(result.log, { '2026-12-19': { f: 20, a: null, pr: 0.8 } });
  assert.equal(result.saved, null);
});

test('hostile shapes: prototype keys, huge numbers, impossible dates, deep nesting, spoofing text', () => {
  const base = backup();
  assert.match(read(`{"app":"solar-forecast","version":1,"config":{"__proto__":{"configured":true},"lat":1,"lon":1},"log":{}}`).error, /isn't/);
  assert.match(read(`{"app":"solar-forecast","version":1,"config":{"constructor":1,"lat":1,"lon":1}}`).error, /isn't/);
  assert.equal(run('({}).configured'), undefined, 'nothing reaches Object.prototype');
  const huge = JSON.stringify(base).replace('"systemKw":6.6', '"systemKw":1e400');
  assert.equal(read(huge).config.systemKw, 6.6);
  const dates = read(JSON.stringify(base).replace(/"log":\{.*\}\}$/, '"log":{"2026-99-01":{"f":1,"a":1,"pr":0.8},"0000-00-00":{"f":1,"a":1,"pr":0.8},"__proto__":{"f":1,"a":1,"pr":0.8}}}'));
  assert.equal(dates.error, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(dates.log)), {});
  const deep = '{"app":"solar-forecast","version":1,"config":{"lat":1,"lon":1,"loads":' + '['.repeat(5000) + ']'.repeat(5000) + '}}';
  assert.equal(read(deep).config.loads.length, 0);
  const tricky = read({ ...base, config: { ...base.config, locationName: 'Home\u202Eevil\u200B\u2028\uD800' + '😀'.repeat(100) } });
  assert.equal(tricky.config.locationName.startsWith('Homeevil'), true);
  assert.equal(Array.from(tricky.config.locationName).length, 80);
  assert.ok(!/[\u202e\u200b\u2028]/.test(tricky.config.locationName));
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(tricky.config.locationName), 'no broken surrogate pair');
  const hours = read({ ...base, config: { ...base.config, loads: [{ kind: 'fixed', name: 'Pump', kw: 1, hours: 2, from: 9.5, to: 23.7 }] } });
  assert.deepEqual([hours.config.loads[0].from, hours.config.loads[0].to], [8, 18], 'only whole hours, like the hour pickers');
});

test('ordinary text in names comes through unchanged', () => {
  for (const name of ['Café Zoë Ñandú', 'Cafe\u0301', '屋顶太阳能', '👨\u200d👩\u200d👧 pool', '🏳️\u200d🌈', 'می\u200cخواهم', 'two  spaces'])
    assert.equal(run(`cleanText(${JSON.stringify(name)}, 40)`), name);
});
