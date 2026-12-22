'use strict';
// Solar Forecast: a single-page app with no build step and no third-party code.
// Everything above the "==== UI" marker is plain logic with no DOM access, so the tests
// in tests/ can run it in a sandbox. Settings, cached forecasts and the daily log live
// only in this browser's localStorage.

// ==== Settings
const LOAD_LIMIT = 8;
const DEFAULTS = {
  lat: null, lon: null, systemKw: 6.6, inverterKw: 5, pr: 0.8, tilt: 22.5, azimuth: 180, forecastDays: 7,
  baseKw: 0.4, exportLimitKw: 0, gridCents: 0, feedInCents: 0,
  locationName: '', loads: [], configured: false,
};
const FIELD_RULES = [
  ['cfgSystem', 'systemKw', 0.1, 10000, 'Panel capacity'], ['cfgInverter', 'inverterKw', 0.1, 10000, 'Inverter limit'],
  ['cfgPR', 'pr', 0.1, 1, 'Performance ratio'], ['cfgTilt', 'tilt', 0, 90, 'Roof tilt'],
  ['cfgAzimuth', 'azimuth', -180, 180, 'Azimuth'], ['cfgDays', 'forecastDays', 1, 16, 'Forecast days'],
  ['cfgBase', 'baseKw', 0, 100, 'Background use'], ['cfgExport', 'exportLimitKw', 0, 1000, 'Export limit'],
  ['cfgGrid', 'gridCents', 0, 1000, 'Grid price'], ['cfgFeedIn', 'feedInCents', 0, 1000, 'Feed-in'],
];
// Ready-made loads for the "Add" menu. Users edit every number.
const LOAD_PRESETS = [
  { label: 'Pool pump', load: { kind: 'fixed', name: 'Pool pump', kw: 1.1, hours: 6, from: 8, to: 18 } },
  { label: 'Hot water heat pump', load: { kind: 'fixed', name: 'Hot water heat pump', kw: 1, hours: 3, from: 9, to: 17 } },
  { label: 'Dishwasher', load: { kind: 'fixed', name: 'Dishwasher', kw: 1, hours: 1.5, from: 9, to: 18 } },
  { label: 'Washing machine', load: { kind: 'fixed', name: 'Washing machine', kw: 1, hours: 1.5, from: 8, to: 18 } },
  { label: 'Dryer', load: { kind: 'fixed', name: 'Dryer', kw: 2.5, hours: 1.5, from: 9, to: 18 } },
  { label: 'Car charger', load: { kind: 'car', name: 'Car', kw: 7, minKw: 1.4, kwh: 0, from: 8, to: 18, kmPerKwh: 6 } },
  { label: 'Heating and cooling', load: { kind: 'climate', name: 'Heating and cooling', kw: 3, hotAboveC: 28, hotFrom: 11, hotTo: 17, coldBelowC: 12, coldFrom: 7, coldTo: 12 } },
  { label: 'Something else', load: { kind: 'fixed', name: 'Appliance', kw: 1, hours: 1, from: 9, to: 17 } },
];

const round2 = value => Math.round(value * 100) / 100;
function validCoords(lat, lon) { return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180; }
// Two decimals is about 1 km: plenty for weather, and never a street address.
function coarseCoords(lat, lon) { return validCoords(lat, lon) ? { lat: round2(lat), lon: round2(lon) } : null; }
function inRange(value, min, max) { return Number.isFinite(value) && value >= min && value <= max; }
function cleanText(value, max) {
  // Labels are shown with textContent only; this just keeps them short and printable.
  // Control, zero-width and direction-override characters are dropped so a label can't pose as
  // another; it is cut by whole characters and any broken surrogate pair is replaced.
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/[\u200b\u200e\u200f\u061c\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim();
  const cut = Array.from(text).slice(0, max).join('');
  return typeof cut.toWellFormed === 'function' ? cut.toWellFormed() : cut;
}
function sanitizedLoad(value) {
  if (!value || typeof value !== 'object') return null;
  const hour = v => Number.isInteger(v) && v >= 0 && v <= 24;
  if (value.kind === 'climate') return sanitizedClimate(value, hour);
  const kind = value.kind === 'car' ? 'car' : 'fixed';
  const name = cleanText(value.name, 40) || (kind === 'car' ? 'Car' : 'Appliance');
  const from = hour(value.from) ? value.from : 8, to = hour(value.to) ? value.to : 18;
  if (to - from < 0.25) return null;
  const kw = inRange(value.kw, 0.05, 100) ? value.kw : null;
  if (kw === null) return null;
  if (kind === 'car') {
    const minKw = inRange(value.minKw, 0, kw) ? value.minKw : Math.min(1.4, kw);
    const car = { kind, name, kw, minKw, kwh: inRange(value.kwh, 0, 500) ? value.kwh : 0, from, to,
      kmPerKwh: inRange(value.kmPerKwh, 0, 20) ? value.kmPerKwh : 0 };
    // A weekly target spreads charging over the sunniest days instead of every day.
    if (inRange(value.weeklyKwh, 1, 1000)) car.weeklyKwh = value.weeklyKwh;
    return car;
  }
  const hours = inRange(value.hours, 0.25, 24) ? value.hours : null;
  if (hours === null || hours > to - from) return null;
  // An optional start-up surge: startKw for the first startHours, then kw (a heat pump or air conditioner).
  const startKw = inRange(value.startKw, 0, 100) && value.startKw > kw ? value.startKw : 0;
  const rounded = Number.isFinite(value.startHours) ? Math.round(value.startHours * 4) / 4 : 0;
  const startHours = startKw && rounded >= 0.25 && rounded < hours ? rounded : 0;
  return startKw && startHours ? { kind, name, kw, hours, from, to, startKw, startHours } : { kind, name, kw, hours, from, to };
}
// Heating and cooling that runs only when the forecast is hot or cold: above hotAboveC it runs
// hotFrom to hotTo, below coldBelowC it runs coldFrom to coldTo, and otherwise it's off.
function sanitizedClimate(value, hour) {
  const kw = inRange(value.kw, 0.05, 100) ? value.kw : null;
  if (kw === null) return null;
  // A limit left blank (null) turns that side off; a limit that is set but invalid refuses the item.
  const side = (limit, from, to) => (limit == null ? null : inRange(limit, -50, 60) && hour(from) && hour(to) && to > from ? { limit: Math.round(limit * 2) / 2, from, to } : false);
  const hot = side(value.hotAboveC, value.hotFrom, value.hotTo), cold = side(value.coldBelowC, value.coldFrom, value.coldTo);
  if (hot === false || cold === false || (!hot && !cold)) return null;
  if (hot && cold && cold.limit >= hot.limit) return null;
  return { kind: 'climate', name: cleanText(value.name, 40) || 'Heating and cooling', kw,
    hotAboveC: hot ? hot.limit : null, hotFrom: hot ? hot.from : 11, hotTo: hot ? hot.to : 17,
    coldBelowC: cold ? cold.limit : null, coldFrom: cold ? cold.from : 7, coldTo: cold ? cold.to : 12 };
}
function sanitizedConfig(value) {
  const result = { ...DEFAULTS, loads: [] };
  if (!value || typeof value !== 'object') return result;
  for (const [, key, min, max] of FIELD_RULES) {
    const v = value[key];
    if (inRange(v, min, max) && (key !== 'forecastDays' || Number.isInteger(v))) result[key] = v;
  }
  const coords = coarseCoords(value.lat, value.lon);
  if (coords) Object.assign(result, coords);
  result.locationName = cleanText(value.locationName, 80);
  result.configured = value.configured == null ? !!coords : !!value.configured && !!coords;
  result.loads = Array.isArray(value.loads) ? value.loads.map(sanitizedLoad).filter(Boolean).slice(0, LOAD_LIMIT) : [];
  return result;
}
function forecastSettingsKey(settings) {
  return JSON.stringify(['lat', 'lon', 'systemKw', 'inverterKw', 'pr', 'tilt', 'azimuth', 'forecastDays'].map(key => settings[key]).concat('t'));
}

// ==== Time. Forecast times are the site's local time; utcOffsetSeconds comes from the API.
let utcOffsetSeconds = 0;
function siteNowDate() { return new Date(Date.now() + utcOffsetSeconds * 1000); }
function siteTodayStr() { return siteNowDate().toISOString().slice(0, 10); }
function siteNowH() { const d = siteNowDate(); return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600; }
function parseHour(iso) { const m = String(iso).match(/T(\d{2}):(\d{2})/); return m ? Number(m[1]) + Number(m[2]) / 60 : NaN; }
function shiftDate(iso, amount) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + amount); return d.toISOString().slice(0, 10); }
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
function fmtTime(h) {
  const m = Math.max(0, Math.min(24 * 60, Math.round(h * 60)));
  return CLOCK.format(new Date(Date.UTC(2000, 0, 1, 0, m))).replace(/\s?([AP])\.?M\.?$/i, (s, x) => ` ${x.toLowerCase()}m`).replace(/:00 ([ap]m)$/, ' $1');
}
function fmtSpan(a, b) { return `${fmtTime(a)} to ${fmtTime(b)}`; }
function fmtDuration(hours) {
  const minutes = Math.round(hours * 60), h = Math.floor(minutes / 60), m = minutes % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}
