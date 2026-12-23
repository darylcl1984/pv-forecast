# Changelog
All notable changes are documented here. New entries go at the top.
Versioning: `1.0.x` bug fix · `1.x.0` new feature · `x.0.0` breaking change

---

## [3.0.0] — 2026-12-24

### Added
- Prices by time of day, in Setup: hours that cost more or less than the usual grid price. The chart shows them under the sun, and the savings estimate uses the price at each hour.
- A Light/Dark button. The app now starts in light and remembers the choice on the device, instead of following the system setting.
- For sites that host the app: `data-setup="off"` makes the site's settings file the only setup, read afresh on each visit and refresh, and a place for a link back to the site.

### Changed
- One screen: the week, the day's numbers, the sun, the prices, and a labelled bar for each thing you run on the same time scale as the chart. The separate week list, headline and advice are gone. Savings, a car's share and energy lost to an export limit are under More about this day.
- Good hours replace the plan's schedule. Each item shows the hours that are both sunny and cheap, the same all day, whatever has or hasn't run. This fixes items that said "Its allowed hours are too short" once their day was under way.
- Spare power now takes off heating or cooling that's likely on.
- Heating and cooling shows only on days the forecast calls for it.

### Fixed
- The daily log no longer asks about, or tunes from, days the export limit was likely to cut short. Those days made the panels look worse than they are.

### Removed
- The start-up surge and the weekly car target, which only made sense with a schedule. Saved settings and backups that have them still load.

## [2.3.0] — 2026-12-22

### Added
- Heating and cooling: an item that runs only when the forecast is hot or cold, at its own hours for each, and is off in between. The plan shows when it will likely run and how much the grid covers, and other items fit around it. The week view lists the days it's likely on. The forecast now asks for hourly temperature.
- A weekly car target (kWh a week): charging goes to the days with the most spare sun after everything else, and other days show the car as resting.

### Changed
- The Air conditioner preset is replaced by Heating and cooling (on above 28° from 11 am to 5 pm, below 12° from 7 am to noon).
- The best hours for big loads are worked out after heating or cooling.

## [2.2.0] — 2026-12-22

### Added
- A start-up surge for an item: a higher kW for its first part, then its running kW, for heat pumps and air conditioners that start hard. The plan places it where spare sun covers the start-up, shows a switch-on time, and says plainly when the start-up or the whole run will draw from the grid. Other items fit around it.
- An Air conditioner preset (5 kW for 30 minutes, then 2 kW).

### Changed
- An item's kWh and % solar now count the whole quarter hours it actually runs, so an item of 1.1 hours is counted as the 1 hour the plan gives it.

## [2.1.0] — 2026-12-22

### Added
- Backup in Setup: Save backup downloads your setup and daily log as a file, and Load backup restores it on this or another device. Nothing is uploaded. A loaded file must be an unchanged backup of this app: it is size-checked, has to have exactly the expected fields, and is cleaned like saved settings.

### Changed
- Names drop invisible and direction-changing characters, so one can't pose as another, and are cut by whole characters.
- An item's allowed times are whole hours, matching the hour pickers. The daily log keeps only real dates.

## [2.0.0] — 2026-12-22

### Added
- A plan for the things you run: appliances with their kW, hours and allowed times, and a car charger that takes what's left. Each shows its times and how much solar covers it, drawn as bars under the chart.
- A likely range from three weather models (best match, ECMWF and GFS) in one request, on the headline, the chart and the week.
- Background use, export limit, grid price and feed-in settings, with a lost-to-the-cap note and a savings line.
- A week list with best days to charge the car and cloudy days.
- Evening mode: after sunset the app opens on tomorrow. A daily log of your inverter's total suggests a tuned performance ratio after three days.
- Dark mode, following the system setting.
- Starting settings from a same-origin JSON file named in `<meta name="pv-preset">`, for hosting the app elsewhere; `data-sw="off"` leaves out the service worker.

