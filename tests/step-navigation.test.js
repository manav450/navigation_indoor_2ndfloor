import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { findRoute } from "../src/navigation.js";
import {
  createRouteGeometry,
  createStepDetector,
  findNextRouteJunction,
  sliceRouteAtDistance,
} from "../src/step-navigation.js";
import { renderMap } from "../src/map.js";

const graph = JSON.parse(
  await readFile(
    new URL("../src/data/hospital-second-floor.json", import.meta.url),
    "utf8",
  ),
);

function makeRoute(points) {
  const nodesById = new Map([
    ["J01", { mapCoordinates: points[0] }],
    ["R01", { mapCoordinates: points[points.length - 1] }],
  ]);
  const route = {
    nodeIds: ["J01", "R01"],
    edges: [{ path: points }],
  };
  const geometry = createRouteGeometry(
    route,
    nodesById,
    { width: 10, height: 10 },
    0.1,
  );
  return { route, nodesById, geometry };
}

test("step progress interpolates along the route in meters", () => {
  const { geometry } = makeRoute([
    { x: 0, y: 0 },
    { x: 3, y: 4 },
    { x: 3, y: 10 },
  ]);

  const slice = sliceRouteAtDistance(geometry, 0.7);

  assert.equal(geometry.totalDistanceM, 1.1);
  assert.equal(slice.position.x, 3);
  assert.ok(Math.abs(slice.position.y - 6) < 1e-10);
  assert.equal(slice.points.length, 2);
  assert.deepEqual(slice.points[1], { x: 3, y: 10 });
  assert.ok(Math.abs(slice.remainingDistanceM - 0.4) < 1e-10);
});