function fmtKwh(v) { return v >= 10 ? String(Math.round(v)) : v.toFixed(1); }
function dayName(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }); }
function dayLong(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function dayDate(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function dayInSentence(iso) { const l = dayLabel(iso); return l === 'Today' || l === 'Tomorrow' ? l.toLowerCase() : l; }
function dayLabel(iso) { const today = siteTodayStr(); return iso === today ? 'Today' : iso === shiftDate(today, 1) ? 'Tomorrow' : dayName(iso); }
function defaultAzimuth(lat) { return lat >= 0 ? 0 : 180; }
function wmoKind(code) { return code <= 1 ? 'sun' : code === 2 ? 'partly' : code === 3 || (code >= 45 && code <= 48) ? 'cloud' : code >= 95 ? 'storm' : 'rain'; }
function wmoLabel(code) { return code <= 0 ? 'Clear' : code <= 2 ? 'Partly cloudy' : code === 3 ? 'Overcast' : code <= 48 ? 'Foggy' : code <= 67 ? 'Rain' : code <= 77 ? 'Snow' : code < 95 ? 'Showers' : 'Thunderstorms'; }

// ==== Forecast data
const GTI = 'global_tilted_irradiance';
// Extra weather models give a likely range. If the API refuses them, the app asks once more without.
const MODELS = 'best_match,ecmwf_ifs025,gfs_seamless';
function seriesKeys(hourly, prefix) {
  return Object.keys(hourly || {}).filter(k => k === prefix || (k.startsWith(prefix + '_') && /^[a-z0-9_]+$/.test(k))).slice(0, 6);
}
function primaryKey(keys, prefix) {
  return keys.includes(prefix) ? prefix : keys.includes(prefix + '_best_match') ? prefix + '_best_match' : keys[0];
}
function realDate(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}
function validateForecast(data) {
  const hourly = data?.hourly, daily = data?.daily;
  if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length || !daily || !Array.isArray(daily.time) || !daily.time.length) throw new Error('The weather service returned incomplete data.');
  const keys = seriesKeys(hourly, GTI);
  if (!keys.length || hourly.time.length > 500 || daily.time.length > 16) throw new Error('The weather service returned an unexpected forecast.');
  if (!hourly.time.every(t => typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):00$/.test(t) && realDate(t.slice(0, 10))) || !daily.time.every(realDate)) throw new Error('The weather service returned invalid times.');
  if (data.utc_offset_seconds != null && !(Number.isInteger(data.utc_offset_seconds) && Math.abs(data.utc_offset_seconds) <= 50400)) throw new Error('The weather service returned an invalid time zone.');
  for (const key of keys) {
    const values = hourly[key];
    if (!Array.isArray(values) || values.length !== hourly.time.length || !values.every(v => v == null || Number.isFinite(v))) throw new Error('The weather service returned invalid output data.');
  }
}
// With several models every daily field is suffixed too (sunrise_best_match and so on).
function dailyValue(daily, name, i) {
  const key = name in daily ? name : `${name}_best_match` in daily ? `${name}_best_match` : Object.keys(daily).find(k => k.startsWith(name + '_'));
  return key && Array.isArray(daily[key]) ? daily[key][i] : undefined;
}
function kwAtGti(gti, cfg) { return Math.max(0, Math.min(cfg.inverterKw, cfg.systemKw * cfg.pr * (Number.isFinite(gti) ? gti : 0) / 1000)); }
// A sample stamped 14:00 is the mean of 13:00 to 14:00. A midnight sample closes the day before.
function buildDays(data, cfg) {
  validateForecast(data);
  const hourly = data.hourly, keys = seriesKeys(hourly, GTI), main = primaryKey(keys, GTI);
  const cloudKeys = seriesKeys(hourly, 'cloud_cover'), cloudKey = primaryKey(cloudKeys, 'cloud_cover');
  const tempKeys = seriesKeys(hourly, 'temperature_2m'), tempKey = primaryKey(tempKeys, 'temperature_2m');
  const byDay = new Map();
  hourly.time.forEach((stamp, i) => {
    let date = stamp.slice(0, 10), hour = parseHour(stamp);
    if (hour === 0) { date = shiftDate(date, -1); hour = 24; }
    if (!byDay.has(date)) byDay.set(date, []);
    const series = keys.map(k => hourly[k][i]).filter(v => v != null).map(v => kwAtGti(v, cfg));
    const kw = kwAtGti(hourly[main][i], cfg);
    const cloud = cloudKey && Array.isArray(hourly[cloudKey]) ? Number(hourly[cloudKey][i]) : NaN;
    const temp = tempKey && Array.isArray(hourly[tempKey]) ? hourly[tempKey][i] : null;
    byDay.get(date).push({ hour, kw, lo: series.length ? Math.min(kw, ...series) : kw, hi: series.length ? Math.max(kw, ...series) : kw,
      cloud: Number.isFinite(cloud) ? Math.max(0, Math.min(100, cloud)) : null,
      temp: Number.isFinite(temp) && Math.abs(temp) <= 80 ? temp : null, values: keys.map(k => hourly[k][i]) });
  });
  const daily = data.daily;
  return daily.time.map((date, i) => {
    const rows = (byDay.get(date) || []).sort((a, b) => a.hour - b.hour);
    const totals = keys.map((k, j) => rows.reduce((sum, r) => r.values[j] == null ? sum : sum + kwAtGti(r.values[j], cfg), 0))
      .filter((t, j) => rows.some(r => r.values[j] != null));
    const totalKwh = rows.reduce((sum, r) => sum + r.kw, 0);
    const sunrise = parseHour(dailyValue(daily, 'sunrise', i)), sunset = parseHour(dailyValue(daily, 'sunset', i));
    const tMin = dailyValue(daily, 'temperature_2m_min', i), tMax = dailyValue(daily, 'temperature_2m_max', i), code = dailyValue(daily, 'weather_code', i);
    const peak = rows.reduce((best, r) => r.kw > best.kw ? r : best, { kw: 0, hour: 12 });
    const num = v => Number.isFinite(v) ? v : null;
    return {
      date, rows: rows.map(({ values, ...r }) => r), totalKwh,
      // A spread under half a kWh says nothing useful, so it isn't shown.
      loKwh: totals.length > 1 && Math.max(...totals) - Math.min(...totals) >= 0.5 ? Math.min(...totals) : null,
      hiKwh: totals.length > 1 && Math.max(...totals) - Math.min(...totals) >= 0.5 ? Math.max(...totals) : null,
      models: totals.length, sunriseH: Number.isFinite(sunrise) ? sunrise : null, sunsetH: Number.isFinite(sunset) ? sunset : null,
      peakKw: peak.kw, peakHour: peak.hour - 0.5,
      tMin: num(tMin), tMax: num(tMax), wCode: Number.isFinite(code) ? code : 0,
    };
  });
}
function remainingEnergy(rows, fromHour) {
  return rows.reduce((sum, r) => sum + r.kw * Math.max(0, Math.min(1, r.hour - Math.max(fromHour, r.hour - 1))), 0);
}

// ==== Planning, in quarter hours. Slot i covers i/4 to (i+1)/4.
const SLOTS = 96;
function solarSlots(rows) {
  const byHour = new Map(rows.map(r => [r.hour, r.kw]));
  return Array.from({ length: SLOTS }, (_, i) => byHour.get(Math.floor(i / 4) + 1) || 0);
}
function spareSlots(rows, baseKw, fromHour = 0) {
  // Slots that have already ended count as nothing; the slot under way counts in full.
  return solarSlots(rows).map((kw, i) => (i + 1) / 4 <= fromHour + 1e-9 ? 0 : Math.max(0, kw - baseKw));
}
// The longest stretch where spare power stays at or above 60% of the day's best (and at least 1 kW).
function bestWindow(spare) {
  const peak = Math.max(0, ...spare);
  if (peak < 1) return null;
  const limit = Math.max(1, peak * 0.6);
  let best = null, start = -1;
  for (let i = 0; i <= SLOTS; i++) {
    if (i < SLOTS && spare[i] >= limit) { if (start < 0) start = i; continue; }
    if (start >= 0 && (!best || i - start > best.end - best.start)) best = { start, end: i };
    start = -1;
  }
  return best && { start: best.start / 4, end: best.end / 4, peakKw: peak };
}
function planDay(rows, cfg, fromHour = 0) {
  const spare = spareSlots(rows, cfg.baseKw, fromHour);
  const before = spare.slice();
  const items = [];
  const loads = cfg.loads || [];
  // Heating and cooling runs at set times when the forecast calls for it, so it goes first.
  loads.forEach((load, index) => {
    if (load.kind !== 'climate') return;
    // A temperature is the reading at its stamped hour, so both ends of the hours count.
    const temps = (from, to) => rows.filter(r => r.hour >= from && r.hour <= to && Number.isFinite(r.temp)).map(r => r.temp);
    const hotT = load.hotAboveC !== null ? temps(load.hotFrom, load.hotTo) : [], coldT = load.coldBelowC !== null ? temps(load.coldFrom, load.coldTo) : [];
    if (!hotT.length && !coldT.length) { items.push({ load, index, status: 'unknown' }); return; }
    const hottest = hotT.length ? Math.max(...hotT) : null, coldest = coldT.length ? Math.min(...coldT) : null;
    const mode = hottest !== null && hottest > load.hotAboveC ? 'hot' : coldest !== null && coldest < load.coldBelowC ? 'cold' : null;
    if (!mode) { items.push({ load, index, status: 'off' }); return; }
    const from = mode === 'hot' ? load.hotFrom : load.coldFrom, to = mode === 'hot' ? load.hotTo : load.coldTo;
    const a = Math.max(from * 4, Math.ceil(fromHour * 4)), b = to * 4;
    if (b <= a) { items.push({ load, index, status: 'passed', mode }); return; }
    let cover = 0;
    for (let i = a; i < b; i++) { const used = Math.min(load.kw, spare[i]); cover += used; spare[i] -= used; }
    const kwh = load.kw * (b - a) / 4, solarKwh = cover / 4;
    items.push({ load, index, status: 'ok', mode, temp: mode === 'hot' ? hottest : coldest, start: a / 4, end: b / 4, kwh, solarKwh,
      share: kwh > 0 ? solarKwh / kwh : 0, gridKwh: Math.max(0, kwh - solarKwh) });
  });
  // The best hours for big loads are what's left once heating or cooling has run.
  const afterClimate = spare.slice();
  loads.forEach((load, index) => {
    if (load.kind !== 'fixed') return;
    const dur = Math.round(load.hours * 4), first = Math.max(Math.ceil(load.from * 4), Math.ceil(fromHour * 4)), last = Math.floor(load.to * 4) - dur;
    if (last < first) { items.push({ load, index, status: Math.floor(load.to * 4) <= Math.ceil(fromHour * 4) ? 'passed' : 'short' }); return; }
    // Power in each quarter-hour of the run: a start-up surge first, if it has one.
    const surge = load.startKw > load.kw ? Math.min(dur, Math.round((load.startHours || 0) * 4)) : 0;
    const power = k => (k < surge ? load.startKw : load.kw);
    let bestStart = first, bestCover = -1;
    for (let s = first; s <= last; s++) {
      let cover = 0;
      for (let k = 0; k < dur; k++) cover += Math.min(power(k), spare[s + k]);
      if (cover > bestCover + 1e-9) { bestCover = cover; bestStart = s; }
    }
    let surgeCover = 0;
    for (let k = 0; k < dur; k++) {
      const used = Math.min(power(k), spare[bestStart + k]);
      if (k < surge) surgeCover += used;
      spare[bestStart + k] -= used;
    }
    let kwh = 0;
    for (let k = 0; k < dur; k++) kwh += power(k) / 4;
    const solarKwh = bestCover / 4;
    items.push({ load, index, status: 'ok', start: bestStart / 4, end: (bestStart + dur) / 4, kwh, solarKwh, share: kwh > 0 ? solarKwh / kwh : 0,
      surgeShare: surge ? surgeCover / (surge * load.startKw) : null });
  });
  loads.forEach((load, index) => {
    if (load.kind !== 'car') return;
    if (load.rest) { items.push({ load, index, status: 'rest' }); return; }
    const lo = Math.max(Math.ceil(load.from * 4), 0), hi = Math.min(Math.floor(load.to * 4), SLOTS);
    let energy = 0, startSlot = -1, endSlot = -1;
    const target = load.kwh > 0 ? load.kwh : Infinity;
    for (let i = lo; i < hi && energy < target - 1e-9; i++) {
      if (spare[i] < Math.max(load.minKw, 0.05)) continue;
      const kw = Math.min(load.kw, spare[i], (target - energy) * 4);
      spare[i] -= kw; energy += kw / 4;
      if (startSlot < 0) startSlot = i;
      endSlot = i + 1;
    }
    if (startSlot < 0) { items.push({ load, index, status: hi <= Math.ceil(fromHour * 4) ? 'passed' : 'none' }); return; }
    items.push({ load, index, status: 'ok', start: startSlot / 4, end: endSlot / 4, kwh: energy, solarKwh: energy, share: 1,
      km: load.kmPerKwh > 0 ? energy * load.kmPerKwh : null, full: load.kwh > 0 && energy >= load.kwh - 0.05 });
  });
  items.sort((a, b) => a.index - b.index);
  const capped = s => s.reduce((sum, v) => sum + (cfg.exportLimitKw > 0 ? Math.max(0, v - cfg.exportLimitKw) : 0), 0) / 4;
  const cappedBefore = capped(before), cappedAfter = capped(spare);
  const usedKwh = items.reduce((sum, it) => sum + (it.status === 'ok' ? it.solarKwh : 0), 0);
  const savings = cfg.gridCents > 0 ? usedKwh * Math.max(0, cfg.gridCents - cfg.feedInCents) / 100 : null;
  return { items, cappedBefore, cappedAfter, usedKwh, savings, window: bestWindow(afterClimate) };
}
// Spare daytime energy for a car on each day, after the other loads.
function carSpare(day, cfg, fromHour = 0) {
  const car = (cfg.loads || []).find(l => l.kind === 'car');
  if (!car) return null;
  const plan = planDay(day.rows, { ...cfg, loads: (cfg.loads || []).map(l => l === car ? { ...l, kwh: 0 } : l) }, fromHour);
  const item = plan.items.find(it => it.load.kind === 'car');
  return item && item.status === 'ok' ? item.kwh : 0;
}

