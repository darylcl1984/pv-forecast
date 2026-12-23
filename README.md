# Solar Forecast PWA

A phone-first web app that forecasts your solar output with [Open-Meteo's](https://open-meteo.com/) Global Tilted Irradiance (GTI) forecast, and shows the good hours to run things. No backend, no build step and no third-party code: a few files you can host anywhere.

![License: MIT](https://img.shields.io/badge/license-MIT-blue)

| Desktop | Mobile |
|---------|--------|
| ![Desktop view](docs/pv-forecast-desktop.png) | ![Mobile view](docs/pv-forecast-mobile.png) |

**Live:** [darylcl1984.github.io/pv-forecast](https://darylcl1984.github.io/pv-forecast/)

## Why This Exists

Most solar forecast tools are locked inside inverter apps, need a subscription, or don't use your real system. This one forecasts your own array, then puts it beside what your power costs through the day, so you can see when to run the pool pump, hot water, dishwasher or car.

## Features

- **One screen.** The week, the day's sun, the price of grid power and the good hours for each thing you run, all on the same time scale.
- **Good hours, not a schedule.** Add what you run (an appliance's kW and hours, or a car charger's highest and lowest rate) with the hours each is allowed. The app shows the hours that are both sunny and cheap. It never asks whether you ran it.
- **Prices by time of day.** Set your usual grid price, then add the hours that cost more or less.
- **Likely range.** Each forecast asks three weather models (Open-Meteo's best match, ECMWF and GFS) in one request, and shows the spread as "37 kWh, likely 29 to 40".
- **Spare power now.** What's left after background use and any heating or cooling that's likely on.
- **Heating and cooling by the weather.** Add it with the temperatures it comes on at and its hours on hot and cold days. It shows only on days the forecast calls for it.
- **More about the day.** What running in those hours would save, what a car could take, and how much solar an export limit would waste.
- **Evening mode.** After sunset the app opens on tomorrow, and asks for your inverter's daily total. After three logged days it suggests a tuned performance ratio. Days your export limit cuts short are left out.
- **Light or dark.** Light to start with. The button at the top switches it and remembers your choice.
- **Installable and offline.** Add it to your home screen; a service worker keeps the app and your last forecast available offline.

## Privacy and security

- Settings, cached forecasts and the daily log stay in your browser's local storage. Nothing is sent anywhere except the forecast and place-search requests below.
- **Backup** in Setup saves your setup and daily log to a file on your device and loads it back, so clearing the browser or changing phones doesn't lose them. The file never leaves your device unless you move it.
- Your location is kept to two decimal places (about 1 km), from search or from "Use my location". Older saved locations are rounded the next time the app opens. Place search looks for suburbs and towns, not street addresses.
- The page loads only its own files: no third-party scripts, fonts or styles. A Content-Security-Policy allows scripts and styles from the app itself, network requests only to Open-Meteo and Photon, and (with Trusted Types) no HTML or script URLs built from strings. Requests to those services carry no cookies and no referrer, though browsers still send the page's site name as `Origin`.
- Text from the weather and place-search services, and your own load names, is shown as text and never as markup.

## How It Works

```
kW = min(inverterKw, (systemKw × performanceRatio × GTI_W/m²) / 1000)
spare = kW − background use
```

GTI (Global Tilted Irradiance) comes from Open-Meteo's forecast API for your panel tilt and azimuth. A sample stamped 14:00 is the mean of 13:00–14:00, and midnight samples belong to the day before.

**Good hours** are worked out in quarter hours, for each thing you run on its own. The cost of a quarter hour is the grid price for the part the sun doesn't cover, and the feed-in given up for the part it does. A sunny forecast can be wrong, so forecast sun is only half trusted: hours that are sunny *and* cheap beat hours that are only sunny. The app finds the cheapest run that fits your allowed hours, then widens it to neighbouring quarter hours that cost up to 1.6 times its best one. With no prices set, the sunniest hours win.

**The savings estimate** assumes everything runs in its good hours. Heating or cooling takes spare sun first, then your appliances in order, then a car with what's left.

These are estimates from a weather forecast, not measurements, and household use varies.

## Quick Start

1. Clone this repo.
2. Serve it over HTTPS (or `localhost`): geolocation and the service worker need a secure context. GitHub Pages is fine.
3. In Setup, search for your suburb or use your location, then set your panels, inverter, roof tilt and direction.
4. Optionally add your background use, export limit, prices and the things you run. **Save & update forecast** applies the setup; closing the sheet discards edits.

### GitHub Pages Deployment

Enable GitHub Pages on the main branch: Settings → Pages → Source: Deploy from branch → main → / (root). Your app will be live at `https://<username>.github.io/<repo-name>/`.

### Hosting it with your own settings

Another site can serve this app with its own settings, for example behind its own sign-in. Copy `index.html`, `theme.js`, `app.js`, `app.css`, `manifest.json` and `icons/` from a pinned commit, then change `index.html`:

- Set `content` on `<meta name="pv-preset">` to a JSON file on the same site, with the same fields the app saves (see `DEFAULTS` and `sanitizedConfig` in `app.js`). The app reads it only from its own origin, checks it like saved settings, and uses it when the browser has no settings yet. If you test with a local copy, call it `settings.local.json` so git ignores it.
- To make that file the only setup, set `data-setup="off"` on `<html>`. Setup, the daily log and the location disappear, the file is read again on every visit and refresh, and it always replaces what the browser had. The last copy is used when the file can't be read.
- To leave out the service worker, set `data-sw="off"` on `<html>` and don't serve `sw.js`.
- To show a link back to your site, change `class="back hidden" href="./"` to `class="back"` with your address.

Allow `connect-src` to `api.open-meteo.com`, plus `geocoding-api.open-meteo.com` and `photon.komoot.io` if Setup is on. Behind a sign-in, link the manifest with `crossorigin="use-credentials"` so it loads. Send the policy and `frame-ancestors 'none'` as real HTTP headers where you can.

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| Panel capacity (kW) | 6.6 | Total panel capacity |
| Inverter limit (kW) | 5 | Inverter AC output limit |
| Roof tilt (°) | 22.5 | Panel tilt from horizontal |
| Panel direction | North | Open-Meteo azimuth: 0°=south, 180°=north, −90°=east, 90°=west. First run sets it from your hemisphere |
| Background use (kW) | 0.4 | Always-on household use, taken off before anything else |
| Export limit (kW) | 0 | 0 means no cap |
| Grid price (c/kWh) | 0 | Your usual price. 0 hides prices and savings |
| Prices by time of day | none | Up to 6 periods, in whole hours, that cost more or less than usual |
| Feed-in (c/kWh) | 0 | What you're paid for exports |
| What you run | none | Up to 8 appliances or car chargers |
| Performance ratio | 0.80 | Heat and system losses (typically 0.75–0.85) |
| Forecast days | 7 | 1–16 days ahead |

## Calibration

The easiest way is the **How did today go?** box: enter your inverter's daily total in the evening, and after three days the app suggests a tuned ratio. With an export limit set, the app doesn't ask about days it was likely to cut short. Leave out days cut short by shade or downtime. For a manual adjustment, open **Setup → Understand your system → Calibrate**. Use at least three completed, mostly clear days with matching whole-day forecasts and actual inverter generation (not exports), all forecast using the same ratio. Exclude days with clipping, unusual shading or downtime. Enter the ratio used in those forecasts and both energy totals. The estimate is `original ratio × actual total ÷ forecast total`; weather errors and clipping mean this is a starting adjustment, not a precise efficiency measurement. **Use this ratio** updates your draft; **Save & update forecast** applies it. 

The same guide includes **Panel size** (`panel count × watts per panel ÷ 1,000`) and **The formula**, an interactive example using your current draft settings. Panel capacity describes your hardware; the inverter rating remains a separate limit.

The repo includes `tools/calibrate_pr.py`, a standalone Python script for calibrating your performance ratio against real inverter data. It reads Sungrow CSV exports from `tools/` (or the current directory) and fetches matching GTI from Open-Meteo's Historical Forecast API — the same product the PWA uses. **Set `LAT` and `LON` in the script before running.** **Don't commit your CSV exports** — they contain real production data; they're blocked by `.gitignore` by default.

```bash
# Place your Sungrow 5-minute CSV exports in tools/, edit LAT/LON/tilt/azimuth, then:
python tools/calibrate_pr.py
```

The script produces per-day and overall PR statistics, identifies clipped hours (using the hourly peak, not the mean), and recommends whether your current PR setting needs adjustment. Hourly inverter samples are joined to GTI on the preceding-hour window (stamp 14:00 = 13:00–14:00).

## Tech Stack

- `index.html`, `theme.js`, `app.js`, `app.css`: no build step, no framework, no third-party code. The chart is drawn as SVG.
- `sw.js`: service worker for offline use (network-first for the page, script and styles; cache-first for icons).
- `manifest.json` and PNG icons for home-screen install on Android and iOS.
- [Open-Meteo API](https://open-meteo.com/) (free tier, CC BY 4.0) for GTI and weather, and [Photon](https://photon.komoot.io/) (OpenStreetMap) for place search, with Open-Meteo geocoding as a fallback.
- System fonts only.

## Limitations

- **Forecast accuracy:** GTI is a weather-model forecast, not measured irradiance. Partly cloudy days can show ±50% error vs actual production.
- **Heating and cooling is one or the other:** on a day that is both cold in the morning and hot in the afternoon, only the hot-day hours are shown.
- **No live readings:** the chart and the spare power are forecast estimates, not inverter measurements. The daily log compares whole-day totals that you enter.
- **Free API tier:** 10K calls/day, non-commercial use. Fine for personal use; commercial deployment requires an Open-Meteo paid plan.

## Development checks

`node --test tests/*.test.cjs` (Node.js 22 or newer, no packages) covers the forecast arithmetic, the good hours, prices, settings checks, multi-model parsing, the daily log, backup files, the page's security policy, untrusted labels and the service worker.

`node tests/mobile.browser.cjs` opens the app in Chromium with sample weather data on a phone and a desktop, and checks the good hours, the chart, light and dark, the setup sheet, a host's own settings, that nothing loads from other sites and that nothing breaks the security policy. Install Playwright first (`npm ci --ignore-scripts`, then `npx playwright install chromium`), or point `CHROMIUM_PATH` at a Chromium. Screenshots go to a temporary folder, or `SCREENSHOT_DIR`. Both run on every push and pull request (`.github/workflows/checks.yml`).

The optional calibration script imports `pandas` and `requests` from your Python environment. This repository does not pin those versions, so audit the environment where you run that script separately.

## License

MIT

## Attribution

Weather data provided by [Open-Meteo](https://open-meteo.com/) under CC BY 4.0. Place search via [Photon](https://photon.komoot.io/) / © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
