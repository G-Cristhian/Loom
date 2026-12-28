// Shrinks the original cover art into the files the app ships: node scripts/build-covers.mjs <folder of PNGs>...
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const out = fileURLToPath(new URL("../ui/src/covers/", import.meta.url));
const files = process.argv.slice(2).flatMap((folder) => readdirSync(folder, { recursive: true })
  .filter((name) => name.endsWith(".png")).map((name) => join(folder, name)));
sharp.concurrency(2);

async function work() {
  for (let file = files.pop(); file; file = files.pop()) {
    // "001-summit-observatory.png" is saved as "summit-observatory".
    const id = basename(file, ".png").replace(/^\d+-/, "");
    await sharp(file).resize(1200).avif({ quality: 40, effort: 3 }).toFile(join(out, `${id}.avif`));
    await sharp(file).resize(320).avif({ quality: 40, effort: 3 }).toFile(join(out, "thumbs", `${id}.avif`));
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 3)) }, work));