// A weekly car target goes to the days with the most spare sun after everything else, sunniest first.
function weeklyCarPlan(days, cfg, fromHourOf) {
  const car = (cfg.loads || []).find(l => l.kind === 'car');
  if (!car || !(car.weeklyKwh > 0)) return null;
  // Planned forward over the next 7 days from today; charging already done isn't known.
  const week = days.slice(0, 7), target = car.weeklyKwh * Math.min(1, week.length / 7);
  const ranked = week.map(d => ({ date: d.date, spare: carSpare(d, cfg, fromHourOf(d)) })).filter(e => e.spare >= 3)
    .sort((a, b) => b.spare - a.spare || (a.date < b.date ? -1 : 1));
  const plan = new Map();
  let left = target;
  for (const e of ranked) {
    if (left < 0.5 || (plan.size && left < 3)) break;
    const kwh = Math.min(e.spare, left);
    plan.set(e.date, kwh); left -= kwh;
  }
  return { car, plan, target, left: Math.max(0, left) };
}
// The settings for one day, with the car's share of a weekly target (or a rest day).
function dayConfig(cfg, week, date) {
  if (!week) return cfg;
  const kwh = week.plan.get(date) || 0;
  const car = cfg.loads.find(l => l.kind === 'car');
  return { ...cfg, loads: cfg.loads.map(l => (l === car ? (kwh > 0 ? { ...l, kwh } : { ...l, rest: true }) : l)) };
}

// ==== Daily log, for tuning the performance ratio from real inverter totals.
const LOG_KEY = 'solar-forecast-log';
function sanitizedLog(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const [date, entry] of Object.entries(value).slice(-120)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !realDate(date) || !entry || typeof entry !== 'object') continue;
    const f = inRange(entry.f, 0, 100000) ? entry.f : null, a = inRange(entry.a, 0, 100000) ? entry.a : null, pr = inRange(entry.pr, 0.1, 1) ? entry.pr : null;
    if (f !== null && pr !== null) out[date] = { f, a, pr };
  }
  return out;
}
function suggestedRatio(log, pr) {
  const used = Object.entries(log).filter(([, e]) => e.a !== null && e.a > 0 && e.f > 0 && Math.abs(e.pr - pr) < 1e-6).slice(-14);
  if (used.length < 3) return null;
  const actual = used.reduce((s, [, e]) => s + e.a, 0), forecast = used.reduce((s, [, e]) => s + e.f, 0);
  const ratio = Number((pr * actual / forecast).toFixed(3));
  return inRange(ratio, 0.1, 1) ? { ratio, days: used.length, diff: forecast / actual - 1 } : null;
}

// ==== Backup: a file with the settings and daily log, saved and loaded on this device only.
// A loaded file is untrusted: it is size-checked before parsing, must have exactly the known
// keys, and goes through the same sanitisers as anything read from localStorage.
const BACKUP_APP = 'solar-forecast', BACKUP_VERSION = 1, BACKUP_MAX_BYTES = 256 * 1024;
const BACKUP_KEYS = ['app', 'version', 'saved', 'config', 'log'];
const BACKUP_CONFIG_KEYS = Object.keys(DEFAULTS);
function backupData(cfg, log, savedIso) {
  return { app: BACKUP_APP, version: BACKUP_VERSION, saved: String(savedIso).slice(0, 10), config: sanitizedConfig(cfg), log: sanitizedLog(log) };
}
const plainObject = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
function readBackup(text) {
  const notBackup = { error: "That file isn't a Solar Forecast backup." };
  if (typeof text !== 'string') return notBackup;
  if (text.length > BACKUP_MAX_BYTES) return { error: 'That file is too big to be a backup.' };
  let data;
  try { data = JSON.parse(text); } catch (e) { return notBackup; }
  if (!plainObject(data) || data.app !== BACKUP_APP) return notBackup;
  if (data.version !== BACKUP_VERSION) return { error: 'That backup is from a different version of the app.' };
  if (Object.keys(data).some(k => !BACKUP_KEYS.includes(k))) return notBackup;
  if (!plainObject(data.config) || Object.keys(data.config).some(k => !BACKUP_CONFIG_KEYS.includes(k))) return notBackup;
  if (data.log != null && !plainObject(data.log)) return notBackup;
  const config = sanitizedConfig(data.config);
  if (!config.configured) return { error: 'That backup has no location, so there is nothing to restore.' };
  const saved = typeof data.saved === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.saved) && realDate(data.saved) ? data.saved : null;
  return { config, log: sanitizedLog(data.log), saved };
}

// Settings guide calculators.
function panelCapacity(count, watts) {
  if (!Number.isInteger(count) || count < 1 || count > 100000 || !Number.isFinite(watts) || watts < 1 || watts > 5000) return null;
  const kw = count * watts / 1000;
  return kw >= .1 && kw <= 10000 ? kw : null;
}
function forecastExample(capacity, ratio, inverter, sun) {
  if (![capacity, ratio, inverter, sun].every(Number.isFinite) || capacity < .1 || capacity > 10000 || ratio < .1 || ratio > 1 || inverter < .1 || inverter > 10000 || sun < 0 || sun > 100) return null;
  const raw = capacity * ratio * sun / 100;
  return { output: Math.min(inverter, raw), clipped: raw > inverter };
}
function calibrationEstimate(ratio, actual, forecast, days) {
  if (![ratio, actual, forecast, days].every(Number.isFinite) || ratio < .1 || ratio > 1 || actual <= 0 || forecast <= 0 || !Number.isInteger(days) || days < 3 || days > 365) return null;
  const estimate = ratio * (actual / forecast);
  return Number.isFinite(estimate) && estimate >= .1 && estimate <= 1 ? Number(estimate.toFixed(3)) : null;
}

// ==== UI
const $ = id => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const CACHE_TTL_MS = 6 * 3600 * 1000;
const CONFIG_KEY = 'solar-forecast-config', CACHE_KEY = 'solar-forecast-cache';
let config, draft, preset = null, allDays = [], selectedDayIdx = 0, autoPicked = false;
let lastUpdated = 0, usingCache = false, refreshFailed = false, refreshing = false;
let forecastGen = 0, forecastController, lastForecastSettings = '', lastForecastLat, lastForecastLon;
let directionTouched = false, chartPick = -1, logSaved = '';
let acResults = [], acHighlight = -1, acTimer = null, searchGen = 0, locationGen = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}
function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
function writeJSON(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ } }
function loadConfig() { return sanitizedConfig(readJSON(CONFIG_KEY)); }
function saveConfig() { writeJSON(CONFIG_KEY, config); }
function cacheData(data, settings, ts) { writeJSON(CACHE_KEY, { ts, key: forecastSettingsKey(settings), data }); }
function getCachedData(settings = config) {
  const c = readJSON(CACHE_KEY);
  try {
    if (!c || c.key !== forecastSettingsKey(settings) || !Number.isFinite(c.ts) || c.ts > Date.now()) return null;
    validateForecast(c.data);
    return c;
  } catch (e) { return null; }
}
function readLog() { return sanitizedLog(readJSON(LOG_KEY)); }

function updateFreshness() {
  const node = $('freshness');
  node.classList.toggle('offline', usingCache || refreshFailed);
  if (refreshing) { node.textContent = 'updating…'; return; }
  if (!lastUpdated) { node.textContent = config.configured ? 'waiting for the forecast' : 'set up your system'; return; }
  const minutes = Math.max(0, Math.floor((Date.now() - lastUpdated) / 60000));
  const age = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
  node.textContent = `${usingCache ? 'offline, ' : refreshFailed ? 'saved, ' : 'updated '}${age}`;
  node.title = `Last successful update: ${new Date(lastUpdated).toLocaleString()}`;
}

function processData(data) {
  const days = buildDays(data, config);
  utcOffsetSeconds = Number.isFinite(data.utc_offset_seconds) ? data.utc_offset_seconds : 0;
  const previous = allDays[selectedDayIdx]?.date;
  const moved = lastForecastLat !== config.lat || lastForecastLon !== config.lon;
  lastForecastLat = config.lat; lastForecastLon = config.lon;
  lastForecastSettings = forecastSettingsKey(config);
  allDays = days;
  let target = !moved && previous ? previous : siteTodayStr();
  // After sunset, open on tomorrow: today has nothing left to plan.
  const today = allDays.find(d => d.date === siteTodayStr());
  if (!autoPicked && today && today.sunsetH !== null && siteNowH() > today.sunsetH) target = shiftDate(today.date, 1);
  autoPicked = true;
  selectedDayIdx = Math.max(0, allDays.findIndex(d => d.date === target));
  recordForecast();
  $('locationLabel').textContent = config.locationName || `${config.lat.toFixed(2)}°, ${config.lon.toFixed(2)}°`;
  $('emptyChart').classList.add('hidden');
  renderAll();
}
function recordForecast() {
  const today = allDays.find(d => d.date === siteTodayStr());
  if (!today) return;
  const log = readLog();
  log[today.date] = { f: Number(today.totalKwh.toFixed(2)), a: log[today.date]?.a ?? null, pr: config.pr };
  writeJSON(LOG_KEY, log);
}
function renderAll() { renderDays(); renderSelectedDay(); renderWeek(); renderLog(); }