test("route progress clamps at the destination", () => {
  const { geometry } = makeRoute([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);

  const slice = sliceRouteAtDistance(geometry, 2);

  assert.deepEqual(slice.position, { x: 10, y: 0 });
  assert.deepEqual(slice.points, [{ x: 10, y: 0 }]);
  assert.equal(slice.remainingDistanceM, 0);
});

test("route geometry ignores duplicated edge joints", () => {
  const nodesById = new Map([
    ["J01", { mapCoordinates: { x: 0, y: 0 } }],
    ["J02", { mapCoordinates: { x: 10, y: 0 } }],
    ["R01", { mapCoordinates: { x: 20, y: 0 } }],
  ]);
  const geometry = createRouteGeometry(
    {
      nodeIds: ["J01", "J02", "R01"],
      edges: [
        { path: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
        { path: [{ x: 10, y: 0 }, { x: 20, y: 0 }] },
      ],
    },
    nodesById,
    { width: 20, height: 10 },
    0.1,
  );

  assert.deepEqual(geometry.points, [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 20, y: 0 },
  ]);
  assert.equal(geometry.totalDistanceM, 2);
});

test("map route geometry uses the same meter scale as route distance", () => {
  const route = findRoute(graph, "J02", "R14");
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const geometry = createRouteGeometry(
    route,
    nodesById,
    graph.mapCoordinateSystem,
    graph.walkablePathMask.metersPerPixel,
    graph.walkablePathMask.width,
    graph.walkablePathMask.height,
  );

  assert.ok(Math.abs(geometry.totalDistanceM - route.distanceM) < 1e-8);
});

test("the next route junction is selected using the live step position", () => {
  const nodesById = new Map([
    ["J01", { mapCoordinates: { x: 0, y: 0 } }],
    ["R01", { mapCoordinates: { x: 20, y: 0 } }],
  ]);
  const geometry = createRouteGeometry(
    {
      nodeIds: ["J01", "R01"],
      edges: [{ path: [{ x: 0, y: 0 }, { x: 20, y: 0 }] }],
    },
    nodesById,
    { width: 20, height: 10 },
    0.1,
  );
  const next = findNextRouteJunction(
    geometry,
    [
      { id: "J01", type: "junction", mapCoordinates: { x: 0, y: 0 } },
      { id: "J02", type: "junction", mapCoordinates: { x: 10, y: 0 } },
      { id: "J03", type: "junction", mapCoordinates: { x: 20, y: 0 } },
    ],
    0.7,
  );

  assert.equal(next.id, "J02");
  assert.ok(Math.abs(next.distanceFromPositionM - 0.3) < 1e-10);

  const afterJ02 = findNextRouteJunction(
    geometry,
    [
      { id: "J01", type: "junction", mapCoordinates: { x: 0, y: 0 } },
      { id: "J02", type: "junction", mapCoordinates: { x: 10, y: 0 } },
      { id: "J03", type: "junction", mapCoordinates: { x: 20, y: 0 } },
    ],
    1.1,
  );
  assert.equal(afterJ02.id, "J03");
});

test("the map draws the remaining route from the moving position", () => {
  const graph = {
    mapImage: "/floor.png",
    mapCoordinateSystem: { width: 10, height: 10 },
    walkablePathMask: {
      width: 10,
      height: 10,
      metersPerPixel: 0.1,
    },
    nodes: [
      { id: "J01", type: "junction", mapCoordinates: { x: 0, y: 0 } },
      { id: "R01", type: "room", name: "Room 1", mapCoordinates: { x: 10, y: 0 } },
    ],
  };
  const route = {
    nodeIds: ["J01", "R01"],
    edges: [
      {
        path: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
      },
    ],
  };
  const svg = { innerHTML: "" };

  renderMap(svg, graph, route, "J01", "R01", 0.7);

  assert.match(svg.innerHTML, /class="route-line" d="M 7 0 L 10 0"/);
  assert.match(svg.innerHTML, /class="map-marker is-start"/);
  assert.match(svg.innerHTML, />YOU<\/text>/);
  assert.doesNotMatch(svg.innerHTML, /route-line" d="M 0 0/);
});

test("device motion requests permission and reports debounced steps", async () => {
  const originalDeviceMotion = Object.getOwnPropertyDescriptor(
    globalThis,
    "DeviceMotionEvent",
  );
  const originalAddEventListener = Object.getOwnPropertyDescriptor(
    globalThis,
    "addEventListener",
  );
  const originalRemoveEventListener = Object.getOwnPropertyDescriptor(
    globalThis,
    "removeEventListener",
  );
  const originalNow = Date.now;
  const listeners = new Map();
  let now = 1_000;
  const steps = [];
  let permissionRequested = false;
  globalThis.DeviceMotionEvent = class {
    static requestPermission() {
      permissionRequested = true;
      return Promise.resolve("granted");
    }
  };
  globalThis.addEventListener = (name, handler) => listeners.set(name, handler);
  globalThis.removeEventListener = (name) => listeners.delete(name);
  Date.now = () => now;

  try {
    const detectorPromise = createStepDetector((step) => steps.push(step));
    assert.equal(permissionRequested, true);
    const cleanup = await detectorPromise;
    const motionHandler = listeners.get("devicemotion");
    const sendAcceleration = (x) =>
      motionHandler({ acceleration: { x, y: 0, z: 0 } });

    for (let index = 0; index < 6; index += 1) {
      sendAcceleration(0);
    }
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    assert.deepEqual(steps, [0.7]);

    now += 350;
    sendAcceleration(0);
    sendAcceleration(0);
    sendAcceleration(0);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    sendAcceleration(2);
    assert.deepEqual(steps, [0.7, 0.7]);

    cleanup();
    assert.equal(listeners.has("devicemotion"), false);
  } finally {
    Date.now = originalNow;
    if (originalDeviceMotion) {
      Object.defineProperty(globalThis, "DeviceMotionEvent", originalDeviceMotion);
    } else {
      delete globalThis.DeviceMotionEvent;
    }
    if (originalAddEventListener) {
      Object.defineProperty(globalThis, "addEventListener", originalAddEventListener);
    } else {
      delete globalThis.addEventListener;
    }
    if (originalRemoveEventListener) {
      Object.defineProperty(
        globalThis,
        "removeEventListener",
        originalRemoveEventListener,
      );
    } else {
      delete globalThis.removeEventListener;
    }
  }
});

test("stationary accelerometer noise does not create steps", async () => {
  const originalDeviceMotion = Object.getOwnPropertyDescriptor(
    globalThis,
    "DeviceMotionEvent",
  );
  const originalAddEventListener = Object.getOwnPropertyDescriptor(
    globalThis,
    "addEventListener",
  );
  const originalRemoveEventListener = Object.getOwnPropertyDescriptor(
    globalThis,
    "removeEventListener",
  );
  const listeners = new Map();
  const steps = [];
  globalThis.DeviceMotionEvent = class {};
  globalThis.addEventListener = (name, handler) => listeners.set(name, handler);
  globalThis.removeEventListener = (name) => listeners.delete(name);

  try {
    const cleanup = await createStepDetector((step) => steps.push(step));
    const motionHandler = listeners.get("devicemotion");
    for (let index = 0; index < 80; index += 1) {
      const noise = index % 2 === 0 ? 0.2 : -0.2;
      motionHandler({ acceleration: { x: noise, y: 0.1, z: -0.1 } });
    }

    assert.deepEqual(steps, []);
    cleanup();
  } finally {
    if (originalDeviceMotion) {
      Object.defineProperty(globalThis, "DeviceMotionEvent", originalDeviceMotion);
    } else {
      delete globalThis.DeviceMotionEvent;
    }
    if (originalAddEventListener) {
      Object.defineProperty(globalThis, "addEventListener", originalAddEventListener);
    } else {
      delete globalThis.addEventListener;
    }
    if (originalRemoveEventListener) {
      Object.defineProperty(
        globalThis,
        "removeEventListener",
        originalRemoveEventListener,
      );
    } else {
      delete globalThis.removeEventListener;
    }
  }
});
