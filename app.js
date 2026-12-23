'use strict';
// Solar Forecast: a single-page app with no build step and no third-party code.
// Everything above the "==== UI" marker is plain logic with no DOM access, so the tests
// in tests/ can run it in a sandbox. Settings, cached forecasts and the daily log live
// only in this browser's localStorage.

// ==== Settings
const LOAD_LIMIT = 8, PRICE_LIMIT = 6;
const DEFAULTS = {
  lat: null, lon: null, systemKw: 6.6, inverterKw: 5, pr: 0.8, tilt: 22.5, azimuth: 180, forecastDays: 7,
  baseKw: 0.4, exportLimitKw: 0, gridCents: 0, feedInCents: 0,
  prices: [], locationName: '', loads: [], configured: false,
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
    return { kind, name, kw, minKw, kwh: inRange(value.kwh, 0, 500) ? value.kwh : 0, from, to,
      kmPerKwh: inRange(value.kmPerKwh, 0, 20) ? value.kmPerKwh : 0 };
  }
  const hours = inRange(value.hours, 0.25, 24) ? value.hours : null;
  if (hours === null || hours > to - from) return null;
  return { kind, name, kw, hours, from, to };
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
// Prices that differ from the usual grid price: whole hours, no overlaps, in time order.
function sanitizedPrices(value) {
  const out = [];
  for (const p of Array.isArray(value) ? value : []) {
    if (out.length >= PRICE_LIMIT) break;
    if (!p || typeof p !== 'object' || !Number.isInteger(p.from) || !Number.isInteger(p.to) || p.from < 0 || p.to > 24 || p.to <= p.from || !inRange(p.cents, 0, 1000)) continue;
    if (out.some(q => p.from < q.to && q.from < p.to)) continue;
    out.push({ from: p.from, to: p.to, cents: p.cents });
  }
  return out.sort((a, b) => a.from - b.from);
}
function sanitizedConfig(value) {
  const result = { ...DEFAULTS, prices: [], loads: [] };
  if (!value || typeof value !== 'object') return result;
  for (const [, key, min, max] of FIELD_RULES) {
    const v = value[key];
    if (inRange(v, min, max) && (key !== 'forecastDays' || Number.isInteger(v))) result[key] = v;
  }
  const coords = coarseCoords(value.lat, value.lon);
  if (coords) Object.assign(result, coords);
  result.locationName = cleanText(value.locationName, 80);
  result.configured = value.configured == null ? !!coords : !!value.configured && !!coords;
  result.prices = sanitizedPrices(value.prices);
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
function fmtCents(c) { return `${Number.isInteger(c) ? c : c.toFixed(1)}¢`; }
function fmtKwh(v) { return v >= 10 ? String(Math.round(v)) : v.toFixed(1); }
function dayName(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }); }
function dayLong(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function dayDate(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function dayLabel(iso) { const today = siteTodayStr(); return iso === today ? 'Today' : iso === shiftDate(today, 1) ? 'Tomorrow' : dayName(iso); }
function defaultAzimuth(lat) { return lat >= 0 ? 0 : 180; }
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
// On a day like this the inverter's total reads low for a reason that isn't the panels, so it can't
// be used to tune the forecast. Nothing you run is assumed.
function exportCapped(rows, cfg) {
  const total = rows.reduce((sum, r) => sum + r.kw, 0);
  return total > 0 && planDay(rows, { ...cfg, loads: [] }).lostKwh > total * 0.03;
}

// ==== Good hours, in quarter hours. Slot i covers i/4 to (i+1)/4.
// The app recommends hours for each thing you run. It never knows, or asks, whether you ran it.
const SLOTS = 96;
// A sunny forecast can be wrong, so forecast sun is only half trusted: hours that are both sunny
// and cheap win over hours that are just sunny.
const SUN_TRUST = 0.5;
// Hours near the best run count as good too, up to this many times the cost of its best quarter hour.
const GOOD_ENOUGH = 1.6;
function centsAt(cfg, h) {
  const p = (cfg.prices || []).find(x => h >= x.from && h < x.to);
  return p ? p.cents : cfg.gridCents;
}
// The day's prices as bands, with neighbours at the same price joined. Empty when none are set.
function priceBands(cfg) {
  const bands = [];
  for (let h = 0; h < 24; h++) {
    const cents = centsAt(cfg, h), last = bands[bands.length - 1];
    if (last && last.cents === cents) last.to = h + 1; else bands.push({ from: h, to: h + 1, cents });
  }
  return bands.some(b => b.cents > 0) ? bands : [];
}
function spareSlots(rows, baseKw) {
  const byHour = new Map(rows.map(r => [r.hour, r.kw]));
  return Array.from({ length: SLOTS }, (_, i) => Math.max(0, (byHour.get(Math.floor(i / 4) + 1) || 0) - baseKw));
}
// The cheapest run for a load inside its allowed hours, and the good hours around that run.
function goodHours(load, spare, cfg) {
  const first = Math.round(load.from * 4), last = Math.round(load.to * 4), priced = priceBands(cfg).length > 0;
  const need = load.kind === 'car' ? (load.kwh > 0 ? Math.ceil(load.kwh / load.kw * 4) : 4) : Math.round(load.hours * 4);
  const length = Math.max(1, Math.min(last - first, need));
  const cost = i => {
    const sun = spare[i] >= (load.minKw || 0) ? Math.min(1, spare[i] / load.kw) * SUN_TRUST : 0;
    return (priced ? centsAt(cfg, i / 4) : 1) * (1 - sun) + (priced ? cfg.feedInCents : 0) * sun;
  };
  let best = null;
  for (let s = first; s + length <= last; s++) {
    let total = 0, sun = 0;
    for (let i = s; i < s + length; i++) { total += cost(i); sun += spare[i]; }
    // Equal cost: take the run with more sun, then the earlier one.
    if (!best || total < best.total - 1e-6 || (total < best.total + 1e-6 && sun > best.sun + 1e-6)) best = { run: s, total, sun };
  }
  let start = best.run, end = best.run + length, low = Infinity;
  for (let i = start; i < end; i++) low = Math.min(low, cost(i));
  const limit = low * GOOD_ENOUGH + 1e-9;
  while (start > first && cost(start - 1) <= limit) start--;
  while (end < last && cost(end) <= limit) end++;
  return { run: best.run, length, start: start / 4, end: end / 4 };
}
function planDay(rows, cfg) {
  const before = spareSlots(rows, cfg.baseKw), left = before.slice(), items = [], loads = cfg.loads || [];
  // Heating and cooling runs at set times when the forecast calls for it, so it goes first.
  loads.forEach((load, index) => {
    if (load.kind !== 'climate') return;
    // A temperature is the reading at its stamped hour, so both ends of the hours count.
    const temps = (from, to) => rows.filter(r => r.hour >= from && r.hour <= to && Number.isFinite(r.temp)).map(r => r.temp);
    const hotT = load.hotAboveC !== null ? temps(load.hotFrom, load.hotTo) : [], coldT = load.coldBelowC !== null ? temps(load.coldFrom, load.coldTo) : [];
    if (!hotT.length && !coldT.length) { items.push({ load, index, status: 'unknown' }); return; }
    const mode = hotT.length && Math.max(...hotT) > load.hotAboveC ? 'hot' : coldT.length && Math.min(...coldT) < load.coldBelowC ? 'cold' : null;
    if (!mode) { items.push({ load, index, status: 'off' }); return; }
    const start = mode === 'hot' ? load.hotFrom : load.coldFrom, end = mode === 'hot' ? load.hotTo : load.coldTo;
    for (let i = start * 4; i < end * 4; i++) left[i] -= Math.min(load.kw, left[i]);
    items.push({ load, index, status: 'ok', mode, start, end });
  });
  // What's really spare: after background use, and after heating or cooling.
  const spare = left.slice();
  // Good hours don't depend on the other things you run. The savings estimate below does share out
  // the sun: appliances first, in your order, and a car takes what's left.
  for (const kind of ['fixed', 'car']) loads.forEach((load, index) => {
    if (load.kind !== kind) return;
    const good = goodHours(load, spare, cfg), item = { load, index, status: 'ok', start: good.start, end: good.end };
    if (kind === 'fixed') {
      for (let i = good.run; i < good.run + good.length; i++) left[i] -= Math.min(load.kw, left[i]);
    } else {
      const target = load.kwh > 0 ? load.kwh : Infinity;
      item.sunKwh = 0;
      for (let i = good.start * 4; i < good.end * 4 && item.sunKwh < target - 1e-9; i++) {
        if (left[i] < Math.max(load.minKw, 0.05)) continue;
        const kw = Math.min(load.kw, left[i], (target - item.sunKwh) * 4);
        left[i] -= kw; item.sunKwh += kw / 4;
      }
      item.km = load.kmPerKwh > 0 ? item.sunKwh * load.kmPerKwh : null;
    }
    items.push(item);
  });
  items.sort((a, b) => (b.load.kind === 'climate') - (a.load.kind === 'climate') || a.index - b.index);
  const cap = cfg.exportLimitKw > 0 ? cfg.exportLimitKw : Infinity;
  let lostKwh = 0, usedKwh = 0, saved = 0;
  before.forEach((kw, i) => {
    const used = kw - left[i];
    lostKwh += Math.max(0, kw - cap) / 4;
    usedKwh += used / 4;
    // Using sun saves the grid price at that hour, less what exporting it would have paid.
    saved += (used * centsAt(cfg, i / 4) - (Math.min(cap, kw) - Math.min(cap, left[i])) * cfg.feedInCents) / 400;
  });
  return { items, spare, usedKwh, lostKwh, savings: priceBands(cfg).length ? Math.max(0, saved) : null };
}

// ==== Daily log, for tuning the performance ratio from real inverter totals.
const LOG_KEY = 'solar-forecast-log';
function sanitizedLog(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const [date, entry] of Object.entries(value).slice(-120)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !realDate(date) || !entry || typeof entry !== 'object') continue;
    const f = inRange(entry.f, 0, 100000) ? entry.f : null, a = inRange(entry.a, 0, 100000) ? entry.a : null, pr = inRange(entry.pr, 0.1, 1) ? entry.pr : null;
    // x marks a day the export limit was likely to cut short.
    if (f !== null && pr !== null) out[date] = entry.x === 1 ? { f, a, pr, x: 1 } : { f, a, pr };
  }
  return out;
}
function suggestedRatio(log, pr) {
  const used = Object.entries(log).filter(([, e]) => !e.x && e.a !== null && e.a > 0 && e.f > 0 && Math.abs(e.pr - pr) < 1e-6).slice(-14);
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
const CONFIG_KEY = 'solar-forecast-config', CACHE_KEY = 'solar-forecast-cache', THEME_KEY = 'solar-forecast-theme';
// With data-setup="off" the host site's settings file is the only setup: nothing can be changed here.
const managed = document.documentElement.dataset.setup === 'off';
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
  if (refreshing) { node.textContent = 'Updating…'; return; }
  if (!lastUpdated) { node.textContent = config.configured ? 'Waiting for the forecast' : ''; return; }
  const minutes = Math.max(0, Math.floor((Date.now() - lastUpdated) / 60000));
  const age = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
  node.textContent = `${usingCache ? 'Offline, updated' : refreshFailed ? "Couldn't update, last" : 'Updated'} ${age}`;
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
  showLocation();
  $('emptyChart').classList.add('hidden');
  renderAll();
}
function showLocation() { $('locationLabel').textContent = config.locationName || `${config.lat.toFixed(2)}°, ${config.lon.toFixed(2)}°`; }
function recordForecast() {
  if (managed) return;
  const today = allDays.find(d => d.date === siteTodayStr());
  if (!today) return;
  const log = readLog();
  const entry = { f: Number(today.totalKwh.toFixed(2)), a: log[today.date]?.a ?? null, pr: config.pr };
  log[today.date] = exportCapped(today.rows, config) ? { ...entry, x: 1 } : entry;
  writeJSON(LOG_KEY, log);
}
function renderAll() { renderDays(); renderSelectedDay(); renderLog(); }