function fromHourFor(day) { return day.date === siteTodayStr() ? siteNowH() : day.date < siteTodayStr() ? 24 : 0; }
function sparkPath(rows, w, h) {
  const max = Math.max(config.inverterKw, 0.1);
  const pts = rows.filter(r => r.hour >= 5 && r.hour <= 22).map(r => [((r.hour - 5.5) / 16) * w, h - (r.kw / max) * (h - 2)]);
  if (!pts.length) return '';
  return `M${pts[0][0].toFixed(1)},${h} ` + pts.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ` L${pts[pts.length - 1][0].toFixed(1)},${h} Z`;
}
function maxTotal() { return Math.max(1, ...allDays.map(d => d.hiKwh ?? d.totalKwh)); }
function renderDays() {
  const strip = $('weeklyScroll'), oldScroll = strip.scrollLeft, best = maxTotal();
  strip.replaceChildren();
  allDays.forEach((day, i) => {
    const chip = el('button', 'day-chip' + (day.totalKwh < best * 0.55 ? ' dull' : ''));
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(i === selectedDayIdx));
    chip.setAttribute('aria-label', `${dayLabel(day.date)}, ${dayDate(day.date)}, about ${fmtKwh(day.totalKwh)} kilowatt hours`);
    const spark = svg('svg', { class: 'day-spark', viewBox: '0 0 60 24', 'aria-hidden': 'true' });
    spark.append(svg('path', { d: sparkPath(day.rows, 60, 24) }));
    chip.append(el('span', 'day-name', dayLabel(day.date)), spark, el('span', 'day-kwh', fmtKwh(day.totalKwh)));
    chip.addEventListener('click', () => selectDay(i, true));
    strip.append(chip);
  });
  strip.scrollLeft = oldScroll;
}
function selectDay(i, focus) {
  selectedDayIdx = i; chartPick = -1;
  renderDays(); renderSelectedDay(); renderWeek();
  if (focus) $('weeklyScroll').children[i]?.focus({ preventScroll: true });
}

function renderSelectedDay() {
  const day = allDays[selectedDayIdx]; if (!day) return;
  const today = siteTodayStr(), isToday = day.date === today, past = day.date < today, now = siteNowH();
  const week = currentWeek();
  const from = fromHourFor(day), plan = planDay(day.rows, dayConfig(config, week, day.date), from);
  const weather = `${wmoLabel(day.wCode)}${day.tMin != null && day.tMax != null ? `, ${Math.round(day.tMin)}° to ${Math.round(day.tMax)}°` : ''}`;
  const label = dayLabel(day.date);
  $('heroDate').textContent = `${label === 'Today' || label === 'Tomorrow' ? `${label}, ${dayDate(day.date)}` : dayLong(day.date)} · ${weather}`;
  let title, sub = '';
  const w = plan.window;
  if (past) title = 'This day has passed';
  else if (w && isToday && now >= w.start && now < w.end) title = `Good time for big loads, until ${fmtTime(w.end)}`;
  else if (w) title = `Run big loads ${fmtSpan(w.start, w.end)}`;
  else if (isToday && day.sunsetH !== null && now > day.sunsetH - 1) {
    title = "Today's sunny hours are over";
    const tomorrow = allDays.find(d => d.date === shiftDate(today, 1));
    const tw = tomorrow && planDay(tomorrow.rows, dayConfig(config, week, tomorrow.date), 0).window;
    if (tomorrow) sub = `Tomorrow: about ${fmtKwh(tomorrow.totalKwh)} kWh${tw ? `, best ${fmtSpan(tw.start, tw.end)}` : ''}.`;
  } else {
    title = isToday ? 'Not much spare sun left today' : 'Not much spare sun';
    const better = allDays.filter(d => d.date > day.date && d.date >= today).sort((a, b) => b.totalKwh - a.totalKwh)[0];
    if (better && better.totalKwh > day.totalKwh * 1.4) sub = `${dayLabel(better.date)} looks better: about ${fmtKwh(better.totalKwh)} kWh.`;
  }
  $('heroTitle').textContent = title;
  $('heroSub').textContent = sub; $('heroSub').classList.toggle('hidden', !sub);
  $('dailyKwh').textContent = fmtKwh(day.totalKwh);
  $('dailyRange').textContent = day.loKwh !== null ? `likely ${fmtKwh(day.loKwh)} to ${fmtKwh(day.hiKwh)}` : 'whole day';
  const spare = spareSlots(day.rows, config.baseKw, 0);
  if (isToday && now < (day.sunsetH ?? 21)) {
    const v = spare[Math.min(SLOTS - 1, Math.floor(now * 4))];
    $('sideValue').textContent = v.toFixed(1); $('sideUnit').textContent = 'kW'; $('sideLabel').textContent = 'spare now';
  } else {
    const peak = spare.reduce((b, v, i) => v > b.v ? { v, i } : b, { v: 0, i: 48 });
    $('sideValue').textContent = peak.v.toFixed(1); $('sideUnit').textContent = 'kW';
    $('sideLabel').textContent = peak.v > 0 ? `spare at best, ${fmtTime(peak.i / 4)}` : 'spare at best';
  }
  renderChart(day, plan, isToday, now);
  renderPlan(day, plan, past);
}

function smoothPath(points) {
  if (points.length < 2) return '';
  let d = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i], p1 = points[i], p2 = points[i + 1], p3 = points[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    const floor = Math.max(p1[1], p2[1]);
    // Keep the curve from dipping below zero between two near-zero hours.
    if (p1[1] === p2[1] && p1[1] === floor) { c1[1] = Math.min(c1[1], floor); c2[1] = Math.min(c2[1], floor); }
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}
function renderChart(day, plan, isToday, now) {
  // Draw at the chart's real width so text stays a readable size on a phone.
  const W = Math.max(300, Math.min(1000, Math.round($('chart').clientWidth || 720)));
  const top = 10, bottom = W < 560 ? 180 : 250, axisY = bottom + 18, laneTop = bottom + 32;
  const lanes = plan.items.filter(it => it.status === 'ok');
  const H = laneTop + (lanes.length ? lanes.length * 12 + 4 : 0);
  const solarRows = day.rows.filter(r => r.kw > 0.01);
  const h0 = Math.min(5, Math.floor(day.sunriseH ?? 5), solarRows.length ? solarRows[0].hour - 1 : 5);
  const h1 = Math.max(21, Math.ceil(day.sunsetH ?? 21), solarRows.length ? solarRows[solarRows.length - 1].hour : 21);
  const maxKw = Math.max(config.inverterKw, 0.5) * 1.1;
  const x = h => ((h - h0) / (h1 - h0)) * W, y = kw => bottom - (Math.min(kw, maxKw) / maxKw) * (bottom - top);
  const rows = day.rows.filter(r => r.hour - 0.5 >= h0 - 1 && r.hour - 0.5 <= h1 + 1);
  if (rows.length < 2) { $('chart').replaceChildren(); $('chartReadout').textContent = 'No hourly forecast for this day.'; return; }
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
  if (plan.window) root.append(svg('rect', { class: 'c-window', x: x(plan.window.start), y: top, width: Math.max(1, x(plan.window.end) - x(plan.window.start)), height: bottom - top }));
  const raw = maxKw / 5, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * mag).find(v => v >= raw);
  for (let i = 1; i * step < maxKw; i++) {
    const k = Number((i * step).toFixed(2));
    root.append(svg('line', { class: 'c-grid', x1: 0, x2: W, y1: y(k), y2: y(k) }));
    const t = svg('text', { class: 'c-text', x: W - 2, y: y(k) - 4, 'text-anchor': 'end' }); t.textContent = `${k} kW`; root.append(t);
  }
  const pts = key => rows.map(r => [x(r.hour - 0.5), y(r[key])]);
  if (day.models > 1) {
    const hi = pts('hi'), lo = pts('lo').reverse();
    root.append(svg('path', { class: 'c-band', d: smoothPath(hi) + ' ' + smoothPath(lo).replace(/^M/, 'L') + ' Z' }));
  }
  const main = pts('kw');
  root.append(svg('path', { class: 'c-area', d: `${smoothPath(main)} L${main[main.length - 1][0]},${bottom} L${main[0][0]},${bottom} Z` }));
  root.append(svg('path', { class: 'c-line', d: smoothPath(main) }));
  if (config.baseKw > 0) root.append(svg('line', { class: 'c-base', x1: 0, x2: W, y1: y(config.baseKw), y2: y(config.baseKw) }));
  if (config.exportLimitKw > 0 && config.baseKw + config.exportLimitKw < maxKw) {
    const cy = y(config.baseKw + config.exportLimitKw);
    root.append(svg('line', { class: 'c-cap', x1: 0, x2: W, y1: cy, y2: cy }));
    const t = svg('text', { class: 'c-text', x: 4, y: cy - 4 }); t.textContent = 'export cap'; root.append(t);
  }
  root.append(svg('line', { class: 'c-axis', x1: 0, x2: W, y1: bottom, y2: bottom }));
  for (let h = Math.ceil(h0 / 3) * 3; h <= h1; h += 3) {
    const t = svg('text', { class: 'c-text', x: x(h), y: axisY, 'text-anchor': h === h0 ? 'start' : h === h1 ? 'end' : 'middle' });
    t.textContent = fmtTime(h).replace(/:00$/, ''); root.append(t);
  }
  if (plan.window) {
    // Keep the label clear of the "now" label when now sits near the window's start.
    const nearNow = isToday && Math.abs(x(now) - x(plan.window.start)) < 90;
    const t = svg('text', nearNow ? { class: 'c-text-green', x: x(plan.window.end) - 5, y: top + 14, 'text-anchor': 'end' } : { class: 'c-text-green', x: x(plan.window.start) + 5, y: top + 14 });
    t.textContent = 'best hours'; root.append(t);
  }
  lanes.forEach((it, i) => {
    root.append(svg('rect', { class: it.load.kind === 'car' ? 'lane-car' : `lane-${it.index % 4}`, x: x(it.start), y: laneTop + i * 12, width: Math.max(3, x(it.end) - x(it.start)), height: 8, rx: 4 }));
  });
  if (isToday && now >= h0 && now <= h1) {
    root.append(svg('line', { class: 'c-now', x1: x(now), x2: x(now), y1: top, y2: H - 2 }));
    const row = day.rows.find(r => now >= r.hour - 1 && now < r.hour);
    if (row) root.append(svg('circle', { class: 'c-dot', cx: x(now), cy: y(row.kw), r: 5 }));
    const t = svg('text', { class: 'c-text-strong', x: x(now) + 6, y: top + 32 }); t.textContent = 'now'; root.append(t);
  }
  const pick = svg('line', { class: 'c-pick hidden', x1: 0, x2: 0, y1: top, y2: bottom });
  root.append(pick);
  const chart = $('chart');
  chart.replaceChildren(root);
  chart.setAttribute('aria-label', `${dayLabel(day.date)}: about ${fmtKwh(day.totalKwh)} kilowatt hours of solar. Use the left and right arrow keys to read each hour.`);
  const readable = rows.filter(r => r.hour - 1 >= h0 && r.hour <= h1);
  const read = index => {
    chartPick = Math.max(0, Math.min(readable.length - 1, index));
    const r = readable[chartPick]; if (!r) return;
    pick.setAttribute('x1', x(r.hour - 0.5)); pick.setAttribute('x2', x(r.hour - 0.5)); pick.classList.remove('hidden');
    const spread = day.models > 1 && r.hi - r.lo > 0.05 ? ` (likely ${r.lo.toFixed(1)} to ${r.hi.toFixed(1)})` : '';
    $('chartReadout').textContent = `${fmtSpan(r.hour - 1, r.hour)}: ${r.kw.toFixed(1)} kW${spread}${r.cloud !== null ? `, ${Math.round(r.cloud)}% cloud` : ''}`;
  };
  const fromPointer = e => {
    const box = root.getBoundingClientRect(), h = h0 + ((e.clientX - box.left) / box.width) * (h1 - h0);
    read(readable.findIndex(r => h >= r.hour - 1 && h < r.hour));
  };
  root.addEventListener('pointerdown', fromPointer);
  root.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) fromPointer(e); });
  chart.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const start = chartPick >= 0 ? chartPick : readable.findIndex(r => r.kw > 0.01);
    read(chartPick < 0 ? start : start + (e.key === 'ArrowRight' ? 1 : -1));
  };
  if (chartPick >= 0) read(chartPick);
  else $('chartReadout').textContent = day.peakKw > 0 ? `Peak about ${day.peakKw.toFixed(1)} kW around ${fmtTime(day.peakHour)}. Tap the chart to read each hour.` : 'Little solar expected.';
  $('legendRange').classList.toggle('hidden', !(day.models > 1));
}

