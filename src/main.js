import graph from "./data/hospital-second-floor.json";
import {
  buildDirections,
  estimateWalkMinutes,
  findRoute,
  searchDestinations,
} from "./navigation.js";
import { QrCheckpointPositioningProvider } from "./positioning.js";
import { loadSavedState, saveState } from "./storage.js";
import { renderMap, setupMapControls } from "./map.js";
import brandLogoUrl from "./assets/vaidyamritam-navigo-logo.png";
import "./styles.css";

const app = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");
const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
const state = loadSavedState(graph);
const positioning = new QrCheckpointPositioningProvider();
import { registerPlugin } from "@capacitor/core";

const WifiScanner = registerPlugin("WifiScanner");
let wifiScanDebugOutput = "";
let wifiScanBusy = false;

async function runTestWifiScan() {
  if (wifiScanBusy) return;
  wifiScanBusy = true;
  wifiScanDebugOutput = "Scanning Wi-Fi...";
  renderApp();

  try {
    const res = await WifiScanner.scan();
    wifiScanDebugOutput = JSON.stringify(res, null, 2);
  } catch (err) {
    wifiScanDebugOutput = `Scan error: ${err?.message || String(err)}`;
  } finally {
    wifiScanBusy = false;
    renderApp();
  }
}
let scannerCleanup = null;
let modalToken = null;
let toastTimer = null;

// App-flow state (purely UI navigation, preserves all existing storage/routing logic)
let showSplash = true;
let currentPage = "setup"; // "setup" (Page 1) | "map" (Page 2)

const icons = {
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  nav: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
  route:
    '<circle cx="6" cy="19" r="2.5"/><path d="M8.5 19h8a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="2.5"/>',
  compass:
    '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z"/>',
  pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3M4 16v3a1 1 0 0 0 1 1h3m8 0h3a1 1 0 0 0 1-1v-3M4 12h16"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/>',
  question:
    '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 4.3 1.8c-1.1 1.1-1.9 1.3-1.9 3m0 3h.01"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 20h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

function icon(name, className = "") {
  return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] ?? ""}</svg>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function formatDistance(distanceM) {
  return `${Math.round(distanceM)} m`;
}

function displayNodeId(node) {
  return /^R\d{2}$/.test(node.id)
    ? `r${Number(node.id.slice(1))}`
    : node.id;
}

function displayNodeType(node) {
  if (node.type === "room") return "ROOM";
  if (node.type === "stair") return "STAIRS";
  if (node.type === "washroom") return "WASHROOM";
  if (node.type === "entrance") return "ENTRANCE";
  return "JUNCTION";
}

function locationStatus() {
  if (state.locationSource === "sample") {
    return { label: "Sample route · not live", className: "is-sample" };
  }
  if (state.locationSource === "qr") {
    return { label: "QR checkpoint confirmed", className: "is-confirmed" };
  }
  return { label: "Manually confirmed", className: "is-manual" };
}

function persist() {
  try {
    saveState(state);
  } catch (error) {
    console.error("Could not save your navigation choices.", error);
    showToast("Your browser could not save this location on this device.");
  }
}

function confirmLocation(nodeId, source) {
  if (currentPage === "map" && nodeId === state.destinationId) {
    showToast("Your starting point and destination must be different.");
    return false;
  }
  positioning.confirmCheckpoint(nodeId, source);
  return true;
}

positioning.start((update) => {
  state.currentLocationId = update.nodeId;
  state.locationSource = update.source;
  state.confirmedAt = update.confirmedAt;
  persist();
  renderApp();
});

