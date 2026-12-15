const MIN_SHARED_ACCESS_POINTS = 1;
const MAX_MISSING_ACCESS_POINT_PENALTY_DB = 10;
const MAX_MATCH_SCORE_DB = 15;
const MIN_MATCH_MARGIN_DB = 4;
const REQUIRED_CONSECUTIVE_MATCHES = 2;
const MIN_AUTO_SNAP_ACCESS_POINTS = 1;
const MIN_WIFI_SIGNAL_DBM = -85;
const SCAN_AVERAGE_WINDOW = 3;
const MAX_SCAN_HISTORY_AGE_MS = 30_000;
const recentScans = [];

function average(values) {
  const validValues = values.filter(Number.isFinite);
  return validValues.length
    ? validValues.reduce((sum, value) => sum + value, 0) / validValues.length
    : null;
}

export function getWifiScanResults(response) {
  if (Array.isArray(response?.scanResults)) {
    return response.scanResults;
  }
  return Array.isArray(response?.results) ? response.results : [];
}

export function getWifiMatchCandidate(match) {
  if (match?.status === "matched") {
    return match;
  }
  return match?.best ?? null;
}

export function isConfidentMatchForNextJunction(
  match,
  nextJunction,
  radiusM = 10,
) {
  return (
    match?.status === "matched" &&
    match.junctionId === nextJunction?.id &&
    Number.isInteger(match.matchedAccessPoints) &&
    match.matchedAccessPoints >= MIN_AUTO_SNAP_ACCESS_POINTS &&
    Number.isFinite(nextJunction.distanceFromPositionM) &&
    nextJunction.distanceFromPositionM <= radiusM
  );
}

function getNearbyJunctionIds(options) {
  if (!options) {
    return null;
  }
  const { currentPosition, junctions, metersPerMapUnitX, metersPerMapUnitY } =
    options;
  if (
    !Number.isFinite(currentPosition?.x) ||
    !Number.isFinite(currentPosition?.y) ||
    !Array.isArray(junctions) ||
    !Number.isFinite(metersPerMapUnitX) ||
    metersPerMapUnitX <= 0 ||
    !Number.isFinite(metersPerMapUnitY) ||
    metersPerMapUnitY <= 0
  ) {
    return new Set();
  }

  const radiusM = Number.isFinite(options.radiusM) ? options.radiusM : 10;
  if (radiusM < 0) {
    return new Set();
  }
  const nearbyJunctionIds = new Set(
    junctions
      .filter(
        (junction) =>
          junction?.type === "junction" &&
          typeof junction.id === "string" &&
          Number.isFinite(junction.mapCoordinates?.x) &&
          Number.isFinite(junction.mapCoordinates?.y) &&
          Math.hypot(
            (junction.mapCoordinates.x - currentPosition.x) *
              metersPerMapUnitX,
            (junction.mapCoordinates.y - currentPosition.y) *
              metersPerMapUnitY,
          ) <= radiusM,
      )
      .map((junction) => junction.id),
  );
  return nearbyJunctionIds.size ? nearbyJunctionIds : null;
}

function getAveragedCurrentScan(scanResults) {
  const now = Date.now();
  while (
    recentScans.length &&
    now - recentScans[0].capturedAt > MAX_SCAN_HISTORY_AGE_MS
  ) {
    recentScans.shift();
  }

  const currentScan = new Map();
  for (const result of Array.isArray(scanResults) ? scanResults : []) {
    const bssid =
      typeof result?.bssid === "string" ? result.bssid.trim().toUpperCase() : "";
    const rssi = result?.rssi;
    if (!bssid || !Number.isFinite(rssi) || rssi < -127 || rssi > 0) {
      continue;
    }

    currentScan.set(bssid, Math.max(currentScan.get(bssid) ?? -Infinity, rssi));
  }

  const usableCurrentScan = new Map(
    [...currentScan].filter(([, rssi]) => rssi >= MIN_WIFI_SIGNAL_DBM),
  );
  if (!usableCurrentScan.size) {
    recentScans.length = 0;
    return [];
  }

  recentScans.push({ capturedAt: now, readings: usableCurrentScan });
  if (recentScans.length > SCAN_AVERAGE_WINDOW) {
    recentScans.shift();
  }

  return [...usableCurrentScan.keys()].map((bssid) => ({
    bssid,
    rssi: average(
      recentScans
        .map((scan) => scan.readings.get(bssid))
        .filter(Number.isFinite),
    ),
  }));
}