### Changed
- Redesigned the dashboard around a headline that says when to run big loads, with spare power now. The chart is now SVG drawn by the app, so Chart.js is gone.
- Split the page into `index.html`, `app.js` and `app.css`, and added a strict Content-Security-Policy: scripts and styles only from the app, network only to Open-Meteo and Photon, no inline code.
- System fonts replace Google Fonts, so the page loads nothing from other sites. Requests to the weather and search services send no cookies or referrer.
- Locations are kept to two decimals (about 1 km), from search as well as GPS, and older saved locations are rounded. Place search now looks for suburbs and towns.
- Neutral first-run defaults (6.6 kW panels, 5 kW inverter). The charging threshold setting is replaced by the car charger load.
- Service worker cache v11: caches only the app's own files; the page, script and styles are network-first.

### Tests
- New unit tests for the plan, multi-model parsing, settings, the log and the preset loader; static checks for the security policy and HTML sinks; browser checks on phone, dark mode and desktop that fail on console errors, policy violations or requests to other sites. A GitHub Actions workflow runs them all, and Dependabot keeps its pinned actions current.

---

## [1.7.0] — 2026-09-16

### Added
- Add an optional “Understand your system” guide inside settings: panel count/wattage calculator, an interactive sunlight formula using the draft setup, and approximate performance-ratio calibration from at least three matching completed days.
- Calculator results update the settings draft; only Save persists them. Calibration keeps the original forecast ratio separate so applying twice cannot compound the adjustment. Invalid inputs and ratios outside the supported range cannot be applied.

### Changed
- Add subtle translucent glass, warm highlights and depth to header controls and the settings sheet, with opaque fallbacks and reduced-transparency support. Keep the compact dashboard and chart legible.
- Bump the service worker cache to v10.

### Tests
- Cover calculator arithmetic, inverter clipping, invalid inputs, calibration bounds, repeated application, draft cancellation and explicit saving; verify existing phone layouts and security checks.

---

## [1.6.2] — 2026-09-16

### Changed
- Give the charging interval its own soft green fill instead of mixing green over amber. Preserve the solar outline, cloud line, and under-curve clipping with a lighter diagonal texture.
- Bump the service worker cache to v9 for the updated chart treatment.

---

## [1.6.1] — 2026-09-16

### Changed
- Warm the palette with sand, copper, and amber, including the summary figures, controls, and settings sheet.
- Replace charging dots with visible lightning-and-duration badges: long windows in green, shorter windows in amber, with today's durations updating as time passes.
- Restore charging highlights underneath the actual solar curve with a subtle diagonal texture.
- Enable chart details by default, shade the area above inverter capacity, and keep the vertical scale tied to the configured inverter across all days.
- Give touch readouts the full chart width while exploring.
- Refresh the sunrise app/header/favicon artwork and add opaque maskable icons. Bump the service worker cache to v8.

### Tests
- Verify that charging highlights never extend above the curve, inverter capacity is visibly shaded, and changing days or hiding details preserves the chart scale.

---

## [1.6.0] — 2026-09-16

### Changed
- Redesign the mobile dashboard with a cream, amber, and muted green palette, larger main figures, 44px header controls, and a compact single-screen layout for common phone sizes.
- Move setup into a modal sheet with a fixed save action, accessible labels, compass directions, inline explanations, and an advanced section. Closing discards unsaved changes.
- Simplify the chart with optional cloud/inverter details and touch, drag, and keyboard readouts.
- Show Today/Tomorrow labels, a separate charging-availability marker, and the actual number of forecast days.
- Replace the old power meter with remaining-today energy and explicitly estimated current power; future days show peak output and time.
- Add a visible refresh button and update age; keep the forecast visible during ordinary refreshes and refresh stale data on return.

### Fixed
- Charging windows use preceding-hour intervals, fractional daylight boundaries, and only upcoming time for today. Window times now agree with their durations.
- Assign midnight hourly samples to the preceding day and integrate partial hours for remaining energy.
- Keep the early-morning forecast visible before the first plotted hour.
- Validate settings before saving, preserve valid zero angles, hide empty presets, and discard outdated search results.
- Clear obsolete advice when a changed setup cannot retrieve a matching forecast.

### Tests
- Add forecast arithmetic and browser regression checks covering phone layouts, chart input, setup, validation, offline fallback, and safe location rendering.
- Bump the service worker cache to v7 for the new app shell and font request.