function renderSearchResults(query) {
  const resultsElement = document.querySelector("#search-results");
  if (!resultsElement) {
    return;
  }

  const matches = searchDestinations(graph, query, 8);
  if (!query.trim()) {
    resultsElement.innerHTML = "";
    resultsElement.hidden = true;
    return;
  }

  resultsElement.hidden = false;
  resultsElement.innerHTML = matches.length
    ? matches
        .map(
          (node) => `
            <button class="search-result" type="button" data-action="select-destination" data-node-id="${node.id}">
              <span class="result-type">${displayNodeType(node)}</span>
              <span class="result-copy"><strong>${escapeHtml(node.name)}</strong><small>${displayNodeId(node)}</small></span>
              ${icon("arrow", "result-arrow")}
            </button>
          `,
        )
        .join("")
    : '<p class="search-empty">No registered locations match that search.</p>';
}

function renderInstructions(directions, route) {
  if (route === undefined) {
    return "";
  }
  if (!route) {
    return `
      <div class="directions-empty">
        <span class="empty-route-mark">${icon("compass")}</span>
        <strong>No walkable route found</strong>
        <p>These map connections may need verification. Choose another location or ask staff.</p>
      </div>
    `;
  }
  if (!directions.length) {
    return "";
  }
  return `<ol class="direction-list">${directions
    .map(
      (step, index) => `
        <li class="direction-step">
          <span class="step-index">${String(index + 1).padStart(2, "0")}</span>
          <span class="step-content"><strong>${escapeHtml(step.title)}</strong><small>${escapeHtml(step.detail)}</small></span>
        </li>
      `,
    )
    .join("")}</ol>`;
}

function focusRouteInSvg(svg) {
  if (!svg) {
    return;
  }
  const targets = svg.querySelectorAll(".route-line, .is-start, .is-destination");
  if (!targets.length) {
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  targets.forEach((el) => {
    try {
      const box = el.getBBox();
      if (box.width >= 0 && box.height >= 0) {
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.width);
        maxY = Math.max(maxY, box.y + box.height);
      }
    } catch {
      // Ignore elements not measurable
    }
  });

  if (!Number.isFinite(minX)) {
    return;
  }

  const padding = 95;
  const x = Math.max(0, minX - padding);
  const y = Math.max(0, minY - padding);
  const width = Math.min(graph.mapCoordinateSystem.width - x, Math.max(220, maxX - minX + padding * 2));
  const height = Math.min(graph.mapCoordinateSystem.height - y, Math.max(280, maxY - minY + padding * 2));

  svg.setAttribute("viewBox", `${x.toFixed(1)} ${y.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`);
}

function renderSplashMarkup() {
  if (!showSplash) {
    return "";
  }
  return `
    <div class="splash-screen" id="splash-screen" aria-hidden="true">
      <div class="splash-content">
        <img class="splash-logo" src="${brandLogoUrl}" alt="VaidyAmritam NAVIGO" />
        <strong>VAIDYAMRITAM NAVIGO</strong>
        <span>Smart Indoor Navigation System</span>
      </div>
    </div>
  `;
}

