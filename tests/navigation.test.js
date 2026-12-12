import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDirections, createAdjacency, estimateWalkMinutes, findRoute, searchDestinations } from "../src/navigation.js";
import { renderMap } from "../src/map.js";
import { parseLocationCode } from "../src/location-code.js";
import JSZip from "jszip";
import { buildQrArchive } from "../src/qr-generator.js";

const graph = JSON.parse(
  await readFile(new URL("../src/data/hospital-second-floor.json", import.meta.url), "utf8"),
);
const walkableCells = new Uint8Array(
  graph.walkablePathMask.width * graph.walkablePathMask.height,
);
for (const encodedRow of graph.walkablePathMask.rows.split(";")) {
  const [y, ...ranges] = encodedRow.split(",").map(Number);
  for (let index = 0; index < ranges.length; index += 2) {
    walkableCells.fill(
      1,
      y * graph.walkablePathMask.width + ranges[index],
      y * graph.walkablePathMask.width + ranges[index + 1] + 1,
    );
  }
}

function assertRouteFollowsWalkablePath(route) {
  const routeEdge = route.edges[0];
  assert.equal(routeEdge.kind, "walkable-route");
  assert.ok(routeEdge.path.length > 3);
  const path = routeEdge.path.slice(1, -1);
  assert.ok(path.length > 1);
  for (let index = 0; index < path.length; index += 1) {
    const point = path[index];
    const x = Math.round(
      (point.x * graph.walkablePathMask.width) /
        graph.mapCoordinateSystem.width,
    );
    const y = Math.round(
      (point.y * graph.walkablePathMask.height) /
        graph.mapCoordinateSystem.height,
    );
    assert.equal(
      walkableCells[y * graph.walkablePathMask.width + x],
      1,
      `route leaves blue path at ${x}, ${y}`,
    );
    if (index > 0) {
      const previous = path[index - 1];
      const previousX = Math.round(
        (previous.x * graph.walkablePathMask.width) /
          graph.mapCoordinateSystem.width,
      );
      const previousY = Math.round(
        (previous.y * graph.walkablePathMask.height) /
          graph.mapCoordinateSystem.height,
      );
      assert.ok(Math.abs(x - previousX) <= 1);
      assert.ok(Math.abs(y - previousY) <= 1);
    }
  }
}

test("the imported floor graph retains every registered node and edge", () => {
  assert.equal(graph.nodes.length, 96);
  assert.equal(graph.edges.length, 101);
  assert.equal(graph.edges.filter((edge) => edge.kind === "corridor").length, 27);
  assert.equal(graph.edges.filter((edge) => edge.kind === "room-access").length, 73);
  assert.equal(graph.nodes.find((node) => node.id === "MAIN_ENTRANCE").type, "entrance");
  assert.equal(graph.nodes.find((node) => node.id === "R61").type, "stair");
  assert.equal(graph.nodes.find((node) => node.id === "R70").type, "washroom");
  assert.equal(graph.nodes.find((node) => node.id === "R01").name, "N-211A Electrical & Electronics Workshop");
  assert.equal(graph.nodes.find((node) => node.id === "R14").name, "S-212B Microwave Lab");
  assert.deepEqual(graph.nodes.find((node) => node.id === "R01").mapCoordinates, {
    x: 430.18,
    y: 45.03,
  });
  assert.deepEqual(graph.nodes.find((node) => node.id === "R73").mapCoordinates, {
    x: 69.8,
    y: 741.7,
  });
  assert.equal(graph.mapCoordinateSystem.width, 812.52);
  assert.equal(graph.mapCoordinateSystem.height, 1247.04);
  assert.equal(graph.walkablePathMask.width, 813);
  assert.equal(graph.walkablePathMask.height, 1247);
  assert.equal(graph.edges.find((edge) => edge.kind === "entrance-access").distanceM, 0);

  for (const node of graph.nodes.filter((entry) => entry.id.startsWith("R"))) {
    assert.ok(node.mapCoordinates.x >= 0 && node.mapCoordinates.x <= graph.mapCoordinateSystem.width);
    assert.ok(node.mapCoordinates.y >= 0 && node.mapCoordinates.y <= graph.mapCoordinateSystem.height);
  }

  const adjacency = createAdjacency(graph);
  for (const node of graph.nodes) {
    assert.ok(Array.isArray(node.connectedNodes), `${node.id} has no connections`);
    assert.deepEqual(
      node.connectedNodes.map((connection) => connection.nodeId).sort(),
      adjacency.get(node.id).map((connection) => connection.nodeId).sort(),
    );
  }
});

test("the demonstration route from J02 to the EEE PG lab follows the blue path", () => {
  const route = findRoute(graph, "J02", "R10");
  assert.deepEqual(route.nodeIds, ["J02", "R10"]);
  assertRouteFollowsWalkablePath(route);
  assert.equal(buildDirections(graph, route).length, 1);
  assert.match(buildDirections(graph, route)[0].title, /highlighted corridor path/);
});

