// The web version's half of the page. It loads before the phone app's app.js,
// which draws the same tools from the same plugins, and stands in for the app's
// Rust side: fm-core runs in a worker (engine-worker.js), video and sound go
// through media.js and documents through pandoc-worker.js. No file leaves the
// device. app.js's helpers (h, icon, snack…) are used here once it has loaded.
"use strict";

// ------------------------------------------------------------- the workers --
const worker = (script) => {
  let running;
  const waiting = new Map();
  let last = 0;
  const stop = (reason) => {
    running?.terminate();
    running = null;
    for (const { reject } of waiting.values()) reject(reason);
    waiting.clear();
  };
  return {
    ask(message, onProgress) {
      if (!running) {
        running = new Worker(script);
        running.onmessage = ({ data }) => {
          const job = waiting.get(data.id);
          if (!job) return;
          if (data.done !== undefined) return job.onProgress?.(data.done, data.total);
          waiting.delete(data.id);
          if (data.error) {
            job.reject(new Error(data.error));
            if (data.fatal) stop(new Error(data.error)); // start clean next time
          } else job.resolve(data);
        };
        running.onerror = () => stop(new Error("Your browser stopped this, probably because the file is too big for it."));
      }
      return new Promise((resolve, reject) => {
        waiting.set(++last, { resolve, reject, onProgress });
        running.postMessage({ id: last, ...message });
      });
    },
    stop,
  };
};
const engine = worker("engine-worker.js");
const documents = worker("pandoc-worker.js");
let mediaModule;
const media = () => (mediaModule ??= import("./media.js").catch((error) => {
  mediaModule = null;
  throw error;
}));
const canceled = () => new DOMException("Stopped.", "AbortError");

// ------------------------------------------------------- what the page can do --
// Plugins whose program the browser can stand in for.
const MEDIA_PLUGINS = {
  // ffmpeg's quality number (16 to 34, lower is better) on Mediabunny's 0 to 1.
  "video_trimmer.toml": (file, state, options) => {
    const start = seconds(state.start_time);
    const length = seconds(state.duration);
    if (!(start >= 0)) throw new Error("Write the start like 0:05 or 00:01:30.");
    if (!(length > 0)) throw new Error("Write how many seconds to keep, like 10.");
    const target = same(file, "mp4");
    return makeMedia(file, target, `${stem(file.name)}-trimmed.${target}`, {
      ...options,
      trim: { start, end: start + length },
      again: true,
      quality: Math.max(0.1, Math.min(0.95, 1 - (Number(state.crf) - 13) / 26)),
      mute: state.audio_mode === "Mute",
    });
  },
  "mp4_optimizer.toml": (file, _state, options) =>
    makeMedia(file, "mp4", `${stem(file.name)}${extension(file.name) === "mp4" ? "-optimized" : ""}.mp4`, { ...options, again: true, quality: 0.55 }),
};
// These work on folders and drives, which a web page can't reach.
const APP_ONLY = ["smart_sorter.toml", "fat32_splitter.toml"];
// Words that only fit the phone and desktop apps.
const DESCRIPTIONS = {
  "html_runner.toml": "Choose an HTML file and see it run. It can't reach this page or your other files.",
  "photoforge.toml": "Resize, crop and compress a photo to an exact size.",
  "video_trimmer.toml": "Cut a clip out of a video and save it at the quality you choose.",
  "discord_splitter.toml": "Cuts a big file into 24 MB parts that fit in a message. Discord Join puts them back together.",
  "discord_join.toml": "Joins the parts back into the original file. Choose all of them at once.",
  "csv_splitter.toml": "Cuts a big table into files of 100,000 rows, each with the header row.",
  "media_renamer.toml": "Saves a copy without the release tags in its name, so My.Movie.1080p.x264.mkv becomes My Movie.mkv.",
  "mp4_optimizer.toml": "Makes an MP4 that is smaller and plays everywhere.",
};