function climateRange(load) {
  if (load.hotAboveC !== null && load.coldBelowC !== null) return ` between ${load.coldBelowC}° and ${load.hotAboveC}°`;
  return load.hotAboveC !== null ? ` at or below ${load.hotAboveC}°` : ` at or above ${load.coldBelowC}°`;
}
let weekCache = null;
function currentWeek() {
  const today = siteTodayStr(), key = JSON.stringify([today, Math.floor(siteNowH() * 4), allDays.length && allDays[0].date, config]);
  if (!weekCache || weekCache.key !== key || weekCache.days !== allDays || weekCache.cfg !== config) {
    weekCache = { key, days: allDays, cfg: config, week: weeklyCarPlan(allDays.filter(d => d.date >= today), config, fromHourFor) };
  }
  return weekCache.week;
}
function renderPlan(day, plan, past) {
  const list = $('planList');
  list.replaceChildren();
  const has = (config.loads || []).length > 0;
  $('planEmpty').classList.toggle('hidden', has);
  $('planTitle').textContent = day.date === siteTodayStr() ? "Today's plan" : `${dayLabel(day.date)}'s plan`;
  for (const it of plan.items) {
    const li = el('li', 'plan-item');
    const dot = el('span', `plan-dot ${it.load.kind === 'car' ? 'dot-car' : `dot-${it.index % 4}`}`);
    const copy = el('div', 'plan-copy');
    copy.append(el('div', 'plan-name', it.load.name));
    let detail, badge, tone;
    if (past || it.status === 'passed') { detail = 'Its hours have passed'; badge = '—'; tone = 'grey'; }
    else if (it.status === 'short') { detail = 'Its allowed hours are too short'; badge = 'check'; tone = 'grey'; }
    else if (it.status === 'none') { detail = `No spare sun at ${it.load.minKw} kW or more`; badge = 'grid'; tone = 'grey'; }
    else if (it.status === 'rest') {
      const week = currentWeek(), best = week ? [...week.plan.keys()].sort().map(dayInSentence) : [];
      detail = best.length ? `Not needed today. Best days for your ${fmtKwh(it.load.weeklyKwh)} kWh a week: ${joinNames(best)}` : 'Not enough spare sun this week to plan charging';
      badge = 'rest'; tone = 'grey';
    }
    else if (it.status === 'off') { detail = `Likely off: the forecast stays${climateRange(it.load)}`; badge = 'off'; tone = 'grey'; }
    else if (it.status === 'unknown') { detail = 'No temperature forecast yet'; badge = '—'; tone = 'grey'; }
    else if (it.load.kind === 'climate') {
      detail = `${it.mode === 'hot' ? 'Hot' : 'Cold'} day, ${Math.round(it.temp)}°: likely on ${fmtSpan(it.start, it.end)} · ${it.load.kw} kW`;
      if (it.gridKwh >= 0.5) detail += `. About ${fmtKwh(it.gridKwh)} kWh from the grid`;
      const pct = Math.round(it.share * 100);
      badge = pct >= 99 ? 'all solar' : `${pct}% solar`; tone = pct >= 99 ? 'green' : pct >= 50 ? 'amber' : 'grey';
    }
    else if (it.load.kind === 'car') {
      detail = `${fmtSpan(it.start, it.end)} · about ${fmtKwh(it.kwh)} kWh${it.km ? `, ${Math.round(it.km / 5) * 5} km` : ''}${it.load.weeklyKwh ? ` of your ${fmtKwh(it.load.weeklyKwh)} kWh a week` : ''}`;
      badge = 'all solar'; tone = 'green';
    } else if (it.surgeShare !== null) {
      detail = `Switch on ${fmtTime(it.start)} · ${it.load.startKw} kW for ${fmtDuration(it.load.startHours)}, then ${it.load.kw} kW until ${fmtTime(it.end)}`;
      if (it.share < 0.5) detail += '. Not enough sun today: it will mostly run from the grid';
      else if (it.surgeShare < 0.9) detail += '. Its start-up will partly draw from the grid';
      const pct = Math.round(it.share * 100);
      badge = pct >= 99 ? 'all solar' : `${pct}% solar`; tone = pct >= 99 ? 'green' : pct >= 50 ? 'amber' : 'grey';
    } else {
      detail = `${fmtSpan(it.start, it.end)} · ${it.load.kw} kW`;
      const pct = Math.round(it.share * 100);
      badge = pct >= 99 ? 'all solar' : `${pct}% solar`; tone = pct >= 99 ? 'green' : pct >= 50 ? 'amber' : 'grey';
    }
    copy.append(el('div', 'plan-detail', detail));
    li.append(dot, copy, el('span', `badge badge-${tone}`, badge));
    list.append(li);
  }
  const value = $('valueNote');
  if (!past && plan.savings !== null && plan.usedKwh > 0.1) {
    value.textContent = `Solar covers about ${fmtKwh(plan.usedKwh)} kWh of this plan. At ${config.gridCents}c from the grid${config.feedInCents ? ` and ${config.feedInCents}c feed-in` : ''}, that saves about $${plan.savings.toFixed(2)}.`;
    value.classList.remove('hidden');
  } else value.classList.add('hidden');
  const cap = $('capNote');
  if (!past && config.exportLimitKw > 0 && plan.cappedBefore > 0.2) {
    const saved = plan.cappedBefore - plan.cappedAfter;
    cap.textContent = `About ${fmtKwh(plan.cappedBefore)} kWh would hit your ${config.exportLimitKw} kW export limit and be lost.` + (saved > 0.2 ? ` This plan uses ${fmtKwh(saved)} kWh of it.` : ' Running more in the middle of the day would use it.');
    cap.classList.remove('hidden');
  } else cap.classList.add('hidden');
}