---

## [1.5.1] — 2026-09-16

### Security
- Render geocoding names, regions, countries, and autocomplete messages as text to prevent cross-site scripting from malicious place labels.
- Add a SHA-384 integrity check for Chart.js in both the page and service worker downloads.
- Scope new offline caches to the app URL, limit caching to app assets and fonts, and preserve unrelated applications' caches during activation.
- Prevent offline responses from being read from unrelated caches, and avoid persisting redirected responses.

### Fixed
- Await each offline navigation fallback so a missing exact URL can correctly fall back to the cached index.

### Tests
- Add security regression checks for malicious place labels, cache isolation, offline behavior, and chart integrity using `node --test tests/security.test.cjs`.

---

## [1.5.0] — 2026-09-05

### Added
- First-run azimuth follows hemisphere (0° south north of the equator, 180° north south of it)
- Chart Rise/Set markers placed between hourly ticks at the real sunrise/sunset minute
- Day cards are buttons with keyboard focus and `aria-pressed`; chart canvas has an accessible name

### Changed
- Settings stay open (gear ring on) until **Update Forecast** — GPS or a place pick no longer hides config
- Chart legend **To now** / **Forecast** (elapsed hours are still the GTI model, not inverter actuals)
- EV charge window uses sunrise–sunset instead of a fixed 06:00–18:00 band
- Offline badge shows cache age; expired cache is kept as a last resort
- Hourly tooltip notes GTI is a preceding-hour average
- Service worker cache bumped to v5; navigations (including GitHub Pages `/pv-forecast/`) are network-first; shell and icons are precached
- `calibrate_pr.py` reads CSVs from `tools/`, refuses LAT/LON 0,0, uses Historical Forecast GTI, joins hour-ending windows, and flags clip from hourly peak

### Fixed
- Installed GitHub Pages clients staying on a stale `index.html` until `CACHE_NAME` was bumped
- Forecast cache reused across location/tilt/azimuth changes; overlapping fetches could paint the previous site
- “Today” / Now marker used the phone clock instead of the site timezone from Open-Meteo
- Sunrise/sunset chart lines never drew (`indexOf` on minute times vs hourly labels)
- Pinch-zoom blocked by `user-scalable=no`

---

## [1.4.0] — 2026-07-28

### Added
- Photon (OpenStreetMap) place search for streets, suburbs, and cities; Open-Meteo geocoding kept as fallback
- Location bias from saved/GPS coordinates when searching
- Autocomplete keyboard navigation (↑/↓/Enter/Escape) and explicit multi-result picker (no silent first-hit commit)
- Soft solar atmospheric background wash and spacing/display CSS tokens
- Power meter with NOW fill and peak tick aligned under Forecast Peak / Peak so far

### Changed
- Estimated kWh promoted to hero metric; Peak/Now as secondary metrics on a shared one-line stats row (mobile + desktop)
- Day cards, chart, and EV strip de-carded; selected day uses warm sun-light wash with amber rail; header sun logo warmed to amber
- Chart: actual vs forecast join without hour gap; quieter cloud fill; sparse axes; mobile kW/Cloud labels moved into legend flanks for a wider plot
- Chart inverter clip labelled **inverter limit** (legend + dashed line)
- EV charge window strip integrated under the chart at full section width
- Location placeholder and Places attribution updated for Photon/OSM
- Chart tooltip surface warmed to match app surfaces; amber glow leftovers unified to `#E8950E`
- Service worker cache bumped to v4; Photon API requests bypass the SW cache

### Removed
- Redundant inverter kW limit caption from the stats meter card (shown on the chart only)

### Fixed
- Full street addresses failing to resolve (Open-Meteo place-name-only API)
- Ambiguous suburb Search auto-picking the wrong country via `count=1` / stale autocomplete cache

---

## [1.3.0] — 2026-03-30

### Added
- Desktop collapsible config panel: defaults to a compact summary card (location name + param summary + Edit button) when settings are already configured; clicking expands to full config; ↑ Collapse button returns to summary; auto-collapses after Update Forecast
- Gear/sliders icon in header replaces the full-width "Configure System" button on mobile — cleaner header with right-aligned control
- Animated ring moved to the header gear icon wrapper (same anti-clockwise ring when no location is set)
- Location name and date shown inline next to "7-Day Outlook" section title on mobile
- Combined info strip: weather description and sunrise/sunset on a single row (was two separate rows)
- MIT LICENSE file added to repository root

