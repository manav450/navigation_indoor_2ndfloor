export const WIFI_TRAINING_REQUIRED_WALKS = 5;
export const WIFI_TRAINING_STORAGE_KEY = "wayfinding-wifi-training-v1";

export function createWifiTrainingState() {
  return {
    version: 1,
    routes: [],
    samples: [],
    feedbackSamples: [],
    testRuns: [],
    activeRun: null,
  };
}

export function findWifiJunctionRoute(graph, startId, destinationId) {
  const junctionIds = new Set(
    graph.nodes.filter((node) => node.type === "junction").map((node) => node.id),
  );
  if (
    !junctionIds.has(startId) ||
    !junctionIds.has(destinationId) ||
    startId === destinationId
  ) {
    return null;
  }

  const adjacency = new Map([...junctionIds].map((id) => [id, []]));
  for (const edge of graph.edges) {
    if (
      edge.kind !== "corridor" ||
      !adjacency.has(edge.from) ||
      !adjacency.has(edge.to)
    ) {
      continue;
    }
    adjacency.get(edge.from).push({
      nodeId: edge.to,
      distanceM: Number.isFinite(edge.distanceM) ? edge.distanceM : 1,
    });
    adjacency.get(edge.to).push({
      nodeId: edge.from,
      distanceM: Number.isFinite(edge.distanceM) ? edge.distanceM : 1,
    });
  }

  const distances = new Map([...junctionIds].map((id) => [id, Infinity]));
  const previous = new Map();
  const unsettled = new Set(junctionIds);
  distances.set(startId, 0);

  while (unsettled.size) {
    let currentId = null;
    let currentDistance = Infinity;
    for (const id of unsettled) {
      const distance = distances.get(id);
      if (distance < currentDistance) {
        currentId = id;
        currentDistance = distance;
      }
    }
    if (currentId === null || currentDistance === Infinity) {
      break;
    }
    if (currentId === destinationId) {
      break;
    }
    unsettled.delete(currentId);

    for (const neighbor of adjacency.get(currentId)) {
      if (!unsettled.has(neighbor.nodeId)) {
        continue;
      }
      const candidate = currentDistance + neighbor.distanceM;
      if (candidate < distances.get(neighbor.nodeId)) {
        distances.set(neighbor.nodeId, candidate);
        previous.set(neighbor.nodeId, currentId);
      }
    }
  }

  if (!Number.isFinite(distances.get(destinationId))) {
    return null;
  }

  const checkpoints = [destinationId];
  while (checkpoints[0] !== startId) {
    const parent = previous.get(checkpoints[0]);
    if (!parent) {
      return null;
    }
    checkpoints.unshift(parent);
  }
  return checkpoints;
}

export function normalizeWifiTrainingScan(scanResults) {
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
      ...(Number.isFinite(result.frequency)
        ? { frequency: result.frequency }
        : {}),
    }));
}

export function buildWifiFingerprints(
  baseFingerprints,
  trainingSamples,
  feedbackSamples = [],
) {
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

  for (const sample of [
    ...(Array.isArray(trainingSamples) ? trainingSamples : []),
    ...(Array.isArray(feedbackSamples) ? feedbackSamples : []),
  ]) {
    if (typeof sample?.junctionId !== "string") {
      continue;
    }
    let fingerprint = fingerprintsByJunction.get(sample.junctionId);
    if (!fingerprint) {
      fingerprint = { junctionId: sample.junctionId, accessPoints: [] };
      fingerprintsByJunction.set(sample.junctionId, fingerprint);
    }

    for (const reading of normalizeWifiTrainingScan(sample.scanResults)) {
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

export function loadWifiTraining(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(
      storage.getItem(WIFI_TRAINING_STORAGE_KEY) || "null",
    );
    if (!saved || saved.version !== 1) {
      return createWifiTrainingState();
    }

    const routes = Array.isArray(saved.routes)
      ? saved.routes.filter(
          (route) =>
            typeof route?.id === "string" &&
            typeof route.startId === "string" &&
            typeof route.endId === "string" &&
            Array.isArray(route.checkpoints) &&
            route.checkpoints.length >= 2 &&
            route.checkpoints[0] === route.startId &&
            route.checkpoints[route.checkpoints.length - 1] === route.endId &&
            route.checkpoints.every((id) => typeof id === "string"),
        )
      : [];
    const routeIds = new Set(routes.map((route) => route.id));
    const routesById = new Map(routes.map((route) => [route.id, route]));
    const samples = Array.isArray(saved.samples)
      ? saved.samples.filter(
          (sample) =>
            routesById.get(sample?.routeId)?.checkpoints.includes(
              sample?.junctionId,
            ) &&
            Number.isInteger(sample.walkNumber) &&
            sample.walkNumber > 0 &&
            typeof sample.junctionId === "string" &&
            typeof sample.capturedAt === "string" &&
            normalizeWifiTrainingScan(sample.scanResults).length > 0,
        )
      : [];
    const feedbackSamples = Array.isArray(saved.feedbackSamples)
      ? saved.feedbackSamples.filter(
          (sample) =>
            /^J\d{2}$/.test(sample?.junctionId) &&
            typeof sample.capturedAt === "string" &&
            normalizeWifiTrainingScan(sample.scanResults).length > 0,
        )
      : [];
    const testRuns = Array.isArray(saved.testRuns)
      ? saved.testRuns.filter(
          (run) =>
            routeIds.has(run?.routeId) &&
            Number.isInteger(run.attemptNumber) &&
            Array.isArray(run.results),
        )
      : [];
    const activeRoute = routesById.get(saved.activeRun?.routeId);
    const activeRun =
      saved.activeRun &&
      activeRoute &&
      ["training", "test"].includes(saved.activeRun.mode) &&
      Array.isArray(saved.activeRun.checkpoints) &&
      saved.activeRun.checkpoints.length === activeRoute.checkpoints.length &&
      saved.activeRun.checkpoints.every(
        (id, index) => id === activeRoute.checkpoints[index],
      ) &&
      Number.isInteger(saved.activeRun.checkpointIndex) &&
      saved.activeRun.checkpointIndex >= 0 &&
      saved.activeRun.checkpointIndex < saved.activeRun.checkpoints.length
        ? saved.activeRun
        : null;

    return {
      version: 1,
      routes: routes.map((route) => ({
        ...route,
        completedWalks: Number.isInteger(route.completedWalks)
          ? Math.max(0, route.completedWalks)
          : 0,
        testAttempts: Number.isInteger(route.testAttempts)
          ? Math.max(0, route.testAttempts)
          : 0,
      })),
      samples,
      feedbackSamples,
      testRuns,
      activeRun,
    };
  } catch (error) {
    console.warn("Could not read the saved Wi-Fi training data.", error);
    return createWifiTrainingState();
  }
}

export function saveWifiTraining(training, storage = globalThis.localStorage) {
  storage.setItem(WIFI_TRAINING_STORAGE_KEY, JSON.stringify(training));
}
