import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CheckpointPositioningProvider } from "../src/positioning.js";
import {
  DEFAULT_WIFI_FINGERPRINTS,
  getWifiMatchCandidate,
  getWifiScanResults,
  isConfidentMatchForNextJunction,
  matchWifiFingerprint,
  WifiMatchStabilizer,
} from "../src/wifi-positioning.js";
import { buildWifiFingerprints } from "../src/wifi-learning.js";

const defaultTraining = JSON.parse(
  await readFile(
    new URL("../src/data/wifi-default-training.json", import.meta.url),
    "utf8",
  ),
);
const graph = JSON.parse(
  await readFile(
    new URL("../src/data/hospital-second-floor.json", import.meta.url),
    "utf8",
  ),
);
const fingerprints = DEFAULT_WIFI_FINGERPRINTS;
const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
const metersPerMapUnitX =
  (graph.walkablePathMask.metersPerPixel * graph.walkablePathMask.width) /
  graph.mapCoordinateSystem.width;
const metersPerMapUnitY =
  (graph.walkablePathMask.metersPerPixel * graph.walkablePathMask.height) /
  graph.mapCoordinateSystem.height;

function scanAt(junctionId, sampleIndex = 0) {
  return (
    defaultTraining.samples.filter((sample) => sample.junctionId === junctionId)[
      sampleIndex
    ]?.scanResults ?? []
  );
}

function matchOptionsAt(junctionId) {
  return {
    currentPosition: nodesById.get(junctionId).mapCoordinates,
    junctions: graph.nodes,
    metersPerMapUnitX,
    metersPerMapUnitY,
    radiusM: 10,
  };
}

test("default Wi-Fi training contains 90 scans across 18 junctions", () => {
  assert.equal(defaultTraining.samples.length, 90);
  assert.equal(fingerprints.length, 18);
  const sampleCounts = new Map();
  for (const sample of defaultTraining.samples) {
    sampleCounts.set(
      sample.junctionId,
      (sampleCounts.get(sample.junctionId) ?? 0) + 1,
    );
  }
  assert.ok([...sampleCounts.values()].every((count) => count === 5));
  assert.deepEqual(
    graph.nodes
      .filter(
        (node) =>
          node.type === "junction" && !sampleCounts.has(node.id),
      )
      .map((node) => node.id),
    ["J07", "J14", "J17", "J19"],
  );
});

test("default Wi-Fi fingerprints are available without passing a dataset", () => {
  const sample = defaultTraining.samples[0];
  const match = matchWifiFingerprint(
    sample.scanResults,
    undefined,
    matchOptionsAt(sample.junctionId),
  );

  assert.equal(match.status, "matched");
  assert.equal(match.junctionId, sample.junctionId);
});

test("Wi-Fi scans read the Android scanResults response and retain results compatibility", () => {
  const scan = scanAt("J01");

  assert.deepEqual(getWifiScanResults({ scanResults: scan }), scan);
  assert.deepEqual(getWifiScanResults({ results: scan }), scan);
  assert.deepEqual(getWifiScanResults({ scanResults: null }), []);
});

test("Wi-Fi suggestions include confident, weak, and ambiguous candidates", () => {
  const confident = {
    status: "matched",
    junctionId: "J01",
    scoreDb: 2,
    matchedAccessPoints: 3,
  };
  const weak = {
    status: "unmatched",
    reason: "weak-match",
    best: { junctionId: "J02", scoreDb: 18, matchedAccessPoints: 2 },
  };
  const ambiguous = {
    status: "unmatched",
    reason: "ambiguous",
    best: { junctionId: "J03", scoreDb: 5, matchedAccessPoints: 2 },
    secondBest: { junctionId: "J04", scoreDb: 6, matchedAccessPoints: 2 },
  };

  assert.equal(getWifiMatchCandidate(confident), confident);
  assert.equal(getWifiMatchCandidate(weak), weak.best);
  assert.equal(getWifiMatchCandidate(ambiguous), ambiguous.best);
  assert.equal(
    getWifiMatchCandidate({
      status: "unmatched",
      reason: "insufficient-overlap",
    }),
    null,
  );
});

test("Wi-Fi matching uses the active-position radius and falls back to all junctions", () => {
  const fingerprintsForNearbyTest = [
    {
      junctionId: "J01",
      accessPoints: [{ bssid: "AA:BB:CC:DD:EE:01", samples: [-60] }],
    },
    {
      junctionId: "J02",
      accessPoints: [{ bssid: "AA:BB:CC:DD:EE:02", samples: [-60] }],
    },
  ];
  const junctions = [
    { id: "J01", type: "junction", mapCoordinates: { x: 0, y: 0 } },
    { id: "J02", type: "junction", mapCoordinates: { x: 100, y: 0 } },
  ];
  const mapPosition = {
    currentPosition: { x: 0, y: 0 },
    junctions,
    metersPerMapUnitX: 0.1,
    metersPerMapUnitY: 0.1,
    radiusM: 5,
  };

  assert.equal(
    matchWifiFingerprint(
      [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -60 }],
      fingerprintsForNearbyTest,
      mapPosition,
    ).reason,
    "insufficient-overlap",
  );
  assert.equal(
    matchWifiFingerprint(
      [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -60 }],
      fingerprintsForNearbyTest,
      { ...mapPosition, currentPosition: { x: 100, y: 0 } },
    ).junctionId,
    "J02",
  );
  assert.equal(
    matchWifiFingerprint(
      [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -60 }],
      fingerprintsForNearbyTest,
      { ...mapPosition, currentPosition: { x: 200, y: 0 } },
    ).junctionId,
    "J02",
  );
});

