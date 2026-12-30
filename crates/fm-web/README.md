# fm-web

filemanuplator in a web page, at [vehlidunia.com/apps/filemanuplator](https://vehlidunia.com/apps/filemanuplator/). Files stay in the browser; nothing is uploaded.

| Path | What it is |
| :--- | :--- |
| `src/main.rs` | `fm-core` as a small WebAssembly (WASI) program: one request in, JSON and files out. |
| `ui/wasi.js` | The files, clock and arguments that program sees. Reads big files piece by piece. |
| `ui/engine-worker.js` | Runs the engine in a worker. |
| `ui/media.js` | Video and sound with [Mediabunny](https://mediabunny.dev) and the browser's own encoders, in place of FFmpeg. |
| `ui/pandoc-worker.js` | Documents with pandoc's own WebAssembly build, fetched when the first one is converted. |
| `ui/effects.js` | The Effects tab: a photo as dots, letters, dither, slices, tiles or one long thread. Plain canvas code, no engine. |
| `ui/web.js`, `ui/web.css` | The converter, results and wide layout. `web.js` also stands in for the phone app's Rust side. |
| `../fm-mobile/ui/app.js`, `app.css` | The rest of the page is the phone app's own. |
| `build.mjs` | Builds all of it into `dist/`. |

## Building

You need Rust with `rustup target add wasm32-wasip1`, Node.js 22 and an FM-Plugins checkout next to this repository (or `FM_PLUGINS_DIR`).

```bash
cd crates/fm-web
npm ci
node build.mjs
cargo test
```

`dist/` can be served by any static host. The site takes it ready-made from this repository's `web` branch, so a site build needs no Rust: `.github/workflows/web.yml` rebuilds that branch when a `v*` tag is pushed, or on demand.

## What runs where

* **The engine:** pictures, PhotoForge, the HTML Runner, and every plugin that starts no program.
* **The browser:** pictures the engine can't open (HEIC, AVIF, SVG), photos stored sideways or with a colour profile, the Video Trimmer and Mp4 Optimize.
* **Only here:** Effects. The apps would need it in `fm-core` or as a plugin.
* **Only in the apps:** PDF, AVIF, AVI and animated GIF output, and the plugins that need `magick`, `par2` or `chdman`, or folders and drives.
