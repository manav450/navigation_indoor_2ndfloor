import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CheckpointPositioningProvider } from "../src/positioning.js";
import {
  getWifiMatchCandidate,
  getWifiScanResults,
  isConfidentMatchForNextJunction,
  matchWifiFingerprint,
  WifiMatchStabilizer,
} from "../src/wifi-positioning.js";

const { fingerprints } = JSON.parse(
  await readFile(new URL("../src/data/wifi-fingerprints.json", import.meta.url), "utf8"),
);

function scanAt(junctionId, sampleIndex = 0) {
  const fingerprint = fingerprints.find((entry) => entry.junctionId === junctionId);
  return fingerprint.accessPoints.map((accessPoint) => ({
    bssid: accessPoint.bssid,
    rssi: accessPoint.samples[sampleIndex],
  }));
}

test("Wi-Fi fingerprints cover all junction IDs and preserve missing calibration", () => {
  assert.equal(fingerprints.length, 22);
  assert.deepEqual(
    fingerprints.filter((entry) => entry.accessPoints.length === 0).map((entry) => entry.junctionId),
    ["J07", "J14", "J17", "J18", "J19", "J20"],
  );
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
  const match = matchWifiFingerprint(scanAt("J01"), fingerprints);

  assert.equal(match.status, "matched");
  assert.equal(match.junctionId, "J01");
  assert.equal(match.matchedAccessPoints, 3);
});

test("BSSID matching is case-insensitive and ignores unrelated routers", () => {
  const scan = scanAt("J02").map((entry) => ({
    ...entry,
    bssid: entry.bssid.toLowerCase(),
  }));
  scan.push({ bssid: "AA:BB:CC:DD:EE:FF", rssi: -50 });

  assert.equal(matchWifiFingerprint(scan, fingerprints).junctionId, "J02");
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
    { bssid: "C8:84:8C:22:11:6C", rssi: -70.67 },
    { bssid: "0C:F4:D5:19:A6:2C", rssi: -74 },
  ];

  const match = matchWifiFingerprint(scan, fingerprints);

  assert.equal(match.status, "unmatched");
  assert.equal(match.reason, "ambiguous");
});

test("large RSSI differences are rejected as a weak match", () => {
  const scan = scanAt("J02").map((entry) => ({ ...entry, rssi: 0 }));

  const match = matchWifiFingerprint(scan, fingerprints);

  assert.equal(match.status, "unmatched");
  assert.equal(match.reason, "weak-match");
});

test("leave-one-reading-out calibration never confidently selects the wrong junction", () => {
  let acceptedMatches = 0;

  for (const actual of fingerprints.filter((entry) => entry.accessPoints.length)) {
    for (let sampleIndex = 0; sampleIndex < 3; sampleIndex += 1) {
      const scan = actual.accessPoints.map((accessPoint) => ({
        bssid: accessPoint.bssid,
        rssi: accessPoint.samples[sampleIndex],
      }));
      const trainingFingerprints = fingerprints.map((entry) => ({
        ...entry,
        accessPoints: entry.accessPoints.map((accessPoint) => ({
          ...accessPoint,
          samples: accessPoint.samples.filter((_, index) => index !== sampleIndex),
        })),
      }));
      const match = matchWifiFingerprint(scan, trainingFingerprints);

      if (match.status === "matched") {
        acceptedMatches += 1;
        assert.equal(match.junctionId, actual.junctionId);
      }
    }
  }

  assert.ok(acceptedMatches >= 35, `only ${acceptedMatches} of 48 calibration scans matched`);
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
