import test from "node:test";
import assert from "node:assert/strict";
import { setupMapControls } from "../src/map.js";

class MockTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  dispatch(type, event = {}) {
    this.listeners.get(type)?.(event);
  }
}

function createMapControls(initialViewBox = "0 0 800 1200") {
  const zoomIn = new MockTarget();
  zoomIn.dataset = { mapZoom: "in" };
  const zoomOut = new MockTarget();
  zoomOut.dataset = { mapZoom: "out" };
  const reset = new MockTarget();
  const frame = {
    querySelectorAll: () => [zoomIn, zoomOut],
    querySelector: () => reset,
  };
  const attributes = new Map([["viewBox", initialViewBox]]);
  const svg = new MockTarget();
  svg.getAttribute = (name) => attributes.get(name) ?? null;
  svg.setAttribute = (name, value) => attributes.set(name, value);
  svg.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 400,
    height: 600,
  });
  svg.setPointerCapture = () => {};
  const viewChanges = [];
  setupMapControls(
    frame,
    svg,
    { width: 800, height: 1200 },
    (viewBox) => viewChanges.push(viewBox),
  );
  const getViewBox = () => attributes.get("viewBox").split(" ").map(Number);

  return { zoomIn, zoomOut, reset, svg, getViewBox, viewChanges };
}

test("map zoom buttons zoom in and out from the current view", () => {
  const { zoomIn, zoomOut, getViewBox } = createMapControls();

  zoomIn.dispatch("click");
  assert.ok(getViewBox()[2] < 800);

  zoomOut.dispatch("click");
  assert.ok(Math.abs(getViewBox()[2] - 800) < 1e-8);
});

test("map controls retain a restored manual viewBox", () => {
  const { zoomIn, getViewBox } = createMapControls("100 200 400 600");

  zoomIn.dispatch("click");

  assert.ok(Math.abs(getViewBox()[2] - 400 / 1.35) < 1e-8);
});

test("map pointers pan when dragged and zoom smoothly with a two-pointer pinch", () => {
  const { zoomIn, svg, getViewBox } = createMapControls();
  zoomIn.dispatch("click");
  const beforePan = getViewBox();
  svg.dispatch("pointerdown", {
    pointerId: 1,
    pointerType: "touch",
    clientX: 100,
    clientY: 100,
  });
  svg.dispatch("pointermove", {
    pointerId: 1,
    clientX: 140,
    clientY: 120,
  });
  svg.dispatch("pointerup", { pointerId: 1 });
  assert.notEqual(getViewBox()[0], beforePan[0]);

  const beforePinch = getViewBox()[2];
  svg.dispatch("pointerdown", {
    pointerId: 2,
    pointerType: "touch",
    clientX: 100,
    clientY: 200,
  });
  svg.dispatch("pointerdown", {
    pointerId: 3,
    pointerType: "touch",
    clientX: 300,
    clientY: 200,
  });
  svg.dispatch("pointermove", {
    pointerId: 2,
    clientX: 50,
    clientY: 200,
  });
  svg.dispatch("pointermove", {
    pointerId: 3,
    clientX: 350,
    clientY: 200,
  });
  const afterPinchIn = getViewBox()[2];
  assert.ok(afterPinchIn < beforePinch);
  svg.dispatch("pointermove", {
    pointerId: 2,
    clientX: 100,
    clientY: 200,
  });
  svg.dispatch("pointermove", {
    pointerId: 3,
    clientX: 300,
    clientY: 200,
  });
  assert.ok(getViewBox()[2] > afterPinchIn);
  svg.dispatch("pointerup", { pointerId: 2 });
  svg.dispatch("pointerup", { pointerId: 3 });
});

test("map reset restores the full floor plan and reports the manual view", () => {
  const { zoomIn, reset, getViewBox, viewChanges } = createMapControls();
  zoomIn.dispatch("click");
  reset.dispatch("click");

  assert.deepEqual(getViewBox(), [0, 0, 800, 1200]);
  assert.deepEqual(viewChanges.at(-1), {
    x: 0,
    y: 0,
    width: 800,
    height: 1200,
  });
});