test("N-202 to the microwave lab follows only the mapped blue corridors", () => {
  const route = findRoute(graph, "R12", "R14");

  assertRouteFollowsWalkablePath(route);
  assert.ok(route.distanceM > 120 && route.distanceM < 160);
  assert.ok(route.edges[0].path.some((point) => point.y < 300));
  assert.equal(buildDirections(graph, route).length, 1);
});

test("the entrance QR routes from the user-selected J01 position", () => {
  const route = findRoute(graph, "MAIN_ENTRANCE", "R10");
  assert.deepEqual(route.nodeIds, ["MAIN_ENTRANCE", "R10"]);
  assertRouteFollowsWalkablePath(route);
  assert.ok(route.distanceM > 0);
  assert.ok(buildDirections(graph, route)[0].title.includes("N-205A"));
  assert.equal(findRoute(graph, "MAIN_ENTRANCE", "J01").distanceM, 0);
});

test("room-to-room routes follow the blue network and can be recalculated", () => {
  const roomRoute = findRoute(graph, "R10", "R59");
  assertRouteFollowsWalkablePath(roomRoute);
  assert.equal(roomRoute.nodeIds.length, 2);
  assert.ok(roomRoute.distanceM > 0);

  const recalculated = findRoute(graph, "J10", "R10");
  assertRouteFollowsWalkablePath(recalculated);
  assert.deepEqual(recalculated.nodeIds, ["J10", "R10"]);
  assert.ok(buildDirections(graph, recalculated)[0].title.includes("N-205A"));
});

test("search finds partial room names and punctuation-free room numbers", () => {
  assert.ok(searchDestinations(graph, "N205A").some((node) => node.id === "R10"));
  assert.ok(searchDestinations(graph, "physics").some((node) => node.id === "R02"));
  assert.ok(searchDestinations(graph, "r1").some((node) => node.id === "R01"));
  assert.ok(searchDestinations(graph, "r14").some((node) => node.id === "R14"));
  assert.ok(searchDestinations(graph, "women washroom").some((node) => node.id === "R71"));
  assert.ok(searchDestinations(graph, "stairs").some((node) => node.type === "stair"));
  assert.ok(searchDestinations(graph, "second floor").length > 0);
  assert.deepEqual(searchDestinations(graph, "not a room"), []);
});

test("all registered room and facility nodes connect to the blue network", () => {
  for (const node of graph.nodes.filter((entry) => entry.id.startsWith("R"))) {
    const route = findRoute(graph, "MAIN_ENTRANCE", node.id);
    assert.ok(route, `no blue-path route to ${node.id}`);
    assertRouteFollowsWalkablePath(route);
  }
});

test("the visitor map renders corridor path geometry and just the endpoints", () => {
  const route = findRoute(graph, "MAIN_ENTRANCE", "R10");
  const svg = { innerHTML: "" };

  renderMap(svg, graph, route, "MAIN_ENTRANCE", "R10");

  assert.equal((svg.innerHTML.match(/class="map-marker/g) ?? []).length, 2);
  assert.match(svg.innerHTML, /class="route-line"/);
  assert.ok((svg.innerHTML.match(/ L /g) ?? []).length > 20);
  assert.match(svg.innerHTML, /START/);
  assert.match(svg.innerHTML, /DESTINATION/);
});

test("QR parsing accepts registered IDs and JSON but rejects unknown and wrong-floor codes", () => {
  assert.equal(parseLocationCode("j07", graph).id, "J07");
  assert.equal(
    parseLocationCode(
      JSON.stringify({
        location_id: "J02",
        floor_id: "SECOND_FLOOR",
        location_name: "West Spine Lower Junction",
      }),
      graph,
    ).id,
    "J02",
  );
  assert.equal(
    parseLocationCode('{"location_id":"MAIN_ENTRANCE"}', graph).id,
    "MAIN_ENTRANCE",
  );
  assert.throws(() => parseLocationCode('{"location_id":"UNKNOWN"}', graph), /not registered/);
  assert.throws(
    () => parseLocationCode('{"location_id":"J02","floor_id":"FIRST_FLOOR"}', graph),
    /different floor/,
  );
});

test("walk-time estimates handle zero-distance and positive routes", () => {
  assert.equal(estimateWalkMinutes(0), 0);
  assert.equal(estimateWalkMinutes(2), 1);
  assert.equal(estimateWalkMinutes(145), 3);
});

test("unconnected nodes do not produce a fabricated route", () => {
  const disconnectedGraph = {
    nodes: graph.nodes.filter((node) => ["J01", "J17"].includes(node.id)),
    edges: [],
  };
  assert.equal(findRoute(disconnectedGraph, "J01", "J17"), null);
});

test("QR archive contains a PNG for every registered map location", async () => {
  const archiveBlob = await buildQrArchive(graph);
  const archive = await JSZip.loadAsync(archiveBlob);
  const files = Object.values(archive.files).filter((file) => !file.dir);
  assert.equal(files.length, 96);

  const checkpoint = await archive.file("J02-west-spine-lower.png").async("uint8array");
  assert.deepEqual(Array.from(checkpoint.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(archive.file("r1-n-211a-electrical-electronics-workshop.png"));
  assert.ok(archive.file("MAIN_ENTRANCE-main-entrance.png"));
});
