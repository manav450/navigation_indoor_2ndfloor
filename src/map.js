import { createRouteGeometry, sliceRouteAtDistance } from "./step-navigation.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function renderMap(
  svg,
  graph,
  route,
  currentLocationId,
  destinationId,
  progressMeters = 0,
) {
  const viewBox = {
    x: 0,
    y: 0,
    width: graph.mapCoordinateSystem.width,
    height: graph.mapCoordinateSystem.height,
  };
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const routeGeometry = createRouteGeometry(
    route,
    nodesById,
    graph.mapCoordinateSystem,
    graph.walkablePathMask?.metersPerPixel ?? 1,
    graph.walkablePathMask?.width,
    graph.walkablePathMask?.height,
  );
  const routeSlice = sliceRouteAtDistance(routeGeometry, progressMeters);
  const routePath = routeSlice.points
    .map(({ x, y }, pointIndex) =>
      `${pointIndex === 0 ? "M" : "L"} ${x} ${y}`,
    )
    .join(" ");
  const routeMarkup = routePath
    ? `<path class="route-underlay" d="${routePath}"/><path class="route-line" d="${routePath}"/>`
    : "";
  const hasMoved = progressMeters > 0;

  const routeNodeIds = (route?.nodeIds ?? []).filter((nodeId, index, nodeIds) => {
    if (index === 0) {
      return true;
    }
    const current = nodesById.get(nodeId).mapCoordinates;
    const previous = nodesById.get(nodeIds[index - 1]).mapCoordinates;
    return current.x !== previous.x || current.y !== previous.y;
  });
  const routeNodeMarkup = routeNodeIds
    .map((nodeId, index) => {
      const node = nodesById.get(nodeId);
      const { x, y } = node.mapCoordinates;
      const isStart = nodeId === currentLocationId;
      if (isStart && hasMoved) {
        return "";
      }
      const destination = nodesById.get(destinationId);
      const isDestination =
        nodeId === destinationId ||
        (index === routeNodeIds.length - 1 &&
          destination?.mapCoordinates.x === x &&
          destination?.mapCoordinates.y === y);
      const fill = isDestination ? "#ff7d68" : isStart ? "#d8f36a" : "#101b2c";
      const label = isStart ? "START" : isDestination ? "DESTINATION" : node.id;
      const labelWidth = label.length * 5 + 15;
      const labelX = Math.min(Math.max(x + 13, 8), viewBox.width - labelWidth - 8);
      const labelY = Math.max(y - 17, 18);
      return `<g class="map-marker ${isStart ? "is-start" : ""} ${isDestination ? "is-destination" : ""}">
        <circle class="marker-halo" cx="${x}" cy="${y}" r="${index === 0 || isDestination ? 11 : 7}"/>
        <circle class="marker-core" cx="${x}" cy="${y}" r="${index === 0 || isDestination ? 6.5 : 4.5}" fill="${fill}"/>
        ${
          isStart || isDestination
            ? `<rect class="marker-label" x="${labelX}" y="${labelY - 12}" width="${labelWidth}" height="19" rx="8"/>
              <text class="marker-label-text" x="${labelX + 7}" y="${labelY + 1}">${label}</text>`
            : ""
        }
      </g>`;
    })
    .join("");
  const movingMarkerMarkup =
    hasMoved && routeSlice.position
      ? renderMovingMarker(routeSlice.position, viewBox)
      : "";

  // Generate vector room label overlay layer
  const roomLabelsMarkup = graph.nodes
    .filter((node) => node.type === "room")
    .map((node) => {
      const { x, y } = node.mapCoordinates;
      const roomId = node.id;
      const roomName = node.name;
      // Parse room number from name (e.g., "N-205A EEE Lab" -> "N-205A")
      const roomNumber = roomName.split(" ")[0];
      const textWidth = Math.max(roomNumber.length, roomName.length / 2) * 3;
      return `<g class="room-label" data-room-id="${roomId}">
        <rect class="room-label-bg" x="${x - textWidth / 2 - 3}" y="${y - 12}" width="${textWidth + 6}" height="11" rx="2"/>
        <text class="room-label-text" x="${x}" y="${y - 3}" text-anchor="middle">${roomNumber}</text>
      </g>`;
    })
    .join("");

  svg.innerHTML = `
    <image href="${graph.mapImage}" x="0" y="0" width="${viewBox.width}" height="${viewBox.height}" preserveAspectRatio="none"/>
    <g class="room-labels">${roomLabelsMarkup}</g>
    <g class="route-track">${routeMarkup}</g>
    <g class="route-nodes">${routeNodeMarkup}</g>
    <g class="moving-location">${movingMarkerMarkup}</g>
  `;
}

function renderMovingMarker({ x, y }, viewBox) {
  const label = "YOU";
  const labelWidth = label.length * 5 + 15;
  const labelX = Math.min(Math.max(x + 13, 8), viewBox.width - labelWidth - 8);
  const labelY = Math.max(y - 17, 18);
  return `<g class="map-marker is-start">
    <circle class="marker-halo" cx="${x}" cy="${y}" r="11"/>
    <circle class="marker-core" cx="${x}" cy="${y}" r="6.5" fill="#d8f36a"/>
    <rect class="marker-label" x="${labelX}" y="${labelY - 12}" width="${labelWidth}" height="19" rx="8"/>
    <text class="marker-label-text" x="${labelX + 7}" y="${labelY + 1}">${label}</text>
  </g>`;
}