const stem = (name) => name.replace(/\.[^.]*$/, "") || name;
const extension = (name) => (/\.([^.]+)$/.exec(name)?.[1] ?? "").toLowerCase();
const same = (file, otherwise) => (["mp4", "mov", "webm", "mkv"].includes(extension(file.name)) ? extension(file.name) : otherwise);
// "90", "1:30" and "00:01:30" are all a minute and a half.
const seconds = (text) => (/^\s*\d+(:\d+){0,2}(\.\d+)?\s*$/.test(text ?? "") ? String(text).split(":").reduce((n, part) => n * 60 + Number(part), 0) : NaN);

async function makeMedia(file, target, name, options) {
  const { blob, note } = await (await media()).convert(file, target, options);
  return { files: [{ name, blob }], note };
}

const PICTURES = window.FM_BOOT.imageTargets;
const VIDEO = ["mp4", "webm", "mkv", "mov"];
const SOUND = ["mp3", "m4a", "wav", "ogg", "flac", "aac"];
const WRITERS = { md: "markdown", txt: "plain", html: "html", docx: "docx", odt: "odt", epub: "epub3", rst: "rst" };
const LABELS = { docx: "Word", html: "HTML", epub: "EPUB", md: "Markdown", txt: "Text", odt: "ODT", rst: "RST", webp: "WebP", tiff: "TIFF", webm: "WebM" };
const label = (target) => LABELS[target] ?? target.toUpperCase();

// Every way this page can change `files`, as groups of { id, label, about, run }.
async function choices(files, plugins) {
  const [file] = files;
  const { answer: route } = await engine.ask({ request: { cmd: "routes", fileName: file.name, mime: file.type } });
  const family = (route.mime === "application/octet-stream" ? file.type : route.mime).split("/")[0];
  const own = extension(file.name).replace("jpeg", "jpg").replace("tif", "tiff").replace("tifff", "tiff");
  const groups = [];
  const group = (title, targets, run, about) => {
    const list = targets.filter((t) => t !== own).map((t) => ({ id: t, label: label(t), about: about?.(t), run: (options) => each(files, (f, o) => run(f, t, o), options) }));
    if (list.length) groups.push({ title, list });
  };
  const toMedia = (f, target, options) => makeMedia(f, target, `${stem(f.name)}.${target}`, options);

  // Several files go together when the same choices fit all of them.
  const alike = files.every((f) => (/^(image|video|audio)$/.test(family) && f.type ? f.type.startsWith(`${family}/`) : extension(f.name) === extension(file.name)));
  if (alike) {
    if (family === "image") {
      group("Convert to", PICTURES, (f, target) => runEngine({ target }, [f]), () => "The copy leaves out the place and camera details that photos carry.");
    } else if (family === "video") {
      group("Convert to", VIDEO, toMedia);
      group("Just the sound", ["mp3", "m4a", "wav"], toMedia);
    } else if (family === "audio") {
      group("Convert to", SOUND, toMedia);
    } else if (route.tool === "pandoc") {
      group("Convert to", route.targets.filter((t) => WRITERS[t]), (f, target, options) => makeDocument(f, target, route, options), (target) =>
        needsPandoc(target, route) && !documentsReady ? "The first document downloads the converter, about 17 MB." : null);
    }
  }
  const tools = route.plugins
    .map((id) => plugins.find((p) => p.id === id))
    .filter((p) => onThisPage(p) && (files.length === 1 || p.id === "discord_join.toml"));
  if (tools.length) {
    groups.push({
      title: "More tools",
      list: tools.map((p) => ({
        id: p.id,
        label: p.plugin.plugin.name,
        about: DESCRIPTIONS[p.id] ?? p.plugin.plugin.description,
        run: (options) => (MEDIA_PLUGINS[p.id] ? MEDIA_PLUGINS[p.id](file, {}, options) : runEngine({ pluginId: p.id }, files)),
      })),
    });
  }
  return groups;
}
// Runs one choice on every file, one after another.
async function each(files, run, { onProgress, signal } = {}) {
  const made = [];
  const notes = new Set();
  for (const [i, file] of files.entries()) {
    signal?.throwIfAborted();
    const step = files.length === 1 ? onProgress : (part, text) => onProgress(typeof part === "number" ? (i + part) / files.length : i / files.length, text);
    if (files.length > 1) onProgress?.(i / files.length, `${i + 1} of ${files.length}`);
    const result = await run(file, { onProgress: step, signal });
    if (result.note) notes.add(result.note);
    for (const { name, blob } of result.files) {
      let free = name;
      for (let n = 2; made.some((m) => m.name === free); n++) free = `${stem(name)} ${n}.${extension(name)}`;
      made.push({ name: free, blob });
    }
  }
  return { files: made, note: [...notes].join(" ") || null };
}
const onThisPage = (info) => info?.plugin && !APP_ONLY.includes(info.id) && info.desktopOnly.length === 0;