function renderSetupPage(current, destination, status, destinationLabel, confirmedTime) {
  const endpointsMatch = destination?.id === current.id;
  return `
    <main class="setup-page">
      <section class="setup-hero">
        <div class="eyebrow"><span class="eyebrow-line"></span> INSTITUTIONAL WAYFINDING · LEVEL 02</div>
        <h1>Find your way.<br><em>We'll draw the line.</em></h1>
        <p class="intro-copy">Confirm where you are and pick your destination to launch live indoor navigation.</p>
      </section>

      <div class="setup-grid">
        <section class="location-card setup-card">
          <div class="section-heading">
            <span class="section-number">01</span>
            <div><h2>Your current point</h2><p>Scan a junction QR or choose manually</p></div>
          </div>

          <div class="location-card-top setup-location-box">
            <div class="location-icon">${icon("pin")}</div>
            <div class="location-info">
              <span class="micro-label">STARTING CHECKPOINT</span>
              <strong>${escapeHtml(current.name)}</strong>
              <small>${displayNodeId(current)}${confirmedTime ? ` · checked ${confirmedTime}` : ""}</small>
            </div>
            <span class="location-status ${status.className}"><span></span>${status.label}</span>
          </div>

          <div class="location-actions">
            <button class="button button-dark" type="button" data-action="scan">
              ${icon("scan")} Scan a junction QR
            </button>
            <button class="button button-quiet" type="button" data-action="manual-location">Select manually</button>
          </div>
          <p class="location-note">Scanning a posted QR code locks in your exact junction before routing.</p>
          <div class="location-actions" style="margin-top: 8px;">
         <button class="button button-quiet" type="button" data-action="test-wifi-scan" ${wifiScanBusy ? "disabled" : ""}>
           ${wifiScanBusy ? "Scanning..." : "Test Wi-Fi Scan"}
         </button>
       </div>
       ${wifiScanDebugOutput ? `<pre style="max-height: 180px; overflow: auto; font-size: 11px; background: #f4f5f7; padding: 8px; border-radius: 6px; margin-top: 8px;">${escapeHtml(wifiScanDebugOutput)}</pre>` : ""}
          ${current.verificationNote ? `<p class="location-note entrance-caveat">${escapeHtml(current.verificationNote)}</p>` : ""}
        </section>

        <section class="location-card setup-card">
          <div class="section-heading">
            <span class="section-number">02</span>
            <div><h2>Where to?</h2><p>Room number, lab, or department</p></div>
          </div>

          <div class="search-wrap">
            <label class="search-box" for="destination-search">
              ${icon("search")}
              <input id="destination-search" type="search" autocomplete="off" placeholder="Try &quot;N-205A&quot; or &quot;Physics lab&quot;" aria-label="Search destinations" />
              <kbd>⌕</kbd>
            </label>
            <div id="search-results" class="search-results" hidden></div>
          </div>

          <div class="quick-picks">
            <div class="quick-picks-label">QUICK FINDS <span>·</span> popular on this floor</div>
            <div class="quick-pick-list">
              ${
                state.recentDestinationIds.length
                  ? `<div class="recent-picks"><span class="recent-picks-label">RECENT</span>${state.recentDestinationIds
                      .map((id) => {
                        const node = nodesById.get(id);
                        return `<button type="button" class="recent-pick" data-action="select-destination" data-node-id="${node.id}">${escapeHtml(node.name)}</button>`;
                      })
                      .join("")}</div>`
                  : ""
              }
              ${["R10", "R14", "R46", "R60"]
                .map((id) => {
                  const node = nodesById.get(id);
                  return `<button type="button" class="quick-pick ${state.destinationId === id ? "is-selected" : ""}" data-action="select-destination" data-node-id="${id}"><span>${displayNodeId(node)}</span>${escapeHtml(node.name)}</button>`;
                })
                .join("")}
            </div>
          </div>

          <div class="setup-launch">
            ${endpointsMatch ? `<p class="route-conflict-warning" role="alert">Your starting point and destination are the same. Change one before viewing the route.</p>` : ""}
            ${
              destination
                ? `<div class="setup-selected-dest"><span class="destination-dot"></span><span><small>SELECTED DESTINATION</small><strong>${destinationLabel}</strong></span></div>`
                : ""
            }
            <button class="button button-dark setup-go-btn" type="button" data-action="go-map" ${destination && !endpointsMatch ? "" : "disabled"}>
              ${icon("nav")} ${endpointsMatch ? "Choose a different start or destination" : destination ? `Navigate to ${destinationLabel}` : "Choose a destination to view route"}
            </button>
          </div>
        </section>
      </div>
    </main>
  `;
}

