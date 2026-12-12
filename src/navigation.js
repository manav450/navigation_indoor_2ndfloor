const walkableNetworkCache = new WeakMap();
const WALKABLE_SNAP_LIMIT_PIXELS = 32;

export function createAdjacency(graph) {
  const adjacency = new Map(graph.nodes.map((node) => [node.id, []]));

  for (const edge of graph.edges) {
    if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) {
      throw new Error(`Edge ${edge.id} references an unknown node.`);
    }
    if (!Number.isFinite(edge.distanceM) || edge.distanceM < 0) {
      throw new Error(`Edge ${edge.id} has an invalid distance.`);
    }

    adjacency.get(edge.from).push({ nodeId: edge.to, edge });
    adjacency.get(edge.to).push({ nodeId: edge.from, edge });
  }

  return adjacency;
}

export function findRoute(graph, startId, destinationId) {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  if (!nodesById.has(startId) || !nodesById.has(destinationId)) {
    return null;
  }
  if (startId === destinationId) {
    return { nodeIds: [startId], edges: [], distanceM: 0 };
  }
  if (graph.walkablePathMask) {
    return findWalkableRoute(
      graph,
      nodesById.get(startId),
      nodesById.get(destinationId),
    );
  }

  const adjacency = createAdjacency(graph);
  const distances = new Map(graph.nodes.map((node) => [node.id, Infinity]));
  const previous = new Map();
  const unsettled = new Set(nodesById.keys());
  distances.set(startId, 0);

  while (unsettled.size > 0) {
    let currentId = null;
    let currentDistance = Infinity;
    for (const nodeId of unsettled) {
      const distance = distances.get(nodeId);
      if (distance < currentDistance) {
        currentId = nodeId;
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

    for (const { nodeId, edge } of adjacency.get(currentId)) {
      if (!unsettled.has(nodeId)) {
        continue;
      }
      const candidate = currentDistance + edge.distanceM;
      if (candidate < distances.get(nodeId)) {
        distances.set(nodeId, candidate);
        previous.set(nodeId, { nodeId: currentId, edge });
      }
    }
  }

  const distanceM = distances.get(destinationId);
  if (!Number.isFinite(distanceM)) {
    return null;
  }

  const nodeIds = [destinationId];
  const edges = [];
  let cursor = destinationId;
  while (cursor !== startId) {
    const step = previous.get(cursor);
    if (!step) {
      return null;
    }
    edges.unshift(step.edge);
    cursor = step.nodeId;
    nodeIds.unshift(cursor);
  }

  return { nodeIds, edges, distanceM };
}

export function searchDestinations(graph, query, limit = 8) {
  const normalize = (value) =>
    value
      .toLocaleLowerCase()
      .replace(/['’]s\b/g, "")
      .replace(/[^a-z0-9]/g, "");
  const normalizeNodeId = (value) =>
    normalize(value).replace(/^r0+(?=\d)/, "r");
  const normalized = normalize(query);
  if (!normalized) {
    return [];
  }
  const floorNames = `${graph.floorName} ${graph.floorId} floor 2 floor 02 level 02`;
  const matchesFloor = normalize(floorNames).includes(normalized);

  return graph.nodes
    .filter(
      (node) =>
        matchesFloor ||
        normalize(`${node.id} ${node.name} ${node.floorId}`).includes(normalized) ||
        normalizeNodeId(node.id).includes(normalized),
    )
    .sort((left, right) => {
      const leftIdMatch = normalizeNodeId(left.id).startsWith(normalized);
      const rightIdMatch = normalizeNodeId(right.id).startsWith(normalized);
      if (leftIdMatch !== rightIdMatch) {
        return leftIdMatch ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    })
    .slice(0, limit);
}

export function buildDirections(graph, route) {
  if (!route || route.nodeIds.length === 0) {
    return [];
  }

  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  if (route.edges.length === 0 || route.distanceM === 0) {
    const node = nodesById.get(route.nodeIds[route.nodeIds.length - 1]);
    return [{ title: "You are at your destination", detail: node.name }];
  }

  if (route.edges[0].kind === "walkable-route") {
    const destination = nodesById.get(route.nodeIds[route.nodeIds.length - 1]);
    return [
      {
        title: `Follow the highlighted corridor path to ${destination.name}`,
        detail: `about ${Math.round(route.distanceM)} m · The highlighted route stays on the marked walkways.`,
      },
    ];
  }

  return route.edges
    .map((edge, index) => {
      const from = nodesById.get(route.nodeIds[index]);
      const to = nodesById.get(route.nodeIds[index + 1]);
      const distance = edge.distanceM === 0 ? "0 m" : `about ${edge.distanceM} m`;
      const approach = index > 0 ? nodesById.get(route.nodeIds[index - 1]) : null;
      const turn =
        approach && from.type === "junction"
          ? calculateTurn(
              approach.mapCoordinates,
              from.mapCoordinates,
              to.mapCoordinates,
            )
          : null;

      if (edge.kind === "room-access") {
        const room = to.type === "room" ? to : from;
        const junction = to.type === "junction" ? to : from;
        return {
          title: `${turn ? `Turn ${turn} at ${junction.id}, then ` : `From ${junction.id}, `}follow the room access to ${room.name}`,
          detail: `${distance} · ${edge.segment}`,
        };
      }

      if (edge.kind === "entrance-access") {
        return to.type === "entrance"
          ? {
              title: "Arrive at the Main Entrance",
              detail: "At J01 · West spine south",
            }
          : null;
      }

      const nextJunction = to.type === "junction" ? to : from;
      return {
        title: turn
          ? `Turn ${turn} at ${from.id}, then continue to ${nextJunction.id} · ${nextJunction.name}`
          : `Continue to ${nextJunction.id} · ${nextJunction.name}`,
        detail: `${distance} · ${edge.segment}`,
      };
    })
    .filter(Boolean);
}

function calculateTurn(previous, current, next) {
  const incomingX = current.x - previous.x;
  const incomingY = current.y - previous.y;
  const outgoingX = next.x - current.x;
  const outgoingY = next.y - current.y;
  const incomingLength = Math.hypot(incomingX, incomingY);
  const outgoingLength = Math.hypot(outgoingX, outgoingY);
  if (incomingLength === 0 || outgoingLength === 0) {
    return null;
  }

  const cross = incomingX * outgoingY - incomingY * outgoingX;
  if (Math.abs(cross) < incomingLength * outgoingLength * 0.18) {
    return null;
  }
  return cross > 0 ? "right" : "left";
}

export function estimateWalkMinutes(distanceM) {
  if (distanceM <= 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(distanceM / 72));
}

function findWalkableRoute(graph, start, destination) {
  const network = getWalkableNetwork(graph);
  const startPoint = nearestWalkablePoint(network, graph, start);
  const destinationPoint = nearestWalkablePoint(network, graph, destination);
  if (
    startPoint.distance > WALKABLE_SNAP_LIMIT_PIXELS ||
    destinationPoint.distance > WALKABLE_SNAP_LIMIT_PIXELS
  ) {
    return null;
  }

  const distances = new Map([[startPoint.index, 0]]);
  const previous = new Map();
  const frontier = [];
  pushMinHeap(frontier, {
    index: startPoint.index,
    distance: 0,
    priority: gridDistance(startPoint, destinationPoint),
  });

  while (frontier.length > 0) {
    const current = popMinHeap(frontier);
    if (current.distance !== distances.get(current.index)) {
      continue;
    }
    if (current.index === destinationPoint.index) {
      break;
    }

    const x = current.index % network.width;
    const y = Math.floor(current.index / network.width);
    for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
      for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
        if (offsetX === 0 && offsetY === 0) {
          continue;
        }
        const nextX = x + offsetX;
        const nextY = y + offsetY;
        if (
          nextX < 0 ||
          nextX >= network.width ||
          nextY < 0 ||
          nextY >= network.height
        ) {
          continue;
        }

        const nextIndex = nextY * network.width + nextX;
        if (!network.cells[nextIndex]) {
          continue;
        }
        const stepDistance =
          offsetX !== 0 && offsetY !== 0 ? Math.SQRT2 : 1;
        const distance = current.distance + stepDistance;
        if (distance >= (distances.get(nextIndex) ?? Infinity)) {
          continue;
        }

        distances.set(nextIndex, distance);
        previous.set(nextIndex, current.index);
        pushMinHeap(frontier, {
          index: nextIndex,
          distance,
          priority:
            distance + gridDistance({ x: nextX, y: nextY }, destinationPoint),
        });
      }
    }
  }

  const pathDistance = distances.get(destinationPoint.index);
  if (!Number.isFinite(pathDistance)) {
    return null;
  }

  const pathIndexes = [destinationPoint.index];
  while (pathIndexes[0] !== startPoint.index) {
    const parent = previous.get(pathIndexes[0]);
    if (parent === undefined) {
      return null;
    }
    pathIndexes.unshift(parent);
  }

  const mapWidth = graph.mapCoordinateSystem.width;
  const mapHeight = graph.mapCoordinateSystem.height;
  const path = [start.mapCoordinates];
  for (const index of pathIndexes) {
    const point = {
      x: ((index % network.width) / network.width) * mapWidth,
      y: (Math.floor(index / network.width) / network.height) * mapHeight,
    };
    const previousPoint = path[path.length - 1];
    if (point.x !== previousPoint.x || point.y !== previousPoint.y) {
      path.push(point);
    }
  }

  const lastPoint = path[path.length - 1];
  if (
    lastPoint.x !== destination.mapCoordinates.x ||
    lastPoint.y !== destination.mapCoordinates.y
  ) {
    path.push(destination.mapCoordinates);
  }

  const startConnector = Math.hypot(
    startPoint.x - (start.mapCoordinates.x * network.width) / mapWidth,
    startPoint.y - (start.mapCoordinates.y * network.height) / mapHeight,
  );
  const destinationConnector = Math.hypot(
    destinationPoint.x -
      (destination.mapCoordinates.x * network.width) / mapWidth,
    destinationPoint.y -
      (destination.mapCoordinates.y * network.height) / mapHeight,
  );
  const measuredDistanceM =
    (pathDistance + startConnector + destinationConnector) *
    network.metersPerPixel;
  const distanceM = measuredDistanceM < 1e-9 ? 0 : measuredDistanceM;

  return {
    nodeIds: [start.id, destination.id],
    edges: [
      {
        id: `WALKABLE-${start.id}-${destination.id}`,
        from: start.id,
        to: destination.id,
        kind: "walkable-route",
        segment: "Blue walkable corridor path",
        distanceM,
        path,
      },
    ],
    distanceM,
  };
}

function getWalkableNetwork(graph) {
  const cached = walkableNetworkCache.get(graph);
  if (cached) {
    return cached;
  }

  const { width, height, metersPerPixel, rows } = graph.walkablePathMask;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(metersPerPixel) ||
    metersPerPixel <= 0 ||
    typeof rows !== "string"
  ) {
    throw new Error("The walkable-path mask is invalid.");
  }

  const cells = new Uint8Array(width * height);
  const points = [];
  for (const encodedRow of rows.split(";")) {
    const [y, ...ranges] = encodedRow.split(",").map(Number);
    if (
      !Number.isInteger(y) ||
      y < 0 ||
      y >= height ||
      ranges.length === 0 ||
      ranges.length % 2 !== 0
    ) {
      throw new Error("The walkable-path mask contains an invalid row.");
    }
    for (let index = 0; index < ranges.length; index += 2) {
      const startX = ranges[index];
      const endX = ranges[index + 1];
      if (
        !Number.isInteger(startX) ||
        !Number.isInteger(endX) ||
        startX < 0 ||
        endX < startX ||
        endX >= width
      ) {
        throw new Error("The walkable-path mask contains an invalid range.");
      }
      for (let x = startX; x <= endX; x += 1) {
        const index = y * width + x;
        cells[index] = 1;
        points.push(index);
      }
    }
  }
  if (points.length === 0) {
    throw new Error("The walkable-path mask contains no walkable pixels.");
  }

  const network = { width, height, metersPerPixel, cells, points };
  walkableNetworkCache.set(graph, network);
  return network;
}

function nearestWalkablePoint(network, graph, node) {
  const targetX =
    (node.mapCoordinates.x * network.width) /
    graph.mapCoordinateSystem.width;
  const targetY =
    (node.mapCoordinates.y * network.height) /
    graph.mapCoordinateSystem.height;
  let nearestIndex = -1;
  let nearestDistanceSquared = Infinity;

  for (const index of network.points) {
    const x = index % network.width;
    const y = Math.floor(index / network.width);
    const distanceSquared = (x - targetX) ** 2 + (y - targetY) ** 2;
    if (distanceSquared < nearestDistanceSquared) {
      nearestIndex = index;
      nearestDistanceSquared = distanceSquared;
    }
  }

  return {
    index: nearestIndex,
    x: nearestIndex % network.width,
    y: Math.floor(nearestIndex / network.width),
    distance: Math.sqrt(nearestDistanceSquared),
  };
}

function gridDistance(from, to) {
  const deltaX = Math.abs(from.x - to.x);
  const deltaY = Math.abs(from.y - to.y);
  const diagonal = Math.min(deltaX, deltaY);
  return deltaX + deltaY + (Math.SQRT2 - 2) * diagonal;
}

function pushMinHeap(heap, item) {
  heap.push(item);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (heap[parent].priority <= heap[index].priority) {
      break;
    }
    [heap[index], heap[parent]] = [heap[parent], heap[index]];
    index = parent;
  }
}

function popMinHeap(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (
        left < heap.length &&
        heap[left].priority < heap[smallest].priority
      ) {
        smallest = left;
      }
      if (
        right < heap.length &&
        heap[right].priority < heap[smallest].priority
      ) {
        smallest = right;
      }
      if (smallest === index) {
        break;
      }
      [heap[index], heap[smallest]] = [heap[smallest], heap[index]];
      index = smallest;
    }
  }
  return first;
}