function sparkPath(rows, w, h) {
  const max = Math.max(config.inverterKw, 0.1);
  const pts = rows.filter(r => r.hour >= 5 && r.hour <= 22).map(r => [((r.hour - 5) / 17) * w, h - (r.kw / max) * (h - 1)]);
  if (!pts.length) return '';
  return `M${pts[0][0].toFixed(1)},${h} ` + pts.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ` L${pts[pts.length - 1][0].toFixed(1)},${h} Z`;
}
function renderDays() {
  const strip = $('weeklyScroll'), oldScroll = strip.scrollLeft, best = Math.max(1, ...allDays.map(d => d.totalKwh)), today = siteTodayStr();
  strip.replaceChildren();
  allDays.forEach((day, i) => {
    const chip = el('button', 'day-chip' + (day.totalKwh < best * 0.55 ? ' dull' : ''));
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(i === selectedDayIdx));
    chip.setAttribute('aria-label', `${dayLabel(day.date)}, ${dayDate(day.date)}, about ${fmtKwh(day.totalKwh)} kilowatt hours`);
    const spark = svg('svg', { class: 'day-spark', viewBox: '0 0 40 18', 'aria-hidden': 'true' });
    spark.append(svg('path', { d: sparkPath(day.rows, 40, 18) }));
    chip.append(el('span', 'day-name', day.date === today ? 'Today' : dayName(day.date)), spark, el('span', 'day-kwh', fmtKwh(day.totalKwh)));
    chip.addEventListener('click', () => selectDay(i));
    strip.append(chip);
  });
  strip.scrollLeft = oldScroll;
}
function selectDay(i) {
  selectedDayIdx = i; chartPick = -1;
  renderDays(); renderSelectedDay();
  $('weeklyScroll').children[i]?.focus({ preventScroll: true });
}

