// Builds the web version into dist/, a folder any static host can serve as it is.
//
//   npm ci && node build.mjs            needs Rust with the wasm32-wasip1 target
//   node build.mjs --keep-engine        reuses the engine from the last build
//
// The plugins come from $FM_PLUGINS_DIR, or a checkout next to this repository.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const at = (...parts) => join(here, ...parts);
const dist = at("dist");
const run = (program, ...args) => execFileSync(program, args, { cwd: here, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });

if (!process.argv.includes("--keep-engine")) run("cargo", "build", "--release", "--target", "wasm32-wasip1");
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "licences"), { recursive: true });

// The page: the phone app's, with the web version's own files around it.
for (const file of ["app.js", "app.css"]) cpSync(at("../fm-mobile/ui", file), join(dist, file));
for (const file of readdirSync(at("ui"))) if (file !== "media.js") cpSync(at("ui", file), join(dist, file));
for (const file of readdirSync(at("icons"))) cpSync(at("icons", file), join(dist, file));
cpSync(at("../../packaging/icon/icon.svg"), join(dist, "icon.svg"));

// The engine, and what the page needs from it before it has loaded.
const engine = readFileSync(at("target/wasm32-wasip1/release/fm-web.wasm"));
writeFileSync(join(dist, "engine.wasm"), engine);
vm.runInThisContext(readFileSync(at("ui/wasi.js"), "utf8"));
const program = new WebAssembly.Module(engine);
function ask(request) {
  let said = "";
  const system = WASI.wasi(["fm-web", JSON.stringify(request)], new Map(), (stream, text) => (said += stream === 0 ? text : ""));
  const instance = new WebAssembly.Instance(program, { wasi_snapshot_preview1: system.imports });
  system.attach(instance);
  try {
    instance.exports._start();
  } catch (error) {
    if (!(error instanceof WASI.Exit)) throw error;
  }
  const answer = JSON.parse(said);
  if (answer.error) throw new Error(answer.error);
  return answer.ok;
}
const both = (cmd, more = {}) => ({ light: ask({ cmd, dark: false, ...more }), dark: ask({ cmd, dark: true, ...more }) });
const swatches = both("swatches");
const boot = {
  plugins: ask({ cmd: "plugins" }),
  imageTargets: ask({ cmd: "image_targets" }),
  swatches,
  schemes: Object.fromEntries(swatches.light.map(({ id }) => [id, both("scheme", { id })])),
};
const broken = boot.plugins.filter((p) => p.problem);
if (!boot.plugins.length || broken.length) throw new Error(`Plugins missing or broken: ${JSON.stringify(broken)}`);
writeFileSync(join(dist, "boot.js"), `window.FM_BOOT=${JSON.stringify(boot)};\n`);

// Video and sound, and documents.
await build({ entryPoints: [at("ui/media.js")], bundle: true, splitting: true, format: "esm", minify: true, outdir: dist, chunkNames: "media-[name]-[hash]", external: ["worker_threads"], logLevel: "warning" });
const version = readFileSync(at("node_modules/pandoc-wasm/pandoc-version.txt"), "utf8").trim();
if (!readFileSync(at("ui/pandoc-worker.js"), "utf8").includes(`pandoc-${version}.wasm.gz`)) throw new Error(`pandoc-worker.js should ask for pandoc-${version}.wasm.gz`);
const pandoc = gzipSync(readFileSync(at("node_modules/pandoc-wasm/src/pandoc.wasm")), { level: 9 });
if (pandoc.length > 25 << 20) throw new Error("pandoc is past the 25 MB that Cloudflare takes per file");
writeFileSync(join(dist, `pandoc-${version}.wasm.gz`), pandoc);

// Licences: the texts of everything above, and the page that names them.
const text = (from, to) => cpSync(at(from), join(dist, "licences", to));
text("node_modules/pandoc-wasm/LICENSE", "pandoc.txt");
text("node_modules/mediabunny/LICENSE", "mediabunny.txt");
text("node_modules/@mediabunny/mp3-encoder/licenses/lame/COPYING", "lame.txt");
text("node_modules/@mediabunny/aac-encoder/licenses/ffmpeg/COPYING.LGPLv2.1", "ffmpeg.txt");
text("node_modules/@mediabunny/flac-encoder/licenses/libflac/COPYING.Xiph", "flac.txt");
const plugins = process.env.FM_PLUGINS_DIR ?? at("../../../FM-Plugins");
const gpl3 = readFileSync(join(plugins, "LICENSE"), "utf8");
writeFileSync(join(dist, "licences", "fm-plugins.txt"), gpl3);
appendFileSync(join(dist, "licences", "pandoc.txt"), `\n\n${gpl3}`); // the "later version" its notice allows
const { packages } = JSON.parse(run("cargo", "metadata", "--format-version", "1", "--filter-platform", "wasm32-wasip1"));
const crates = packages.filter((p) => p.source).map((p) => {
  const folder = dirname(p.manifest_path);
  const texts = readdirSync(folder).filter((f) => /^(licen[sc]e|copying|notice)/i.test(f)).map((f) => join(folder, f));
  return `${"=".repeat(78)}\n${p.name} ${p.version}, ${p.license}\n${p.repository ?? ""}\n\n` + texts.map((f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } }).join("\n");
});
writeFileSync(join(dist, "licences", "rust-crates.txt"), crates.join("\n\n"));

for (const file of ["index.html", "engine.wasm", "media.js"]) if (!existsSync(join(dist, file))) throw new Error(`${file} is missing`);
console.log(`built ${readdirSync(dist).length} files into ${dist}`);
