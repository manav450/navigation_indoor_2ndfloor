import graph from "./data/hospital-second-floor.json";
import {
  buildDirections,
  estimateWalkMinutes,
  findRoute,
  searchDestinations,
} from "./navigation.js";
import { CheckpointPositioningProvider } from "./positioning.js";
import { loadSavedState, saveState } from "./storage.js";
import { renderMap, setupMapControls } from "./map.js";
import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  DEFAULT_WIFI_FINGERPRINTS,
  getWifiMatchCandidate,
  getWifiScanResults,
  isConfidentMatchForNextJunction,
  matchWifiFingerprint,
  WifiMatchStabilizer,
} from "./wifi-positioning.js";
import {
  buildWifiFingerprints,
  createWifiLearningState,
  getWifiTrainingProgress,
  loadWifiLearning,
  normalizeWifiScan,
  saveWifiLearning,
  serializeWifiLearning,
} from "./wifi-learning.js";
import {
  createRouteGeometry,
  createStepDetector,
  findNextRouteJunction,
  sliceRouteAtDistance,
} from "./step-navigation.js";
import brandLogoUrl from "./assets/vaidyamritam-navigo-logo.png";
import "./styles.css";

const app = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");
const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
const state = loadSavedState(graph);
const positioning = new CheckpointPositioningProvider();
let wifiLearning = loadWifiLearning();
let wifiFingerprints = buildWifiFingerprints(
  DEFAULT_WIFI_FINGERPRINTS,
  wifiLearning.samples,
);
let stepNavigationStarted = false;
let activeStepNavigation = null;
let stepMotionCleanup = null;
let stepMotionStartToken = 0;
let stepNavigationStatus = "Step tracking starts when you begin this route.";

const WifiScanner = registerPlugin("WifiScanner");
const WIFI_SCAN_INTERVAL_MS = 10_000;
let wifiScanDebugOutput = "";
let wifiScanBusy = false;
let wifiTrackingEnabled = false;
let wifiTrackingStartedForNavigation = false;
let wifiTrackingTimeout = null;
let wifiScanOnResumeRequested = false;
let wifiTrackingStatus = "Wi-Fi tracking is off.";
let pendingWifiSuggestion = null;
const wifiMatchStabilizer = new WifiMatchStabilizer();
let savedMapViewBox = null;
const trainingJunctionIds = graph.nodes
  .filter((node) => node.type === "junction")
  .map((node) => node.id);

function updateWifiTrackingControls() {
  document
    .querySelectorAll('[data-action="toggle-wifi-tracking"]')
    .forEach((button) => {
      button.textContent = wifiTrackingEnabled
        ? "Stop Wi-Fi tracking"
        : "Start Wi-Fi tracking";
      button.setAttribute("aria-pressed", String(wifiTrackingEnabled));
    });

  const locateButton = document.querySelector('[data-action="locate-wifi"]');
  if (locateButton) {
    locateButton.disabled = wifiScanBusy;
    locateButton.textContent = wifiScanBusy
      ? "Scanning..."
      : "Update location once";
  }

  document
    .querySelectorAll("[data-wifi-tracking-status]")
    .forEach((element) => {
      element.textContent = wifiTrackingStatus;
    });
}

function setWifiTrackingStatus(message) {
  wifiTrackingStatus = message;
  updateWifiTrackingControls();
}

function setWifiScanDebugOutput(message) {
  wifiScanDebugOutput = message;
  const output = document.querySelector("#wifi-scan-debug");
  if (output) {
    output.hidden = !message;
    output.textContent = message;
  }
}

function setStepNavigationStatus(message) {
  stepNavigationStatus = message;
  const status = document.querySelector("#step-navigation-status");
  if (status) {
    status.textContent = message;
  }
}

function stopStepMotion() {
  stepMotionStartToken += 1;
  if (stepMotionCleanup) {
    stepMotionCleanup();
    stepMotionCleanup = null;
  }
}

async function startStepMotion() {
  stopStepMotion();
  const token = stepMotionStartToken;
  setStepNavigationStatus("Requesting motion sensor access...");
  try {
    const cleanup = await createStepDetector(
      (stepLengthM) => advanceStepNavigation(stepLengthM),
      setStepNavigationStatus,
    );
    if (token !== stepMotionStartToken || !stepNavigationStarted) {
      cleanup?.();
      return;
    }
    stepMotionCleanup = cleanup;
  } catch (error) {
    console.error("Could not start step-based navigation.", error);
    setStepNavigationStatus(
      `Step tracking unavailable: ${error?.message || String(error)}`,
    );
  }
}