// ------------------------------------------------------------------ engine --
async function runEngine(what, files) {
  const [picked] = files;
  let staged = files;
  if (picked.type.startsWith("image/") || /\.(heic|heif|avif|svg)$/i.test(picked.name)) staged = [await uprightPicture(picked)];
  const byName = Object.fromEntries(staged.map((f) => [f.name, f]));
  const request = { cmd: "process", input: staged[0].name, fileName: picked.name, state: {}, ...what };
  const { files: made } = await engine.ask({ request, files: byName });
  if (!made.length) throw new Error("There was nothing to change in this file.");
  return { files: made };
}

// The engine opens the common formats as they are stored. A phone photo is
// often stored sideways with a note to turn it, or in colours that only make
// sense with its profile, and HEIC, AVIF and SVG it can't open at all: for
// those the browser opens the picture and hands over the plain pixels.
async function uprightPicture(file) {
  const plain = /^image\/(png|jpeg|webp|gif|bmp|x-ms-bmp|tiff)$/.test(file.type);
  if (plain && !(await needsBrowser(file))) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const [w, h] = [img.naturalWidth || 1024, img.naturalHeight || 1024];
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    canvas.width = canvas.height = 0; // Safari holds on to big canvases
    const opaque = file.type === "image/jpeg";
    let pixels = data;
    if (opaque) {
      pixels = new Uint8Array(w * h * 3);
      for (let from = 0, to = 0; from < data.length; from += 4) {
        pixels[to++] = data[from];
        pixels[to++] = data[from + 1];
        pixels[to++] = data[from + 2];
      }
    }
    const head = `P7\nWIDTH ${w}\nHEIGHT ${h}\nDEPTH ${opaque ? 3 : 4}\nMAXVAL 255\nTUPLTYPE ${opaque ? "RGB" : "RGB_ALPHA"}\nENDHDR\n`;
    return new File([head, pixels], "picture.pam");
  } catch {
    if (plain) return file;
    throw new Error(`This browser can't open ${extension(file.name).toUpperCase() || "this kind of"} pictures. Safari opens iPhone photos, and the app may too.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function needsBrowser(file) {
  const bytes = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
  const text = new TextDecoder("latin1").decode(bytes);
  if (text.includes("ICC_PROFILE") || text.includes("iCCP") || text.includes("ICCP")) return true;
  const at = text.indexOf("Exif\0\0");
  if (at < 0) return false;
  const v = new DataView(bytes.buffer, at + 6);
  try {
    const little = v.getUint16(0) === 0x4949;
    const ifd = v.getUint32(4, little);
    for (let i = 0; i < v.getUint16(ifd, little); i++) {
      if (v.getUint16(ifd + 2 + i * 12, little) === 0x0112) return v.getUint16(ifd + 10 + i * 12, little) > 1;
    }
  } catch {
    /* a cut-off or odd header: take the picture as it is */
  }
  return false;
}

// --------------------------------------------------------------- documents --
let documentsReady = false;
const needsPandoc = (target, route) => !(route.rawText && (target === "md" || target === "txt"));
async function makeDocument(file, target, route, { onProgress, signal } = {}) {
  const name = `${stem(file.name)}.${target}`;
  if (route.rawText && target === "txt") return { files: [{ name, blob: file }] };
  let source = file;
  if (route.rawText) {
    const { files } = await engine.ask({ request: { cmd: "fence", input: file.name }, files: { [file.name]: file } });
    source = files[0].blob;
    if (target === "md") return { files: [{ name, blob: source }] };
  }
  // The same request as the desktop app's (fm-core/src/converter.rs).
  const whole = ["html", "docx", "odt", "epub"].includes(target);
  const options = {
    from: route.pandocFrom,
    to: WRITERS[target],
    "input-files": ["source"],
    "output-file": name,
    ...(whole && { standalone: true, metadata: { title: stem(file.name) } }),
    ...(target === "html" && { "embed-resources": true }), // or a document's pictures would be left behind
  };
  signal?.addEventListener("abort", () => documents.stop(canceled()));
  try {
    const { blob } = await documents.ask({ options, files: { source } }, (done, total) =>
      onProgress?.(total ? done / total : null, `Getting the document converter: ${formatSize(done)}${total ? ` of ${formatSize(total)}` : ""}`),
    );
    documentsReady = true;
    return { files: [{ name, blob }] };
  } catch (error) {
    if (/CompileError|exnref|unsupported|WebAssembly/i.test(error.message)) {
      throw new Error("Documents need a newer browser: Chrome 137, Firefox 131 or Safari 18.4. The app works too.");
    }
    throw error;
  }
}

// ------------------------------------------------------------------ results --
const onApple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp", tiff: "image/tiff", html: "text/html", md: "text/markdown", txt: "text/plain", csv: "text/csv", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", odt: "application/vnd.oasis.opendocument.text", epub: "application/epub+zip" };

async function save(made) {
  const files = made.map(({ name, blob }) => new File([blob], name, { type: blob.type || TYPES[extension(name)] || "application/octet-stream" }));
  // On an iPhone the share sheet can put a photo in Photos; a download can't.
  if (onApple && navigator.canShare?.({ files })) {
    try {
      return await navigator.share({ files });
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  for (const [i, file] of files.entries()) {
    if (i) await new Promise((done) => setTimeout(done, 400)); // browsers drop downloads that come all at once
    const url = URL.createObjectURL(file);
    h("a", { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  snack(files.length === 1 ? `Saved ${files[0].name}` : `Saved ${files.length} files`);
}

let shown = []; // object URLs of the last result
function preview({ name, blob }) {
  const kind = blob.type.split("/")[0];
  const ext = extension(name);
  if (!/^(png|jpe?g|webp|gif|bmp)$/.test(ext) && kind !== "video" && kind !== "audio") return null;
  const url = URL.createObjectURL(blob);
  shown.push(url);
  const drop = (event) => event.target.remove(); // made fine, but this browser can't show it
  if (kind === "video") return h("video", { src: url, controls: true, playsinline: true, preload: "metadata", onerror: drop });
  if (kind === "audio") return h("audio", { src: url, controls: true, preload: "metadata", onerror: drop });
  return h("img", { src: url, alt: `Preview of ${name}`, onerror: drop });
}

function showFiles(slot, { files, note }, before) {
  shown.forEach((url) => URL.revokeObjectURL(url));
  shown = [];
  const after = files.reduce((n, f) => n + f.blob.size, 0);
  const saved = before && files.length === 1 && after < before * 0.95 ? ` · ${Math.round((1 - after / before) * 100)}% smaller` : "";
  const card = h("div", { class: "result" });
  // Name and Save first, so neither is ever below the fold.
  const saveButton = (words) => h("button", { class: "btn filled", type: "button", onclick: () => save(files) }, h("span", { html: icon("save") }), words);
  if (files.length === 1) {
    card.append(
      h("div", { class: "result-head" },
        h("div", { class: "result-meta" }, h("strong", { class: "name" }, files[0].name), h("span", { class: "supporting" }, formatSize(after) + saved)),
        saveButton("Save"),
      ),
      ...[preview(files[0])].filter(Boolean),
    );
  } else {
    card.append(
      h("div", { class: "result-head" }, h("strong", {}, `${files.length} files · ${formatSize(after)}`), saveButton("Save all")),
      h("div", { class: "list" }, ...files.map((f) =>
        h("div", { class: "item" },
          h("div", { class: "item-text" }, h("span", { class: "item-title" }, f.name), h("span", { class: "supporting" }, formatSize(f.blob.size))),
          h("button", { class: "btn tonal", type: "button", "aria-label": `Save ${f.name}`, onclick: () => save([f]) }, "Save"),
        ))),
    );
  }
  if (note) card.append(h("div", { class: "notice" }, h("span", { html: icon("info") }), h("p", {}, note)));
  slot.replaceChildren(card);
  const show = () => card.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  show();
  for (const event of ["load", "loadedmetadata"]) card.addEventListener(event, show, { capture: true, once: true }); // the preview has its height now
}

// Shows progress in `slot` while `work` runs, then its result.
async function working(slot, button, work, before) {
  const stop = new AbortController();
  const bar = h("div", { class: "progress", role: "progressbar", "aria-label": "Working" });
  const words = h("span", { class: "supporting", "aria-live": "polite" }, "Working…");
  slot.replaceChildren(h("div", { class: "work" }, bar, h("div", { class: "work-row" }, words, h("button", { class: "btn text", type: "button", onclick: () => stop.abort() }, "Stop"))));
  button.disabled = true;
  const onProgress = (part, text) => {
    const known = typeof part === "number" && part < 1;
    bar.classList.toggle("known", known);
    if (known) {
      bar.style.setProperty("--done", part);
      bar.setAttribute("aria-valuenow", Math.round(part * 100));
    } else bar.removeAttribute("aria-valuenow");
    words.textContent = typeof text === "string" ? text : known ? `${Math.round(part * 100)}%` : "Working…";
  };
  // The engine can't be interrupted, only put down.
  stop.signal.addEventListener("abort", () => engine.stop(canceled()));
  try {
    showFiles(slot, await work({ onProgress, signal: stop.signal }), before);
  } catch (error) {
    if (stop.signal.aborted) slot.replaceChildren();
    else {
      console.warn(error);
      slot.replaceChildren(h("div", { class: "notice role-error", role: "alert" }, h("span", { html: icon("warning") }), h("p", {}, error.message || String(error))));
    }
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- converter --
let infos = [];
function converter() {
  let files = [];
  let groups = [];
  let chosen = null;
  let round = 0; // a later pick wins over a slower earlier one
  const input = h("input", { type: "file", multiple: true, hidden: true, "aria-label": "Files to convert" });
  const body = h("div", { class: "stack" });
  const slot = h("div");
  const view = h("section", { class: "page" }, input, body, slot, about());

  async function take(list) {
    const mine = ++round;
    const picked = [...list];
    if (!picked.length) return;
    let found = [];
    try {
      found = await choices(picked, infos);
    } catch (error) {
      return snack(error.message);
    }
    if (mine !== round) return;
    [files, groups, chosen] = [picked, found, null];
    slot.replaceChildren();
    render();
  }

  function render() {
    if (!files.length) {
      body.replaceChildren(
        h("button", { class: "pick", type: "button", onclick: () => input.click() },
          h("span", { class: "pick-icon", html: icon("file") }),
          h("strong", {}, matchMedia("(hover: hover)").matches ? "Choose a file or drop it here" : "Choose a file"),
          h("span", { class: "supporting" }, "Pictures, videos, sound and documents. They are changed right here and never uploaded."),
        ),
      );
      return;
    }
    const [file] = files;
    const size = files.reduce((n, f) => n + f.size, 0);
    const run = h("button", { class: "btn filled big", type: "button" }, "Convert");
    run.disabled = true;
    run.onclick = () => working(slot, run, chosen.run, files.length === 1 ? file.size : 0);
    const nothing = files.length > 1
      ? "These files are of different kinds. Choose files that are alike, or all the parts of one split file."
      : "Nothing here can change this kind of file yet. The desktop app may.";
    const explain = h("p", { class: "lede explain", hidden: groups.length > 0 }, nothing);
    const update = (verb) => {
      run.textContent = verb;
      run.disabled = false;
      explain.textContent = chosen.about ?? "";
      explain.hidden = !chosen.about;
    };
    body.replaceChildren(
      h("div", { class: "list" },
        h("div", { class: "item" },
          h("span", { html: icon(/^image/.test(file.type) ? "image" : /^video/.test(file.type) ? "video" : /^audio/.test(file.type) ? "sound" : "file") }),
          h("div", { class: "item-text" },
            h("span", { class: "item-title name" }, files.length === 1 ? file.name : `${files.length} files`),
            h("span", { class: "supporting" }, formatSize(size)),
          ),
          h("button", { class: "btn tonal", type: "button", onclick: () => input.click() }, "Change"),
        ),
      ),
      ...groups.map((group) =>
        h("div", { class: "choice" },
          h("h2", {}, group.title),
          h("div", { class: "chips", role: "radiogroup", "aria-label": group.title },
            ...group.list.map((c) =>
              h("button", {
                class: "chip", type: "button", role: "radio", "aria-checked": "false",
                onclick: ({ currentTarget }) => {
                  chosen = c;
                  for (const chip of body.querySelectorAll(".chip")) chip.setAttribute("aria-checked", String(chip === currentTarget));
                  slot.replaceChildren();
                  update(group.title === "More tools" ? c.label : "Convert");
                },
              }, h("span", { html: icon("check") }), c.label),
            ),
          ),
        ),
      ),
      explain,
      ...(groups.length ? [h("div", { class: "actions" }, run)] : []),
    );
  }
  input.onchange = () => {
    take(input.files);
    input.value = ""; // so the same file can be picked again
  };

  // A file dropped anywhere on the page.
  let over = 0;
  const lift = (on) => document.body.classList.toggle("dropping", on);
  addEventListener("dragenter", (e) => e.dataTransfer?.types.includes("Files") && (over++, lift(true)));
  addEventListener("dragleave", () => over && --over === 0 && lift(false));
  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => {
    e.preventDefault();
    over = 0;
    lift(false);
    if (!e.dataTransfer.files.length) return;
    if (destinations[current].take?.(e.dataTransfer.files)) return; // the open tool wants it
    go(0);
    take(e.dataTransfer.files);
  });
  render();
  return view;
}

// What the page does, what needs the app, and where to get it.
function about() {
  const RELEASE = "https://github.com/Boing-Git/FileManuplator/releases/latest";
  const row = (name, title, text) =>
    h("div", { class: "item" }, h("span", { html: icon(name) }), h("div", { class: "item-text" }, h("span", { class: "item-title" }, title), h("span", { class: "supporting" }, text)));
  const missing = infos.filter((i) => i.plugin?.target && !onThisPage(i)).map((i) => i.plugin.plugin.name);
  const get = (href, title, text) =>
    h("a", { class: "item link", href }, h("div", { class: "item-text" }, h("span", { class: "item-title" }, title), h("span", { class: "supporting" }, text)), h("span", { html: icon("save") }));
  return h("div", { class: "about" },
    h("div", {},
      h("h2", {}, "On this page"),
      h("div", { class: "list" },
        row("lock", "Your files stay with you", "Everything happens in your browser. Nothing is uploaded."),
        row("image", "Pictures", "PNG, JPG, WebP, GIF, BMP and TIFF. HEIC and AVIF open where your browser can show them."),
        row("effects", "Photo effects", "Dots, letters, dither, slices, tiles or one long thread, drawn from your photo."),
        row("video", "Video and sound", "MP4, MOV, WebM and MKV, or just the sound as MP3, M4A or WAV."),
        row("file", "Documents", "Word, Markdown, HTML, EPUB, ODT and plain text."),
        row("split", "Big files", "Split them into parts, and join the parts again."),
      ),
    ),
    h("div", {},
      h("h2", {}, "Only in the app"),
      h("div", { class: "list" },
        row("file", "PDF, AVIF, AVI and animated GIF", "These need programs a browser doesn't have."),
        row("puzzle", missing.join(", "), "These need such programs too, or your folders and drives."),
        row("puzzle", "Your own plugins", "Add more tools, or write one in a single text file."),
      ),
    ),
    h("div", {},
      h("h2", {}, "Get the app"),
      h("div", { class: "list" },
        get(`${RELEASE}/download/FileManipulator-x86_64.AppImage`, "Linux", "AppImage, 158 MB, with everything inside"),
        get(`${RELEASE}/download/FileManipulator-android.apk`, "Android", "APK, 29 MB, with pictures, PhotoForge and the HTML Runner"),
        get(RELEASE, "Everything else", "Flatpak, tarball, iPhone (unsigned) and source"),
      ),
    ),
    h("p", { class: "supporting foot" }, h("a", { href: "/" }, "More from vehlidunia"), h("a", { href: "licences.html" }, "Licences")),
  );
}

// --------------------------------------------------- what app.js asks for --
async function canMakeMp4() {
  try {
    return (await VideoEncoder.isConfigSupported({ codec: "avc1.4d0028", width: 1280, height: 720, bitrate: 2e6 })).supported;
  } catch {
    return false; // no WebCodecs in this browser
  }
}
document.getElementById("nav").addEventListener("click", () => document.body.classList.remove("starting"), { capture: true, once: true });
window.__TAURI__ = {
  core: {
    async invoke(command, args = {}) {
      // Prepared by build.sh, so the page is up before the engine is.
      const { plugins, schemes, swatches, imageTargets } = window.FM_BOOT;
      const mode = args.dark ? "dark" : "light";
      if (command === "scheme") {
        const roles = (schemes[args.id] ?? schemes.lavender)[mode];
        try {
          localStorage.setItem("roles", JSON.stringify({ id: args.id, dark: !!args.dark, roles })); // index.html paints with them next time
        } catch { /* storage off */ }
        return roles;
      }
      if (command === "swatches") return swatches[mode];
      if (command === "image_targets") return imageTargets;
      // A tool the browser can stand in for is not desktop-only here.
      const mp4 = await canMakeMp4();
      infos = plugins.map((info) => {
        if (mp4 && MEDIA_PLUGINS[info.id]) info.desktopOnly = [];
        if (info.plugin && DESCRIPTIONS[info.id]) info.plugin.plugin.description = DESCRIPTIONS[info.id];
        // The browser picks its own encoder speed.
        if (info.id === "video_trimmer.toml") info.plugin.ui = info.plugin.ui.filter((w) => w.id !== "preset");
        return info;
      });
      return infos;
    },
  },
};
window.FM_HOST = {
  converterView() {
    Object.assign(ICONS, {
      lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>',
      sound: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
      split: '<path d="M4 5h16v5H4z"/><path d="M4 14.5h6v5H4zM14 14.5h6v5h-6z"/>',
    });
    return converter();
  },
  // Tools only this version has, after the plugins' own.
  tools() {
    ICONS.effects = '<circle cx="7" cy="7" r="3.2"/><circle cx="17" cy="7" r="2.2"/><circle cx="7" cy="17" r="2.2"/><circle cx="17" cy="17" r="1.2"/>';
    return [Effects.tool()];
  },
  // PhotoForge's and the Trimmer's button.
  run: (slot, button, meta, file) =>
    working(slot, button, (options) =>
      MEDIA_PLUGINS[meta.pluginId] ? MEDIA_PLUGINS[meta.pluginId](file, meta.state, options) : runEngine({ pluginId: meta.pluginId, state: meta.state }, [file]), file.size),
};

addEventListener("load", () => {
  // Quietly, so the first file doesn't wait for them.
  (window.requestIdleCallback ?? setTimeout)(() => engine.ask({ request: { cmd: "image_targets" } }).catch(() => {}));
  navigator.serviceWorker?.register("sw.js").catch(() => {});
});