function renderMapPage(current, destination, route, directions, status, destinationLabel, routeSummary) {
  return `
    <main class="nav-page">
      <div class="nav-subbar">
        <button class="button button-quiet back-btn" type="button" data-action="go-setup">
          ${icon("back")} Change Route
        </button>
        <div class="nav-trip-pill">
          <span class="trip-point"><strong>FROM:</strong> ${escapeHtml(current.name)}</span>
          <span class="trip-arrow">→</span>
          <span class="trip-point"><strong>TO:</strong> ${destinationLabel}</span>
          <span class="route-badge">${routeSummary}</span>
        </div>
        <div class="nav-subbar-actions">
          <button class="button button-dark" type="button" data-action="scan">${icon("scan")} Scan next QR</button>
          <button class="qr-admin-button" type="button" data-action="qr-admin">${icon("download")} QR studio</button>
        </div>
      </div>

      <div class="workspace nav-workspace">
        <section class="map-column" aria-label="Second floor map">
          <div class="map-card">
            <div class="map-card-top">
              <div class="map-map-title"><span class="map-compass">${icon("compass")}</span><span>ROUTE MAP · SECOND FLOOR<small>Auto-focused on your path · drag to pan or +/- to zoom</small></span></div>
              <div class="map-controls" aria-label="Map controls">
                <button type="button" data-map-zoom="in" aria-label="Zoom in">+</button>
                <button type="button" data-map-zoom="out" aria-label="Zoom out">−</button>
                <button type="button" data-map-reset aria-label="Reset map view">${icon("compass")}</button>
              </div>
            </div>
            <div class="map-frame" id="map-frame">
              <svg id="floor-map" class="floor-map" viewBox="0 0 ${graph.mapCoordinateSystem.width} ${graph.mapCoordinateSystem.height}" role="img" aria-label="Floor map showing the route from ${escapeHtml(current.name)} to ${destinationLabel}" preserveAspectRatio="xMidYMid meet"></svg>
              <div class="map-orientation"><span>N</span><i></i></div>
            </div>
            <div class="map-legend">
              <span><i class="legend-current"></i> LAST CONFIRMED</span>
              <span><i class="legend-route"></i> WALKABLE ROUTE</span>
              <span><i class="legend-destination"></i> DESTINATION</span>
            </div>
            <div class="map-footnote"><span>MAP SOURCE</span><p>Supplied second-floor plan · route lengths are approximate, not a surveyed measurement.</p></div>
          </div>
        </section>

        <section class="guide-column" aria-label="Turn-by-turn directions">
          <section class="route-card nav-directions-card" aria-live="polite">
            <div class="route-card-top">
              <div class="route-heading">
                <span class="section-number">${icon("route")}</span>
                <div><h2>Turn-by-turn route</h2><p>${routeSummary}</p></div>
              </div>
              <span class="location-status ${status.className}"><span></span>${status.label}</span>
            </div>
            <div class="route-destination">
              <span class="destination-dot"></span>
              <span><small>DESTINATION</small><strong>${destinationLabel}</strong></span>
              ${destination ? `<button type="button" class="clear-destination" data-action="clear-destination" aria-label="Clear destination">${icon("close")}</button>` : ""}
            </div>
            ${route ? renderInstructions(directions, route) : renderInstructions([], destination ? null : undefined)}
            <p class="distance-caveat">${escapeHtml(graph.distanceNote)}${route?.edges.some((edge) => edge.kind === "entrance-access") ? " The entrance-at-J01 placement is user-specified and must be checked on site." : ""}</p>
          </section>

          <div class="positioning-note">${icon("pin")}<span><strong>Walking?</strong> Scan the next junction QR along your path to refresh your live route.</span></div>
        </section>
      </div>
    </main>
  `;
}