### Changed
- Default system parameters updated: array 10 kW, inverter 8 kW, tilt 22.5°
- Mobile layout reordered using CSS `order`: chart floats to top, followed by info strip, stats, EV card, then config panel
- Config panel repositioned above the chart on mobile, reducing scroll distance to reach settings
- Mobile spacing normalised and reduced throughout for a less cluttered feel
- Service worker updated to v3 with `updateViaCache: 'none'` to ensure the latest SW is always fetched on navigation

### Removed
- Mini bar chart (below 7-day outlook) removed — redundant with day card kWh values
- Full-width "Configure System" button removed — replaced by the header gear icon

---

## [1.2.0] — 2026-03-28

### Added
- Desktop two-column layout at ≥900px: sticky left panel with vertical 7-day card list and always-visible config panel; right column with stats, chart, and EV card
- Chart canvas height increased to 320px on desktop
- Attribution and auto-refresh notice pinned to the bottom of the desktop sidebar
- Animated amber ring on the Configure System button (mobile only) when no location is set — rotates anti-clockwise as a setup prompt, disappears once location is configured
- Default value indicators on config inputs: faint dashed amber underline on any field still at its factory default; `title` tooltip reads "Default value" on hover
- Inline field hints: tapping the `i` icon next to Array, Inverter, Perf. Ratio, Tilt, Azimuth, and EV Threshold reveals a one-line explanation; hover shows a native tooltip on desktop
- Space Grotesk added as the font for stat card values
- EV charge window now shown with diagonal green hatching fill on the chart for clearer visual separation
- Estimated stat card caption line now includes yield quality indicator: `kWh ▲ great day`, `kWh · fair day`, or `kWh ▼ low yield`
- Stat card unit labels (kW) for Peak and Now now coloured to match their value, consistent with the Estimated card

### Changed
- Amber accent colour deepened from `#F5A623` to `#E8950E` for improved contrast on white (applies to both mobile and desktop)
- Surface whites warmed from `#FFFFFF` to `#FEFCF8` for visual consistency with the app background
- Cloud grey shifted from `#B0BEC5` to `#90A4AE` to align CSS variable with the chart's existing cloud colour
- Config panel repositioned above the chart on mobile, reducing scroll distance to reach settings
- Mini bar chart hidden on desktop (redundant with the vertical card list)
- Location name shown in header subtitle on desktop; hidden from section title to avoid duplication
- Day card kWh badges softened: muted fill backgrounds, weight 500, desaturated text colours (Option C)
- Stat card values switched to Space Grotesk at 19px/500 weight for a cleaner, less technical feel
- Red EV badge and stat colours made slightly more saturated (`#BE3D28`) for legibility
- Chart legend label updated from "Output" to "PV Output"

### Fixed
- *(nothing)*

---

## [1.1.0] — 2026-03-25

### Added
- Chart "Now" marker: single orange dot interpolated to the exact current time on the output curve, with a fine dotted crosshair to both axes
- EV-quality colour coding on day cards: kWh badge is green (>2h window), amber (1–2h), or red (no window)
- EV charge window box now reflects window quality: green (>2h), amber (1–2h), red (none)
- Estimated kWh stat card colour matches EV window quality (green / amber / red)

### Changed
- Peak kW stat card colour changed from blue to orange, consistent with other solar output values

### Fixed
- Chart EV window fill was invisible for 1-hour windows (single isolated data point); endpoint now included so the area always renders
- EV window threshold comparison now uses the same 1dp rounding as the tooltip display, preventing values shown as e.g. `6.0kW` from being incorrectly excluded from the window

---

## [1.0.0] — 2025-03-24 · First Stable Release

### Added
- Initial PWA with 7-day solar forecast
- EV charge window detection
- Hourly chart with cloud cover overlay

### Changed
- *(nothing)*

### Fixed
- *(nothing)*
