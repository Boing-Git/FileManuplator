// Tries every choice the page offers, on sample files it makes itself, through the page's own buttons. Load it on the
// built page after app.js, for example from the browser's console. The results show in a box on top of the page.
"use strict";
(async () => {
  const out = document.body.appendChild(document.createElement("pre"));
  out.style.cssText = "position:fixed;inset:0;z-index:99;margin:0;padding:12px;overflow:auto;background:#fff;color:#000;font:12px/1.4 monospace;white-space:pre-wrap";
  const say = (line) => (out.textContent += line + "\n");
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = async (what, ms = 120000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
      const found = what();
      if (found) return found;
    }
    throw new Error("took too long");
  };
  const view = (i) => (go(i), document.querySelector("#page > section, #page section.page"));
  const names = () => [...document.querySelectorAll(".nav-label")].map((n) => n.textContent);
  const tab = (name) => view(names().indexOf(name));
  const give = (input, files) => {
    const bag = new DataTransfer();
    files.forEach((f) => bag.items.add(f));
    input.files = bag.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Presses Save and catches what would be downloaded.
  const caught = [];
  const blobs = new Map(); // what each address the page made stands for
  const [press, make] = [HTMLAnchorElement.prototype.click, URL.createObjectURL];
  URL.createObjectURL = (blob) => {
    const url = make.call(URL, blob);
    blobs.set(url, blob);
    return url;
  };
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) caught.push(new File([blobs.get(this.href)], this.download));
    else press.call(this);
  };
  async function finish(root, button) {
    const slot = root.querySelector(".result");
    slot?.remove();
    button.click();
    const card = await until(() => root.querySelector(".result, .role-error"));
    if (card.matches(".role-error")) throw new Error(card.textContent);
    caught.length = 0;
    card.querySelector(".btn.filled").click();
    const count = card.querySelectorAll(".item").length || 1;
    await until(() => caught.length === count, 20000);
    return { files: [...caught], note: card.querySelector(".notice")?.textContent };
  }
  async function pick(files) {
    const root = tab("Converter");
    const before = root.querySelector(".chips");
    give(root.querySelector("input[type=file]"), files);
    await until(() => root.querySelector(".chips") !== before && root.querySelector(".item-title.name"), 5000).catch(() => {});
    await wait(300);
    return { root, chips: [...root.querySelectorAll(".chips .chip")] };
  }
  async function convert(files, choice) {
    await wait(files.length * 400); // what an earlier test was still saving
    const { root, chips } = await pick(files);
    const chip = chips.find((c) => c.textContent.trim() === choice);
    if (!chip) throw new Error(`no choice "${choice}" among ${chips.map((c) => c.textContent.trim())}`);
    chip.click();
    return finish(root, root.querySelector(".actions .btn"));
  }
  const head = async (file, n = 16) => new Uint8Array(await file.slice(0, n).arrayBuffer());
  const latin = async (file, n) => new TextDecoder("latin1").decode(await head(file, n));
  async function plays(file, kind) {
    const el = Object.assign(document.createElement(kind), { preload: "auto", muted: true, src: URL.createObjectURL(new Blob([file], { type: `${kind}/${file.name.split(".").pop().replace("m4a", "mp4").replace("mp3", "mpeg")}` })) });
    await new Promise((ok, no) => ((el.onloadeddata = ok), (el.onerror = () => no(new Error("does not play"))), setTimeout(() => no(new Error("does not play")), 8000)));
    return `${el.duration.toFixed(1)} s${kind === "video" ? ` ${el.videoWidth}x${el.videoHeight}` : ""}`;
  }
  async function check(file, target) {
    const magic = { png: "\u2030PNG", jpg: "\xff\xd8\xff", webp: "RIFF", gif: "GIF8", bmp: "BM", docx: "PK", odt: "PK", epub: "PK", wav: "RIFF", flac: "fLaC", ogg: "OggS", webm: "\x1aE\xdf\xa3", mkv: "\x1aE\xdf\xa3" }[target];
    if (!file.size) throw new Error("empty file");
    if (magic && !(await latin(file, 8)).startsWith(magic)) throw new Error("wrong kind of file");
    if (["png", "jpg", "webp", "gif", "bmp"].includes(target)) {
      const p = await createImageBitmap(file);
      return `${p.width}x${p.height}`;
    }
    if (["mp4", "webm", "mov", "mkv"].includes(target)) return plays(file, "video").catch((e) => (/mov|mkv/.test(target) ? "made; this browser can't play the kind" : Promise.reject(e)));
    if (["mp3", "m4a", "wav", "flac", "ogg", "aac"].includes(target)) return plays(file, "audio");
    return "";
  }
  let [good, bad] = [0, 0];
  const only = new URLSearchParams(location.search).get("only"); // ?only=csv|Discord runs just the tests whose names match
  async function test(name, work) {
    if (only && !new RegExp(only).test(name)) return;
    const from = performance.now();
    try {
      say(`PASS ${name}: ${(await work()) ?? ""} [${((performance.now() - from) / 1000).toFixed(1)} s]`);
      good++;
    } catch (error) {
      say(`FAIL ${name}: ${error.message}`);
      bad++;
    }
  }
  const kb = (f) => `${(f.size / 1000).toFixed(1)} kB`;
  const every = async (sample, list) => {
    const made = {};
    for (const choice of list)
      await test(`${sample.name} > ${choice}`, async () => {
        const { files, note } = await convert([sample], choice);
        made[choice] = files[0];
        return `${files[0].name} ${kb(files[0])} ${await check(files[0], files[0].name.split(".").pop())}${note ? ` (${note})` : ""}`;
      });
    return made;
  };

  // ------------------------------------------------------------- samples --
  const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
  const ctx = canvas.getContext("2d");
  const paint = (t) => {
    ctx.fillStyle = `hsl(${t * 60} 60% 60%)`;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = "#fff";
    ctx.fillRect(40 + t * 90, 120, 120, 120);
  };
  paint(0);
  const png = new File([await new Promise((ok) => canvas.toBlob(ok))], "picture.png", { type: "image/png" });
  async function film() {
    const stream = canvas.captureStream(30);
    let hum;
    if (window.MediaStreamTrackGenerator) { // Chrome's; an AudioContext would wait for a tap
      const track = new MediaStreamTrackGenerator({ kind: "audio" });
      const writer = track.writable.getWriter();
      stream.addTrack(track);
      let at = 0;
      hum = setInterval(() => {
        for (const until = (performance.now() - begun) * 48; at < until; at += 480)
          writer.write(new AudioData({ format: "f32", sampleRate: 48000, numberOfFrames: 480, numberOfChannels: 1, timestamp: (at / 48000) * 1e6, data: Float32Array.from({ length: 480 }, (_, i) => Math.sin(((at + i) * 440 * 2 * Math.PI) / 48000) / 4) }));
      }, 10);
    }
    const begun = performance.now();
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
    const parts = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    recorder.start();
    for (const from = performance.now(); performance.now() - from < 4000; await wait(30)) paint((performance.now() - from) / 1000);
    await new Promise((ok) => ((recorder.onstop = ok), recorder.stop()));
    clearInterval(hum);
    return new File(parts, "film.webm", { type: "video/webm" });
  }
  function tone() { // two seconds of 440 Hz as WAV
    const n = 88200, v = new DataView(new ArrayBuffer(44 + n * 2));
    const word = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    word(0, "RIFF"), v.setUint32(4, 36 + n * 2, true), word(8, "WAVEfmt "), v.setUint32(16, 16, true), v.setUint16(20, 1, true), v.setUint16(22, 1, true);
    v.setUint32(24, 44100, true), v.setUint32(28, 88200, true), v.setUint16(32, 2, true), v.setUint16(34, 16, true), word(36, "data"), v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((i * 440 * 2 * Math.PI) / 44100) * 12000, true);
    return new File([v.buffer], "tone.wav", { type: "audio/wav" });
  }

  // --------------------------------------------------------------- tests --
  try {
    await every(png, ["JPG", "WebP", "GIF", "BMP", "TIFF"]);
    const { WebM, ...sounds } = await every(tone(), ["MP3", "M4A", "OGG", "FLAC", "AAC"]);
    void WebM;
    if (sounds.MP3) await every(new File([sounds.MP3], "song.mp3", { type: "audio/mpeg" }), ["WAV"]);
    const webm = await film();
    const { MP4 } = await every(webm, ["MP4", "MKV", "MOV"]);
    if (MP4) {
      const mp4 = new File([MP4], "My.Film.1080p.x264.mp4", { type: "video/mp4" });
      await every(mp4, ["WebM", "Mp4 Optimize", "Media Clean Names"]);
      await test("film with sound > MP3", async () => {
        const { chips } = await pick([mp4]);
        if (!chips.some((c) => c.textContent.trim() === "MP3")) throw new Error("not offered");
        const { files } = await convert([mp4], "MP3");
        return check(files[0], "mp3");
      });
      await test("Trimmer", async () => {
        const root = tab("Trimmer");
        give(root.querySelector("input[type=file]"), [mp4]);
        await wait(300);
        const texts = [...root.querySelectorAll("input:not([type=file]):not([type=range]):not([type=checkbox])")];
        const was = texts.map((t) => t.value);
        [["1"], ["2"]].forEach(([v], i) => texts[i] && ((texts[i].value = v), texts[i].dispatchEvent(new Event("input", { bubbles: true })), texts[i].dispatchEvent(new Event("change", { bubbles: true }))));
        const button = [...root.querySelectorAll(".btn.filled")].pop();
        const { files } = await finish(root, button);
        return `${files[0].name} ${await check(files[0], "mp4")} (boxes were ${was})`;
      });
    }
    const md = new File(["# Notes\n\nSome **bold** words and a list:\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"], "notes.md", { type: "text/markdown" });
    const { Word } = await every(md, ["Word", "HTML", "EPUB", "Text", "RST"]);
    if (Word)
      await test("notes.docx > Markdown", async () => {
        const { files } = await convert([new File([Word], "notes.docx")], "Markdown");
        const text = await files[0].text();
        if (!/# Notes/.test(text) || !/\*\*bold\*\*/.test(text)) throw new Error(text.slice(0, 200));
        return kb(files[0]);
      });
    await test("tool.py > Markdown", async () => {
      const { files } = await convert([new File(["print('hi')\n"], "tool.py", { type: "text/x-python" })], "Markdown");
      return JSON.stringify(await files[0].text());
    });
    await test("table.csv > Csv Split", async () => {
      const rows = ["id,name", ...Array.from({ length: 250000 }, (_, i) => `${i},row ${i}`)].join("\n") + "\n";
      const { files } = await convert([new File([rows], "table.csv", { type: "text/csv" })], "Csv Split");
      const lines = await Promise.all(files.map(async (f) => (await f.text()).trim().split("\n").length));
      if (lines.reduce((a, b) => a + b) !== 250000 + files.length) throw new Error(`rows ${lines}`);
      return `${files.length} files, rows ${lines}`;
    });
    await test("60 MB file > Discord Split, then Join", async () => {
      const big = new Uint8Array(60e6);
      for (let at = 0; at < big.length; at += 65536) crypto.getRandomValues(big.subarray(at, Math.min(at + 65536, big.length)));
      const sum = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].join();
      const { files } = await convert([new File([big], "big.zip", { type: "application/zip" })], "Discord Split");
      say(`     split into ${files.map((f) => `${f.name} ${kb(f)}`)}`);
      const { files: joined } = await convert(files.toReversed(), "Discord Join");
      if ((await sum(joined[0])) !== (await sum(new Blob([big])))) throw new Error(`not the same file: ${joined[0].name} ${joined[0].size}`);
      return `${files.map((f) => `${f.name} ${kb(f)}`)}; joined ${joined[0].name}, the same bytes`;
    });
    await test("PhotoForge", async () => {
      const root = tab("PhotoForge");
      give(root.querySelector("input[type=file]"), [png]);
      await wait(800);
      const { files } = await finish(root, [...root.querySelectorAll(".btn.filled")].pop());
      return `${files[0].name} ${kb(files[0])} ${await check(files[0], files[0].name.split(".").pop())}`;
    });
    await test("Effects", async () => {
      const root = tab("Effects");
      give(root.querySelector("input[type=file]"), [png]);
      const kinds = await until(() => (root.querySelectorAll(".fx-kind").length === 6 ? [...root.querySelectorAll(".fx-kind")] : null), 10000);
      const said = [];
      for (const kind of kinds) {
        kind.click();
        await wait(300);
        caught.length = 0;
        root.querySelector(".btn.filled").click();
        const [file] = await until(() => caught.length && caught, 20000);
        // Something is drawn: not one flat colour.
        const p = await createImageBitmap(file);
        const c = new OffscreenCanvas(p.width, p.height).getContext("2d");
        c.drawImage(p, 0, 0);
        const { data } = c.getImageData(0, 0, p.width, p.height);
        const colours = new Set();
        for (let i = 0; i < data.length; i += 4 * 997) colours.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
        if (colours.size < 2) throw new Error(`${file.name} is one flat colour`);
        if (Math.abs(p.width / p.height - 640 / 360) > 0.01) throw new Error(`${file.name} is ${p.width}x${p.height}`);
        said.push(`${file.name} ${p.width}x${p.height} ${kb(file)}`);
        await wait(500);
      }
      return said.join(", ");
    });
    await test("HTML Runner", async () => {
      const root = tab("HTML");
      give(root.querySelector("input[type=file]"), [new File(["<h1>Hello</h1><script>document.title='x'</script>"], "page.html", { type: "text/html" })]);
      await wait(800);
      const frame = root.querySelector("iframe");
      if (!frame) throw new Error("nothing ran");
      if (/allow-same-origin/.test(frame.sandbox.value)) throw new Error("the page could reach this one");
      return `sandbox="${frame.sandbox.value}"`;
    });
    await test("a kind it can't change", async () => {
      const { root, chips } = await pick([new File([new Uint8Array(100)], "disc.xyz")]);
      return `${chips.map((c) => c.textContent.trim())} | ${root.querySelector(".explain")?.textContent}`;
    });
    await test("a broken picture says so", async () => {
      try {
        await convert([new File(["not a picture"], "bad.png", { type: "image/png" })], "JPG");
      } catch (error) {
        return error.message;
      }
      throw new Error("no message");
    });
    await test("two pictures at once", async () => {
      const { files } = await convert([png, new File([png], "second.png", { type: "image/png" })], "JPG");
      return files.map((f) => f.name).join();
    });
  } finally {
    HTMLAnchorElement.prototype.click = press;
    URL.createObjectURL = make;
    say(`DONE ${good} passed, ${bad} failed`);
  }
})();
