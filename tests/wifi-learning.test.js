import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWifiFingerprints,
  createWifiLearningState,
  getWifiTrainingProgress,
  loadWifiLearning,
  mergeWifiLearning,
  normalizeWifiScan,
  parseWifiLearningData,
  saveWifiLearning,
  serializeWifiLearning,
  WIFI_LEARNING_STORAGE_KEY,
} from "../src/wifi-learning.js";

test("learned scans contain normalized BSSID and valid RSSI only", () => {
  assert.deepEqual(
    normalizeWifiScan([
      { bssid: " aa:bb:cc:dd:ee:ff ", rssi: -62, frequency: 5200 },
      { bssid: "", rssi: -60 },
      { bssid: "AA:BB:CC:DD:EE:00", rssi: -130 },
      { bssid: "AA:BB:CC:DD:EE:01", rssi: Number.NaN },
    ]),
    [{ bssid: "AA:BB:CC:DD:EE:FF", rssi: -62 }],
  );
});

test("confirmed scans extend supplied fingerprints without mutating them", () => {
  const base = [
    {
      junctionId: "J01",
      accessPoints: [{ bssid: "AA:BB:CC:DD:EE:01", samples: [-50] }],
    },
    { junctionId: "J07", accessPoints: [] },
  ];
  const combined = buildWifiFingerprints(base, [
    {
      junctionId: "J01",
      scanResults: [{ bssid: "aa:bb:cc:dd:ee:01", rssi: -55 }],
    },
    {
      junctionId: "J07",
      scanResults: [{ bssid: "AA:BB:CC:DD:EE:07", rssi: -68 }],
    },
  ]);

  assert.deepEqual(combined[0].accessPoints[0].samples, [-50, -55]);
  assert.deepEqual(combined[1].accessPoints, [
    { bssid: "AA:BB:CC:DD:EE:07", samples: [-68] },
  ]);
  assert.deepEqual(base[0].accessPoints[0].samples, [-50]);
  assert.deepEqual(base[1].accessPoints, []);
});

test("existing route-training data migrates into the simple confirmed-scan store", () => {
  const values = new Map([
    [
      WIFI_LEARNING_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        routes: [
          {
            id: "J01-J02",
            startId: "J01",
            endId: "J02",
            checkpoints: ["J01", "J02"],
          },
        ],
        samples: [
          {
            routeId: "J01-J02",
            walkNumber: 1,
            junctionId: "J01",
            capturedAt: "2026-12-13T00:00:00.000Z",
            scanResults: [
              { bssid: "aa:bb:cc:dd:ee:01", rssi: -60, frequency: 5200 },
            ],
          },
        ],
        feedbackSamples: [
          {
            junctionId: "J02",
            capturedAt: "2026-12-13T00:01:00.000Z",
            scanResults: [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -66 }],
          },
        ],
        testRuns: [{ results: [{ expectedJunctionId: "J01" }] }],
      }),
    ],
  ]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };

  const migrated = loadWifiLearning(storage);

  assert.deepEqual(migrated, {
    version: 1,
    samples: [
      {
        junctionId: "J01",
        capturedAt: "2026-12-13T00:00:00.000Z",
        scanResults: [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -60 }],
      },
      {
        junctionId: "J02",
        capturedAt: "2026-12-13T00:01:00.000Z",
        scanResults: [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -66 }],
      },
    ],
  });

  saveWifiLearning(migrated, storage);
  assert.deepEqual(
    JSON.parse(values.get(WIFI_LEARNING_STORAGE_KEY)),
    migrated,
  );
});

test("new confirmed scans persist locally", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const learned = createWifiLearningState();
  learned.samples.push({
    junctionId: "J07",
    capturedAt: "2026-12-13T00:01:00.000Z",
    scanResults: [{ bssid: "AA:BB:CC:DD:EE:07", rssi: -66 }],
  });

  saveWifiLearning(learned, storage);

  assert.equal(values.has(WIFI_LEARNING_STORAGE_KEY), true);
  assert.deepEqual(loadWifiLearning(storage), learned);
});

test("clearing learned scans preserves an empty local learning state", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const learned = createWifiLearningState();
  learned.samples.push({
    junctionId: "J01",
    capturedAt: "2026-12-13T00:01:00.000Z",
    scanResults: [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -60 }],
  });
  saveWifiLearning(learned, storage);

  saveWifiLearning(createWifiLearningState(), storage);

  assert.deepEqual(loadWifiLearning(storage), createWifiLearningState());
});

test("learned scans export and import without duplicates", () => {
  const learning = createWifiLearningState();
  learning.samples.push({
    junctionId: "J01",
    capturedAt: "2026-12-15T10:00:00.000Z",
    scanResults: [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -61 }],
  });
  const exported = serializeWifiLearning(learning);
  const imported = parseWifiLearningData(exported);
  const merged = mergeWifiLearning(learning, imported);

  assert.deepEqual(merged, learning);
  assert.deepEqual(
    parseWifiLearningData(
      JSON.stringify({
        version: 1,
        feedbackSamples: [
          {
            junctionId: "J02",
            capturedAt: "2026-12-15T10:01:00.000Z",
            scanResults: [{ bssid: "AA:BB:CC:DD:EE:02", rssi: -67 }],
          },
        ],
      }),
    ).samples[0].junctionId,
    "J02",
  );
});

test("learned-only scans still extend the fingerprint matcher", () => {
  const combined = buildWifiFingerprints([], [
    {
      junctionId: "J22",
      scanResults: [{ bssid: "AA:BB:CC:DD:EE:22", rssi: -64 }],
    },
  ]);

  assert.deepEqual(combined, [
    {
      junctionId: "J22",
      accessPoints: [{ bssid: "AA:BB:CC:DD:EE:22", samples: [-64] }],
    },
  ]);
});

test("training keeps only five newest samples per junction and reports progress", () => {
  const learning = createWifiLearningState();
  for (let index = 0; index < 6; index += 1) {
    learning.samples.push({
      junctionId: "J01",
      capturedAt: `2026-12-15T10:0${index}:00.000Z`,
      scanResults: [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -60 - index }],
    });
  }

  const normalized = loadWifiLearning({
    getItem: () =>
      JSON.stringify(learning),
  });
  const progress = getWifiTrainingProgress(normalized, ["J01", "J02"]);

  assert.equal(normalized.samples.length, 5);
  assert.equal(normalized.samples[0].capturedAt, "2026-12-15T10:01:00.000Z");
  assert.equal(progress.counts.get("J01"), 5);
  assert.equal(progress.completedJunctions, 1);
  assert.equal(progress.isComplete, false);
});
