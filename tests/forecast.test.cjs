const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../index.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const core=source.slice(0,source.indexOf('function renderWeekly()'));
function environment() {
  const elements=new Map();
  const context=vm.createContext({
    Date, URLSearchParams, localStorage:{getItem:()=>null},
    document:{getElementById(id){
      if(!elements.has(id))elements.set(id,{classList:{add(){}}});
      return elements.get(id);
    }}
  });
  vm.runInContext(core+'\nconfig={...DEFAULTS,lat:-33,lon:151};function renderWeekly(){} function renderSelectedDay(){}',context);
  return context;
}
function run(code) {return vm.runInContext(code,environment());}
test('panel calculator converts watts to kW and rejects invalid or unsupported sizes',()=>{
  assert.equal(run('panelCapacity(18,440)'),7.92);
  for(const input of ['0,440','1.5,440','18,NaN','18,-440','100000,5000']) assert.equal(run(`panelCapacity(${input})`),null);
});
test('sunlight example uses the draft system, respects inverter clipping and handles darkness',()=>{
  assert.equal(run('forecastExample(10,.8,5,100).output'),5);
  assert.equal(run('forecastExample(10,.8,5,100).clipped'),true);
  assert.equal(run('forecastExample(7.92,.8,8,0).output'),0);
  assert.equal(run('forecastExample(10,.8,8,60).output'),4.8);
  assert.equal(run('forecastExample(NaN,.8,8,60)'),null);
});
test('calibration uses matched totals and refuses insufficient days or implausible ratios',()=>{
  assert.equal(run('calibrationEstimate(.8,81,90,3)'),.72);
  for(const input of ['.8,81,90,2','.8,81,0,3','.8,0,90,3','.8,180,90,3','.8,1,90,3','.8,NaN,90,3','.8,81,90,3.5']) assert.equal(run(`calibrationEstimate(${input})`),null);
});
const rows=[{hour:10,kw:4},{hour:11,kw:4},{hour:12,kw:4}];

test('remaining energy integrates only the unused fraction of a preceding-hour interval',()=>{
  const c=environment();c.rows=rows;
  assert.equal(vm.runInContext('remainingEnergy(rows,0)',c),12);
  assert.equal(vm.runInContext('remainingEnergy(rows,10.5)',c),6);
  assert.equal(vm.runInContext('remainingEnergy(rows,12)',c),0);
  assert.equal(vm.runInContext('remainingEnergy(rows,24)',c),0);
});
test('three qualifying samples describe a three-hour window, including a single-hour window',()=>{
  const c=environment();c.rows=rows;
  const windows=vm.runInContext('chargeWindows(rows,4)',c);
  assert.equal(windows[0].start,9);assert.equal(windows[0].end,12);assert.equal(windows[0].hours,3);
  const single=vm.runInContext('chargeWindows([rows[0]],4)',c)[0];
  assert.equal(single.start,9);assert.equal(single.end,10);assert.equal(single.hours,1);
});
test('charging windows are clipped at now, sunrise and sunset',()=>{
  const c=environment();c.rows=rows;
  const window=vm.runInContext('chargeWindows(rows,4,9.25,11.75,10.5)',c)[0];
  assert.equal(window.start,10.5);assert.equal(window.end,11.75);assert.equal(window.hours,1.25);
  assert.equal(vm.runInContext('chargeWindows(rows,4,9,12,12).length',c),0);
});
test('missing and below-threshold hours separate windows; rounding cannot create a window',()=>{
  const c=environment();c.rows=[{hour:10,kw:4},{hour:11,kw:3.96},{hour:12,kw:5},{hour:14,kw:5}];
  const windows=vm.runInContext('chargeWindows(rows,4)',c);
  assert.equal(windows.length,3);assert.equal(windows[0].hours,1);assert.equal(windows[1].start,11);assert.equal(windows[2].start,13);
});
test('time labels roll minutes correctly and durations support partial hours',()=>{
  assert.equal(run('fmtTime(10.999)'), '11:00');assert.equal(run('fmtTime(24)'),'24:00');
  assert.equal(run('fmtDuration(1.5)'),'1h 30m');assert.equal(run('fmtDuration(.25)'),'15m');
});
test('midnight samples belong to the preceding calendar day',()=>{
  const c=environment();
  c.data={hourly:{time:['2026-09-16T23:00','2026-09-17T00:00','2026-09-17T01:00'],global_tilted_irradiance:[500,500,500]},daily:{time:['2026-09-16','2026-09-17']}};
  vm.runInContext('processData(data)',c);
  assert.equal(vm.runInContext('allDays[0].rows[1].hour',c),24);
  assert.equal(vm.runInContext('allDays[0].totalKwh',c),8);
  assert.equal(vm.runInContext('allDays[1].totalKwh',c),4);
});
test('saved configuration rejects invalid numeric settings but preserves zero tilt and azimuth',()=>{
  const settings=run('sanitizedConfig({lat:0,lon:0,tilt:0,azimuth:0,systemKw:-5,forecastDays:2.5,pr:9})');
  assert.equal(settings.tilt,0);assert.equal(settings.azimuth,0);assert.equal(settings.systemKw,10);assert.equal(settings.forecastDays,7);assert.equal(settings.pr,.8);assert.equal(settings.configured,true);
  assert.equal(run('validCoords(91,151)'),false);assert.equal(run('validCoords(-33,181)'),false);assert.equal(run('validCoords("-33",151)'),false);
});
test('invalid or incomplete forecasts are rejected before rendering or caching',()=>{
  assert.throws(()=>run('validateForecast({})'),/incomplete/);
  assert.throws(()=>run('validateForecast({hourly:{time:["2026-09-16T25:00"],global_tilted_irradiance:[10]},daily:{time:["2026-09-16"]}})'),/invalid times/);
  assert.throws(()=>run('validateForecast({hourly:{time:["2026-09-16T10:00"],global_tilted_irradiance:["<img>"]},daily:{time:["2026-09-16"]}})'),/invalid output/);
});
