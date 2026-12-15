const STEP_LENGTH_METERS = 0.7;
const STEP_TRIGGER_THRESHOLD = 1.8;
const STEP_RELEASE_THRESHOLD = 0.75;
const MIN_STEP_INTERVAL_MS = 320;
const REQUIRED_PEAK_SAMPLES = 2;
const CALIBRATION_SAMPLES = 6;

export function createRouteGeometry(
  route,
  nodesById,
  mapCoordinateSystem,
  metersPerPixel,
  maskWidth = mapCoordinateSystem.width,
  maskHeight = mapCoordinateSystem.height,
) {
  if (
    !route ||
    !Array.isArray(route.edges) ||
    !Number.isFinite(metersPerPixel) ||
    metersPerPixel <= 0
  ) {
    return { points: [], cumulativeDistances: [], totalDistanceM: 0 };
  }

  const points = [];
  for (let index = 0; index < route.edges.length; index += 1) {
    const edge = route.edges[index];
    const from = nodesById.get(route.nodeIds[index])?.mapCoordinates;
    const to = nodesById.get(route.nodeIds[index + 1])?.mapCoordinates;
    const edgePoints =
      Array.isArray(edge.path) && edge.path.length
        ? edge.path
        : [from, to].filter(Boolean);

    for (const point of edgePoints) {
      const previous = points[points.length - 1];
      if (!previous || previous.x !== point.x || previous.y !== point.y) {
        points.push({ x: point.x, y: point.y });
      }
    }
  }

  const metersPerMapUnitX =
    (metersPerPixel * maskWidth) / mapCoordinateSystem.width;
  const metersPerMapUnitY =
    (metersPerPixel * maskHeight) / mapCoordinateSystem.height;
  const cumulativeDistances = [0];
  for (let index = 1; index < points.length; index += 1) {
    const deltaX = (points[index].x - points[index - 1].x) * metersPerMapUnitX;
    const deltaY = (points[index].y - points[index - 1].y) * metersPerMapUnitY;
    cumulativeDistances.push(
      cumulativeDistances[index - 1] + Math.hypot(deltaX, deltaY),
    );
  }

  return {
    points,
    cumulativeDistances,
    totalDistanceM: cumulativeDistances.at(-1) ?? 0,
    metersPerMapUnitX,
    metersPerMapUnitY,
  };
}

export function sliceRouteAtDistance(geometry, distanceM) {
  const { points, cumulativeDistances, totalDistanceM } = geometry;
  if (!points.length) {
    return { position: null, points: [], remainingDistanceM: 0 };
  }

  const progress = Math.min(Math.max(0, distanceM), totalDistanceM);
  let segmentIndex = cumulativeDistances.findIndex(
    (distance) => distance >= progress,
  );
  if (segmentIndex < 0) {
    segmentIndex = points.length - 1;
  }

  let position = points[segmentIndex];
  if (segmentIndex > 0) {
    const segmentStartDistance = cumulativeDistances[segmentIndex - 1];
    const segmentDistance =
      cumulativeDistances[segmentIndex] - segmentStartDistance;
    const ratio =
      segmentDistance > 0 ? (progress - segmentStartDistance) / segmentDistance : 0;
    position = {
      x:
        points[segmentIndex - 1].x +
        (points[segmentIndex].x - points[segmentIndex - 1].x) * ratio,
      y:
        points[segmentIndex - 1].y +
        (points[segmentIndex].y - points[segmentIndex - 1].y) * ratio,
    };
  }

  const remainingPoints =
    progress >= totalDistanceM
      ? [points[points.length - 1]]
      : [
          position,
          ...points.slice(
            segmentIndex +
              (Math.abs(progress - cumulativeDistances[segmentIndex]) < 1e-9
                ? 1
                : 0),
          ),
        ];
  return {
    position,
    points: remainingPoints,
    remainingDistanceM: Math.max(0, totalDistanceM - progress),
  };
}

