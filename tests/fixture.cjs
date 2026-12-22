// Sample Open-Meteo responses in the shape the live API returns when several models are asked
// for: every hourly and daily field is suffixed with its model's name.
const MODELS = ['best_match', 'ecmwf_ifs025', 'gfs_seamless'];
const FACTORS = [0.95, 1, 0.5, 0.85, 1, 0.42, 0.9];
// Degrees added to a mild day (16 to 25): day 2 is hot, day 6 is cold in the morning.
const WARMTH = [0, 8, -1, 2, 3, -6, 1];
function fixture({ start = '2026-12-23', days = 7, models = MODELS } = {}) {
  const hourly = { time: [] }, daily = { time: [] };
  for (const m of models) {
    const sfx = models.length > 1 ? `_${m}` : '';
    hourly[`global_tilted_irradiance${sfx}`] = []; hourly[`cloud_cover${sfx}`] = []; hourly[`temperature_2m${sfx}`] = [];
    for (const k of ['sunrise', 'sunset', 'temperature_2m_max', 'temperature_2m_min', 'weather_code']) daily[`${k}${sfx}`] = [];
  }
  for (let day = 0; day < days; day++) {
    const d = new Date(start + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + day);
    const iso = d.toISOString().slice(0, 10), f = FACTORS[day % FACTORS.length];
    daily.time.push(iso);
    models.forEach((m, mi) => {
      const sfx = models.length > 1 ? `_${m}` : '';
      daily[`sunrise${sfx}`].push(iso + 'T05:41'); daily[`sunset${sfx}`].push(iso + 'T20:05');
      daily[`temperature_2m_min${sfx}`].push(15 + day % 3); daily[`temperature_2m_max${sfx}`].push(24 + day % 5 + mi);
      daily[`weather_code${sfx}`].push(f > .9 ? 0 : f > .7 ? 2 : f > .45 ? 61 : 3);
    });
    for (let h = 0; h < 24; h++) {
      hourly.time.push(`${iso}T${String(h).padStart(2, '0')}:00`);
      const clear = Math.max(0, Math.sin(((h - .5) - 5.7) / 14.4 * Math.PI)) * 1060;
      models.forEach((m, mi) => {
        const sfx = models.length > 1 ? `_${m}` : '';
        const wobble = 1 + (mi - 1) * (f < .9 ? (1 - f) * .5 : .03) + (f < .9 ? .15 * Math.sin(h + day + mi) : 0);
        hourly[`global_tilted_irradiance${sfx}`].push(Number((clear * f * Math.max(.2, wobble)).toFixed(1)));
        hourly[`temperature_2m${sfx}`].push(Number((20.5 + 4.5 * Math.sin((h - 9) / 12 * Math.PI) + WARMTH[day % WARMTH.length] + mi * 0.3).toFixed(1)));
        hourly[`cloud_cover${sfx}`].push(Math.round(Math.min(100, (1 - f) * 120 + 10 * Math.sin(h / 2 + mi))));
      });
    }
  }
  return { latitude: -33.87, longitude: 151.21, utc_offset_seconds: 39600, timezone: 'Australia/Sydney', hourly, daily };
}
module.exports = { fixture, MODELS };
