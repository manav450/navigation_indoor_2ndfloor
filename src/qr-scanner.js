import { Html5Qrcode } from "html5-qrcode";
import { parseLocationCode } from "./location-code.js";

export async function startQrScanner(elementId, graph, onScan, onInvalid) {
  const scanner = new Html5Qrcode(elementId, { verbose: false });
  let finished = false;
  let cleared = false;
  let lastInvalid = "";
  let lastInvalidAt = 0;

  const stopAndClear = async () => {
    if (!finished) {
      finished = true;
      await scanner.stop();
    }
    if (!cleared) {
      cleared = true;
      await scanner.clear();
    }
  };

  await scanner.start(
    { facingMode: "environment" },
    { fps: 10, qrbox: { width: 240, height: 240 } },
    async (decodedText) => {
      if (finished) {
        return;
      }
      let node;
      try {
        node = parseLocationCode(decodedText, graph);
      } catch (error) {
        const now = Date.now();
        if (decodedText !== lastInvalid || now - lastInvalidAt > 1800) {
          lastInvalid = decodedText;
          lastInvalidAt = now;
          onInvalid(error);
        }
        return;
      }
      await stopAndClear();
      onScan(node);
    },
    () => {},
  );

  return stopAndClear;
}

export async function scanQrImage(elementId, imageFile, graph) {
  const scanner = new Html5Qrcode(elementId, { verbose: false });
  try {
    const decodedText = await scanner.scanFile(imageFile, false);
    return parseLocationCode(decodedText, graph);
  } finally {
    await scanner.clear();
  }
}
