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
test('remaining energy counts only the unused part of each preceding-hour sample', () => {
  const c = environment(); c.rows = [{ hour: 10, kw: 4 }, { hour: 11, kw: 4 }, { hour: 12, kw: 4 }];
  assert.equal(run('remainingEnergy(rows,0)', c), 12);
  assert.equal(run('remainingEnergy(rows,10.5)', c), 6);
  assert.equal(run('remainingEnergy(rows,24)', c), 0);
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
test('a fixed load goes in the sunniest part of its allowed hours', () => {
  const c = environment();
  c.rows = Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 8 && i < 16 ? (i === 12 || i === 13 ? 4 : 2) : 0 }));
  c.load = { kind: 'fixed', name: 'Pump', kw: 3, hours: 2, from: 6, to: 20 };
  const plan = run('planDay(rows, {...cfg, loads:[load]}, 0)', c);
  assert.equal(plan.items[0].start, 12); assert.equal(plan.items[0].end, 14);
  assert.equal(plan.items[0].share, 1);
});
test('loads respect their allowed hours and the time already gone', () => {
  const c = environment(); c.rows = flatRows(3);
  c.loads = [{ kind: 'fixed', name: 'A', kw: 1, hours: 2, from: 13, to: 15 }, { kind: 'fixed', name: 'B', kw: 1, hours: 1, from: 6, to: 9 }];
  const plan = run('planDay(rows, {...cfg, loads}, 10)', c);
  assert.equal(plan.items[0].start, 13);
  assert.equal(plan.items[1].status, 'passed');
});
test('a car takes only spare sun at or above its lowest rate, after other loads', () => {
  const c = environment(); c.rows = flatRows(3.4);
  c.loads = [{ kind: 'fixed', name: 'A', kw: 1, hours: 8, from: 8, to: 16 }, { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 0, to: 24, kmPerKwh: 6 }];
  const plan = run('planDay(rows, {...cfg, loads}, 0)', c);
  const car = plan.items[1];
  assert.equal(car.status, 'ok');
  assert.equal(Number(car.kwh.toFixed(2)), 16); // (3.4 - 0.4 base - 1 pump) x 8 h
  assert.equal(Number(car.km.toFixed(1)), 96);
  c.loads[0].kw = 2;
  assert.equal(run('planDay(rows, {...cfg, loads}, 0)', c).items[1].status, 'none');
});
test('a car with a target stops when it is full', () => {
  const c = environment(); c.rows = flatRows(5);
  c.loads = [{ kind: 'car', name: 'Car', kw: 7, minKw: 1, kwh: 10, from: 8, to: 18, kmPerKwh: 0 }];
  const car = run('planDay(rows, {...cfg, loads}, 0)', c).items[0];
  assert.equal(Number(car.kwh.toFixed(2)), 10); assert.equal(car.full, true); assert.equal(car.km, null);
});
test('energy above the export limit is counted as lost, and the plan uses it first', () => {
  const c = environment(); c.rows = flatRows(5);
  const none = run('planDay(rows, {...cfg, exportLimitKw: 3}, 0)', c);
  assert.equal(Number(none.cappedBefore.toFixed(2)), 12.8); // (4.6 - 3) x 8 h
  c.loads = [{ kind: 'fixed', name: 'A', kw: 2, hours: 8, from: 8, to: 16 }];
  const used = run('planDay(rows, {...cfg, exportLimitKw: 3, gridCents: 30, feedInCents: 4, loads}, 0)', c);
  assert.equal(Number(used.cappedAfter.toFixed(2)), 0);
  assert.equal(Number(used.savings.toFixed(2)), 4.16); // 16 kWh x 26c
});
test('no best window on a dull day', () => {
  const c = environment(); c.rows = flatRows(1.2);
  assert.equal(run('planDay(rows, cfg, 0).window', c), null);
  c.rows = flatRows(4);
  const w = run('planDay(rows, cfg, 0).window', c);
  assert.equal(w.start, 8); assert.equal(w.end, 16);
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
});
test('times read naturally', () => {
  assert.match(run('fmtTime(10.999)'), /^11/);
  assert.equal(run('fmtDuration(1.5)'), '1h 30m');
});

