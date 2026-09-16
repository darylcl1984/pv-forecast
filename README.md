# Solar Forecast PWA

A responsive progressive web app that estimates photovoltaic output using [Open-Meteo's](https://open-meteo.com/) Global Tilted Irradiance (GTI) forecast API. No backend, no build step — a single HTML file you can host anywhere.

![License: MIT](https://img.shields.io/badge/license-MIT-blue)

| Desktop | Mobile |
|---------|--------|
| ![Desktop view](docs/pv-forecast-desktop.png) | ![Mobile view](docs/pv-forecast-mobile.png) |

**Live:** [darylcl1984.github.io/pv-forecast](https://darylcl1984.github.io/pv-forecast/)

## Why This Exists

Most solar forecast tools are either locked behind inverter vendor apps, require paid subscriptions, or don't let you configure your actual system parameters. This app gives you a 7-day PV output forecast based on your real array size, inverter capacity, tilt, azimuth, and performance ratio — all running client-side with free API data.

## Features

- **Configurable system parameters** — array size, inverter limit, performance ratio, tilt, and azimuth; plain-language setup fields, compass directions, and an advanced section
- **Compact mobile dashboard** — Today/Tomorrow day selection, whole-day generation, energy still to come, and estimated current output; the main screen fits common phone viewports without scrolling
- **Interactive hourly chart** — tap, drag, or use arrow keys to inspect hourly estimates; cloud cover and the inverter limit are shown by default, with a Details toggle for a simpler view. A fixed inverter-based scale makes daily output comparable; charging time is subtly hatched underneath the solar curve
- **Separate settings sheet** — search or request your location, choose compass directions, validate numeric settings, and explicitly save or discard edits
- **Understand your system** — optional panel-size calculator, interactive sunlight formula, and guided performance-ratio calibration inside settings; results remain drafts until you save
- **Subtle glass controls** — warm translucent controls and a floating settings sheet, with solid fallbacks and support for reduced transparency
- **Quiet refresh** — visible update age, a refresh button, cached forecasts while offline, and refresh on returning to an older forecast
- **Street-level place search** — Photon/OpenStreetMap autocomplete with Open-Meteo geocoding fallback
- **Charging at a glance** — lightning badges show the longest window for each day (remaining time for today): green for at least two hours, amber for a shorter window, and a dash when none remains
- **Useful charging windows** — shows the next available window, remaining time when a window is active, and when today’s windows have finished. Window calculations use the actual preceding-hour forecast intervals and exclude elapsed time
- **PWA installable** — Add to Home Screen on Android and iOS; service worker keeps the app available offline with a 6hr data cache
- **No backend** — single HTML file, no API key, no account required; deployable to any static host or GitHub Pages

## How It Works

The core calculation:

```
kW = min(inverterKw, (systemKw × performanceRatio × GTI_W/m²) / 1000)
```

GTI (Global Tilted Irradiance) is fetched from Open-Meteo's forecast API, which accounts for your panel tilt and azimuth. Output is clamped at inverter capacity. The app processes hourly GTI data into daily summaries, renders the chart, and identifies EV charging windows. A sample stamped 14:00 represents 13:00–14:00. Remaining energy includes only the unused fraction of each interval; midnight samples belong to the preceding day. Charging windows are clipped to daylight and, for today, the current time. These are solar-output estimates before household consumption, not a guarantee of surplus power.

All computation runs in the browser. No server, no API keys, no accounts.

## Quick Start

1. Clone this repo
2. Serve it over HTTPS (or `localhost`) — geolocation and the service worker need a secure context. GitHub Pages is fine. Opening `index.html` as a `file://` page will skip GPS and install.
3. In the setup sheet, choose **Use my location** or search for your address and select a result
4. Confirm panel capacity, inverter limit, roof tilt, and panel direction. Find performance ratio, forecast length, and the charging threshold under **Advanced & charging**. Tap **Save & update forecast** to apply your setup; closing the sheet discards edits.

### GitHub Pages Deployment

```bash
# The app is a single file — just enable GitHub Pages on main branch
# Settings → Pages → Source: Deploy from branch → main → / (root)
```

Your app will be live at `https://<username>.github.io/<repo-name>/`

## Configuration

| Parameter | Default | Description |
|-----------|---------|-------------|
| Array (kW) | 10 | Total panel capacity |
| Inverter (kW) | 8 | Inverter output limit |
| Performance Ratio | 0.80 | System efficiency factor (typically 0.75–0.85) |
| Tilt (°) | 22.5 | Panel tilt from horizontal |
| Azimuth (°) | Hemisphere | Panel direction — Open-Meteo convention: 0°=south, 180°=north. First-run default is 0° north of the equator and 180° south of it |
| Forecast Days | 7 | 1–16 days ahead |
| EV Threshold (kW) | 4 | Minimum output for EV charge window detection |

**Azimuth note:** Open-Meteo uses 0°=south convention (not 0°=north). For southern hemisphere north-facing panels, use ~180°. For east-facing use -90°, west-facing use 90°. First-run GPS/search sets this from the sign of latitude; change it if your roof does not face the equator.

## Calibration

For a simple adjustment, open **Settings → Understand your system → Calibrate**. Use at least three completed, mostly clear days with matching whole-day forecasts and actual inverter generation (not exports), all forecast using the same ratio. Exclude days with clipping, unusual shading or downtime. Enter the ratio used in those forecasts and both energy totals. The estimate is `original ratio × actual total ÷ forecast total`; weather errors and clipping mean this is a starting adjustment, not a precise efficiency measurement. **Use this ratio** updates your draft; **Save & update forecast** applies it. This guide does not record historical forecasts for you.

The same guide includes **Panel size** (`panel count × watts per panel ÷ 1,000`) and **The formula**, an interactive example using your current draft settings. Panel capacity describes your hardware; the inverter rating remains a separate limit.

The repo includes `tools/calibrate_pr.py`, a standalone Python script for calibrating your performance ratio against real inverter data. It reads Sungrow CSV exports from `tools/` (or the current directory) and fetches matching GTI from Open-Meteo's Historical Forecast API — the same product the PWA uses. **Set `LAT` and `LON` in the script before running.** **Don't commit your CSV exports** — they contain real production data; they're blocked by `.gitignore` by default.

```bash
# Place your Sungrow 5-minute CSV exports in tools/, edit LAT/LON/tilt/azimuth, then:
python tools/calibrate_pr.py
```

The script produces per-day and overall PR statistics, identifies clipped hours (using the hourly peak, not the mean), and recommends whether your current PR setting needs adjustment. Hourly inverter samples are joined to GTI on the preceding-hour window (stamp 14:00 = 13:00–14:00).

## Tech Stack

- Single HTML file (`index.html`) — HTML, CSS, JS, no build tools, no framework
- `sw.js` — service worker for PWA caching (network-first for navigations, cache-first for CDN assets)
- `manifest.json` + PNG icons — PWA install support for Android and iOS
- [Chart.js 4.4.1](https://www.chartjs.org/) via CDN
- [Open-Meteo API](https://open-meteo.com/) (free tier, CC BY 4.0) — GTI forecast
- [Photon](https://photon.komoot.io/) (OpenStreetMap) — place search / geocoding, with Open-Meteo geocoding as fallback
- Google Fonts: Outfit · IBM Plex Mono · Space Grotesk
- App and home-screen icons generated by `python tools/generate-icons.py`; separate opaque maskable icons support Android launchers

## Limitations

- **Forecast accuracy:** GTI is a weather-model forecast, not measured irradiance. Partly cloudy days can show ±50% error vs actual production.
- **No measured production overlay:** The chart and **Estimated now** are weather-model estimates, including the solid line for elapsed hours; they are not inverter measurements. Comparing against real production would require vendor API integration.
- **Free API tier:** 10K calls/day, non-commercial use. Fine for personal use; commercial deployment requires an Open-Meteo paid plan.

## Development checks

Run `node --test tests/*.test.cjs` with Node.js 22 or newer. These checks need no additional packages and cover forecast interval arithmetic, configuration validation, unsafe place labels, service worker cache isolation, offline fallbacks, and consistent Chart.js integrity settings.

For browser checks, install Playwright (`npm install --no-save --package-lock=false playwright` and `npx playwright install chromium`) and run `node tests/mobile.browser.cjs`. The test uses sample weather data and tests phone layouts, touch/keyboard chart controls, settings, offline fallback, and malicious geocoder labels. It downloads the pinned chart library unless `CHART_JS_PATH` points to a local copy. Screenshots go to a temporary folder by default, or to `SCREENSHOT_DIR` when set.

Chart.js is pinned by URL and SHA-384 integrity in both `index.html` and `sw.js`. When upgrading it, update both URLs and hashes and bump the service worker cache version. Forecast and location responses are excluded from the service worker cache; the app still saves settings and forecast data in local storage for offline use.

The optional calibration script imports `pandas` and `requests` from your Python environment. This repository does not pin those versions, so audit the environment where you run that script separately.

## License

MIT

## Attribution

Weather data provided by [Open-Meteo](https://open-meteo.com/) under CC BY 4.0. Place search via [Photon](https://photon.komoot.io/) / © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
