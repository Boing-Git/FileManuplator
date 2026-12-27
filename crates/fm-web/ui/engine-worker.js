// Runs fm-core (engine.wasm). Each request starts the program afresh, so its
// memory goes back to the browser when it ends.
"use strict";
importScripts("wasi.js");

let program;
const load = () => (program ??= WebAssembly.compileStreaming(fetch("engine.wasm")).catch((error) => {
  program = null; // so the next request tries again
  throw error;
}));

// `files` are the picked files by name. Answers with the program's answer and what it wrote.
async function run(request, files = {}) {
  const input = new Map(Object.entries(files).map(([name, blob]) => [name, new WASI.File(blob, true)]));
  const output = new Map();
  const said = ["", ""];
  const system = WASI.wasi(
    ["fm-web", JSON.stringify(request)],
    new Map([["in", input], ["out", output]]),
    (stream, text) => (said[stream] += text),
  );
  const instance = await WebAssembly.instantiate(await load(), { wasi_snapshot_preview1: system.imports });
  system.attach(instance);
  try {
    instance.exports._start();
  } catch (error) {
    if (!(error instanceof WASI.Exit)) {
      console.warn(said[1] || error);
      throw new Error("This file is too big, or not what its name says.");
    }
  }
  const lines = said[0].trimEnd().split("\n");
  const answer = JSON.parse(lines[lines.length - 1]);
  if (answer.error) throw new Error(answer.error);
  return { answer: answer.ok, files: [...WASI.files(output)].map(([name, file]) => ({ name, blob: file.blob() })) };
}

onmessage = async ({ data: { id, request, files } }) => {
  try {
    postMessage({ id, ...(await run(request, files)) });
  } catch (error) {
    postMessage({ id, error: error.message || String(error) });
  }
};