function renderSelectedDay() {
  const day = allDays[selectedDayIdx]; if (!day) return;
  const today = siteTodayStr(), isToday = day.date === today, now = siteNowH();
  const plan = planDay(day.rows, config), label = dayLabel(day.date);
  $('dayTitle').textContent = label === 'Today' || label === 'Tomorrow' ? `${label}, ${dayDate(day.date)}` : dayLong(day.date);
  $('dayWeather').textContent = `${wmoLabel(day.wCode)}${day.tMin != null && day.tMax != null ? `, ${Math.round(day.tMin)}° to ${Math.round(day.tMax)}°` : ''}`;
  $('dailyKwh').textContent = fmtKwh(day.totalKwh);
  $('dailyRange').textContent = day.loKwh !== null ? `kWh, likely ${fmtKwh(day.loKwh)} to ${fmtKwh(day.hiKwh)}` : 'kWh';
  const sunUp = isToday && now < (day.sunsetH ?? 21);
  $('spareStat').classList.toggle('hidden', !sunUp);
  if (sunUp) $('spareNow').textContent = plan.spare[Math.min(SLOTS - 1, Math.floor(now * 4))].toFixed(1);
  // The chart and the bars under it share one time axis.
  const shown = plan.items.filter(it => it.status === 'ok');
  const sunny = day.rows.filter(r => r.kw > 0.01);
  const axis = {
    from: Math.min(6, Math.floor(day.sunriseH ?? 6), sunny.length ? sunny[0].hour - 1 : 6, ...shown.map(it => Math.floor(it.start))),
    to: Math.max(21, Math.ceil(day.sunsetH ?? 21), sunny.length ? sunny[sunny.length - 1].hour : 21, ...shown.map(it => Math.ceil(it.end))),
  };
  renderChart(day, axis, isToday, now);
  renderPlan(shown, axis, isToday ? now : day.date < today ? 24 : -1);
  renderMore(day, plan);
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
function renderChart(day, axis, isToday, now) {
  // Draw at the chart's real width so text stays a readable size on a phone.
  const W = Math.max(260, Math.min(1000, Math.round($('chart').clientWidth || 720)));
  const bands = priceBands(config), h0 = axis.from, h1 = axis.to;
  const top = 8, bottom = W < 560 ? 124 : 210, priceTop = bottom + 6, priceH = bands.length ? 24 : 0;
  const axisY = priceTop + priceH + (bands.length ? 19 : 12), H = axisY + 6;
  const maxKw = Math.max(config.inverterKw, 0.5) * 1.04;
  const x = h => ((h - h0) / (h1 - h0)) * W, y = kw => bottom - (Math.min(kw, maxKw) / maxKw) * (bottom - top);
  const rows = day.rows.filter(r => r.hour - 0.5 >= h0 - 1 && r.hour - 0.5 <= h1 + 1);
  if (rows.length < 2) { $('chart').replaceChildren(); $('chartReadout').textContent = 'No hourly forecast for this day.'; return; }
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
  const text = (cls, tx, ty, anchor, value) => { const t = svg('text', { class: cls, x: tx, y: ty, 'text-anchor': anchor }); t.textContent = value; root.append(t); };
  const main = rows.map(r => [x(r.hour - 0.5), y(r.kw)]);
  root.append(svg('path', { class: 'c-area', d: `${smoothPath(main)} L${main[main.length - 1][0]},${bottom} L${main[0][0]},${bottom} Z` }));
  root.append(svg('path', { class: 'c-line', d: smoothPath(main) }));
  root.append(svg('line', { class: 'c-axis', x1: 0, x2: W, y1: bottom, y2: bottom }));
  // What grid power costs through the day: green is cheapest, red is dearest.
  const cents = bands.map(b => b.cents), low = Math.min(...cents), high = Math.max(...cents);
  for (const b of bands) {
    const a = x(Math.max(b.from, h0)), z = x(Math.min(b.to, h1)); if (z - a < 1) continue;
    const kind = low === high ? 'mid' : b.cents === low ? 'low' : b.cents === high ? 'high' : 'mid';
    root.append(svg('rect', { class: `price-${kind}`, x: a + 1, y: priceTop, width: Math.max(1, z - a - 2), height: priceH, rx: 5 }));
    if (z - a > 44) text('c-price', (a + z) / 2, priceTop + 17, 'middle', fmtCents(b.cents));
  }
  for (let h = Math.ceil(h0 / 3) * 3; h <= h1; h += 3) text('c-text', x(h), axisY, x(h) < 18 ? 'start' : x(h) > W - 18 ? 'end' : 'middle', fmtTime(h));
  if (isToday && now >= h0 && now <= h1) {
    root.append(svg('line', { class: 'c-now', x1: x(now), x2: x(now), y1: top, y2: bottom + 3 }));
    const row = day.rows.find(r => now >= r.hour - 1 && now < r.hour), kw = row ? row.kw : 0;
    root.append(svg('circle', { class: 'c-dot', cx: x(now), cy: y(kw), r: 5 }));
    // On the taller side of the curve, under it when there's room.
    const right = x(now) > W / 2;
    text('c-text-strong', x(now) + (right ? -8 : 8), bottom - y(kw) > 34 ? bottom - 8 : top + 12, right ? 'end' : 'start', 'now');
  }
  const pick = svg('line', { class: 'c-pick hidden', x1: 0, x2: 0, y1: top, y2: bottom });
  root.append(pick);
  const chart = $('chart');
  chart.replaceChildren(root);
  chart.setAttribute('aria-label', `${dayLabel(day.date)}: about ${fmtKwh(day.totalKwh)} kilowatt hours of solar${bands.length ? ', with the grid price through the day' : ''}. Use the left and right arrow keys to read each hour.`);
  const readable = rows.filter(r => r.hour - 1 >= h0 && r.hour <= h1);
  const read = index => {
    chartPick = Math.max(0, Math.min(readable.length - 1, index));
    const r = readable[chartPick]; if (!r) return;
    pick.setAttribute('x1', x(r.hour - 0.5)); pick.setAttribute('x2', x(r.hour - 0.5)); pick.classList.remove('hidden');
    const spread = day.models > 1 && r.hi - r.lo > 0.05 ? ` (${r.lo.toFixed(1)} to ${r.hi.toFixed(1)})` : '';
    $('chartReadout').textContent = `${fmtSpan(r.hour - 1, r.hour)}: ${r.kw.toFixed(1)} kW${spread}${bands.length ? `, grid ${fmtCents(centsAt(config, r.hour - 1))}` : ''}`;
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
  else $('chartReadout').textContent = day.peakKw > 0 ? `Peak ${day.peakKw.toFixed(1)} kW around ${fmtTime(day.peakHour)}` : 'Little solar expected';
}

// One row per thing you run: its name, its good hours, and a bar under the same hours of the chart.
function renderPlan(items, axis, now) {
  const list = $('planList'), at = h => `${((h - axis.from) / (axis.to - axis.from)) * 100}%`;
  list.replaceChildren();
  $('planEmpty').classList.toggle('hidden', managed || (config.loads || []).length > 0);
  for (const it of items) {
    const climate = it.load.kind === 'climate', gone = now >= it.end, on = now >= it.start && !gone;
    const li = el('li', `plan-item${climate ? ' climate' : ''}${gone ? ' gone' : on ? ' on' : ''}`);
    const row = el('div', 'plan-row'), bar = el('div', 'plan-bar'), fill = el('span');
    row.append(el('span', 'plan-name', it.load.name), el('span', 'plan-hours', `${climate ? 'Likely ' : ''}${fmtSpan(it.start, it.end)}`));
    bar.setAttribute('aria-hidden', 'true');
    fill.style.left = at(it.start); fill.style.width = `calc(${at(it.end)} - ${at(it.start)})`;
    bar.append(fill); li.append(row, bar); list.append(li);
  }
}
function renderMore(day, plan) {
  const lines = [], runs = plan.items.filter(it => it.status === 'ok');
  if (plan.savings !== null && runs.length && plan.usedKwh > 0.1) lines.push(`If these run in their hours, the sun covers about ${fmtKwh(plan.usedKwh)} kWh and saves you about $${plan.savings.toFixed(2)}.`);
  const car = runs.find(it => it.load.kind === 'car');
  if (car && car.sunKwh > 0.1) lines.push(`${car.load.name} could take about ${fmtKwh(car.sunKwh)} kWh of that${car.km ? `, or ${Math.round(car.km / 5) * 5} km` : ''}.`);
  if (plan.lostKwh > 0.5) lines.push(`About ${fmtKwh(plan.lostKwh)} kWh would be lost to your ${config.exportLimitKw} kW export limit if none of them ran.`);
  if (day.loKwh !== null) lines.push('The likely range comes from three weather models. A wide one means the weather could go either way.');
  $('moreList').replaceChildren(...lines.map(t => el('p', '', t)));
  $('more').classList.toggle('hidden', !lines.length);
}

function renderLog() {
  if (managed) return;
  const card = $('logCard'), log = readLog(), today = siteTodayStr(), yesterday = shiftDate(today, -1);
  const todayDay = allDays.find(d => d.date === today);
  const lateToday = todayDay && todayDay.sunsetH !== null && siteNowH() >= todayDay.sunsetH - 1.5;
  // A day the export limit cut short says nothing about the panels, so it isn't asked about.
  const asks = d => log[d] && !log[d].x;
  const target = asks(yesterday) && log[yesterday].a === null && !lateToday ? yesterday : lateToday && asks(today) ? today : null;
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
    $('logMessage').textContent = `Over ${suggestion.days} days, forecasts ran about ${pct}% ${suggestion.diff > 0 ? 'high' : 'low'}. Leave out days that shade or downtime cut short.`;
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
  for (const id of ['weeklyScroll', 'planList', 'chart']) $(id).replaceChildren();
  $('dailyKwh').textContent = '—'; $('dailyRange').textContent = 'kWh'; $('dayTitle').textContent = 'Waiting for the forecast'; $('dayWeather').textContent = '';
  for (const id of ['spareStat', 'more', 'logCard']) $(id).classList.add('hidden');
}
async function fetchForecast() {
  if (!validCoords(config.lat, config.lon)) { if (!managed) openSettings(); return; }
  const gen = ++forecastGen, settings = { ...config };
  if (allDays.length && lastForecastSettings !== forecastSettingsKey(settings)) clearForecast();
  forecastController?.abort(); forecastController = new AbortController();
  const controller = forecastController, timer = setTimeout(() => controller.abort(), 20000);
  refreshing = true; updateFreshness();
  $('refreshBtn').disabled = true;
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
    if (gen === forecastGen) { refreshing = false; $('refreshBtn').disabled = false; $('loadingOverlay').classList.add('hidden'); updateFreshness(); }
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
      numberField('kWh wanted', load.kwh, 0, 500, 'kwh', '0 = as much as the sun allows.'), numberField('km per kWh', load.kmPerKwh, 0, 20, 'kmPerKwh', '0 hides km.'));
  } else if (load.kind === 'climate') {
    grid.append(numberField('kW', load.kw, 0.05, 100, 'kw', 'While it runs.'),
      numberField('On when above °C', load.hotAboveC ?? '', -50, 60, 'hotAboveC', 'Blank = not for heat.'),
      hourField('Hot days from', load.hotFrom, 'hotFrom'), hourField('Hot days until', load.hotTo, 'hotTo'),
      numberField('On when below °C', load.coldBelowC ?? '', -50, 60, 'coldBelowC', 'Blank = not for cold.'),
      hourField('Cold days from', load.coldFrom, 'coldFrom'), hourField('Cold days until', load.coldTo, 'coldTo'));
    card.append(top, grid);
    return card;
  } else {
    grid.append(numberField('kW', load.kw, 0.05, 100, 'kw'), numberField('Hours', load.hours, 0.25, 24, 'hours', 'How long it runs.'));
  }
  grid.append(hourField('Not before', load.from, 'from'), hourField('Done by', load.to, 'to'));
  card.append(top, grid);
  return card;
}
// Prices for the hours that differ from the usual grid price.
function priceCard(price, index) {
  const card = el('fieldset', 'load-card price-card'), grid = el('div', 'field-grid');
  card.append(el('legend', '', 'Different price'));
  const remove = el('button', 'secondary', 'Remove'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove price ${index + 1}`);
  remove.addEventListener('click', () => { collectPrices(); draft.prices.splice(index, 1); renderPriceEditor(); });
  grid.append(hourField('From', price.from, 'from'), hourField('Until', price.to, 'to'), numberField('Price · c/kWh', price.cents, 0, 1000, 'cents'));
  card.append(grid, remove);
  return card;
}
function renderPriceEditor() {
  $('priceList').replaceChildren(...draft.prices.map(priceCard));
  $('addPrice').disabled = draft.prices.length >= PRICE_LIMIT;
}
function collectPrices() {
  draft.prices = [...$('priceList').children].map(card => {
    const field = key => card.querySelector(`[data-key="${key}"]`).value;
    return { from: Number(field('from')), to: Number(field('to')), cents: field('cents').trim() === '' ? NaN : Number(field('cents')) };
  });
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
  renderPriceEditor(); renderLoadEditor();
  updateFormulaGuide();
}
// A copy to edit, so nothing changes until it's saved.
function editable(cfg) { return { ...cfg, prices: cfg.prices.map(p => ({ ...p })), loads: cfg.loads.map(l => ({ ...l })) }; }
function openSettings() {
  if ($('configPanel').open) return;
  draft = editable(config); directionTouched = false; populateFields();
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
  collectPrices();
  next.prices = sanitizedPrices(draft.prices);
  if (next.prices.length !== draft.prices.length) { settingsError('Prices: each "From" must be before its "Until", the times can\'t overlap, and each needs a price from 0 to 1000.', $('priceList').querySelector('select')); return null; }
  collectLoads();
  const loads = [];
  for (const [i, raw] of draft.loads.entries()) {
    const clean = sanitizedLoad(raw), card = $('loadList').children[i];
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
  draft = editable(config); populateFields();
  $('settingsError').classList.add('hidden');
  backupMessage(`Restored your setup and ${days} logged ${days === 1 ? 'day' : 'days'}.`);
  if (refetch) fetchForecast(); else { showLocation(); renderAll(); }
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
  $('addPrice').addEventListener('click', () => {
    collectPrices(); if (draft.prices.length >= PRICE_LIMIT) return;
    draft.prices.push({ from: 16, to: 21, cents: Number($('cfgGrid').value) || 0 }); renderPriceEditor();
    $('priceList').lastElementChild?.querySelector('select')?.focus();
  });
  $('resetPreset').addEventListener('click', () => { if (!preset) return; draft = editable(preset); populateFields(); });
  $('headerGear').addEventListener('click', openSettings);
  $('addLoadsBtn').addEventListener('click', () => { openSettings(); $('loadList').scrollIntoView({ block: 'center' }); });
  $('configClose').addEventListener('click', closeSettings);
  $('configPanel').addEventListener('click', e => { if (e.target === $('configPanel')) { const r = e.target.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeSettings(); } });
  $('configPanel').addEventListener('close', () => { ++searchGen; ++locationGen; clearTimeout(acTimer); $('useLocationBtn').disabled = false; hideAcList(); $('headerGear').focus({ preventScroll: true }); });
  $('applyBtn').addEventListener('click', () => {
    const next = readFields(); if (!next) return;
    const refetch = forecastSettingsKey(next) !== forecastSettingsKey(config) || !allDays.length;
    config = sanitizedConfig({ ...next, configured: true }); saveConfig(); closeSettings();
    if (refetch) fetchForecast(); else { showLocation(); renderAll(); }
  });
  $('refreshBtn').addEventListener('click', refresh);
  $('emptyAction').addEventListener('click', () => { if (!config.configured && !managed) openSettings(); else refresh(); });
  $('themeBtn').addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* blocked: it lasts until the page closes */ }
    applyTheme(theme);
  });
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

// Light unless the person has chosen dark here. theme.js sets it before the first paint.
function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#1f1813' : '#fbf5e9';
  $('themeLabel').textContent = dark ? 'Light' : 'Dark';
  $('themeBtn').setAttribute('aria-label', dark ? 'Switch to light' : 'Switch to dark');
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

// The host's settings always win. The saved copy is only for when they can't be read.
async function useHostSettings() {
  const latest = await loadPreset();
  if (latest) { config = latest; saveConfig(); }
}
function noHostSettings() {
  $('errorMsg').textContent = "Couldn't read this site's settings. Check your connection, or open the site again to sign in."; $('errorMsg').classList.remove('hidden');
  $('emptyMessage').textContent = 'Your forecast will appear here.'; $('emptyAction').textContent = 'Try again';
}
async function refresh() {
  if (refreshing) return;
  if (managed) { await useHostSettings(); if (!config.configured) { noHostSettings(); return; } }
  return fetchForecast();
}

async function start() {
  applyTheme(document.documentElement.dataset.theme);
  wire();
  registerWorker();
  const saved = readJSON(CONFIG_KEY);
  config = sanitizedConfig(saved);
  // Re-save once so locations stored by older versions are rounded to about 1 km.
  if (saved && (saved.lat !== config.lat || saved.lon !== config.lon)) {
    saveConfig();
    try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* blocked */ }
  }
  if (managed) await useHostSettings();
  else {
    preset = await loadPreset();
    if (preset && !config.configured) { config = { ...preset }; saveConfig(); }
  }
  if (config.configured) {
    const cached = getCachedData();
    if (cached) {
      // A damaged cache must never stop the app: drop it and fetch afresh.
      try { lastUpdated = cached.ts; usingCache = true; processData(cached.data); }
      catch (e) { lastUpdated = 0; usingCache = false; allDays = []; try { localStorage.removeItem(CACHE_KEY); } catch (x) { /* blocked */ } }
    }
    fetchForecast();
  } else if (managed) noHostSettings(); else openSettings();
  setInterval(() => { updateFreshness(); if (allDays.length && !document.hidden) renderAll(); }, 60000);
  let resizeTimer, lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (allDays.length && window.innerWidth !== lastWidth) { lastWidth = window.innerWidth; renderSelectedDay(); } }, 150);
  });
  setInterval(() => { if (config.configured) refresh(); }, 30 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && config.configured && Date.now() - lastUpdated > 15 * 60000) refresh(); });
}
if (typeof document !== 'undefined' && document.getElementById('configPanel')) start();