export class WifiMatchStabilizer {
  constructor() {
    this.junctionId = null;
    this.consecutiveMatches = 0;
  }

  observe(match) {
    if (
      match?.status !== "matched" ||
      typeof match.junctionId !== "string" ||
      !match.junctionId ||
      !Number.isInteger(match.matchedAccessPoints) ||
      match.matchedAccessPoints < MIN_AUTO_SNAP_ACCESS_POINTS
    ) {
      this.reset();
      return { status: "unmatched", consecutiveMatches: 0 };
    }

    if (match.junctionId === this.junctionId) {
      this.consecutiveMatches += 1;
    } else {
      this.junctionId = match.junctionId;
      this.consecutiveMatches = 1;
    }

    return {
      status:
        this.consecutiveMatches >= REQUIRED_CONSECUTIVE_MATCHES
          ? "confirmed"
          : "pending",
      junctionId: this.junctionId,
      consecutiveMatches: this.consecutiveMatches,
      newlyConfirmed: this.consecutiveMatches === REQUIRED_CONSECUTIVE_MATCHES,
    };
  }

  reset() {
    this.junctionId = null;
    this.consecutiveMatches = 0;
  }
}

export function matchWifiFingerprint(scanResults, fingerprints, options) {
  const scanByBssid = new Map();
  for (const result of getAveragedCurrentScan(scanResults)) {
    scanByBssid.set(result.bssid, result.rssi);
  }

  const nearbyJunctionIds = getNearbyJunctionIds(options);
  if (nearbyJunctionIds?.size === 0) {
    return { status: "unmatched", reason: "outside-proximity" };
  }

  const rankedMatches = [];
  for (const fingerprint of Array.isArray(fingerprints) ? fingerprints : []) {
    if (
      nearbyJunctionIds &&
      !nearbyJunctionIds.has(fingerprint?.junctionId)
    ) {
      continue;
    }
    const accessPoints = (Array.isArray(fingerprint.accessPoints) ? fingerprint.accessPoints : [])
      .map((accessPoint) => ({
        bssid:
          typeof accessPoint.bssid === "string"
            ? accessPoint.bssid.trim().toUpperCase()
            : "",
        rssi: average(Array.isArray(accessPoint.samples) ? accessPoint.samples : []),
      }))
      .filter((accessPoint) => accessPoint.bssid && accessPoint.rssi !== null);
    if (!accessPoints.length) {
      continue;
    }

    let matchedAccessPoints = 0;
    let totalErrorDb = 0;
    let missingAccessPoints = 0;
    for (const accessPoint of accessPoints) {
      const scannedRssi = scanByBssid.get(accessPoint.bssid);
      if (scannedRssi === undefined) {
        missingAccessPoints += 1;
      } else {
        matchedAccessPoints += 1;
        totalErrorDb += Math.abs(scannedRssi - accessPoint.rssi);
      }
    }

    if (matchedAccessPoints < MIN_SHARED_ACCESS_POINTS) {
      continue;
    }

    rankedMatches.push({
      junctionId: fingerprint.junctionId,
      scoreDb:
        totalErrorDb / matchedAccessPoints +
        MAX_MISSING_ACCESS_POINT_PENALTY_DB *
          (missingAccessPoints / accessPoints.length),
      matchedAccessPoints,
    });
  }

  rankedMatches.sort(
    (left, right) =>
      left.scoreDb - right.scoreDb ||
      right.matchedAccessPoints - left.matchedAccessPoints,
  );
  const best = rankedMatches[0];
  if (!best) {
    return { status: "unmatched", reason: "insufficient-overlap" };
  }

  if (best.scoreDb > MAX_MATCH_SCORE_DB) {
    return { status: "unmatched", reason: "weak-match", best };
  }

  const secondBest = rankedMatches[1];
  const marginDb = secondBest ? secondBest.scoreDb - best.scoreDb : Infinity;
  if (secondBest && marginDb < MIN_MATCH_MARGIN_DB) {
    return {
      status: "unmatched",
      reason: "ambiguous",
      best,
      secondBest,
      marginDb,
    };
  }

  return { status: "matched", ...best, marginDb };
}
