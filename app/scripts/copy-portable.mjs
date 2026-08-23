// Collects the result of `tauri build --no-bundle` into app/portable/.
//
// The binary produced there is already standalone: it has no installer, and the
// app writes bank_analyzer.sqlite next to its own executable (see src-tauri/src/lib.rs),
// so the whole folder can be copied to a USB stick and carries its data along.
// The only external requirement is the Microsoft Edge WebView2 runtime, which
// ships with Windows 10 (1803+) and Windows 11.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = join(appDir, "src-tauri", "target", "release");
const outDir = join(appDir, "portable");

const conf = JSON.parse(readFileSync(join(appDir, "src-tauri", "tauri.conf.json"), "utf8"));
const productName = conf.productName ?? "app";

function findBinary() {
  // The binary is `app.exe` (the cargo package name) after `--no-bundle`, but a
  // full `tauri build` leaves a productName-derived copy in the same directory.
  // Matching by name is unreliable here - Windows paths are case-insensitive, so
  // a stale copy from an earlier build happily answers to any spelling. Take the
  // most recently written .exe instead, which is always the one we just built.
  const exes = readdirSync(releaseDir)
    .filter((f) => f.toLowerCase().endsWith(".exe"))
    .map((f) => join(releaseDir, f))
    .filter((p) => statSync(p).isFile())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (exes.length === 0) {
    throw new Error(`No app binary found in ${releaseDir} - did the tauri build step run?`);
  }
  return exes[0];
}

const binary = findBinary();
mkdirSync(outDir, { recursive: true });
const target = join(outDir, `${productName.replace(/ /g, "_")}.exe`);
copyFileSync(binary, target);

const mb = (statSync(target).size / 1024 / 1024).toFixed(1);
console.log(`Portable build ready: ${target} (${mb} MB)`);