function weatherIcon(code) {
  const kind = wmoKind(code), s = svg('svg', { class: 'wx', viewBox: '0 0 24 24', fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round', role: 'img', 'aria-label': wmoLabel(code) });
  const cloud = 'M7 18h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.4A3.3 3.3 0 0 0 7 18z';
  if (kind === 'sun') s.append(svg('circle', { class: 'wx-sun', cx: 12, cy: 12, r: 4 }), svg('path', { class: 'wx-sun', d: 'M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4' }));
  else if (kind === 'partly') s.append(svg('circle', { class: 'wx-sun', cx: 9, cy: 8, r: 3.5 }), svg('path', { class: 'wx-cloud', d: 'M8 21h9a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.2A3 3 0 0 0 8 21z' }));
  else if (kind === 'cloud') s.append(svg('path', { class: 'wx-cloud', d: cloud }));
  else s.append(svg('path', { class: 'wx-rain', d: 'M7 14h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.4A3.3 3.3 0 0 0 7 14z' }), svg('path', { class: 'wx-rain', d: kind === 'storm' ? 'M12 15l-2 4h4l-2 4' : 'M9 17l-1 3M13 17l-1 3M17 17l-1 3' }));
  return s;
}
function joinNames(names) { return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; }
function renderWeek() {
  const list = $('weekList'), best = maxTotal(), today = siteTodayStr();
  list.replaceChildren();
  let ranges = false;
  allDays.forEach((day, i) => {
    const li = el('li', 'week-item' + (i === selectedDayIdx ? ' selected' : '') + (day.totalKwh < best * 0.55 ? ' dull' : ''));
    const name = el('div', 'week-day', dayLabel(day.date)); name.append(el('small', '', dayDate(day.date)));
    const bar = el('div', 'week-bar'); bar.setAttribute('aria-hidden', 'true');
    bar.append(el('span', 'track'));
    if (day.loKwh !== null) {
      ranges = true;
      const r = el('span', 'range'); r.style.left = `${(day.loKwh / best) * 100}%`; r.style.width = `${Math.max(1, (day.hiKwh - day.loKwh) / best * 100)}%`; bar.append(r);
    }
    const v = el('span', 'value'); v.style.width = `${(day.totalKwh / best) * 100}%`; bar.append(v);
    const num = el('div', 'week-num', fmtKwh(day.totalKwh));
    if (day.loKwh !== null) num.append(el('small', '', `${fmtKwh(day.loKwh)}–${fmtKwh(day.hiKwh)}`));
    li.append(name, weatherIcon(day.wCode), bar, num);
    li.addEventListener('click', () => selectDay(i, false));
    list.append(li);
  });
  $('rangeHelp').classList.toggle('hidden', !ranges);
  const upcoming = allDays.filter(d => d.date >= today);
  const advice = $('weekAdvice');
  const car = (config.loads || []).find(l => l.kind === 'car');
  let text = '';
  if (upcoming.length > 1) {
    const dull = upcoming.filter(d => d.totalKwh < best * 0.55).map(d => dayLabel(d.date));
    const week = currentWeek();
    if (week) {
      const days = [...week.plan.keys()].sort().map(dayInSentence);
      text = days.length ? `Best days to charge ${week.car.name} for your ${fmtKwh(week.car.weeklyKwh)} kWh a week: ${joinNames(days)}` : `Not enough spare sun this week for ${week.car.name}`;
      text += week.left >= 1 && days.length ? `. The sun covers about ${fmtKwh(week.target - week.left)} kWh of it.` : '.';
    } else if (car) {
      const ranked = upcoming.map(d => ({ d, kwh: carSpare(d, config, fromHourFor(d)) })).filter(e => e.kwh >= 5).sort((a, b) => b.kwh - a.kwh).slice(0, 2);
      if (ranked.length) text = `${car.name.toLowerCase() === 'car' ? 'Best days to charge the car' : `Best days for ${car.name}`}: ${joinNames(ranked.map(e => dayLabel(e.d.date)))}, with about ${fmtKwh(Math.min(...ranked.map(e => e.kwh)))} kWh or more of spare sun.`;
    } else {
      const sunniest = upcoming.slice().sort((a, b) => b.totalKwh - a.totalKwh).slice(0, 2);
      text = `Sunniest: ${joinNames(sunniest.map(d => dayLabel(d.date)))}.`;
    }
    if (dull.length) text += ` ${joinNames(dull)} ${dull.length > 1 ? 'look' : 'looks'} cloudy.`;
    const climate = (config.loads || []).find(l => l.kind === 'climate');
    if (climate) {
      const on = upcoming.map(d => ({ d, it: planDay(d.rows, { ...config, loads: [climate] }, 0).items[0] })).filter(e => e.it.status === 'ok' || (e.it.status === 'passed' && e.it.mode));
      text += on.length ? ` ${climate.name} likely on ${joinNames(on.map(e => dayInSentence(e.d.date)))}.` : ` ${climate.name} likely off all week.`;
    }
  }
  advice.textContent = text.trim(); advice.classList.toggle('hidden', !text);
}

function renderLog() {
  const card = $('logCard'), log = readLog(), today = siteTodayStr(), yesterday = shiftDate(today, -1);
  const todayDay = allDays.find(d => d.date === today);
  const lateToday = todayDay && todayDay.sunsetH !== null && siteNowH() >= todayDay.sunsetH - 1.5;
  const target = log[yesterday] && log[yesterday].a === null && !lateToday ? yesterday : lateToday && log[today] ? today : null;
  const suggestion = suggestedRatio(log, config.pr);
  $('logMessage').textContent = logSaved;
  card.classList.toggle('hidden', !target && !suggestion && !logSaved);
  card.dataset.date = target || '';
  $('logTitle').textContent = target === yesterday ? 'How did yesterday go?' : target ? 'How did today go?' : 'Your forecast vs your inverter';
  $('logPrompt').textContent = target ? `The forecast was about ${fmtKwh(log[target].f)} kWh. Add your inverter app's total, and after a few days the app suggests a tuned forecast.` : '';
  $('actualInput').closest('.log-row').classList.toggle('hidden', !target);
  if (target && log[target].a !== null) $('actualInput').value = log[target].a;
  const use = $('useLogRatio');
  if (suggestion && Math.abs(suggestion.ratio - config.pr) >= 0.01) {
    const pct = Math.round(Math.abs(suggestion.diff) * 100);
    $('logMessage').textContent = `Over ${suggestion.days} days, forecasts ran about ${pct}% ${suggestion.diff > 0 ? 'high' : 'low'}. Leave out days the export limit or shade cut short.`;
    use.textContent = `Use ratio ${suggestion.ratio}`; use.classList.remove('hidden');
  } else { use.classList.add('hidden'); if (!target && !logSaved) card.classList.add('hidden'); }
}

// ==== Fetching
function forecastUrl(settings, withModels) {
  const params = new URLSearchParams({
    latitude: settings.lat, longitude: settings.lon, hourly: `${GTI},cloud_cover,temperature_2m`,
    daily: 'sunrise,sunset,temperature_2m_max,temperature_2m_min,weather_code', timezone: 'auto',
    forecast_days: settings.forecastDays, tilt: settings.tilt, azimuth: settings.azimuth,
  });
  if (withModels) params.set('models', MODELS);
  return 'https://api.open-meteo.com/v1/forecast?' + params;
}
async function getJSON(url, signal) {
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' });
  if (!response.ok) throw new Error('Weather service unavailable');
  return response.json();
}
function clearForecast() {
  allDays = []; selectedDayIdx = 0; lastUpdated = 0; usingCache = false;
  $('weeklyScroll').replaceChildren(); $('weekList').replaceChildren(); $('planList').replaceChildren(); $('chart').replaceChildren();
  $('dailyKwh').textContent = '—'; $('sideValue').textContent = '—'; $('heroTitle').textContent = 'Waiting for the forecast';
  for (const id of ['valueNote', 'capNote', 'weekAdvice', 'heroSub', 'logCard']) $(id).classList.add('hidden');
}
async function fetchForecast() {
  if (!validCoords(config.lat, config.lon)) { openSettings(); return; }
  const gen = ++forecastGen, settings = { ...config };
  if (allDays.length && lastForecastSettings !== forecastSettingsKey(settings)) clearForecast();
  forecastController?.abort(); forecastController = new AbortController();
  const controller = forecastController, timer = setTimeout(() => controller.abort(), 20000);
  refreshing = true; updateFreshness();
  $('refreshBtn').disabled = true; $('refreshBtn').classList.add('busy');
  $('loadingOverlay').classList.toggle('hidden', allDays.length > 0); $('errorMsg').classList.add('hidden');
  try {
    let data;
    try { data = await getJSON(forecastUrl(settings, true), controller.signal); validateForecast(data); }
    catch (e) { if (controller.signal.aborted) throw e; data = await getJSON(forecastUrl(settings, false), controller.signal); }
    if (gen !== forecastGen) return;
    validateForecast(data); lastUpdated = Date.now(); usingCache = false; refreshFailed = false;
    processData(data); cacheData(data, settings, lastUpdated);
  } catch (e) {
    if (gen !== forecastGen) return;
    const cached = getCachedData(settings);
    let shown = false;
    if (cached) {
      try { usingCache = true; refreshFailed = false; lastUpdated = cached.ts; processData(cached.data); shown = true; }
      catch (x) { usingCache = false; lastUpdated = 0; allDays = []; try { localStorage.removeItem(CACHE_KEY); } catch (y) { /* blocked */ } }
    }
    if (shown) {
      if (Date.now() - cached.ts > CACHE_TTL_MS) { $('errorMsg').textContent = 'Showing an older forecast. Refresh when you are back online.'; $('errorMsg').classList.remove('hidden'); }
    } else {
      refreshFailed = true;
      if (lastForecastSettings !== forecastSettingsKey(settings)) clearForecast();
      $('errorMsg').textContent = 'Could not update the forecast. Check your connection and tap refresh.'; $('errorMsg').classList.remove('hidden');
      if (!allDays.length) { $('emptyChart').classList.remove('hidden'); $('emptyMessage').textContent = 'Your forecast will appear here.'; $('emptyAction').textContent = 'Try again'; }
    }
  } finally {
    clearTimeout(timer);
    if (gen === forecastGen) { refreshing = false; $('refreshBtn').disabled = false; $('refreshBtn').classList.remove('busy'); $('loadingOverlay').classList.add('hidden'); updateFreshness(); }
  }
}
// A host page may name a JSON file of starting settings in <meta name="pv-preset">. Only a file
// on this page's own origin is read, and it is sanitised like anything from localStorage.
async function loadPreset() {
  const name = document.querySelector('meta[name="pv-preset"]')?.content?.trim();
  if (!name) return null;
  try {
    const url = new URL(name, location.href);
    if (url.origin !== location.origin || url.protocol !== location.protocol) return null;
    const response = await fetch(url, { mode: 'same-origin', redirect: 'error', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) return null;
    const value = sanitizedConfig({ ...(await response.json()), configured: true });
    return value.configured ? value : null;
  } catch (e) { return null; }
}

// ==== Setup sheet
function guideNumber(id) { return $(id).value.trim() === '' ? NaN : Number($(id).value); }
function guideFormat(value) { return Number(value.toFixed(3)).toLocaleString('en', { maximumFractionDigits: 3 }); }
function updateSizeGuide() {
  const result = panelCapacity(guideNumber('panelCount'), guideNumber('panelWatts'));
  $('panelSizeResult').textContent = result === null ? '—' : guideFormat(result);
  $('usePanelSize').disabled = result === null;
  $('panelSizeMessage').textContent = result !== null ? `${$('panelCount').value} × ${$('panelWatts').value} W ÷ 1,000 = ${guideFormat(result)} kW.` :
    (!$('panelCount').value || !$('panelWatts').value ? 'Panels × watts per panel ÷ 1,000 = kW.' : 'Enter a whole panel count and valid wattage. Total capacity must be 0.1–10,000 kW.');
  return result;
}
function updateFormulaGuide() {
  const capacity = guideNumber('cfgSystem'), ratio = guideNumber('cfgPR'), inverter = guideNumber('cfgInverter'), sun = guideNumber('exampleSun');
  const result = forecastExample(capacity, ratio, inverter, sun);
  $('formulaCapacity').textContent = Number.isFinite(capacity) ? `${guideFormat(capacity)} kW` : '—';
  $('formulaEfficiency').textContent = Number.isFinite(ratio) ? `${guideFormat(ratio * 100)}%` : '—';
  $('formulaSun').textContent = $('exampleSunLabel').textContent = `${sun}%`;
  $('formulaOutput').textContent = result === null ? '—' : guideFormat(result.output);
  $('formulaMessage').textContent = result === null ? 'Enter valid panel capacity, inverter limit and performance ratio.' :
    result.clipped ? `Limited by your ${guideFormat(inverter)} kW inverter. Extra panel output is clipped.` : `Within your ${guideFormat(inverter)} kW inverter limit.`;
}
function updateCalibrationGuide() {
  const ratio = guideNumber('calibrationBasePR'), actual = guideNumber('calibrationActual'), forecast = guideNumber('calibrationForecast'), days = guideNumber('calibrationDays');
  const result = calibrationEstimate(ratio, actual, forecast, days);
  $('calibrationResult').textContent = result === null ? '—' : guideFormat(result);
  $('useCalibration').disabled = result === null;
  let message = 'Original ratio × actual total ÷ forecast total.';
  if (!Number.isInteger(days) || days < 3 || days > 365) message = 'Use 3–365 completed days with matching forecast and generation totals.';
  else if (!Number.isFinite(ratio) || ratio < .1 || ratio > 1) message = 'Enter the ratio used for those forecasts, between 0.1 and 1.';
  else if ($('calibrationActual').value && $('calibrationForecast').value) {
    if (actual <= 0 || forecast <= 0 || !Number.isFinite(actual) || !Number.isFinite(forecast)) message = 'Both energy totals must be greater than zero.';
    else if (result === null) message = 'This suggests a ratio outside 0.1–1. Check the dates and totals.';
    else message = `${guideFormat(ratio)} × ${guideFormat(actual)} ÷ ${guideFormat(forecast)} ≈ ${guideFormat(result)}.`;
  }
  $('calibrationMessage').textContent = message;
  return result;
}
function selectGuide(panel) {
  for (const name of ['Size', 'Formula', 'Calibrate']) {
    $('guide' + name).classList.toggle('hidden', name !== panel);
    $('guide' + name + 'Tab').setAttribute('aria-pressed', String(name === panel));
  }
}
function resetGuide() {
  $('systemGuide').open = false; selectGuide('Size');
  for (const id of ['panelCount', 'panelWatts', 'calibrationActual', 'calibrationForecast']) $(id).value = '';
  $('calibrationBasePR').value = $('cfgPR').value; $('calibrationDays').value = '3'; $('exampleSun').value = '60';
  $('guideNotice').classList.add('hidden'); updateSizeGuide(); updateFormulaGuide(); updateCalibrationGuide();
}
function applyGuideValue(id, value, message) {
  if (value === null) return;
  $(id).value = value; $(id).removeAttribute('aria-invalid'); updateFormulaGuide();
  $('guideNotice').textContent = message + ' Save below to apply.'; $('guideNotice').classList.remove('hidden');
}

// The load editor builds every field with DOM calls; names are set as values, never markup.
const HOURS = Array.from({ length: 25 }, (_, h) => h);
function numberField(label, value, min, max, key, help) {
  const wrap = el('div', 'field'), id = `load-${key}-${Math.random().toString(36).slice(2, 8)}`;
  const lab = el('label', 'field-label', label); lab.htmlFor = id;
  const input = el('input'); input.id = id; input.type = 'number'; input.inputMode = 'decimal'; input.step = 'any'; input.min = min; input.max = max; input.value = value; input.dataset.key = key;
  wrap.append(lab, input);
  if (help) wrap.append(el('p', 'field-help', help));
  return wrap;
}
function hourField(label, value, key) {
  const wrap = el('div', 'field'), id = `load-${key}-${Math.random().toString(36).slice(2, 8)}`;
  const lab = el('label', 'field-label', label); lab.htmlFor = id;
  const select = el('select'); select.id = id; select.dataset.key = key;
  for (const h of HOURS) { const o = el('option', '', h === 24 ? 'midnight' : fmtTime(h)); o.value = String(h); select.append(o); }
  select.value = String(Math.round(value));
  wrap.append(lab, select);
  return wrap;
}
function loadCard(load, index, count) {
  const card = el('fieldset', 'load-card'); card.dataset.kind = load.kind;
  card.append(el('legend', '', load.kind === 'car' ? 'Car charging' : load.kind === 'climate' ? 'Heating and cooling' : 'Appliance'));
  const top = el('div', 'load-top'), nameField = el('div', 'field'), id = `load-name-${index}`;
  const lab = el('label', 'field-label', 'Name'); lab.htmlFor = id;
  const name = el('input'); name.id = id; name.maxLength = 40; name.value = load.name; name.dataset.key = 'name';
  nameField.append(lab, name);
  const actions = el('div', 'load-actions');
  const mk = (text, label, fn, disabled) => { const b = el('button', 'secondary', text); b.type = 'button'; b.setAttribute('aria-label', label); b.disabled = !!disabled; b.addEventListener('click', fn); return b; };
  actions.append(
    mk('↑', `Move ${load.name} up`, () => moveLoad(index, -1), index === 0),
    mk('↓', `Move ${load.name} down`, () => moveLoad(index, 1), index === count - 1),
    mk('✕', `Remove ${load.name}`, () => { collectLoads(); draft.loads.splice(index, 1); renderLoadEditor(); }));
  top.append(nameField, actions);
  const grid = el('div', 'field-grid');
  if (load.kind === 'car') {
    grid.append(numberField('Most kW', load.kw, 0.05, 100, 'kw', 'Your charger.'), numberField('Least kW', load.minKw, 0, 100, 'minKw', 'Lowest charge rate.'),
      numberField('kWh wanted', load.kwh, 0, 500, 'kwh', '0 = as much as the sun allows.'), numberField('km per kWh', load.kmPerKwh, 0, 20, 'kmPerKwh', '0 hides km.'),
      numberField('kWh a week', load.weeklyKwh || 0, 0, 1000, 'weeklyKwh', 'Charge on the sunniest days only. 0 = every day.'));
  } else if (load.kind === 'climate') {
    grid.append(numberField('kW', load.kw, 0.05, 100, 'kw', 'While it runs.'),
      numberField('On when above °C', load.hotAboveC ?? '', -50, 60, 'hotAboveC', 'Blank = not for heat.'),
      hourField('Hot days from', load.hotFrom, 'hotFrom'), hourField('Hot days until', load.hotTo, 'hotTo'),
      numberField('On when below °C', load.coldBelowC ?? '', -50, 60, 'coldBelowC', 'Blank = not for cold.'),
      hourField('Cold days from', load.coldFrom, 'coldFrom'), hourField('Cold days until', load.coldTo, 'coldTo'));
    card.append(top, grid);
    return card;
  } else {
    grid.append(numberField('kW', load.kw, 0.05, 100, 'kw'), numberField('Hours', load.hours, 0.25, 24, 'hours'),
      numberField('Start-up kW', load.startKw || 0, 0, 100, 'startKw', 'Higher draw when it starts. 0 = none.'),
      numberField('Start-up hours', load.startHours || 0, 0, 24, 'startHours', 'How long that lasts, e.g. 0.5.'));
  }
  grid.append(hourField('Not before', load.from, 'from'), hourField('Done by', load.to, 'to'));
  card.append(top, grid);
  return card;
}
function renderLoadEditor() {
  const list = $('loadList');
  list.replaceChildren(...draft.loads.map((l, i) => loadCard(l, i, draft.loads.length)));
  $('addLoadSelect').disabled = draft.loads.length >= LOAD_LIMIT;
}
function collectLoads() {
  draft.loads = [...$('loadList').children].map(card => {
    const load = { kind: card.dataset.kind };
    for (const input of card.querySelectorAll('[data-key]')) {
      const key = input.dataset.key;
      load[key] = key === 'name' ? input.value : /C$/.test(key) && input.value.trim() === '' ? null : Number(input.value);
    }
    return load;
  });
}
function moveLoad(index, by) {
  collectLoads();
  const [load] = draft.loads.splice(index, 1);
  draft.loads.splice(index + by, 0, load);
  renderLoadEditor();
  $('loadList').children[index + by]?.querySelector('input')?.focus();
}
function populateFields() {
  for (const [id, key] of FIELD_RULES) { $(id).value = draft[key]; $(id).removeAttribute('aria-invalid'); }
  const angle = String(draft.azimuth === -180 ? 180 : draft.azimuth);
  $('cfgDirection').value = [...$('cfgDirection').options].some(o => o.value === angle) ? angle : 'custom';
  $('customDirection').classList.toggle('hidden', $('cfgDirection').value !== 'custom');
  $('selectedLocation').textContent = draft.locationName || (validCoords(draft.lat, draft.lon) ? `${draft.lat.toFixed(2)}°, ${draft.lon.toFixed(2)}°` : '');
  $('selectedLocation').classList.toggle('hidden', !validCoords(draft.lat, draft.lon));
  $('presetSection').classList.toggle('hidden', !preset);
  renderLoadEditor();
  updateFormulaGuide();
}
function openSettings() {
  if ($('configPanel').open) return;
  draft = { ...config, loads: (config.loads || []).map(l => ({ ...l })) }; directionTouched = false; populateFields();
  $('settingsError').classList.add('hidden'); $('addressInput').value = ''; hideAcList(); backupMessage('');
  resetGuide(); $('configPanel').showModal(); $('settingsBody').scrollTop = 0;
}
function settingsError(message, input) {
  $('settingsError').textContent = message; $('settingsError').classList.remove('hidden');
  if (input) { input.closest('details')?.setAttribute('open', ''); input.setAttribute('aria-invalid', 'true'); input.focus(); }
}
function readFields() {
  const next = { ...draft };
  for (const [id, key, min, max, label] of FIELD_RULES) {
    const input = $(id), custom = $('cfgDirection').value === 'custom';
    const value = key === 'azimuth' && !custom ? Number($('cfgDirection').value) : Number(input.value);
    const empty = key === 'azimuth' && !custom ? false : input.value.trim() === '';
    if (empty || !Number.isFinite(value) || value < min || value > max || (key === 'forecastDays' && !Number.isInteger(value))) {
      settingsError(`${label}: enter ${key === 'forecastDays' ? 'a whole number' : 'a number'} from ${min} to ${max}.`, input); return null;
    }
    input.removeAttribute('aria-invalid'); next[key] = value;
  }
  if (!validCoords(next.lat, next.lon)) { settingsError('Choose a location from search, or use your current location.', $('addressInput')); return null; }
  collectLoads();
  const loads = [];
  for (const [i, raw] of draft.loads.entries()) {
    const clean = sanitizedLoad(raw), card = $('loadList').children[i];
    if (clean && raw.kind !== 'car' && raw.startKw > 0 && !clean.startKw) {
      settingsError(`${clean.name}: Start-up kW must be more than kW, and Start-up hours at least 0.25 and less than Hours. Use 0 for no start-up surge.`, card?.querySelector('input[data-key="startKw"]')); return null;
    }
    if (!clean) {
      const why = raw.kind === 'car' ? 'check its kW and that "Not before" is earlier than "Done by"'
        : raw.kind === 'climate' ? 'check its kW, that each "from" is before its "until", and that the cold limit is below the hot one'
        : 'check its kW, and that its hours fit between "Not before" and "Done by"';
      settingsError(`${raw.name || 'An item'}: ${why}.`, card?.querySelector('input[data-key="kw"]')); return null;
    }
    loads.push(clean);
  }
  next.loads = loads;
  return next;
}
function backupMessage(text) { $('backupMessage').textContent = text; }
function saveBackup() {
  if (!config.configured) { backupMessage('Save your setup first.'); return; }
  const today = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(backupData(config, readLog(), today), null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob); link.download = `solar-forecast-backup-${today}.json`;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  backupMessage('Saved to your downloads. It holds your saved setup, not unsaved changes above.');
}
async function loadBackup(file) {
  if (!file) return;
  if (file.size > BACKUP_MAX_BYTES) { backupMessage('That file is too big to be a backup.'); return; }
  let result;
  try { result = readBackup(await file.text()); } catch (e) { result = { error: "That file couldn't be read." }; }
  if (result.error) { backupMessage(result.error); return; }
  const days = Object.keys(result.log).length;
  const from = result.saved ? ` from ${dayDate(result.saved)}` : '';
  if (!confirm(`Replace your setup and daily log with the backup${from}? It has ${days} logged ${days === 1 ? 'day' : 'days'}.`)) return;
  const refetch = forecastSettingsKey(result.config) !== forecastSettingsKey(config) || !allDays.length;
  config = result.config; saveConfig(); writeJSON(LOG_KEY, result.log);
  draft = { ...config, loads: config.loads.map(l => ({ ...l })) }; populateFields();
  $('settingsError').classList.add('hidden');
  backupMessage(`Restored your setup and ${days} logged ${days === 1 ? 'day' : 'days'}.`);
  if (refetch) fetchForecast(); else { $('locationLabel').textContent = config.locationName || `${config.lat.toFixed(2)}°, ${config.lon.toFixed(2)}°`; renderAll(); }
}
function closeSettings() { $('configPanel').close(); }
function hideAcList() { $('acList').classList.add('hidden'); $('addressInput').setAttribute('aria-expanded', 'false'); $('addressInput').removeAttribute('aria-activedescendant'); acResults = []; acHighlight = -1; }
function normalizePhoton(feature) {
  const p = feature?.properties || {}, coords = feature?.geometry?.coordinates || [];
  return { name: p.name || p.city || p.locality || p.district || 'Unknown', admin1: p.state || p.county || '', country: p.country || '', latitude: coords[1], longitude: coords[0] };
}
function normalizeOpenMeteo(r) { return { name: r.name, admin1: r.admin1 || '', country: r.country || '', latitude: r.latitude, longitude: r.longitude }; }
async function geocodeJSON(url) {
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 8000);
  try { return await getJSON(url, controller.signal); } finally { clearTimeout(timeout); }
}
async function searchPlaces(query) {
  // Search by place, not street: the app keeps only a 1 km location.
  try {
    const data = await geocodeJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=5&layer=city&layer=district&layer=locality`);
    const results = (data.features || []).map(normalizePhoton).filter(p => validCoords(p.latitude, p.longitude));
    if (results.length) return results;
  } catch (e) { /* fall back */ }
  const data = await geocodeJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=en`);
  return (data.results || []).map(normalizeOpenMeteo).filter(p => validCoords(p.latitude, p.longitude));
}
function showAcEmpty(msg) {
  const list = $('acList'); acResults = []; acHighlight = -1;
  const item = document.createElement('div'); item.className = 'ac-item ac-empty'; item.textContent = msg;
  list.replaceChildren(item); list.classList.remove('hidden');
  $('addressInput').setAttribute('aria-expanded', 'true');
}
function showAcList(results) {
  const list = $('acList'); acResults = results; acHighlight = -1;
  if (!results.length) { showAcEmpty('No matches. Try a nearby suburb.'); return; }
  list.replaceChildren();
  results.forEach((r, i) => {
    const item = document.createElement('div'); item.className = 'ac-item'; item.dataset.idx = String(i); item.id = `place-${i}`; item.setAttribute('role', 'option'); item.setAttribute('aria-selected', 'false');
    const name = `${r.name}${r.admin1 ? ', ' + r.admin1 : ''}${r.country ? ', ' + r.country : ''}`;
    const detail = `${r.latitude.toFixed(2)}°, ${r.longitude.toFixed(2)}°`;
    // Geocoder labels are untrusted data, never markup.
    const nameSpan = document.createElement('span'); nameSpan.className = 'ac-name'; nameSpan.textContent = name;
    const detailSpan = document.createElement('span'); detailSpan.className = 'ac-detail'; detailSpan.textContent = detail;
    item.append(nameSpan, detailSpan); item.onclick = () => selectAcResult(r); list.appendChild(item);
  });
  list.classList.remove('hidden'); $('addressInput').setAttribute('aria-expanded', 'true');
}
function updateAcHighlight() {
  const items = [...$('acList').querySelectorAll('.ac-item:not(.ac-empty)')];
  items.forEach((item, i) => { item.classList.toggle('active', i === acHighlight); item.setAttribute('aria-selected', String(i === acHighlight)); });
  if (acHighlight >= 0 && items[acHighlight]) { items[acHighlight].scrollIntoView({ block: 'nearest' }); $('addressInput').setAttribute('aria-activedescendant', items[acHighlight].id); }
}
function selectAcResult(loc) {
  const coords = coarseCoords(loc.latitude, loc.longitude);
  if (!coords) return;
  Object.assign(draft, coords);
  draft.locationName = cleanText(`${loc.name}${loc.admin1 ? ', ' + loc.admin1 : ''}`, 80);
  if (!config.configured && !directionTouched) {
    draft.azimuth = defaultAzimuth(coords.lat); $('cfgDirection').value = String(draft.azimuth); $('cfgAzimuth').value = draft.azimuth;
  }
  $('selectedLocation').textContent = draft.locationName; $('selectedLocation').classList.remove('hidden');
  $('addressInput').value = ''; $('addressInput').removeAttribute('aria-invalid'); hideAcList(); ++searchGen;
}
async function acSearch(query) {
  const gen = ++searchGen;
  if (query.length < 2) { hideAcList(); return; }
  try { const results = await searchPlaces(query); if (gen !== searchGen || !$('configPanel').open || $('addressInput').value.trim() !== query) return; showAcList(results); }
  catch (e) { if (gen === searchGen && $('configPanel').open) showAcEmpty('Search unavailable. Try again shortly.'); }
}
async function geocode() {
  if (acHighlight >= 0 && acResults[acHighlight]) { selectAcResult(acResults[acHighlight]); return; }
  const query = $('addressInput').value.trim(); if (!query) return;
  clearTimeout(acTimer); showAcEmpty('Searching…'); await acSearch(query);
}

function wire() {
  $('addressInput').addEventListener('input', e => { clearTimeout(acTimer); ++searchGen; hideAcList(); const q = e.target.value.trim(); if (q.length >= 2) acTimer = setTimeout(() => acSearch(q), 300); });
  $('addressInput').addEventListener('keydown', e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && acResults.length) { e.preventDefault(); acHighlight = (acHighlight + (e.key === 'ArrowDown' ? 1 : acResults.length - 1) + acResults.length) % acResults.length; updateAcHighlight(); }
    else if (e.key === 'Enter') { e.preventDefault(); geocode(); }
    else if (e.key === 'Escape' && !$('acList').classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); hideAcList(); }
  });
  for (const name of ['Size', 'Formula', 'Calibrate']) $('guide' + name + 'Tab').addEventListener('click', () => selectGuide(name));
  for (const id of ['panelCount', 'panelWatts']) $(id).addEventListener('input', () => { $('guideNotice').classList.add('hidden'); updateSizeGuide(); });
  for (const id of ['calibrationBasePR', 'calibrationDays', 'calibrationActual', 'calibrationForecast']) $(id).addEventListener('input', () => { $('guideNotice').classList.add('hidden'); updateCalibrationGuide(); });
  for (const id of ['cfgSystem', 'cfgPR', 'cfgInverter', 'exampleSun']) $(id).addEventListener('input', updateFormulaGuide);
  $('usePanelSize').addEventListener('click', () => { const v = updateSizeGuide(); applyGuideValue('cfgSystem', v, `${v === null ? '' : guideFormat(v)} kW added to your setup.`); });
  $('useCalibration').addEventListener('click', () => { const v = updateCalibrationGuide(); applyGuideValue('cfgPR', v, `Performance ratio ${v} added to your setup.`); });
  $('searchBtn').addEventListener('click', geocode);
  $('useLocationBtn').addEventListener('click', () => {
    if (!navigator.geolocation) { settingsError('Location is unavailable. Search for your suburb instead.'); return; }
    const gen = ++locationGen; $('useLocationBtn').disabled = true;
    navigator.geolocation.getCurrentPosition(pos => {
      if (gen !== locationGen || !$('configPanel').open) return;
      $('useLocationBtn').disabled = false;
      const coords = coarseCoords(pos.coords.latitude, pos.coords.longitude);
      if (coords) selectAcResult({ name: `${coords.lat.toFixed(2)}°, ${coords.lon.toFixed(2)}°`, latitude: coords.lat, longitude: coords.lon });
    }, () => { if (gen !== locationGen) return; $('useLocationBtn').disabled = false; settingsError('Location access was unavailable. Search for your suburb instead.'); }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 3600000 });
  });
  $('cfgDirection').addEventListener('change', () => { directionTouched = true; $('customDirection').classList.toggle('hidden', $('cfgDirection').value !== 'custom'); if ($('cfgDirection').value !== 'custom') $('cfgAzimuth').value = $('cfgDirection').value; });
  for (const p of LOAD_PRESETS) { const o = el('option', '', p.label); o.value = p.label; $('addLoadSelect').append(o); }
  $('addLoadSelect').addEventListener('change', () => {
    const p = LOAD_PRESETS.find(x => x.label === $('addLoadSelect').value);
    $('addLoadSelect').value = '';
    if (!p || draft.loads.length >= LOAD_LIMIT) return;
    collectLoads(); draft.loads.push({ ...p.load }); renderLoadEditor();
    $('loadList').lastElementChild?.querySelector('input')?.focus();
  });
  $('resetPreset').addEventListener('click', () => { if (!preset) return; draft = { ...preset, loads: preset.loads.map(l => ({ ...l })) }; populateFields(); });
  $('headerGear').addEventListener('click', openSettings);
  $('addLoadsBtn').addEventListener('click', () => { openSettings(); $('loadList').scrollIntoView({ block: 'center' }); });
  $('configClose').addEventListener('click', closeSettings);
  $('configPanel').addEventListener('click', e => { if (e.target === $('configPanel')) { const r = e.target.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeSettings(); } });
  $('configPanel').addEventListener('close', () => { ++searchGen; ++locationGen; clearTimeout(acTimer); $('useLocationBtn').disabled = false; hideAcList(); $('headerGear').focus({ preventScroll: true }); });
  $('applyBtn').addEventListener('click', () => {
    const next = readFields(); if (!next) return;
    const refetch = forecastSettingsKey(next) !== forecastSettingsKey(config) || !allDays.length;
    config = sanitizedConfig({ ...next, configured: true }); saveConfig(); closeSettings();
    if (refetch) fetchForecast(); else { $('locationLabel').textContent = config.locationName || `${config.lat.toFixed(2)}°, ${config.lon.toFixed(2)}°`; renderAll(); }
  });
  $('refreshBtn').addEventListener('click', () => fetchForecast());
  $('emptyAction').addEventListener('click', () => { if (!config.configured) openSettings(); else fetchForecast(); });
  $('saveActual').addEventListener('click', () => {
    const date = $('logCard').dataset.date, value = Number($('actualInput').value), log = readLog();
    if (!date || !log[date]) return;
    if (!inRange(value, 0, 100000) || $('actualInput').value.trim() === '') { $('logMessage').textContent = 'Enter the total in kWh from your inverter app.'; return; }
    log[date].a = value; writeJSON(LOG_KEY, log);
    $('actualInput').value = '';
    logSaved = suggestedRatio(log, config.pr) ? '' : 'Saved. A suggestion appears once 3 days are logged.';
    renderLog();
    setTimeout(() => { logSaved = ''; }, 60000);
  });
  $('backupSave').addEventListener('click', saveBackup);
  $('backupLoad').addEventListener('click', () => { $('backupFile').value = ''; $('backupFile').click(); });
  $('backupFile').addEventListener('change', () => loadBackup($('backupFile').files[0]));
  $('useLogRatio').addEventListener('click', () => {
    const s = suggestedRatio(readLog(), config.pr); if (!s) return;
    config = { ...config, pr: s.ratio }; saveConfig();
    $('logMessage').textContent = `Now using ratio ${s.ratio}.`; $('useLogRatio').classList.add('hidden');
    fetchForecast();
  });
}

