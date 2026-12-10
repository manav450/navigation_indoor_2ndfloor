const STORAGE_KEY = "second-floor-wayfinding-v3";

export function loadSavedState(graph) {
  const defaults = {
    currentLocationId: "MAIN_ENTRANCE",
    destinationId: "R10",
    locationSource: "sample",
    confirmedAt: null,
    recentDestinationIds: [],
  };

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved || typeof saved !== "object") {
      return defaults;
    }
    const knownIds = new Set(graph.nodes.map((node) => node.id));
    return {
      ...defaults,
      ...saved,
      currentLocationId: knownIds.has(saved.currentLocationId)
        ? saved.currentLocationId
        : defaults.currentLocationId,
      destinationId: knownIds.has(saved.destinationId)
        ? saved.destinationId
        : null,
      recentDestinationIds: Array.isArray(saved.recentDestinationIds)
        ? saved.recentDestinationIds.filter((id) => knownIds.has(id)).slice(0, 5)
        : [],
    };
  } catch (error) {
    console.warn("Could not read the saved navigation state.", error);
    return defaults;
  }
}

export function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}