test("active navigation snaps only to a confident match for the nearby next junction", () => {
  const expected = { id: "J02", distanceFromPositionM: 4.5 };
  const match = {
    status: "matched",
    junctionId: "J02",
    matchedAccessPoints: 2,
  };

  assert.equal(isConfidentMatchForNextJunction(match, expected), true);
  assert.equal(
    isConfidentMatchForNextJunction(
      { ...match, matchedAccessPoints: 1 },
      expected,
    ),
    true,
  );
  assert.equal(
    isConfidentMatchForNextJunction(
      { ...match, junctionId: "J01" },
      expected,
    ),
    false,
  );
  assert.equal(
    isConfidentMatchForNextJunction(match, {
      ...expected,
      distanceFromPositionM: 10.1,
    }),
    false,
  );
});

test("Wi-Fi matches with one router auto-confirm only after two consecutive scans", () => {
  const stabilizer = new WifiMatchStabilizer();
  const first = stabilizer.observe({
    status: "matched",
    junctionId: "J01",
    matchedAccessPoints: 1,
  });
  const second = stabilizer.observe({
    status: "matched",
    junctionId: "J01",
    matchedAccessPoints: 1,
  });
  const third = stabilizer.observe({
    status: "matched",
    junctionId: "J01",
    matchedAccessPoints: 1,
  });

  assert.equal(first.status, "pending");
  assert.equal(second.status, "confirmed");
  assert.equal(second.newlyConfirmed, true);
  assert.equal(third.status, "confirmed");
  assert.equal(third.newlyConfirmed, false);
});

test("a weak result or changed junction restarts the consecutive strong-match count", () => {
  const stabilizer = new WifiMatchStabilizer();
  const j01Match = {
    status: "matched",
    junctionId: "J01",
    matchedAccessPoints: 2,
  };

  assert.equal(stabilizer.observe(j01Match).status, "pending");
  assert.equal(stabilizer.observe({ status: "unmatched" }).status, "unmatched");
  assert.equal(stabilizer.observe(j01Match).status, "pending");
  assert.deepEqual(
    stabilizer.observe({
      status: "matched",
      junctionId: "J02",
      matchedAccessPoints: 2,
    }),
    {
      status: "pending",
      junctionId: "J02",
      consecutiveMatches: 1,
      newlyConfirmed: false,
    },
  );
});

test("one-router matches can be stabilized for live confirmation", () => {
  const stabilizer = new WifiMatchStabilizer();

  assert.deepEqual(
    stabilizer.observe({
      status: "matched",
      junctionId: "J01",
      matchedAccessPoints: 1,
    }),
    {
      status: "pending",
      junctionId: "J01",
      consecutiveMatches: 1,
      newlyConfirmed: false,
    },
  );
});

test("a scan matching a calibrated junction updates to that junction", () => {
  const junctionFingerprint = fingerprints.filter(
    (entry) => entry.junctionId === "J01",
  );
  const scan = scanAt("J01");
  const match = matchWifiFingerprint(scan, junctionFingerprint);
  const calibratedBssids = new Set(
    junctionFingerprint[0].accessPoints.map((accessPoint) => accessPoint.bssid),
  );

  assert.equal(match.status, "matched");
  assert.equal(match.junctionId, "J01");
  assert.equal(
    match.matchedAccessPoints,
    scan.filter(
      (accessPoint) =>
        accessPoint.rssi >= -85 && calibratedBssids.has(accessPoint.bssid),
    ).length,
  );
});

test("BSSID matching is case-insensitive and ignores unrelated routers", () => {
  const scan = scanAt("J02").map((entry) => ({
    ...entry,
    bssid: entry.bssid.toLowerCase(),
  }));
  scan.push({ bssid: "AA:BB:CC:DD:EE:FF", rssi: -50 });

  assert.equal(
    matchWifiFingerprint(
      scan,
      fingerprints.filter((entry) => entry.junctionId === "J02"),
    ).junctionId,
    "J02",
  );
});

test("one matching calibrated router can identify a unique junction", () => {
  const scan = [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -60 }];
  const singleRouterFingerprints = [
    {
      junctionId: "J01",
      accessPoints: [
        { bssid: "AA:BB:CC:DD:EE:01", samples: [-60] },
        { bssid: "AA:BB:CC:DD:EE:02", samples: [-70] },
      ],
    },
  ];

  assert.deepEqual(matchWifiFingerprint(scan, singleRouterFingerprints), {
    status: "matched",
    junctionId: "J01",
    scoreDb: 5,
    matchedAccessPoints: 1,
    marginDb: Infinity,
  });
});