function registerWorker() {
  if (document.documentElement.dataset.sw !== 'on' || !('serviceWorker' in navigator)) return;
  // Trusted Types (see the page's policy) allow this one script URL and nothing else.
  const policy = window.trustedTypes?.createPolicy('sw', { createScriptURL: u => { if (u !== './sw.js') throw new TypeError('Unexpected script'); return u; } });
  const url = policy ? policy.createScriptURL('./sw.js') : './sw.js';
  window.addEventListener('load', () => navigator.serviceWorker.register(url, { updateViaCache: 'none' }).catch(() => {}));
  let controlled = !!navigator.serviceWorker.controller, reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!controlled) { controlled = true; return; } if (!reloaded) { reloaded = true; location.reload(); } });
}

async function start() {
  wire();
  registerWorker();
  const saved = readJSON(CONFIG_KEY);
  config = sanitizedConfig(saved);
  // Re-save once so locations stored by older versions are rounded to about 1 km.
  if (saved && (saved.lat !== config.lat || saved.lon !== config.lon)) {
    saveConfig();
    try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* blocked */ }
  }
  preset = await loadPreset();
  if (preset && !config.configured) { config = { ...preset }; saveConfig(); }
  if (config.configured) {
    const cached = getCachedData();
    if (cached) {
      // A damaged cache must never stop the app: drop it and fetch afresh.
      try { lastUpdated = cached.ts; usingCache = true; processData(cached.data); }
      catch (e) { lastUpdated = 0; usingCache = false; allDays = []; try { localStorage.removeItem(CACHE_KEY); } catch (x) { /* blocked */ } }
    }
    fetchForecast();
  } else openSettings();
  setInterval(() => { updateFreshness(); if (allDays.length && !document.hidden) renderAll(); }, 60000);
  let resizeTimer, lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (allDays.length && window.innerWidth !== lastWidth) { lastWidth = window.innerWidth; renderSelectedDay(); } }, 150);
  });
  setInterval(() => { if (config.configured && !refreshing) fetchForecast(); }, 30 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && config.configured && !refreshing && Date.now() - lastUpdated > 15 * 60000) fetchForecast(); });
}
if (typeof document !== 'undefined' && document.getElementById('configPanel')) start();
