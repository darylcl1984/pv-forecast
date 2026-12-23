const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { fixture } = require('./fixture.cjs');

const source = readFileSync(join(__dirname, '../app.js'), 'utf8');
const core = source.slice(0, source.indexOf('// ==== UI'));
function environment() {
  const context = vm.createContext({ Date, Intl, URLSearchParams, Math, JSON, Number, Object, Array, String });
  vm.runInContext(core + '\nconst cfg = sanitizedConfig({lat:-33.87,lon:151.21,systemKw:6.6,inverterKw:5,pr:.8,baseKw:.4,configured:true});', context);
  return context;
}
const run = (code, context = environment()) => vm.runInContext(code, context);
const flatRows = kw => Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 8 && i < 16 ? kw : 0 }));

test('panel calculator converts watts to kW and rejects invalid sizes', () => {
  assert.equal(run('panelCapacity(18,440)'), 7.92);
  for (const input of ['0,440', '1.5,440', '18,NaN', '18,-440', '100000,5000']) assert.equal(run(`panelCapacity(${input})`), null);
});
test('sunlight example respects inverter clipping', () => {
  assert.equal(run('forecastExample(10,.8,5,100).output'), 5);
  assert.equal(run('forecastExample(10,.8,5,100).clipped'), true);
  assert.equal(run('forecastExample(10,.8,8,60).output'), 4.8);
  assert.equal(run('forecastExample(NaN,.8,8,60)'), null);
});
test('manual calibration refuses too few days or implausible ratios', () => {
  assert.equal(run('calibrationEstimate(.8,81,90,3)'), .72);
  for (const input of ['.8,81,90,2', '.8,81,0,3', '.8,0,90,3', '.8,180,90,3', '.8,81,90,3.5']) assert.equal(run(`calibrationEstimate(${input})`), null);
});
test('several weather models give a range, and suffixed daily fields are read', () => {
  const c = environment(); c.data = fixture({ days: 3 });
  const days = run('buildDays(data,cfg)', c);
  assert.equal(days.length, 3);
  assert.equal(days[0].models, 3);
  assert.equal(days[0].sunriseH, 5 + 41 / 60);
  assert.ok(days[0].totalKwh > 20);
  assert.ok(days[2].loKwh <= days[2].totalKwh && days[2].totalKwh <= days[2].hiKwh && days[2].hiKwh - days[2].loKwh > 1, 'a cloudy day has a spread');
  assert.ok(days[0].rows.every(r => r.lo <= r.kw && r.kw <= r.hi));
});
test('one model gives no range', () => {
  const c = environment(); c.data = fixture({ days: 2, models: ['best_match'] });
  const days = run('buildDays(data,cfg)', c);
  assert.equal(days[0].models, 1);
  assert.equal(days[0].loKwh, null);
});
test('midnight samples belong to the day before', () => {
  const c = environment();
  c.data = { hourly: { time: ['2026-09-16T23:00', '2026-09-17T00:00', '2026-09-17T01:00'], global_tilted_irradiance: [500, 500, 500] }, daily: { time: ['2026-09-16', '2026-09-17'] } };
  const days = run('buildDays(data,cfg)', c);
  assert.equal(days[0].rows[1].hour, 24);
  assert.equal(Number(days[0].totalKwh.toFixed(2)), 5.28);
  assert.equal(Number(days[1].totalKwh.toFixed(2)), 2.64);
});
// Sun from 8 am to 4 pm unless said otherwise. Times come back as [start, end].
const plan = (c, extra = {}) => { c.extra = extra; return run('planDay(rows, {...cfg, ...extra})', c); };
const hours = item => [item.start, item.end];
const TOU = { gridCents: 18.8, feedInCents: 1, prices: [{ from: 11, to: 15, cents: 9.9 }, { from: 16, to: 21, cents: 39.5 }] };
const dish = { kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1.5, from: 9, to: 20 };
test('with one price, good hours are the sunny ones', () => {
  const c = environment();
  c.rows = Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 8 && i < 16 ? (i === 12 || i === 13 ? 4 : 1) : 0 }));
  const pump = { kind: 'fixed', name: 'Pump', kw: 3, hours: 2, from: 6, to: 20 };
  assert.deepEqual(hours(plan(c, { gridCents: 30, loads: [pump] }).items[0]), [12, 14]);
  assert.deepEqual(hours(plan(c, { loads: [pump] }).items[0]), [12, 14], 'and with no price set');
});
test('with prices by time of day, good hours are both sunny and cheap', () => {
  const c = environment(); c.rows = flatRows(5).map(r => ({ ...r, kw: r.hour > 7 && r.hour <= 19 ? 5 : 0 }));
  assert.deepEqual(hours(plan(c, { ...TOU, loads: [dish] }).items[0]), [11, 15]);
  // Six hours don't fit in the cheap four: they spill over beside them, never into the 4 pm peak.
  const [from, to] = hours(plan(c, { ...TOU, loads: [{ ...dish, name: 'Pump', hours: 6 }] }).items[0]);
  assert.ok(from >= 9 && from <= 11 && to >= 15 && to <= 16 && to - from >= 6, `${from} to ${to}`);
});
test('a day without sun still points at the cheap hours, clear of the peak', () => {
  const c = environment(); c.rows = flatRows(0);
  assert.deepEqual(hours(plan(c, { ...TOU, loads: [dish] }).items[0]), [11, 15]);
});
test('good hours stay inside the allowed hours, and are never too short for the run', () => {
  const c = environment(); c.rows = flatRows(3);
  for (const load of [{ ...dish, hours: 2, from: 17, to: 19 }, { ...dish, hours: 1, from: 6, to: 9 }, { ...dish, hours: 24, from: 0, to: 24 }]) {
    const [from, to] = hours(plan(c, { ...TOU, loads: [load] }).items[0]);
    assert.ok(from >= load.from && to <= load.to && to - from >= load.hours, `${from} to ${to}`);
  }
});
test('good hours are the same all day: the plan takes no account of the time or of what has run', () => {
  assert.equal(run('planDay.length'), 2);
  const c = environment(); c.rows = flatRows(5);
  const alone = hours(plan(c, { ...TOU, loads: [dish] }).items[0]);
  assert.deepEqual(hours(plan(c, { ...TOU, loads: [{ ...dish, name: 'First', kw: 9, hours: 8 }, dish] }).items[1]), alone, 'one item never moves another');
});
test('a car takes the spare sun left in its good hours, at or above its lowest rate', () => {
  const c = environment(); c.rows = flatRows(3.4);
  const car = { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 16, kmPerKwh: 6 };
  const loads = [{ kind: 'fixed', name: 'A', kw: 1, hours: 8, from: 8, to: 16 }, car];
  const item = plan(c, { loads }).items[1];
  assert.equal(Number(item.sunKwh.toFixed(2)), 16); // (3.4 - 0.4 base - 1 pump) x 8 h
  assert.equal(Number(item.km.toFixed(1)), 96);
  loads[0].kw = 2;
  assert.equal(plan(c, { loads }).items[1].sunKwh, 0);
  assert.equal(Number(plan(c, { loads: [{ ...car, kwh: 10, kmPerKwh: 0 }] }).items[0].sunKwh.toFixed(2)), 10);
});
test('savings use the price at each hour, less the feed-in given up', () => {
  const c = environment(); c.rows = flatRows(5);
  const all = { kind: 'fixed', name: 'A', kw: 2, hours: 8, from: 8, to: 16 };
  assert.equal(plan(c, { loads: [all] }).savings, null, 'no price, no savings line');
  assert.equal(Number(plan(c, { gridCents: 30, feedInCents: 4, loads: [all] }).savings.toFixed(2)), 4.16); // 16 kWh x 26c
  // 8 to 11 and 3 to 4 at 18.8c, 11 to 3 at 9.9c, all less 1c
  assert.equal(Number(plan(c, { ...TOU, loads: [all] }).savings.toFixed(2)), Number(((4 * 2 * 17.8 + 4 * 2 * 8.9) / 100).toFixed(2)));
  // Sun above the export limit would have earned nothing, so no feed-in is given up for it.
  assert.equal(Number(plan(c, { gridCents: 30, feedInCents: 4, exportLimitKw: 2.6, loads: [all] }).savings.toFixed(2)), 4.8);
});
test('energy above the export limit is counted as lost, and marks the day as no use for tuning', () => {
  const c = environment(); c.rows = flatRows(5);
  assert.equal(Number(plan(c, { exportLimitKw: 3 }).lostKwh.toFixed(2)), 12.8); // (4.6 - 3) x 8 h
  assert.equal(plan(c).lostKwh, 0);
  assert.equal(run('exportCapped(rows, {...cfg, exportLimitKw: 3})', c), true);
  assert.equal(run('exportCapped(rows, {...cfg, exportLimitKw: 5})', c), false);
  assert.equal(run('exportCapped(rows, cfg)', c), false);
});
test('prices by time of day are whole hours, in order, without overlaps', () => {
  const c = environment();
  c.raw = [{ from: 16, to: 21, cents: 39.5 }, { from: 11, to: 15, cents: 9.9, evil: 1 }, { from: 14, to: 17, cents: 1 }, { from: 5, to: 5, cents: 1 }, { from: 1.5, to: 3, cents: 1 }, { from: 22, to: 25, cents: 1 }, { from: 1, to: 2, cents: '9' }, null];
  assert.deepEqual(JSON.parse(JSON.stringify(run('sanitizedConfig({lat:0,lon:0,prices:raw}).prices', c))), [{ from: 11, to: 15, cents: 9.9 }, { from: 16, to: 21, cents: 39.5 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(run("sanitizedPrices('x')", c))), []);
  c.tou = TOU;
  assert.deepEqual(JSON.parse(JSON.stringify(run('priceBands({...cfg, ...tou}).map(b => [b.from, b.to, b.cents])', c))), [[0, 11, 18.8], [11, 15, 9.9], [15, 16, 18.8], [16, 21, 39.5], [21, 24, 18.8]]);
  assert.equal(run('priceBands(cfg).length', c), 0);
});
test('saved settings are rounded to about 1 km and checked', () => {
  const s = run('sanitizedConfig({lat:-33.868765,lon:151.209876,tilt:0,azimuth:0,systemKw:-5,forecastDays:2.5,pr:9,configured:true})');
  assert.equal(s.lat, -33.87); assert.equal(s.lon, 151.21);
  assert.equal(s.tilt, 0); assert.equal(s.azimuth, 0); assert.equal(s.systemKw, 6.6); assert.equal(s.forecastDays, 7); assert.equal(s.pr, .8);
  assert.equal(s.configured, true);
  assert.equal(run('sanitizedConfig({lat:91,lon:0,configured:true}).configured'), false);
});
test('saved loads are checked, trimmed and limited', () => {
  const s = run(`sanitizedConfig({lat:0,lon:0,loads:[
    {kind:'fixed',name:'  Pump\\u0000 ',kw:1,hours:2,from:8,to:18},
    {kind:'fixed',name:'Too long',kw:1,hours:12,from:8,to:18},
    {kind:'fixed',name:'No power',kw:0,hours:1,from:8,to:18},
    {kind:'car',name:'x'.repeat(90),kw:7,minKw:9,kwh:-1,from:8,to:18},
    ...Array.from({length:20},()=>({kind:'fixed',name:'n',kw:1,hours:1,from:8,to:18}))]})`);
  assert.equal(s.loads[0].name, 'Pump');
  assert.equal(s.loads[1].kind, 'car'); assert.equal(s.loads[1].name.length, 40); assert.equal(s.loads[1].minKw, 1.4); assert.equal(s.loads[1].kwh, 0);
  assert.equal(s.loads.length, 8);
});
test('invalid or incomplete forecasts are rejected', () => {
  assert.throws(() => run('validateForecast({})'), /incomplete/);
  assert.throws(() => run('validateForecast({hourly:{time:["2026-09-16T25:00"],global_tilted_irradiance:[10]},daily:{time:["2026-09-16"]}})'), /invalid times/);
  assert.throws(() => run('validateForecast({hourly:{time:["2026-09-16T10:00"],global_tilted_irradiance_best_match:["<img>"]},daily:{time:["2026-09-16"]}})'), /invalid output/);
  assert.throws(() => run('validateForecast({hourly:{time:["2026-09-16T10:00"],cloud_cover:[1]},daily:{time:["2026-09-16"]}})'), /unexpected/);
  assert.throws(() => run('validateForecast({hourly:{time:["2026-13-45T10:00"],global_tilted_irradiance:[1]},daily:{time:["2026-13-45"]}})'), /invalid times/);
  assert.throws(() => run('validateForecast({utc_offset_seconds:1e15,hourly:{time:["2026-09-16T10:00"],global_tilted_irradiance:[1]},daily:{time:["2026-09-16"]}})'), /time zone/);
});
test('a tuned ratio needs three logged days made with the same ratio', () => {
  const c = environment();
  c.log = run(`sanitizedLog({'2026-12-01':{f:40,a:36,pr:.8},'2026-12-02':{f:30,a:27,pr:.8},'bad':{f:1,a:1,pr:.8},'2026-12-03':{f:20,a:null,pr:.8}})`, c);
  assert.equal(run('suggestedRatio(log,.8)', c), null);
  c.log['2026-12-04'] = { f: 50, a: 45, pr: .8 };
  assert.equal(run('suggestedRatio(log,.8).ratio', c), .72);
  assert.equal(run('suggestedRatio(log,.75)', c), null);
  c.log['2026-12-05'] = { f: 90, a: 40, pr: .8, x: 1 };
  assert.equal(run('suggestedRatio(log,.8).ratio', c), .72, 'a day the export limit cut short is left out');
  assert.equal(run('sanitizedLog(log)["2026-12-05"].x', c), 1);
});
test('times read naturally', () => {
  assert.match(run('fmtTime(10.999)'), /^11/);
  assert.equal(run('fmtCents(18.755)'), '18.8¢'); assert.equal(run('fmtCents(30)'), '30¢');
});

test('fields from older versions are dropped: the start-up surge and the weekly car target', () => {
  const clean = v => JSON.parse(JSON.stringify(run(`sanitizedLoad(${JSON.stringify(v)})`)));
  assert.deepEqual(clean({ ...dish, startKw: 7, startHours: 0.5 }), dish);
  assert.equal('weeklyKwh' in clean({ kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 18, weeklyKwh: 35 }), false);
});

test('heating and cooling runs only on hot or cold days, at its own times, before other loads', () => {
  const c = environment();
  const climate = { kind: 'climate', name: 'Heat pump', kw: 7.5, hotAboveC: 25, hotFrom: 10, hotTo: 16, coldBelowC: 15, coldFrom: 8, coldTo: 15 };
  c.loads = run(`[${JSON.stringify(climate)}, ${JSON.stringify({ kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1, from: 9, to: 17 })}].map(sanitizedLoad)`, c);
  assert.equal(c.loads[0].kind, 'climate');
  const withTemps = t => Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 8 && i < 17 ? 5 : 0, temp: t(i + 1) }));
  c.rows = withTemps(() => 22);
  assert.equal(run('planDay(rows, {...cfg, loads})', c).items[0].status, 'off');
  c.rows = withTemps(h => (h === 14 ? 31 : 22));
  const hot = run('planDay(rows, {...cfg, loads})', c).items;
  assert.equal(hot[0].status, 'ok'); assert.equal(hot[0].mode, 'hot');
  assert.deepEqual([hot[0].start, hot[0].end], [10, 16]);
  assert.ok(hot[1].start < 10 || hot[1].start >= 16, 'the dishwasher goes outside the heat pump\'s hours');
  const spare = run('planDay(rows, {...cfg, loads}).spare', c);
  assert.equal(spare[12 * 4], 0, 'nothing is spare while it runs'); assert.equal(Number(spare[9 * 4].toFixed(1)), 4.6);
  c.rows = withTemps(h => (h === 9 ? 12 : 20));
  const cold = run('planDay(rows, {...cfg, loads})', c).items[0];
  assert.equal(cold.mode, 'cold'); assert.deepEqual([cold.start, cold.end], [8, 15]);
  c.rows = withTemps(() => null);
  assert.equal(run('planDay(rows, {...cfg, loads})', c).items[0].status, 'unknown');
  // Bad shapes are refused
  for (const bad of [{ ...climate, kw: 0 }, { ...climate, hotAboveC: null, coldBelowC: null }, { ...climate, coldBelowC: 30 }, { ...climate, hotFrom: 16, hotTo: 10, coldBelowC: null }, { ...climate, hotFrom: 16, hotTo: 10 }, { ...climate, hotAboveC: 65 }])
    assert.equal(run(`sanitizedLoad(${JSON.stringify(bad)})`, c), null, JSON.stringify(bad));
  const hotOnly = JSON.parse(JSON.stringify(run(`sanitizedLoad(${JSON.stringify({ ...climate, coldBelowC: null })})`, c)));
  assert.equal(hotOnly.coldBelowC, null); assert.equal(hotOnly.hotAboveC, 25);
});
