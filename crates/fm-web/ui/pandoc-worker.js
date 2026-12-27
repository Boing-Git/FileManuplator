// Runs pandoc, the same document converter the desktop app uses, for documents.
// It is a separate program (GPL, see licences.html) and big, so it is fetched
// only when the first document is converted, and kept for the next ones.
"use strict";
importScripts("wasi.js");

const ARGS = ["pandoc.wasm", "+RTS", "-H64m", "-RTS"];
const root = new Map();
const logged = [];
let pandoc;

async function download(progress) {
  const response = await fetch("pandoc-3.14.wasm.gz");
  if (!response.ok) throw new Error("The document converter could not be downloaded. Check your connection.");
  const total = Number(response.headers.get("Content-Length")) || 0;
  let done = 0;
  const counted = response.body.pipeThrough(
    new TransformStream({
      transform(piece, out) {
        done += piece.length;
        progress(done, total);
        out.enqueue(piece);
      },
    }),
  );
  return new Response(counted.pipeThrough(new DecompressionStream("gzip")), { headers: { "Content-Type": "application/wasm" } });
}

async function start(progress) {
  const system = WASI.wasi(ARGS, root, (_stream, text) => logged.push(text));
  const { instance } = await WebAssembly.instantiateStreaming(download(progress), { wasi_snapshot_preview1: system.imports });
  system.attach(instance);
  const { memory, malloc, __wasm_call_ctors, hs_init_with_rtsopts } = instance.exports;
  __wasm_call_ctors();
  const word = (at, value) => new DataView(memory.buffer).setUint32(at, value, true);
  const text = (value) => {
    const bytes = new TextEncoder().encode(value + "\0");
    const at = malloc(bytes.length);
    new Uint8Array(memory.buffer).set(bytes, at);
    return at;
  };
  const argv = malloc(4 * (ARGS.length + 1));
  ARGS.forEach((arg, i) => word(argv + 4 * i, text(arg)));
  word(argv + 4 * ARGS.length, 0);
  const [argc, argvPointer] = [malloc(4), malloc(4)];
  word(argc, ARGS.length);
  word(argvPointer, argv);
  hs_init_with_rtsopts(argc, argvPointer);
  return (options) => {
    const json = JSON.stringify(options);
    instance.exports.convert(text(json), new TextEncoder().encode(json).length);
  };
}

async function convert({ options, files }, progress) {
  pandoc ??= start(progress);
  const run = await pandoc;
  root.clear();
  for (const name of ["stdin", "stdout", "stderr", "warnings"]) root.set(name, new WASI.File());
  for (const [name, blob] of Object.entries(files)) root.set(name, new WASI.File(blob, true));
  root.set(options["output-file"], new WASI.File());
  logged.length = 0;
  run(options);
  const made = root.get(options["output-file"]);
  if (!made.size) throw new Error(root.get("stderr").text().trim() || logged.join("").trim() || "This document could not be read.");
  return made.blob();
}

onmessage = async ({ data: { id, ...job } }) => {
  try {
    postMessage({ id, blob: await convert(job, (done, total) => postMessage({ id, done, total })) });
  } catch (error) {
    postMessage({ id, error: error.message || String(error), fatal: true });
  }
};