test("missing routers in a trained fingerprint do not outweigh a strong observed match", () => {
  const manyAccessPoints = Array.from({ length: 10 }, (_, index) => ({
    bssid: `AA:BB:CC:DD:EE:${String(index).padStart(2, "0")}`,
    samples: [-60],
  }));
  const match = matchWifiFingerprint(
    [{ bssid: manyAccessPoints[0].bssid, rssi: -60 }],
    [{ junctionId: "J01", accessPoints: manyAccessPoints }],
  );

  assert.equal(match.status, "matched");
  assert.equal(match.junctionId, "J01");
  assert.equal(match.scoreDb, 9);
  assert.equal(match.matchedAccessPoints, 1);
});

test("a scan with no calibrated routers does not identify a location", () => {
  const scan = [{ bssid: "AA:BB:CC:DD:EE:FF", rssi: -50 }];

  assert.deepEqual(matchWifiFingerprint(scan, fingerprints), {
    status: "unmatched",
    reason: "insufficient-overlap",
  });
});

test("each scan matches independently and ignores signals below -85 dBm", () => {
  const singleRouterFingerprints = [
    {
      junctionId: "J01",
      accessPoints: [{ bssid: "AA:BB:CC:DD:EE:01", samples: [-60] }],
    },
  ];
  const bssid = "AA:BB:CC:DD:EE:01";

  assert.equal(
    matchWifiFingerprint([{ bssid, rssi: -60 }], singleRouterFingerprints)
      .status,
    "matched",
  );
  assert.deepEqual(
    matchWifiFingerprint([{ bssid, rssi: -80 }], singleRouterFingerprints),
    {
      status: "unmatched",
      reason: "weak-match",
      best: { junctionId: "J01", scoreDb: 20, matchedAccessPoints: 1 },
    },
  );
  assert.deepEqual(
    matchWifiFingerprint([{ bssid, rssi: -86 }], singleRouterFingerprints),
    { status: "unmatched", reason: "insufficient-overlap" },
  );
});

test("similar RSSI matches are rejected as ambiguous", () => {
  const scan = [
    { bssid: "AA:BB:CC:DD:EE:01", rssi: -70.67 },
    { bssid: "AA:BB:CC:DD:EE:02", rssi: -74 },
  ];

  const match = matchWifiFingerprint(scan, [
    {
      junctionId: "J01",
      accessPoints: [
        { bssid: "AA:BB:CC:DD:EE:01", samples: [-70] },
        { bssid: "AA:BB:CC:DD:EE:02", samples: [-74] },
      ],
    },
    {
      junctionId: "J02",
      accessPoints: [
        { bssid: "AA:BB:CC:DD:EE:01", samples: [-71] },
        { bssid: "AA:BB:CC:DD:EE:02", samples: [-73] },
      ],
    },
  ]);

  assert.equal(match.status, "unmatched");
  assert.equal(match.reason, "ambiguous");
});

test("large RSSI differences are rejected as a weak match", () => {
  const scan = scanAt("J02").map((entry) => ({ ...entry, rssi: 0 }));

  const match = matchWifiFingerprint(
    scan,
    fingerprints.filter((entry) => entry.junctionId === "J02"),
  );

  assert.equal(match.status, "unmatched");
  assert.equal(match.reason, "weak-match");
});

test("leave-one-scan-out calibration never confidently selects the wrong junction", () => {
  let acceptedMatches = 0;

  for (const actual of defaultTraining.samples) {
    const trainingFingerprints = buildWifiFingerprints(
      [],
      defaultTraining.samples.filter((sample) => sample !== actual),
    );
    const match = matchWifiFingerprint(
      actual.scanResults,
      trainingFingerprints,
      matchOptionsAt(actual.junctionId),
    );

    if (match.status === "matched") {
      acceptedMatches += 1;
      assert.equal(match.junctionId, actual.junctionId);
    }
  }

  assert.ok(
    acceptedMatches >= 75,
    `only ${acceptedMatches} of 90 calibration scans matched`,
  );
});

test("the positioning provider accepts a Wi-Fi checkpoint update", () => {
  const provider = new CheckpointPositioningProvider();
  let update;
  provider.start((value) => {
    update = value;
  });

  provider.confirmCheckpoint("J01", "wifi");

  assert.equal(update.nodeId, "J01");
  assert.equal(update.source, "wifi");
});

test("the positioning provider records a user-confirmed Wi-Fi suggestion", () => {
  const provider = new CheckpointPositioningProvider();
  let update;
  provider.start((value) => {
    update = value;
  });

  provider.confirmCheckpoint("J01", "wifi-confirmed");

  assert.equal(update.nodeId, "J01");
  assert.equal(update.source, "wifi-confirmed");
});