export function findNextRouteJunction(
  geometry,
  junctions,
  progressMeters,
  maximumCrossTrackDistanceM = 5,
) {
  const { points, cumulativeDistances, metersPerMapUnitX, metersPerMapUnitY } =
    geometry;
  const currentPosition = sliceRouteAtDistance(
    geometry,
    progressMeters,
  ).position;
  if (!currentPosition || points.length < 2) {
    return null;
  }

  let nextJunction = null;
  for (const junction of Array.isArray(junctions) ? junctions : []) {
    if (
      junction?.type !== "junction" ||
      !Number.isFinite(junction.mapCoordinates?.x) ||
      !Number.isFinite(junction.mapCoordinates?.y)
    ) {
      continue;
    }

    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const segmentX = (end.x - start.x) * metersPerMapUnitX;
      const segmentY = (end.y - start.y) * metersPerMapUnitY;
      const segmentLengthSquared = segmentX ** 2 + segmentY ** 2;
      if (segmentLengthSquared === 0) {
        continue;
      }

      const junctionX =
        (junction.mapCoordinates.x - start.x) * metersPerMapUnitX;
      const junctionY =
        (junction.mapCoordinates.y - start.y) * metersPerMapUnitY;
      const ratio = Math.min(
        1,
        Math.max(
          0,
          (junctionX * segmentX + junctionY * segmentY) /
            segmentLengthSquared,
        ),
      );
      const alongDistanceM =
        cumulativeDistances[index - 1] +
        Math.sqrt(segmentLengthSquared) * ratio;
      if (alongDistanceM <= progressMeters + 0.1) {
        continue;
      }

      const crossTrackDistanceM = Math.hypot(
        junctionX - segmentX * ratio,
        junctionY - segmentY * ratio,
      );
      if (crossTrackDistanceM > maximumCrossTrackDistanceM) {
        continue;
      }

      const distanceFromPositionM = Math.hypot(
        (junction.mapCoordinates.x - currentPosition.x) * metersPerMapUnitX,
        (junction.mapCoordinates.y - currentPosition.y) * metersPerMapUnitY,
      );
      if (
        !nextJunction ||
        alongDistanceM < nextJunction.alongDistanceM
      ) {
        nextJunction = {
          ...junction,
          alongDistanceM,
          crossTrackDistanceM,
          distanceFromPositionM,
        };
      }
    }
  }

  return nextJunction;
}

export function createStepDetector(onStep, onStatus = () => {}) {
  const MotionEvent = globalThis.DeviceMotionEvent;
  if (!MotionEvent || typeof globalThis.addEventListener !== "function") {
    onStatus("Step sensor is unavailable on this device or browser.");
    return Promise.resolve(null);
  }

  const permissionRequest =
    typeof MotionEvent.requestPermission === "function"
      ? MotionEvent.requestPermission()
      : Promise.resolve("granted");
  return Promise.resolve(permissionRequest).then((permission) => {
    if (permission !== "granted") {
      onStatus("Motion sensor permission was not granted.");
      return null;
    }

      let gravity = null;
      let filteredMagnitude = 0;
      let armed = true;
      let lastStepAt = 0;
      let sampleCount = 0;
      let peakSamples = 0;
      const handleMotion = (event) => {
        if (globalThis.document?.hidden) {
          return;
        }
        const acceleration =
          hasAcceleration(event.acceleration)
            ? event.acceleration
            : event.accelerationIncludingGravity;
        if (!hasAcceleration(acceleration)) {
          return;
        }

        const usesGravity = acceleration === event.accelerationIncludingGravity;
        if (usesGravity) {
          gravity =
            gravity === null
              ? { x: acceleration.x, y: acceleration.y, z: acceleration.z }
              : {
                  x: gravity.x * 0.92 + acceleration.x * 0.08,
                  y: gravity.y * 0.92 + acceleration.y * 0.08,
                  z: gravity.z * 0.92 + acceleration.z * 0.08,
                };
        } else {
          gravity = { x: 0, y: 0, z: 0 };
        }
        const dynamicMagnitude = Math.hypot(
          acceleration.x - gravity.x,
          acceleration.y - gravity.y,
          acceleration.z - gravity.z,
        );
        filteredMagnitude =
          filteredMagnitude * 0.65 + dynamicMagnitude * 0.35;
        sampleCount += 1;
        if (sampleCount <= CALIBRATION_SAMPLES) {
          return;
        }

        if (filteredMagnitude < STEP_RELEASE_THRESHOLD) {
          armed = true;
          peakSamples = 0;
        } else if (filteredMagnitude >= STEP_TRIGGER_THRESHOLD) {
          peakSamples += 1;
        } else {
          peakSamples = 0;
        }
        const now = Date.now();
        if (
          armed &&
          peakSamples >= REQUIRED_PEAK_SAMPLES &&
          now - lastStepAt >= MIN_STEP_INTERVAL_MS
        ) {
          armed = false;
          lastStepAt = now;
          onStep(STEP_LENGTH_METERS);
        }
      };

      globalThis.addEventListener("devicemotion", handleMotion, {
        passive: true,
      });
      onStatus("Step tracking is active. Keep your phone with you while walking.");
      return () =>
        globalThis.removeEventListener("devicemotion", handleMotion);
    });
}

function hasAcceleration(acceleration) {
  return (
    Number.isFinite(acceleration?.x) &&
    Number.isFinite(acceleration?.y) &&
    Number.isFinite(acceleration?.z)
  );
}