test('a start-up surge is placed where spare sun covers it, and others fit around it', () => {
  const c = environment();
  // Spare sun peaks at 9.6 kW from 11 am to 2 pm and is 2.6 kW either side.
  c.rows = Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 11 && i < 14 ? 10 : i >= 8 && i < 17 ? 3 : 0 }));
  const ac = { kind: 'fixed', name: 'AC', kw: 2.5, hours: 3, from: 9, to: 17, startKw: 7, startHours: 0.5 };
  const dish = { kind: 'fixed', name: 'Dishwasher', kw: 2, hours: 1, from: 9, to: 17 };
  c.loads = run(`[${JSON.stringify(ac)}, ${JSON.stringify(dish)}].map(sanitizedLoad)`, c);
  assert.equal(c.loads[0].startKw, 7);
  const plan = run('planDay(rows, {...cfg, loads}, 0)', c);
  const [a, d] = plan.items;
  assert.ok(a.start >= 11 && a.start <= 11.5, `surge starts in the sunniest hours, not ${a.start}`);
  assert.equal(a.surgeShare, 1);
  assert.equal(a.kwh, 7 * 0.5 + 2.5 * 2.5);
  assert.ok(d.share > 0.99, 'the dishwasher still gets full sun around it');
  // A dull day: the surge can't be covered
  c.rows = Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 9 && i < 16 ? 1.5 : 0 }));
  const dull = run('planDay(rows, {...cfg, loads}, 0)', c).items[0];
  assert.ok(dull.share < 0.5 && dull.surgeShare < 0.2);
});

test('a start-up surge is kept only when it is higher than the running draw and fits the run', () => {
  const base = { kind: 'fixed', name: 'AC', kw: 2, hours: 2, from: 9, to: 17 };
  const clean = v => JSON.parse(JSON.stringify(run(`sanitizedLoad(${JSON.stringify({ ...base, ...v })})`)));
  assert.deepEqual(clean({ startKw: 7, startHours: 0.4 }), { ...base, startKw: 7, startHours: 0.5 });
  for (const v of [{ startKw: 1.5, startHours: 0.5 }, { startKw: 7, startHours: 3 }, { startKw: 7, startHours: 2 }, { startKw: 7, startHours: 0 }, { startKw: 500, startHours: 0.5 }, { startKw: '7', startHours: 0.5 }])
    assert.deepEqual(clean(v), base, JSON.stringify(v));
  // Cleaning twice gives the same load, even when Hours isn't a whole quarter hour.
  const odd = clean({ hours: 1.2, startKw: 7, startHours: 1.15 });
  assert.deepEqual(JSON.parse(JSON.stringify(run(`sanitizedLoad(${JSON.stringify(odd)})`))), odd);
  assert.equal(clean({ startKw: 7, startHours: 0.2 }).startHours, 0.25);
});

test('heating and cooling runs only on hot or cold days, at its own times, before other loads', () => {
  const c = environment();
  const climate = { kind: 'climate', name: 'Heat pump', kw: 7.5, hotAboveC: 25, hotFrom: 10, hotTo: 16, coldBelowC: 15, coldFrom: 8, coldTo: 15 };
  c.loads = run(`[${JSON.stringify(climate)}, ${JSON.stringify({ kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1, from: 9, to: 17 })}].map(sanitizedLoad)`, c);
  assert.equal(c.loads[0].kind, 'climate');
  const withTemps = t => Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 8 && i < 17 ? 5 : 0, temp: t(i + 1) }));
  c.rows = withTemps(() => 22);
  assert.equal(run('planDay(rows, {...cfg, loads}, 0)', c).items[0].status, 'off');
  c.rows = withTemps(h => (h === 14 ? 31 : 22));
  const hot = run('planDay(rows, {...cfg, loads}, 0)', c).items;
  assert.equal(hot[0].status, 'ok'); assert.equal(hot[0].mode, 'hot'); assert.equal(hot[0].temp, 31);
  assert.deepEqual([hot[0].start, hot[0].end], [10, 16]);
  assert.equal(hot[0].kwh, 45);
  assert.ok(Math.abs(hot[0].gridKwh - 6 * (7.5 - 4.6)) < 1e-6, 'spare sun covers 4.6 kW, the grid the rest');
  assert.ok(hot[1].start < 10 || hot[1].start >= 16, 'the dishwasher goes outside the heat pump\'s hours');
  c.rows = withTemps(h => (h === 9 ? 12 : 20));
  const cold = run('planDay(rows, {...cfg, loads}, 0)', c).items[0];
  assert.equal(cold.mode, 'cold'); assert.deepEqual([cold.start, cold.end], [8, 15]);
  c.rows = withTemps(() => null);
  assert.equal(run('planDay(rows, {...cfg, loads}, 0)', c).items[0].status, 'unknown');
  c.rows = withTemps(() => 35);
  assert.equal(run('planDay(rows, {...cfg, loads}, 17)', c).items[0].status, 'passed');
  // Bad shapes are refused
  for (const bad of [{ ...climate, kw: 0 }, { ...climate, hotAboveC: null, coldBelowC: null }, { ...climate, coldBelowC: 30 }, { ...climate, hotFrom: 16, hotTo: 10, coldBelowC: null }, { ...climate, hotFrom: 16, hotTo: 10 }, { ...climate, hotAboveC: 65 }])
    assert.equal(run(`sanitizedLoad(${JSON.stringify(bad)})`, c), null, JSON.stringify(bad));
  const hotOnly = JSON.parse(JSON.stringify(run(`sanitizedLoad(${JSON.stringify({ ...climate, coldBelowC: null })})`, c)));
  assert.equal(hotOnly.coldBelowC, null); assert.equal(hotOnly.hotAboveC, 25);
});

