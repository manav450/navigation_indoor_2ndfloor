export class IndoorPositioningProvider {
  async start(onLocationUpdate) {
    this.onLocationUpdate = onLocationUpdate;
  }

  async stop() {
    this.onLocationUpdate = null;
  }
}

export class CheckpointPositioningProvider extends IndoorPositioningProvider {
  confirmCheckpoint(nodeId, source = "qr") {
    if (!this.onLocationUpdate) {
      throw new Error("The positioning provider has not been started.");
    }
    if (!["qr", "manual", "wifi", "wifi-confirmed"].includes(source)) {
      throw new Error(`Unsupported checkpoint source: ${source}`);
    }

    this.onLocationUpdate({
      nodeId,
      source,
      confirmedAt: new Date().toISOString(),
    });
  }
}