function renderApp() {
  const current = nodesById.get(state.currentLocationId);
  const destination = state.destinationId ? nodesById.get(state.destinationId) : null;
  const showMapPage =
    currentPage === "map" && destination && current.id !== destination.id;
  const route = destination
    ? findRoute(graph, state.currentLocationId, destination.id)
    : null;
  const directions = route ? buildDirections(graph, route) : [];
  const status = locationStatus();
  const destinationLabel = destination
    ? escapeHtml(destination.name)
    : "Choose a destination";
  const routeSummary = route
    ? `${formatDistance(route.distanceM)} · ${estimateWalkMinutes(route.distanceM)} min walk`
    : route === null && destination
      ? "No route through the registered corridors"
      : "Search for a room to plan a route";
  const confirmedTime =
    state.locationSource !== "sample" && state.confirmedAt
      ? new Date(state.confirmedAt).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })
      : null;

  app.innerHTML = `
    ${renderSplashMarkup()}
    <div class="app-shell">
      <header class="topbar">
        <a class="brand" href="/" aria-label="VaidyAmritam Navigo home">
          <span class="brand-logo-wrap">
            <img class="brand-logo" src="${brandLogoUrl}" alt="VaidyAmritam NAVIGO logo" width="44" height="44" />
          </span>
          <span class="brand-copy">
            <strong>VAIDYAMRITAM NAVIGO</strong>
            <small>Smart Indoor Navigation System</small>
          </span>
        </a>
        <div class="topbar-right">
          <span class="floor-chip"><span class="floor-chip-dot"></span> LEVEL 02 <i></i> SECOND FLOOR</span>
          <span class="connection-chip" id="connection-chip" aria-live="polite"></span>
          <button class="icon-button help-button" type="button" data-action="help" aria-label="Help">${icon("question")}</button>
        </div>
      </header>

      ${
        showMapPage
          ? renderMapPage(current, destination, route, directions, status, destinationLabel, routeSummary)
          : renderSetupPage(current, destination, status, destinationLabel, confirmedTime)
      }

      <footer class="footer"><span>VAIDYAMRITAM NAVIGO <i>·</i> SMART INDOOR NAVIGATION SYSTEM</span><span>Second Floor · Institutional Wayfinding</span><button type="button" data-action="help">How this works</button></footer>
    </div>
  `;

  updateConnectionStatus();

  if (showMapPage) {
    const svg = document.querySelector("#floor-map");
    renderMap(svg, graph, route, state.currentLocationId, state.destinationId);
    setupMapControls(
      document.querySelector("#map-frame"),
      svg,
      graph.mapCoordinateSystem,
    );
    requestAnimationFrame(() => focusRouteInSvg(svg));
  }
}

if (showSplash) {
  setTimeout(() => {
    const splash = document.querySelector("#splash-screen");
    if (splash) {
      splash.classList.add("is-leaving");
      setTimeout(() => {
        showSplash = false;
        splash.remove();
      }, 650);
    } else {
      showSplash = false;
    }
  }, 1150);
}

async function openScanModal() {
  const content = `
    <h2>${icon("scan")} Scan a junction QR</h2>
    <p class="modal-copy">Point your camera at a posted junction or room QR code to confirm your current location.</p>
    <div id="qr-reader" class="qr-reader"></div>
    <p id="qr-scanner-feedback" class="scanner-feedback">Starting camera...</p>
    <div class="qr-image-option">
      <label class="button button-quiet" for="qr-image-input">Upload QR image</label>
      <input id="qr-image-input" class="qr-image-input" type="file" accept="image/*" />
      <span>Or select a saved QR photo</span>
    </div>
    <p id="qr-image-feedback" class="scanner-feedback"></p>
    <div id="qr-file-reader" class="qr-file-reader"></div>
    <p class="camera-permission-note">Live camera scanning requires HTTPS or localhost. If camera access is blocked, use Upload QR image above.</p>
  `;
  openModal(content);
  const token = modalToken;
  const feedback = document.querySelector("#qr-scanner-feedback");

  try {
    const { startQrScanner } = await import("./qr-scanner.js");
    if (modalToken !== token) {
      return;
    }

    const cleanup = await startQrScanner(
      "qr-reader",
      graph,
      (node) => {
        if (modalToken !== token) {
          return;
        }
        if (!confirmLocation(node.id, "qr")) {
          return;
        }
        scannerCleanup = null;
        showToast(`Location confirmed at ${displayNodeId(node)} · ${node.name}`);
        void closeModal();
      },
      (error) => {
        if (modalToken === token && feedback) {
          feedback.textContent = error.message || "Unrecognized QR code for this floor.";
          feedback.classList.add("is-error");
        }
      },
    );

    if (modalToken !== token) {
      await cleanup();
      return;
    }

    scannerCleanup = cleanup;
    if (feedback) {
      feedback.textContent = "Point your camera at a junction or room QR code.";
      feedback.classList.remove("is-error");
    }
  } catch (error) {
    console.error("Could not start QR camera scanner.", error);
    if (modalToken === token && feedback) {
      feedback.textContent =
        "Camera unavailable or permission denied. You can upload a QR image below instead.";
      feedback.classList.add("is-error");
    }
  }
}

