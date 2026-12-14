# 2ndfloor_navigation

## Second-floor indoor wayfinding

A mobile-friendly indoor wayfinding app that combines the VaidyAmritam NAVIGO interface with the supplied **floor2_final.pdf** map and **node_table.pdf** location register. It uses Vite, JavaScript modules, and a responsive installable web app.

## Run it

1. Install Node.js 20 or newer.
2. In this directory, run `npm install`.
3. Run `npm run dev` and open the local URL Vite prints.
4. Run `npm test` for the navigation and QR validation tests.
5. Run `npm run build` to generate the graph JSON and production files in `dist/`.

The app opens with a clearly labelled sample route from **Main Entrance (co-located with J01)** to r10 (N-205A EEE PG Lab). Scan a registered QR checkpoint or use **Select manually** to confirm a real starting location.

## Offline and location behaviour

- **Offline:** install/open the production app once while online so its service worker can cache the app shell, floor plan, graph, Wi-Fi fingerprints, styles, and QR libraries. After that, route search, map, saved checkpoint, and QR-code generation work offline. `npm run dev` is for development and does not register the production service worker; use `npm run build` and `npm run preview` to test the installable/offline build. Camera QR scanning needs browser camera permission and a secure origin (HTTPS, or localhost); the camera can work without internet once the app is installed and available offline.
- **QR location:** scans can confirm IDs registered in this floor's graph (`MAIN_ENTRANCE`, `J01`–`J22`, and `R01`–`R73`), in plain-ID or JSON form. The entrance is co-located at J01 per the user's instruction, linked by a zero-distance edge, and flagged for on-site verification. In the interface, place IDs are shown as r1–r73 to match the supplied node table.
- **Wi-Fi location:** on Android, one-shot and continuous foreground modes compare fresh BSSID/RSSI scans with saved junction fingerprints. Continuous mode requests scans about every 10 seconds while enabled and pauses while the app is backgrounded. Confident continuous matches still require two consistent scans. Weak or ambiguous results display a candidate and wait for the user to confirm or correct the junction; only then does the app update and learn from that scan. Android may throttle scans; cached readings are ignored, so actual updates may take longer. The supplied spreadsheet has readings for 16 junctions; J07, J14, and J17–J20 have no readings yet.
- **Wi-Fi training:** open **Wi-Fi training** from the setup screen, add junction-to-junction routes, then walk each route five times and confirm every listed junction before capturing its scan. Training readings and user-confirmed weak/ambiguous scans are stored only on the device and supplement local matching. A separate fresh test records per-junction accuracy without adding its scans to training. Additional training walks and fresh tests can be run as needed; use **Export local training data** to save the labeled scans for review.
- **Same-laptop QR demo:** open **QR Studio**, generate the ZIP, extract it, then choose **Scan a junction QR → Choose a QR image** and select `MAIN_ENTRANCE-main-entrance.png` (or any registered PNG). This scans the image file, so you do not need another device or a webcam for the demo.
- **Live tracking:** there is no continuous live positioning hardware in this prototype. Wi-Fi scans give a single fingerprint-based estimate and QR scans give a single checkpoint; scan again or use manual selection to refresh your location.

## What works

- A* shortest routes constrained to the blue walkable centerlines traced from the supplied plan, including room-to-room routes and recalculation from a new checkpoint.
- Search by table ID (r1–r73), room number/name, department, facility, or junction.
- The updated second-floor plan as the map background, with the route's actual corridor geometry, start/destination markers, zoom, and pan.
- Directions generated from the selected blue-path route.
- Changing the starting point or destination keeps the app on setup until **Navigate** is selected; identical endpoints show a warning and cannot be launched.
- Camera QR scanning of registered location IDs or JSON payloads; invalid and wrong-floor codes are rejected.
- Android Wi-Fi RSSI fingerprint matching and optional foreground tracking, with ambiguous or weak matches rejected instead of changing the current location.
- QR image-file scanning for laptop demos where the QR is displayed on the same screen as the app.
- Grouped manual checkpoint selection for rooms, stairs, washrooms, and junctions; local persistence; and QR-pack generation for all 96 graph locations.
- A positioning-provider interface for QR, manual, and Wi-Fi location updates.

To scan with a phone camera, serve the app from **HTTPS** (camera access is restricted by browsers to secure contexts); `localhost` is also allowed during local development. If camera access is unavailable, use manual location selection.

## Map data and limitations

`scripts/build-graph.mjs` transcribes r1–r73 from `node_table.pdf` into `src/data/hospital-second-floor.json`. The source map is `floor2_final.pdf`, rendered to `public/floor-plan-second-floor.png`; the blue corridor centerlines are stored in `src/data/walkable-path-mask.json`.

Route search and map rendering use the traced blue paths rather than legacy straight-line corridor connections. Node-to-path links and distances are approximate plan-derived values, **not survey measurements**. Verify all paths, access points, and distances on site before operational use. The Main Entrance connection is user-specified and flagged for verification.

The user selected J01 as the Main Entrance location. `MAIN_ENTRANCE` is included as a separate QR/search node co-located at J01 with a zero-distance link so entrance scans route through the existing graph. This is a user-specified placement, not a feature of the PDF; verify that J01 is the actual entrance on site before operational use. The map contains no verified lift/stair connections from other floors.

## Project layout

- `src/main.js` — screen composition and app interactions.
- `src/navigation.js` — graph validation, blue-path A* routing, destination search, and directions.
- `src/positioning.js` — checkpoint positioning interface for QR, manual, and Wi-Fi location updates.
- `src/wifi-positioning.js` and `src/data/wifi-fingerprints.json` — RSSI fingerprint matching logic and junction calibration data.
- `src/qr-scanner.js`, `src/qr-generator.js`, and `src/location-code.js` — QR scanning, payload validation, and QR ZIP generation.
- `src/map.js` — floor-plan overlay and map zoom/pan.
- `src/data/hospital-second-floor.json` — generated updated node/edge graph and embedded blue-path mask.
- `src/data/walkable-path-mask.json` — source centerline data extracted from the map's blue corridors.
- `scripts/build-graph.mjs` — source transcription and graph JSON generator.
- `tests/navigation.test.js` — focused route, search, graph, and QR tests.
- `tests/wifi-positioning.test.js` — Wi-Fi matching and confidence tests.