function advanceStepNavigation(stepLengthM) {
  if (
    !stepNavigationStarted ||
    currentPage !== "map" ||
    !activeStepNavigation ||
    activeStepNavigation.progressMeters >=
      activeStepNavigation.geometry.totalDistanceM
  ) {
    return;
  }

  activeStepNavigation.progressMeters = Math.min(
    activeStepNavigation.geometry.totalDistanceM,
    activeStepNavigation.progressMeters + stepLengthM,
  );
  const svg = document.querySelector("#floor-map");
  if (svg) {
    renderMap(
      svg,
      graph,
      activeStepNavigation.route,
      activeStepNavigation.startNodeId,
      activeStepNavigation.destinationId,
      activeStepNavigation.progressMeters,
    );
  }

  const remainingDistanceM = Math.max(
    0,
    activeStepNavigation.route.distanceM -
      activeStepNavigation.progressMeters,
  );
  const summary = `${formatDistance(remainingDistanceM)} · ${estimateWalkMinutes(remainingDistanceM)} min remaining`;
  document
    .querySelectorAll("[data-route-summary]")
    .forEach((element) => {
      element.textContent = summary;
    });

  if (
    activeStepNavigation.progressMeters >=
    activeStepNavigation.geometry.totalDistanceM
  ) {
    setStepNavigationStatus("Estimated arrival at the destination.");
    stopStepMotion();
  }
}

function syncActiveStepNavigation(route, showMapPage) {
  if (!stepNavigationStarted || !showMapPage || !route) {
    if (!showMapPage || !route) {
      activeStepNavigation = null;
      stopStepMotion();
    }
    return;
  }

  const routeKey = `${state.currentLocationId}:${state.destinationId}`;
  if (activeStepNavigation?.routeKey === routeKey) {
    activeStepNavigation.route = route;
    return;
  }

  activeStepNavigation = {
    routeKey,
    route,
    startNodeId: state.currentLocationId,
    destinationId: state.destinationId,
    progressMeters: 0,
    geometry: createRouteGeometry(
      route,
      nodesById,
      graph.mapCoordinateSystem,
      graph.walkablePathMask.metersPerPixel,
      graph.walkablePathMask.width,
      graph.walkablePathMask.height,
    ),
  };
  setStepNavigationStatus("Follow the route; movement is estimated from your steps.");
}

function scheduleNextWifiScan() {
  if (wifiTrackingTimeout !== null) {
    clearTimeout(wifiTrackingTimeout);
    wifiTrackingTimeout = null;
  }
  if (
    !wifiTrackingEnabled ||
    document.hidden ||
    pendingWifiSuggestion ||
    modalToken !== null
  ) {
    return;
  }

  wifiTrackingTimeout = setTimeout(() => {
    wifiTrackingTimeout = null;
    void scanWifiForLocation(true);
  }, WIFI_SCAN_INTERVAL_MS);
}

function startWifiTracking() {
  if (wifiTrackingEnabled) {
    return;
  }

  wifiTrackingEnabled = true;
  setWifiTrackingStatus(
    document.hidden
      ? "Tracking paused while the app is in the background."
      : "Starting Wi-Fi tracking...",
  );
  showToast("Wi-Fi tracking started. Scans run about every 10 seconds.");
  if (!document.hidden) {
    void scanWifiForLocation(true);
  }
}

function stopWifiTracking() {
  wifiTrackingEnabled = false;
  wifiMatchStabilizer.reset();
  wifiScanOnResumeRequested = false;
  if (wifiTrackingTimeout !== null) {
    clearTimeout(wifiTrackingTimeout);
    wifiTrackingTimeout = null;
  }
  setWifiTrackingStatus("Wi-Fi tracking is off.");
  showToast("Wi-Fi tracking stopped.");
}

function toggleWifiTracking() {
  if (wifiTrackingEnabled) {
    stopWifiTracking();
  } else {
    startWifiTracking();
  }
}

function locateWithWifi() {
  const trainingProgress = getWifiTrainingProgress(
    wifiLearning,
    trainingJunctionIds,
  );
  if (trainingProgress.isComplete) {
    showToast("Five-sample training is complete. Start Wi-Fi tracking for live navigation.");
    return;
  }
  void scanWifiForLocation(false);
}

