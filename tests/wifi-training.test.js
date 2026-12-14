import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  buildWifiFingerprints,
  createWifiTrainingState,
  findWifiJunctionRoute,
  loadWifiTraining,
  normalizeWifiTrainingScan,
  saveWifiTraining,
  WIFI_TRAINING_STORAGE_KEY,
} from "../src/wifi-training.js";

const graph = JSON.parse(
  await readFile(
    new URL("../src/data/hospital-second-floor.json", import.meta.url),
    "utf8",
  ),
);

test("Wi-Fi training routes follow the shortest registered junction corridors", () => {
  assert.deepEqual(findWifiJunctionRoute(graph, "J01", "J08"), [
    "J01",
    "J02",
    "J07",
    "J08",
  ]);
  assert.deepEqual(findWifiJunctionRoute(graph, "J08", "J01"), [
    "J08",
    "J07",
    "J02",
    "J01",
  ]);
  assert.equal(findWifiJunctionRoute(graph, "J01", "J01"), null);
  assert.equal(findWifiJunctionRoute(graph, "R10", "J01"), null);
});

test("training scans normalize valid BSSID and RSSI readings", () => {
  assert.deepEqual(
    normalizeWifiTrainingScan([
      { bssid: " aa:bb:cc:dd:ee:ff ", rssi: -62, frequency: 5200 },
      { bssid: "", rssi: -60 },
      { bssid: "AA:BB:CC:DD:EE:00", rssi: -130 },
      { bssid: "AA:BB:CC:DD:EE:01", rssi: Number.NaN },
    ]),
    [{ bssid: "AA:BB:CC:DD:EE:FF", rssi: -62, frequency: 5200 }],
  );
});

test("confirmed training samples extend fingerprints without mutating shipped data", () => {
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
  ], [
    {
      junctionId: "J14",
      scanResults: [{ bssid: "AA:BB:CC:DD:EE:14", rssi: -72 }],
    },
  ]);

  assert.deepEqual(combined[0].accessPoints[0].samples, [-50, -55]);
  assert.deepEqual(combined[1].accessPoints, [
    { bssid: "AA:BB:CC:DD:EE:07", samples: [-68] },
  ]);
  assert.deepEqual(combined[2], {
    junctionId: "J14",
    accessPoints: [{ bssid: "AA:BB:CC:DD:EE:14", samples: [-72] }],
  });
  assert.deepEqual(base[0].accessPoints[0].samples, [-50]);
  assert.deepEqual(base[1].accessPoints, []);
});

test("Wi-Fi training progress persists locally and loads with its route samples", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const training = createWifiTrainingState();
  training.routes.push({
    id: "J01-J02",
    startId: "J01",
    endId: "J02",
    checkpoints: ["J01", "J02"],
    completedWalks: 1,
    testAttempts: 0,
  });
  training.samples.push({
    routeId: "J01-J02",
    walkNumber: 1,
    junctionId: "J01",
    capturedAt: "2026-12-13T00:00:00.000Z",
    scanResults: [{ bssid: "AA:BB:CC:DD:EE:01", rssi: -60 }],
  });
  training.feedbackSamples.push({
    junctionId: "J07",
    capturedAt: "2026-12-13T00:01:00.000Z",
    scanResults: [{ bssid: "AA:BB:CC:DD:EE:07", rssi: -66 }],
  });

  saveWifiTraining(training, storage);

  assert.equal(values.has(WIFI_TRAINING_STORAGE_KEY), true);
  assert.deepEqual(loadWifiTraining(storage), training);
});