test('a weekly car target goes to the sunniest days', () => {
  const c = environment();
  const car = { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 9, to: 17, kmPerKwh: 6, weeklyKwh: 35 };
  c.cfg2 = run(`({...cfg, loads: [sanitizedLoad(${JSON.stringify(car)})]})`, c);
  assert.equal(c.cfg2.loads[0].weeklyKwh, 35);
  const day = (date, kw) => ({ date, rows: Array.from({ length: 24 }, (_, i) => ({ hour: i + 1, kw: i >= 9 && i < 16 ? kw : 0, temp: 20 })) });
  c.days = [day('2026-12-23', 2), day('2026-12-24', 5), day('2026-12-25', 1), day('2026-12-26', 4.5)];
  const week = run('weeklyCarPlan(days, cfg2, () => 0)', c);
  // Four days of forecast carry 4/7 of the target, and the sunniest day covers it.
  assert.equal(week.target, 20);
  assert.deepEqual([...week.plan.keys()], ['2026-12-24']);
  assert.ok(Math.abs([...week.plan.values()].reduce((a, b) => a + b, 0) - 20) < 1e-6);
  assert.equal(week.left, 0);
  // A rest day plans no charging, and a charging day charges only its share
  c.week = week;
  assert.equal(run("planDay(days[0].rows, dayConfig(cfg2, week, '2026-12-23'), 0)", c).items[0].status, 'rest');
  const charge = run("planDay(days[1].rows, dayConfig(cfg2, week, '2026-12-24'), 0)", c).items[0];
  assert.ok(Math.abs(charge.kwh - week.plan.get('2026-12-24')) < 0.01);
  assert.equal(run('weeklyCarPlan(days, cfg, () => 0)', c), null, 'no target, no weekly plan');
  // A settings object rebuilt with the same values still matches its car
  c.copy = JSON.parse(JSON.stringify(c.cfg2));
  assert.equal(run("planDay(days[0].rows, dayConfig(copy, week, '2026-12-23'), 0)", c).items[0].status, 'rest');
  // No leftover of a few kWh becomes a day of its own, and fewer than 7 days scale the target
  c.cfg3 = run(`({...cfg, loads: [sanitizedLoad(${JSON.stringify({ ...car, weeklyKwh: 140 })})]})`, c);
  const short = run('weeklyCarPlan(days, cfg3, () => 0)', c);
  assert.equal(short.target, 80);
  assert.deepEqual([...short.plan.keys()].sort(), ['2026-12-23', '2026-12-24', '2026-12-26'], 'spread over the sunniest days when one is not enough');
  c.cfg4 = run(`({...cfg, loads: [sanitizedLoad(${JSON.stringify({ ...car, weeklyKwh: 70 })})]})`, c);
  c.days2 = [day('2026-12-23', 5.1), day('2026-12-24', 5), day('2026-12-25', 5), day('2026-12-26', 5), day('2026-12-27', 5), day('2026-12-28', 5), day('2026-12-29', 5)];
  const big = run('weeklyCarPlan(days2, cfg4, () => 0)', c);
  assert.ok([...big.plan.values()].every(v => v >= 3), 'no tiny charging days');
});
