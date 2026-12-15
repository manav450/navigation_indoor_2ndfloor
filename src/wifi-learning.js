export const WIFI_LEARNING_STORAGE_KEY = "wayfinding-wifi-training-v1";

export function createWifiLearningState() {
  return { version: 1, samples: [] };
}

function normalizeWifiLearning(saved) {
  if (!saved || saved.version !== 1) {
    return createWifiLearningState();
  }

  const samples = Array.isArray(saved.samples)
    ? saved.samples
        .filter(
          (sample) =>
            /^J\d{2}$/.test(sample?.junctionId ?? "") &&
            typeof sample.capturedAt === "string" &&
            normalizeWifiScan(sample.scanResults).length > 0,
        )
        .map((sample) => ({
          junctionId: sample.junctionId,
          capturedAt: sample.capturedAt,
          scanResults: normalizeWifiScan(sample.scanResults),
        }))
    : [];
  const feedbackSamples = Array.isArray(saved.feedbackSamples)
    ? saved.feedbackSamples
        .filter(
          (sample) =>
            /^J\d{2}$/.test(sample?.junctionId ?? "") &&
            typeof sample.capturedAt === "string" &&
            normalizeWifiScan(sample.scanResults).length > 0,
        )
        .map((sample) => ({
          junctionId: sample.junctionId,
          capturedAt: sample.capturedAt,
          scanResults: normalizeWifiScan(sample.scanResults),
        }))
    : [];
  const samplesByKey = new Map();
  for (const sample of [...samples, ...feedbackSamples]) {
    samplesByKey.set(
      `${sample.capturedAt}:${sample.junctionId}`,
      sample,
    );
  }

  return {
    version: 1,
    samples: [...samplesByKey.values()],
  };
}

export function parseWifiLearningData(rawData) {
  const parsed = JSON.parse(rawData);
  const learning = normalizeWifiLearning(parsed);
  if (!Array.isArray(parsed?.samples) && !Array.isArray(parsed?.feedbackSamples)) {
    throw new Error("The selected file does not contain Wi-Fi learning samples.");
  }
  return learning;
}

export function mergeWifiLearning(existing, incoming) {
  const normalizedExisting = normalizeWifiLearning(existing);
  const normalizedIncoming = normalizeWifiLearning(incoming);
  const samplesByKey = new Map(
    normalizedExisting.samples.map((sample) => [
      `${sample.capturedAt}:${sample.junctionId}`,
      sample,
    ]),
  );
  for (const sample of normalizedIncoming.samples) {
    samplesByKey.set(
      `${sample.capturedAt}:${sample.junctionId}`,
      sample,
    );
  }
  return {
    version: 1,
    samples: [...samplesByKey.values()],
  };
}

export function serializeWifiLearning(learning) {
  return JSON.stringify(normalizeWifiLearning(learning), null, 2);
}

export function normalizeWifiScan(scanResults) {
  if (!Array.isArray(scanResults)) {
    return [];
  }

  return scanResults
    .filter(
      (result) =>
        typeof result?.bssid === "string" &&
        result.bssid.trim() &&
        Number.isFinite(result.rssi) &&
        result.rssi >= -127 &&
        result.rssi <= 0,
    )
    .map((result) => ({
      bssid: result.bssid.trim().toUpperCase(),
      rssi: result.rssi,
    }));
}

export function buildWifiFingerprints(baseFingerprints, learnedSamples) {
  const fingerprintsByJunction = new Map(
    (Array.isArray(baseFingerprints) ? baseFingerprints : []).map((fingerprint) => [
      fingerprint.junctionId,
      {
        ...fingerprint,
        accessPoints: (Array.isArray(fingerprint.accessPoints)
          ? fingerprint.accessPoints
          : []
        ).map((accessPoint) => ({
          ...accessPoint,
          samples: Array.isArray(accessPoint?.samples)
            ? [...accessPoint.samples]
            : [],
        })),
      },
    ]),
  );

  for (const sample of Array.isArray(learnedSamples) ? learnedSamples : []) {
    if (!/^J\d{2}$/.test(sample?.junctionId ?? "")) {
      continue;
    }
    let fingerprint = fingerprintsByJunction.get(sample.junctionId);
    if (!fingerprint) {
      fingerprint = { junctionId: sample.junctionId, accessPoints: [] };
      fingerprintsByJunction.set(sample.junctionId, fingerprint);
    }

    for (const reading of normalizeWifiScan(sample.scanResults)) {
      let accessPoint = fingerprint.accessPoints.find(
        (candidate) =>
          typeof candidate?.bssid === "string" &&
          candidate.bssid.trim().toUpperCase() === reading.bssid,
      );
      if (!accessPoint) {
        accessPoint = { bssid: reading.bssid, samples: [] };
        fingerprint.accessPoints.push(accessPoint);
      }
      accessPoint.samples.push(reading.rssi);
    }
  }

  return [...fingerprintsByJunction.values()];
}

export function loadWifiLearning(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(
      storage.getItem(WIFI_LEARNING_STORAGE_KEY) || "null",
    );
    return normalizeWifiLearning(saved);
  } catch (error) {
    console.warn("Could not read the saved Wi-Fi learning data.", error);
    return createWifiLearningState();
  }
}

export function saveWifiLearning(learning, storage = globalThis.localStorage) {
  storage.setItem(
    WIFI_LEARNING_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      samples: (Array.isArray(learning?.samples) ? learning.samples : [])
        .filter(
          (sample) =>
            /^J\d{2}$/.test(sample?.junctionId ?? "") &&
            typeof sample.capturedAt === "string" &&
            normalizeWifiScan(sample.scanResults).length > 0,
        )
        .map((sample) => ({
          junctionId: sample.junctionId,
          capturedAt: sample.capturedAt,
          scanResults: normalizeWifiScan(sample.scanResults),
        })),
    }),
  );
}