function openHelp() {
  const content = `
    <h2>${icon("compass")} How it works</h2>
    <div class="help-steps">
      <div>
        <span>1</span>
        <p>Your <strong>last confirmed point</strong> shows where you are. Start with the sample route or scan a junction QR to confirm your real position.</p>
      </div>
      <div>
        <span>2</span>
        <p>Search or tap a <strong>quick pick</strong> to set a destination. The route is calculated along the blue walkable corridors.</p>
      </div>
      <div>
        <span>3</span>
        <p>The <strong>route map</strong> shows your path in glowing navigation blue with START and DESTINATION markers. Drag to pan, scroll or press +/- to zoom.</p>
      </div>
      <div>
        <span>4</span>
        <p>As you walk, <strong>scan the next junction QR</strong> to refresh your location and recalculate. Position is only updated at checkpoints, not continuously.</p>
      </div>
      <div>
        <span>5</span>
        <p>Use <strong>QR Studio</strong> to generate printable QR codes for all ${graph.nodes.length} registered locations. Works offline after first load.</p>
      </div>
    </div>
    <div class="help-warning">
      ${icon("question")} <strong>Important:</strong> Routes follow the blue paths on the supplied plan. Distances and short node-to-corridor access links are approximate, not survey measurements. Verify them on site before operational use. The Main Entrance is placed at J01 per user instruction—this must be verified on site.
    </div>
  `;
  openModal(content);
}

function openQrStudio() {
  const content = `
    <h2>${icon("download")} QR Studio</h2>
    <p class="modal-copy">Generate printable QR code packs for all ${graph.nodes.length} registered locations on the second floor.</p>
    <div class="qr-pack-summary">
      <span class="qr-pack-count" id="qr-pack-count">${graph.nodes.length}</span>
      <span>
        <strong>Codes in pack</strong>
        <small>PNG files (300 dpi) · one ZIP download</small>
      </span>
    </div>
    <div class="qr-progress" id="qr-progress" hidden><span></span></div>
    <p class="qr-progress-text" id="qr-progress-text"></p>
    <button class="button button-dark modal-primary" type="button" data-action="download-qr-pack">${icon("download")} Generate & Download QR Pack (ZIP)</button>
  `;
  openModal(content);
}

function openManualLocationModal() {
  const locationGroups = [
    ["Rooms and places · r1–r60", (node) => node.type === "room"],
    ["Stairs · r61–r69", (node) => node.type === "stair"],
    ["Washrooms · r70–r73", (node) => node.type === "washroom"],
    ["Junctions", (node) => node.type === "junction"],
    ["Entrance", (node) => node.type === "entrance"],
  ];
  const options = locationGroups
    .map(([label, matches]) => {
      const groupOptions = [...nodesById.values()]
        .filter(matches)
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((node) => `<option value="${node.id}">${displayNodeId(node)} — ${escapeHtml(node.name)}</option>`)
        .join("");
      return groupOptions ? `<optgroup label="${label}">${groupOptions}</optgroup>` : "";
    })
    .join("");
  const content = `
    <h2>${icon("pin")} Update Location Manually</h2>
    <p class="modal-copy">Select your current location from the updated room, stair, washroom, and junction register.</p>
    <label class="field-label" for="manual-location-select">Choose location</label>
    <select id="manual-location-select" class="modal-select" aria-label="Select current location">
      <option value="" disabled selected>— Search or scroll —</option>
      ${options}
    </select>
    <button class="button button-dark modal-primary" type="button" data-action="confirm-manual-location" disabled>Confirm Location</button>
  `;
  openModal(content);
  const select = document.querySelector("#manual-location-select");
  const btn = document.querySelector("[data-action=confirm-manual-location]");
  select.addEventListener("change", () => {
    btn.disabled = !select.value;
  });
}