async function scanWifiForLocation(isContinuous = false) {
  if (wifiScanBusy || pendingWifiSuggestion || modalToken !== null) {
    return;
  }
  wifiScanBusy = true;
  if (isContinuous) {
    setWifiTrackingStatus("Scanning for Wi-Fi...");
  } else {
    updateWifiTrackingControls();
  }

  try {
    const res = await WifiScanner.scan();
    if (isContinuous && (!wifiTrackingEnabled || document.hidden)) {
      return;
    }

    const scanResults = getWifiScanResults(res);
    if (res?.fresh === false) {
      wifiMatchStabilizer.reset();
      const freshnessMessage = res.scanRequested
        ? "Android did not return fresh Wi-Fi results."
        : "Android could not start a fresh Wi-Fi scan.";
      if (isContinuous) {
        setWifiTrackingStatus(
          "Waiting for a fresh Wi-Fi scan. Android may throttle scans; tracking will retry.",
        );
      } else {
        showToast(`${freshnessMessage} Wait briefly and try again.`);
      }
      setWifiScanDebugOutput(
        `Detected ${scanResults.length} access points, but cached results were ignored. ${freshnessMessage}\n\n${JSON.stringify(res, null, 2)}`,
      );
      return;
    }

    const activeNavigation =
      currentPage === "map" && stepNavigationStarted
        ? activeStepNavigation
        : null;
    const activePosition = activeNavigation
      ? sliceRouteAtDistance(
          activeNavigation.geometry,
          activeNavigation.progressMeters,
        ).position
      : null;
    const matchOptions =
      activeNavigation && activePosition
        ? {
            currentPosition: activePosition,
            junctions: graph.nodes,
            metersPerMapUnitX:
              activeNavigation.geometry.metersPerMapUnitX,
            metersPerMapUnitY:
              activeNavigation.geometry.metersPerMapUnitY,
            radiusM: 10,
          }
        : undefined;
    const match = matchWifiFingerprint(
      scanResults,
      wifiFingerprints,
      matchOptions,
    );
    const learnedScan = normalizeWifiScan(scanResults);
    if (!learnedScan.length) {
      wifiMatchStabilizer.reset();
      const message =
        "No usable Wi-Fi readings were returned. Check Wi-Fi and Location settings, then retry.";
      setWifiTrackingStatus(message);
      setWifiScanDebugOutput(
        `Detected ${scanResults.length} access points, but none had usable BSSID/RSSI values.\n\n${JSON.stringify(res, null, 2)}`,
      );
      if (!isContinuous) {
        showToast(message);
      }
      return;
    }

    if (stepNavigationStarted && currentPage === "map") {
      const expectedJunction =
        activeNavigation && activePosition
          ? findNextRouteJunction(
              activeNavigation.geometry,
              graph.nodes,
              activeNavigation.progressMeters,
              10,
            )
          : null;
      if (
        isConfidentMatchForNextJunction(match, expectedJunction, 10)
      ) {
        wifiMatchStabilizer.reset();
        if (confirmLocation(expectedJunction.id, "wifi")) {
          setWifiTrackingStatus(
            `Wi-Fi matched the next junction. Snapped to ${displayNodeId(expectedJunction)} and reset step drift.`,
          );
          setStepNavigationStatus(
            `Position recalibrated at ${displayNodeId(expectedJunction)} · ${expectedJunction.name}.`,
          );
          setWifiScanDebugOutput(
            `Detected ${scanResults.length} access points. Snapped to the next route junction ${displayNodeId(expectedJunction)} within 10 m.\n\n${JSON.stringify(res, null, 2)}`,
          );
          showToast(
            `Position snapped to ${displayNodeId(expectedJunction)} · ${expectedJunction.name}.`,
          );
        }
      } else {
        setWifiTrackingStatus(
          expectedJunction
            ? `Step position active. Looking for a confident scan at next junction ${displayNodeId(expectedJunction)}.`
            : "Step position active. No upcoming junction is close enough to snap yet.",
        );
        setWifiScanDebugOutput(
          `Detected ${scanResults.length} access points. Active navigation does not prompt for uncertain Wi-Fi matches.\n\n${JSON.stringify(res, null, 2)}`,
        );
      }
      return;
    }

    const candidateMatch = getWifiMatchCandidate(match);
    if (!isContinuous) {
      wifiMatchStabilizer.reset();
    } else if (match.status === "matched") {
      const stability = wifiMatchStabilizer.observe(match);
      const candidate = nodesById.get(match.junctionId);
      if (stability.status === "pending") {
        setWifiTrackingStatus(
          `Strong Wi-Fi match at ${displayNodeId(candidate)}. Checking the next fresh scan before updating location.`,
        );
        setWifiScanDebugOutput(
          `Detected ${scanResults.length} access points. Strong candidate ${displayNodeId(candidate)}; waiting for a second consecutive fresh match.\n\n${JSON.stringify(res, null, 2)}`,
        );
        return;
      }

      if (stability.newlyConfirmed && candidate?.type === "junction") {
        confirmLocation(candidate.id, "wifi");
        setWifiTrackingStatus(
          `Wi-Fi location updated to ${displayNodeId(candidate)} after two consecutive strong scans.`,
        );
        setWifiScanDebugOutput(
          `Detected ${scanResults.length} access points. Updated to ${displayNodeId(candidate)} after two consecutive strong matches.\n\n${JSON.stringify(res, null, 2)}`,
        );
        showToast(
          `Wi-Fi location updated to ${displayNodeId(candidate)} after two strong scans.`,
        );
        return;
      }

      if (stability.status === "confirmed") {
        setWifiTrackingStatus(
          `Wi-Fi tracking continues at ${displayNodeId(candidate)}.`,
        );
        return;
      }
    } else {
      wifiMatchStabilizer.reset();
    }

    pendingWifiSuggestion = {
      scanResults: learnedScan,
      match,
      candidateMatch,
    };
    const candidate = candidateMatch
      ? nodesById.get(candidateMatch.junctionId)
      : null;
    const secondCandidate =
      match.status === "unmatched" && match.secondBest
        ? nodesById.get(match.secondBest.junctionId)
        : null;
    const matchSummary = candidate
      ? match.status === "matched"
        ? `Suggestion: ${displayNodeId(candidate)} · ${candidate.name} (score ${match.scoreDb.toFixed(1)} dB); waiting for confirmation.`
        : match.reason === "ambiguous" && secondCandidate
          ? `Ambiguous suggestion: ${displayNodeId(candidate)} or ${displayNodeId(secondCandidate)}; waiting for confirmation.`
          : `Weak suggestion: ${displayNodeId(candidate)}; waiting for confirmation.`
      : "No saved junction matches this scan; waiting for you to choose the actual junction.";
    setWifiTrackingStatus(
      candidate
        ? `Wi-Fi suggests ${displayNodeId(candidate)}. Confirm or correct your location.`
        : "No Wi-Fi location candidate; choose your actual junction to confirm and teach the app.",
    );
    setWifiScanDebugOutput(
      `Detected ${scanResults.length} access points. ${matchSummary}\n\n${JSON.stringify(res, null, 2)}`,
    );
    openWifiSuggestionConfirmation();
  } catch (error) {
    const errorMessage = error?.message || String(error);
    if (isContinuous) {
      wifiMatchStabilizer.reset();
      if (/permission|denied/i.test(errorMessage)) {
        wifiTrackingEnabled = false;
        wifiScanOnResumeRequested = false;
        setWifiTrackingStatus(`Wi-Fi tracking stopped: ${errorMessage}`);
        showToast(`Wi-Fi tracking stopped: ${errorMessage}`);
      } else {
        setWifiTrackingStatus(`Wi-Fi scan failed: ${errorMessage}. Will retry.`);
      }
    } else {
      showToast(`Wi-Fi scan failed: ${errorMessage}`);
    }
    setWifiScanDebugOutput(`Scan error: ${errorMessage}`);
  } finally {
    wifiScanBusy = false;
    updateWifiTrackingControls();

    if (pendingWifiSuggestion) {
      wifiScanOnResumeRequested = false;
    } else if (wifiTrackingEnabled && !document.hidden) {
      if (wifiScanOnResumeRequested) {
        wifiScanOnResumeRequested = false;
        void scanWifiForLocation(true);
      } else {
        scheduleNextWifiScan();
      }
    }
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
  if (state.locationSource === "wifi") {
    return { label: "Wi-Fi fingerprint matched", className: "is-confirmed" };
  }
  if (state.locationSource === "wifi-confirmed") {
    return { label: "Wi-Fi suggestion confirmed", className: "is-confirmed" };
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
  if (
    currentPage === "map" &&
    nodeId === state.destinationId &&
    !["wifi", "wifi-confirmed"].includes(source)
  ) {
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
  const trainingProgress = getWifiTrainingProgress(
    wifiLearning,
    trainingJunctionIds,
  );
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
            <div><h2>Your current point</h2><p>Use Wi-Fi, a junction QR, or manual selection</p></div>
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
          <p class="location-note">${trainingProgress.isComplete
            ? `Training complete: ${trainingProgress.completedJunctions}/${trainingProgress.totalJunctions} junctions have 5 scans. Live Wi-Fi tracking is ready.`
            : `Fresh training: ${trainingProgress.completedJunctions}/${trainingProgress.totalJunctions} junctions complete · ${trainingProgress.totalSamples}/${trainingProgress.totalJunctions * 5} scans saved. Record each junction within about 2 m.`}</p>
          <div class="wifi-tracking-controls">
            <button class="button button-quiet" type="button" data-action="locate-wifi" ${wifiScanBusy || trainingProgress.isComplete ? "disabled" : ""}>
              ${trainingProgress.isComplete ? "Training complete" : wifiScanBusy ? "Scanning..." : "Record a training scan"}
            </button>
            <button class="button button-dark" type="button" data-action="toggle-wifi-tracking" aria-pressed="${wifiTrackingEnabled}">
              ${wifiTrackingEnabled ? "Stop Wi-Fi tracking" : "Start Wi-Fi tracking"}
            </button>
          </div>
          <button class="button button-quiet" type="button" data-action="clear-wifi-learning" ${wifiLearning.samples.length && !wifiScanBusy ? "" : "disabled"}>
            Clear learned Wi-Fi scans (${wifiLearning.samples.length})
          </button>
          <div class="wifi-learning-actions">
            <button class="button button-quiet" type="button" data-action="export-wifi-learning" ${wifiLearning.samples.length ? "" : "disabled"}>
              Export learned data
            </button>
          </div>
          <p class="wifi-tracking-status" data-wifi-tracking-status role="status" aria-live="polite">${escapeHtml(wifiTrackingStatus)}</p>
          <pre id="wifi-scan-debug" style="max-height: 180px; overflow: auto; font-size: 11px; background: #f4f5f7; padding: 8px; border-radius: 6px; margin-top: 8px;" ${wifiScanDebugOutput ? "" : "hidden"}>${escapeHtml(wifiScanDebugOutput)}</pre>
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
          <span class="route-badge" data-route-summary>${routeSummary}</span>
        </div>
        <div class="nav-subbar-actions">
          <button class="button button-quiet" type="button" data-action="toggle-wifi-tracking" aria-pressed="${wifiTrackingEnabled}">
            ${wifiTrackingEnabled ? "Stop Wi-Fi tracking" : "Start Wi-Fi tracking"}
          </button>
          <button class="button button-dark" type="button" data-action="scan">${icon("scan")} Scan next QR</button>
          <button class="qr-admin-button" type="button" data-action="qr-admin">${icon("download")} QR studio</button>
          <span class="wifi-tracking-status" data-wifi-tracking-status role="status" aria-live="polite">${escapeHtml(wifiTrackingStatus)}</span>
          <span class="step-navigation-status" id="step-navigation-status" role="status" aria-live="polite">${escapeHtml(stepNavigationStatus)}</span>
        </div>
      </div>

      <div class="workspace nav-workspace">
        <section class="map-column" aria-label="Second floor map">
          <div class="map-card">
            <div class="map-card-top">
              <div class="map-map-title"><span class="map-compass">${icon("compass")}</span><span>ROUTE MAP · SECOND FLOOR<small>Auto-focused initially · drag to pan · pinch or +/- to zoom</small></span></div>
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
              <span><i class="legend-current"></i> CURRENT LOCATION</span>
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
                <div><h2>Turn-by-turn route</h2><p data-route-summary>${routeSummary}</p></div>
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

          <div class="positioning-note">${icon("pin")}<span><strong>Step estimate active.</strong> The marker advances about 0.7 m per detected step and can drift. Use a QR scan or Wi-Fi checkpoint to recalibrate when available.</span></div>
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
  if (!showMapPage) {
    savedMapViewBox = null;
  }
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

  syncActiveStepNavigation(route, showMapPage);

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
    renderMap(
      svg,
      graph,
      route,
      state.currentLocationId,
      state.destinationId,
      activeStepNavigation?.progressMeters ?? 0,
    );
    if (savedMapViewBox) {
      svg.setAttribute(
        "viewBox",
        `${savedMapViewBox.x} ${savedMapViewBox.y} ${savedMapViewBox.width} ${savedMapViewBox.height}`,
      );
    } else {
      focusRouteInSvg(svg);
    }
    setupMapControls(
      document.querySelector("#map-frame"),
      svg,
      graph.mapCoordinateSystem,
      (viewBox) => {
        savedMapViewBox = viewBox;
      },
    );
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
        <p>Your <strong>current point</strong> is the last accepted location estimate or checkpoint. Start with the sample route, use Wi-Fi tracking, or scan a junction QR.</p>
      </div>
      <div>
        <span>2</span>
        <p>Search or tap a <strong>quick pick</strong> to set a destination. The route is calculated along the blue walkable corridors.</p>
      </div>
      <div>
        <span>3</span>
        <p>The <strong>route map</strong> shows your path in glowing green with START and DESTINATION markers. Drag with one finger to pan; pinch with two fingers or press +/- to zoom.</p>
      </div>
      <div>
        <span>4</span>
        <p>As you walk, <strong>start Wi-Fi tracking</strong> to scan about every 10 seconds while the app is in the foreground. A single fresh, confident scan can snap the active route immediately to the next junction within 10 m; weak or ambiguous scans do not interrupt navigation. Outside navigation, confirm or correct suggestions to add fresh mobile training samples. QR scans confirm an exact checkpoint.</p>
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

function openWifiSuggestionConfirmation() {
  const pending = pendingWifiSuggestion;
  if (!pending) {
    return;
  }
  const trainingProgress = getWifiTrainingProgress(
    wifiLearning,
    trainingJunctionIds,
  );
  const candidate = pending.candidateMatch
    ? nodesById.get(pending.candidateMatch.junctionId)
    : null;
  const candidateAvailable =
    candidate &&
    (trainingProgress.counts.get(candidate.id) ?? 0) <
      5;
  const selectedCandidate = candidateAvailable ? candidate : null;
  const secondCandidate =
    pending.match.reason === "ambiguous"
      ? nodesById.get(pending.match.secondBest.junctionId)
      : null;
  const junctionOptions = [...nodesById.values()]
    .filter((node) => node.type === "junction")
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(
      (node) =>
        `<option value="${node.id}" ${node.id === selectedCandidate?.id ? "selected" : ""} ${((trainingProgress.counts.get(node.id) ?? 0) >= 5) ? "disabled" : ""}>${displayNodeId(node)} — ${escapeHtml(node.name)} (${trainingProgress.counts.get(node.id) ?? 0}/5)</option>`,
    )
    .join("");
  const reason = selectedCandidate
    ? pending.match.reason === "ambiguous"
      ? `The scan is close to both ${displayNodeId(selectedCandidate)} · ${escapeHtml(selectedCandidate.name)} and ${displayNodeId(secondCandidate)} · ${escapeHtml(secondCandidate.name)}.`
      : pending.match.status === "matched"
        ? `The strongest match is ${displayNodeId(selectedCandidate)} · ${escapeHtml(selectedCandidate.name)}. Confirm it or select the junction where you are actually standing.`
        : `The strongest candidate is ${displayNodeId(selectedCandidate)} · ${escapeHtml(selectedCandidate.name)}, but the readings are weak. Confirm it or select the junction where you are actually standing.`
    : candidate
      ? `${displayNodeId(candidate)} already has 5/5 saved scans. Choose another junction that still needs training.`
      : "No saved junction matched this scan. Choose the junction where you are actually standing.";
  const scoreSummary = pending.candidateMatch
    ? `RSSI match score: ${pending.candidateMatch.scoreDb.toFixed(1)} dB · ${pending.candidateMatch.matchedAccessPoints} shared router${pending.candidateMatch.matchedAccessPoints === 1 ? "" : "s"}.`
    : "No calibrated router overlap was found in this scan.";
  const content = `
    <h2>${icon("pin")} Confirm Wi-Fi location</h2>
    <p class="modal-copy">${reason} Confirm the suggested junction or choose where you are actually standing. The location updates and this scan is learned only after you confirm.</p>
    <label class="field-label" for="wifi-suggestion-junction">ACTUAL JUNCTION</label>
    <select id="wifi-suggestion-junction" class="modal-select">
      ${selectedCandidate ? "" : `<option value="" selected disabled>Choose a junction with training slots</option>`}
      ${junctionOptions}
    </select>
    <p class="wifi-suggestion-score">${scoreSummary}</p>
    <p class="wifi-training-progress" id="wifi-training-progress">${selectedCandidate ? `${displayNodeId(selectedCandidate)} training: ${(trainingProgress.counts.get(selectedCandidate.id) ?? 0)}/5 scans saved.` : "Choose a junction to see its training progress."}</p>
    <button class="button button-dark modal-primary" type="button" data-action="confirm-wifi-suggestion">Confirm junction, update &amp; learn</button>
    <button class="button button-quiet modal-primary" type="button" data-action="skip-wifi-suggestion">Skip without updating</button>
  `;
  openModal(content);
  document
    .querySelector(".modal-card")
    ?.classList.add("wifi-suggestion-confirmation");
  if (!selectedCandidate) {
    const select = document.querySelector("#wifi-suggestion-junction");
    const confirmButton = document.querySelector(
      '[data-action="confirm-wifi-suggestion"]',
    );
    if (confirmButton) {
      confirmButton.disabled = true;
    }
    select?.addEventListener("change", () => {
      if (confirmButton) {
        const selectedCount =
          trainingProgress.counts.get(select.value) ?? 0;
        confirmButton.disabled =
          !select.value || selectedCount >= 5;
        const progress = document.querySelector("#wifi-training-progress");
        if (progress) {
          progress.textContent = select.value
            ? `${displayNodeId(nodesById.get(select.value))} training: ${selectedCount}/5 scans saved.`
            : "Choose a junction to see its training progress.";
        }
      }
    });
  }
}

function confirmWifiSuggestion() {
  const pending = pendingWifiSuggestion;
  const junctionId = document.querySelector("#wifi-suggestion-junction")?.value;
  const junction = nodesById.get(junctionId);
  const trainingProgress = getWifiTrainingProgress(
    wifiLearning,
    trainingJunctionIds,
  );
  if (
    !pending ||
    !junction ||
    junction.type !== "junction" ||
    !pending.scanResults.length
    || (trainingProgress.counts.get(junctionId) ?? 0) >= 5
  ) {
    showToast("Choose a junction and scan again before confirming.");
    return;
  }

  const confirmedAt = new Date().toISOString();
  const nextState = {
    ...wifiLearning,
    samples: [
      ...wifiLearning.samples,
      {
        junctionId,
        capturedAt: confirmedAt,
        scanResults: pending.scanResults,
      },
    ],
  };
  if (!persistWifiLearning(nextState)) {
    showToast("Could not save this confirmed scan on the device. Free up storage and try again.");
    return;
  }

  pendingWifiSuggestion = null;
  const locationUpdated = confirmLocation(junctionId, "wifi-confirmed");
  if (locationUpdated) {
    setWifiTrackingStatus(
      `You confirmed ${displayNodeId(junction)} · ${junction.name}. This Wi-Fi scan was saved for future matching.`,
    );
    showToast(
      `Location confirmed at ${displayNodeId(junction)} · ${junction.name}; scan learned.`,
    );
  } else {
    showToast(
      `Scan saved for ${displayNodeId(junction)}; the active route location was not changed.`,
    );
  }
  void closeModal().then(() => {
    renderApp();
    if (wifiTrackingEnabled && !document.hidden) {
      scheduleNextWifiScan();
    }
  });
}

function skipWifiSuggestion() {
  if (!pendingWifiSuggestion) {
    return;
  }
  pendingWifiSuggestion = null;
  setWifiTrackingStatus("Wi-Fi suggestion skipped; location unchanged.");
  void closeModal().then(() => {
    if (wifiTrackingEnabled && !document.hidden) {
      scheduleNextWifiScan();
    }
  });
}

function openWifiLearningResetConfirmation() {
  if (wifiScanBusy || pendingWifiSuggestion) {
    showToast("Wait for the current Wi-Fi scan or confirmation to finish first.");
    return;
  }
  if (!wifiLearning.samples.length) {
    showToast("There are no learned Wi-Fi scans to clear.");
    return;
  }

  if (wifiTrackingTimeout !== null) {
    clearTimeout(wifiTrackingTimeout);
    wifiTrackingTimeout = null;
  }
  openModal(`
    <h2>${icon("question")} Clear learned Wi-Fi scans?</h2>
    <p class="modal-copy">This removes ${wifiLearning.samples.length} locally saved Wi-Fi scans, including any earlier mislabeled confirmations. Built-in fingerprints, your saved location, and route settings will remain. This cannot be undone.</p>
    <button class="button button-dark modal-primary" type="button" data-action="confirm-clear-wifi-learning">Clear learned scans</button>
    <button class="button button-quiet modal-primary" type="button" data-action="close-modal">Keep scans</button>
  `);
}

function clearWifiLearning() {
  const clearedCount = wifiLearning.samples.length;
  if (!persistWifiLearning(createWifiLearningState())) {
    showToast("Could not clear learned Wi-Fi scans from this device.");
    return;
  }

  wifiMatchStabilizer.reset();
  setWifiTrackingStatus(
    `Cleared ${clearedCount} learned Wi-Fi scans. Fresh mobile training starts from zero.`,
  );
  showToast("Learned Wi-Fi scans cleared. Fresh mobile training starts from zero.");
  void closeModal();
  renderApp();
}

async function exportWifiLearning() {
  if (!wifiLearning.samples.length) {
    showToast("There are no learned Wi-Fi scans to export.");
    return;
  }

  const json = serializeWifiLearning(wifiLearning);
  const date = new Date().toISOString().slice(0, 10);
  const filename = `wayfinder-wifi-learning-${date}.json`;
  if (
    Capacitor.isNativePlatform() &&
    Capacitor.getPlatform() === "android"
  ) {
    try {
      await shareOrCopyWifiLearning(json, filename);
    } catch (error) {
      console.error("Could not share or copy learned Wi-Fi scans.", error);
      showToast(
        `Could not share or copy learned Wi-Fi scans: ${error?.message || String(error)}`,
      );
    }
    return;
  }

  try {
    const blob = new Blob([json], {
      type: "application/json",
    });
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(downloadUrl);
    showToast(
      `Exported ${wifiLearning.samples.length} learned Wi-Fi scans.`,
    );
  } catch (error) {
    console.error("Could not export learned Wi-Fi scans.", error);
    showToast("Could not export learned Wi-Fi scans.");
  }
}

async function shareOrCopyWifiLearning(json, filename) {
  try {
    const file = new File([json], filename, { type: "application/json" });
    const shareData = { files: [file], title: filename };
    if (
      typeof navigator.share === "function" &&
      (typeof navigator.canShare !== "function" ||
        navigator.canShare(shareData))
    ) {
      await navigator.share(shareData);
      showToast(`Shared ${filename}.`);
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      return;
    }
    console.warn("Could not open the native share sheet; copying instead.", error);
  }

  await copyTextToClipboard(json);
  showToast(
    `Copied learned data to the clipboard. Paste it into a file named ${filename}.`,
  );
}

async function copyTextToClipboard(text) {
  let clipboardError = null;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch (error) {
    clipboardError = error;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  let copied = false;
  try {
    textarea.select();
    copied =
      typeof document.execCommand === "function" &&
      document.execCommand("copy");
  } finally {
    textarea.remove();
  }
  if (!copied) {
    const reason = clipboardError?.message
      ? ` ${clipboardError.message}`
      : "";
    throw new Error(`Clipboard access is unavailable.${reason}`);
  }
}

function persistWifiLearning(nextState) {
  try {
    saveWifiLearning(nextState);
    wifiLearning = nextState;
    wifiFingerprints = buildWifiFingerprints(
      DEFAULT_WIFI_FINGERPRINTS,
      wifiLearning.samples,
    );
    return true;
  } catch (error) {
    console.error("Could not save confirmed Wi-Fi scan on this device.", error);
    return false;
  }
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
  const dismissingWifiSuggestion = Boolean(
    pendingWifiSuggestion &&
      modalRoot.querySelector(".wifi-suggestion-confirmation"),
  );
  if (dismissingWifiSuggestion) {
    pendingWifiSuggestion = null;
    setWifiTrackingStatus(
      "Wi-Fi suggestion dismissed; location unchanged.",
    );
  }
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
  if (
    wifiTrackingEnabled &&
    !document.hidden &&
    !pendingWifiSuggestion &&
    !wifiScanBusy
  ) {
    scheduleNextWifiScan();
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
  } else if (action === "locate-wifi") {
    void locateWithWifi();
  } else if (action === "confirm-wifi-suggestion") {
    confirmWifiSuggestion();
  } else if (action === "skip-wifi-suggestion") {
    skipWifiSuggestion();
  } else if (action === "clear-wifi-learning") {
    openWifiLearningResetConfirmation();
  } else if (action === "confirm-clear-wifi-learning") {
    clearWifiLearning();
  } else if (action === "export-wifi-learning") {
    void exportWifiLearning();
  } else if (action === "toggle-wifi-tracking") {
    toggleWifiTracking();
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
      stepNavigationStarted = true;
      currentPage = "map";
      renderApp();
      void startStepMotion();
      if (!wifiTrackingEnabled) {
        wifiTrackingStartedForNavigation = true;
        startWifiTracking();
      }
    } else if (state.destinationId) {
      showToast("Your starting point and destination must be different.");
    }
  } else if (action === "go-setup") {
    stepNavigationStarted = false;
    activeStepNavigation = null;
    stopStepMotion();
    if (wifiTrackingStartedForNavigation && wifiTrackingEnabled) {
      stopWifiTracking();
    }
    wifiTrackingStartedForNavigation = false;
    stepNavigationStatus = "Step tracking starts when you begin this route.";
    currentPage = "setup";
    renderApp();
  } else if (action === "clear-destination") {
    stepNavigationStarted = false;
    activeStepNavigation = null;
    stopStepMotion();
    if (wifiTrackingStartedForNavigation && wifiTrackingEnabled) {
      stopWifiTracking();
    }
    wifiTrackingStartedForNavigation = false;
    stepNavigationStatus = "Step tracking starts when you begin this route.";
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

document.addEventListener("visibilitychange", () => {
  if (!wifiTrackingEnabled) {
    return;
  }

  if (document.hidden) {
    wifiMatchStabilizer.reset();
    if (wifiTrackingTimeout !== null) {
      clearTimeout(wifiTrackingTimeout);
      wifiTrackingTimeout = null;
    }
    wifiScanOnResumeRequested = false;
    setWifiTrackingStatus("Tracking paused while the app is in the background.");
    return;
  }

  if (pendingWifiSuggestion) {
    return;
  }
  setWifiTrackingStatus("Resuming Wi-Fi tracking...");
  if (wifiScanBusy) {
    wifiScanOnResumeRequested = true;
  } else {
    void scanWifiForLocation(true);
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