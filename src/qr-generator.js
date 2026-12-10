import JSZip from "jszip";
import QRCode from "qrcode";

export async function buildQrArchive(graph, onProgress = () => {}) {
  const archive = new JSZip();
  const locations = graph.nodes;

  for (const [index, node] of locations.entries()) {
    const payload = JSON.stringify({
      location_id: node.id,
      floor_id: node.floorId,
      location_name: node.name,
    });
    const dataUrl = await QRCode.toDataURL(payload, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: "M",
      color: { dark: "#101b2c", light: "#ffffff" },
    });
    const displayId = /^R\d{2}$/.test(node.id)
      ? `r${Number(node.id.slice(1))}`
      : node.id;
    const fileName = `${displayId}-${node.name
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")}.png`;
    archive.file(fileName, dataUrl.split(",")[1], { base64: true });
    onProgress(index + 1, locations.length);
  }

  return archive.generateAsync({ type: "blob" });
}