function downloadQrPack(button) {
  const progress = document.querySelector("#qr-progress");
  const progressText = document.querySelector("#qr-progress-text");
  const bar = progress?.querySelector("span");
  const countEl = document.querySelector("#qr-pack-count");
  const total = graph.nodes.length;
  let completed = 0;

  progress.hidden = false;
  progressText.textContent = "Generating QR codes...";
  button.disabled = true;

  import("./qr-generator.js").then(({ generateQrPack }) => {
    const interval = setInterval(() => {
      completed = Math.min(completed + Math.random() * 5, total - 1);
      if (bar) bar.style.width = `${(completed / total) * 100}%`;
      progressText.textContent = `Generating ${Math.round(completed)} / ${total}...`;
    }, 60);

    generateQrPack(graph)
      .then((blob) => {
        clearInterval(interval);
        if (bar) bar.style.width = "100%";
        progressText.textContent = "Preparing download...";
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "second-floor-qr-pack.zip";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        progressText.textContent = "Download complete.";
        progress.hidden = true;
        button.disabled = false;
      })
      .catch((error) => {
        clearInterval(interval);
        console.error("Could not generate QR pack.", error);
        progressText.textContent = `Error: ${error.message}`;
        progressText.style.color = "var(--navy)";
        button.disabled = false;
      });
  });
}