export function setupMapControls(
  frame,
  svg,
  mapCoordinateSystem,
  onViewChange = () => {},
) {
  const baseViewBox = {
    x: 0,
    y: 0,
    width: mapCoordinateSystem.width,
    height: mapCoordinateSystem.height,
  };
  const initialViewBox = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const viewport =
    initialViewBox?.length === 4 &&
    initialViewBox.every(Number.isFinite) &&
    initialViewBox[2] > 0 &&
    initialViewBox[3] > 0
      ? {
          x: initialViewBox[0],
          y: initialViewBox[1],
          width: initialViewBox[2],
          height: initialViewBox[3],
        }
      : { ...baseViewBox };
  const activePointers = new Map();
  let dragging = false;
  let lastPointer = null;
  let lastPinch = null;

  const updateView = () => {
    svg.setAttribute(
      "viewBox",
      `${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`,
    );
    onViewChange({ ...viewport });
  };
  const clamp = () => {
    viewport.width = Math.min(baseViewBox.width, viewport.width);
    viewport.height = Math.min(baseViewBox.height, viewport.height);
    viewport.x = Math.min(
      Math.max(baseViewBox.x, viewport.x),
      baseViewBox.x + baseViewBox.width - viewport.width,
    );
    viewport.y = Math.min(
      Math.max(baseViewBox.y, viewport.y),
      baseViewBox.y + baseViewBox.height - viewport.height,
    );
  };
  const zoomAt = (factor, screenX, screenY) => {
    const bounds = svg.getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      return;
    }
    const pointX =
      viewport.x + ((screenX - bounds.left) / bounds.width) * viewport.width;
    const pointY =
      viewport.y + ((screenY - bounds.top) / bounds.height) * viewport.height;
    const scale = Math.min(
      baseViewBox.width / viewport.width,
      baseViewBox.height / viewport.height,
      Math.max(baseViewBox.width / 4 / viewport.width, 1 / factor),
    );
    viewport.x = pointX - (pointX - viewport.x) * scale;
    viewport.y = pointY - (pointY - viewport.y) * scale;
    viewport.width *= scale;
    viewport.height *= scale;
    clamp();
    updateView();
  };
  const getPinch = () => {
    const [first, second] = [...activePointers.values()];
    const deltaX = second.x - first.x;
    const deltaY = second.y - first.y;
    return {
      distance: Math.hypot(deltaX, deltaY),
      centerX: (first.x + second.x) / 2,
      centerY: (first.y + second.y) / 2,
    };
  };
  const panBy = (deltaX, deltaY, bounds) => {
    if (!bounds.width || !bounds.height) {
      return;
    }
    viewport.x -= (deltaX / bounds.width) * viewport.width;
    viewport.y -= (deltaY / bounds.height) * viewport.height;
    clamp();
    updateView();
  };
  const finishPointer = (event) => {
    activePointers.delete(event.pointerId);
    if (activePointers.size >= 2) {
      lastPinch = getPinch();
      dragging = false;
      lastPointer = null;
    } else if (activePointers.size === 1) {
      lastPointer = [...activePointers.values()][0];
      lastPinch = null;
      dragging = true;
    } else {
      dragging = false;
      lastPointer = null;
      lastPinch = null;
    }
  };

  frame.querySelectorAll("[data-map-zoom]").forEach((button) => {
    button.addEventListener("click", () => {
      const bounds = svg.getBoundingClientRect();
      const factor = button.dataset.mapZoom === "in" ? 1.35 : 1 / 1.35;
      zoomAt(factor, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    });
  });
  frame.querySelector("[data-map-reset]")?.addEventListener("click", () => {
    Object.assign(viewport, baseViewBox);
    updateView();
  });

  svg.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const pointer = { x: event.clientX, y: event.clientY };
    activePointers.set(event.pointerId, pointer);
    svg.setPointerCapture(event.pointerId);
    if (activePointers.size >= 2) {
      dragging = false;
      lastPointer = null;
      lastPinch = getPinch();
    } else {
      dragging = true;
      lastPointer = pointer;
    }
  });
  svg.addEventListener("pointermove", (event) => {
    if (!activePointers.has(event.pointerId)) {
      return;
    }
    activePointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    const bounds = svg.getBoundingClientRect();
    if (activePointers.size >= 2) {
      const pinch = getPinch();
      if (lastPinch?.distance > 0 && pinch.distance > 0) {
        zoomAt(
          pinch.distance / lastPinch.distance,
          pinch.centerX,
          pinch.centerY,
        );
        panBy(
          pinch.centerX - lastPinch.centerX,
          pinch.centerY - lastPinch.centerY,
          bounds,
        );
      }
      lastPinch = pinch;
      return;
    }
    if (dragging && lastPointer) {
      panBy(
        event.clientX - lastPointer.x,
        event.clientY - lastPointer.y,
        bounds,
      );
      lastPointer = { x: event.clientX, y: event.clientY };
    }
  });
  svg.addEventListener("pointerup", finishPointer);
  svg.addEventListener("pointercancel", finishPointer);
  svg.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
    },
    { passive: false },
  );
}