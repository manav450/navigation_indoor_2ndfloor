import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const outputDirectory = resolve(root, "dist");
const manifestPath = resolve(outputDirectory, ".vite", "manifest.json");
const serviceWorkerPath = resolve(outputDirectory, "sw.js");

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const assets = new Set();
for (const entry of Object.values(manifest)) {
  assets.add(`/${entry.file}`);
  for (const stylesheet of entry.css ?? []) {
    assets.add(`/${stylesheet}`);
  }
  for (const asset of entry.assets ?? []) {
    assets.add(`/${asset}`);
  }
}

const serviceWorker = await readFile(serviceWorkerPath, "utf8");
const marker = "const PRECACHE_URLS = [];";
if (!serviceWorker.includes(marker)) {
  throw new Error(`Could not find the precache marker in ${serviceWorkerPath}.`);
}

await writeFile(
  serviceWorkerPath,
  serviceWorker.replace(marker, `const PRECACHE_URLS = ${JSON.stringify([...assets])};`),
);
console.log(`Added ${assets.size} build assets to the offline precache.`);