function openModal(content) {
  const token = ++modalToken;
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-action="backdrop-close">
      <div class="modal-card">
        <button class="modal-close" type="button" data-action="close-modal" aria-label="Close">${icon("close")}</button>
        <div class="modal-eyebrow">VAIDYAMRITAM NAVIGO · SECOND FLOOR</div>
        ${content}
      </div>
    </div>
  `;
  document.body.style.overflow = "hidden";
}

async function closeModal() {
  const cleanup = scannerCleanup;
  scannerCleanup = null;
  modalToken = null;
  if (modalRoot.firstElementChild) {
    modalRoot.firstElementChild.style.display = "none";
  }
  document.body.style.overflow = "";
  if (cleanup) {
    try {
      await cleanup();
    } catch (error) {
      console.error("Could not stop the QR camera scanner.", error);
    }
  }
  if (modalToken === null) {
    modalRoot.innerHTML = "";
  }
}

function showToast(message) {
  if (toastTimer) clearTimeout(toastTimer);
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.innerHTML = `${icon("nav")}<span>${escapeHtml(message)}</span>`;
  toastRoot.appendChild(toast);
  toastTimer = setTimeout(() => {
    toast.remove();
  }, 4000);
}

function selectDestination(nodeId) {
  if (!nodesById.has(nodeId)) return;
  state.destinationId = nodeId;
  if (!state.recentDestinationIds.includes(nodeId)) {
    state.recentDestinationIds.unshift(nodeId);
    if (state.recentDestinationIds.length > 5) state.recentDestinationIds.pop();
  }
  persist();
  renderApp();
}

document.addEventListener("click", (event) => {
  const actionElement = event.target.closest("[data-action]");
  if (!actionElement) return;
  const action = actionElement.dataset.action;
  const nodeId = actionElement.dataset.nodeId;
  if (action === "scan") {
    void openScanModal();
    } else if (action === "test-wifi-scan") {
    void runTestWifiScan();
  } else if (action === "manual-location") {
    openManualLocationModal();
  } else if (action === "help") {
    void openHelp();
  } else if (action === "qr-admin") {
    void openQrStudio();
  } else if (action === "select-destination") {
    selectDestination(nodeId);
  } else if (action === "go-map") {
    if (state.destinationId && state.currentLocationId !== state.destinationId) {
      currentPage = "map";
      renderApp();
    } else if (state.destinationId) {
      showToast("Your starting point and destination must be different.");
    }
  } else if (action === "go-setup") {
    currentPage = "setup";
    renderApp();
  } else if (action === "clear-destination") {
    state.destinationId = null;
    currentPage = "setup";
    persist();
    renderApp();
  } else if (action === "close-modal") {
    void closeModal();
  } else if (action === "backdrop-close" && event.target === actionElement) {
    void closeModal();
  } else if (action === "confirm-manual-location") {
    const select = document.querySelector("#manual-location-select");
    if (select?.value && nodesById.has(select.value)) {
      const node = nodesById.get(select.value);
      if (!confirmLocation(node.id, "manual")) return;
      showToast(`Location set to ${displayNodeId(node)} · ${node.name}`);
      void closeModal();
    }
  } else if (action === "download-qr-pack") {
    void downloadQrPack(actionElement);
  }
});

document.addEventListener("input", (event) => {
  if (event.target.id === "destination-search") {
    renderSearchResults(event.target.value);
  }
});

document.addEventListener("change", async (event) => {
  if (event.target.id !== "qr-image-input" || !event.target.files?.[0]) {
    return;
  }

  const imageFile = event.target.files[0];
  const token = modalToken;
  const input = event.target;
  const feedback = document.querySelector("#qr-image-feedback");
  input.disabled = true;
  feedback.textContent = "Reading QR image...";
  feedback.classList.remove("is-error");

  try {
    if (scannerCleanup) {
      const cleanup = scannerCleanup;
      scannerCleanup = null;
      await cleanup();
    }

    const { scanQrImage } = await import("./qr-scanner.js");
    const node = await scanQrImage("qr-file-reader", imageFile, graph);
    if (modalToken !== token) {
      return;
    }
    if (!confirmLocation(node.id, "qr")) {
      return;
    }
    showToast(`Location confirmed at ${displayNodeId(node)} · ${node.name}`);
    void closeModal();
  } catch (error) {
    console.error("Could not read the selected QR image.", error);
    if (modalToken === token && feedback) {
      feedback.textContent = `${error.message} Choose another image, or close and reopen the scanner to use the camera.`;
      feedback.classList.add("is-error");
    }
  } finally {
    if (modalToken === token && input.isConnected) {
      input.disabled = false;
      input.value = "";
    }
  }
});

document.addEventListener("keydown", (event) => {
  if (event.target.id === "destination-search" && event.key === "Enter") {
    const firstResult = searchDestinations(graph, event.target.value, 1)[0];
    if (firstResult) {
      selectDestination(firstResult.id);
    } else if (event.target.value.trim()) {
      renderSearchResults(event.target.value);
    }
  }
  if (event.key === "Escape" && modalRoot.firstElementChild) {
    void closeModal();
  }
});

renderApp();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("/sw.js").catch((error) => {
    console.error("Could not register the offline app shell.", error);
  });
}

function updateConnectionStatus() {
  const chip = document.querySelector("#connection-chip");
  if (!chip) {
    return;
  }
  const hasOfflineCopy = Boolean(navigator.serviceWorker?.controller);
  const label = navigator.onLine
    ? "ONLINE"
    : hasOfflineCopy
      ? "OFFLINE · SAVED"
      : "OFFLINE · KEEP OPEN";
  chip.className = `connection-chip ${navigator.onLine ? "is-online" : "is-offline"}`;
  chip.textContent = label;
}

window.addEventListener("online", updateConnectionStatus);
window.addEventListener("offline", updateConnectionStatus);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("controllerchange", updateConnectionStatus);
}
updateConnectionStatus();