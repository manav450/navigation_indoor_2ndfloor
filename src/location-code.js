export function parseLocationCode(rawValue, graph) {
  if (typeof rawValue !== "string" || rawValue.trim() === "") {
    throw new Error("The QR code is empty.");
  }

  const value = rawValue.trim();
  let payload;
  try {
    payload = JSON.parse(value);
  } catch {
    payload = value;
  }

  const locationId =
    typeof payload === "string"
      ? payload.trim()
      : payload && typeof payload === "object"
        ? payload.location_id ?? payload.locationId
        : null;

  if (typeof locationId !== "string" || locationId.trim() === "") {
    throw new Error("This QR code does not contain a location ID.");
  }

  const normalizedId = locationId.trim().toUpperCase();
  const node = graph.nodes.find((entry) => entry.id === normalizedId);
  if (!node) {
    throw new Error(`Location ${normalizedId} is not registered on this floor.`);
  }

  if (
    payload &&
    typeof payload === "object" &&
    payload.floor_id &&
    payload.floor_id !== graph.floorId
  ) {
    throw new Error("This QR code belongs to a different floor.");
  }

  return node;
}
