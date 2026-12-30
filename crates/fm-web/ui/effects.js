// Effects: turns a photo into dots, letters, dither, slices, tiles or one long
// thread, right here in the page. Each effect works on a small copy of the photo
// whose size never depends on the screen, so the saved picture is the preview,
// only sharper. It loads before app.js and uses its helpers (h, icon, snack) and
// web.js's save() once they are there.
"use strict";

const Effects = (() => {
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const css = ([r, g, b]) => `rgb(${r | 0} ${g | 0} ${b | 0})`;
  const light = (r, g, b) => (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  const sheet = (w, h) => Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
  const pen = (canvas) => canvas.getContext("2d", { willReadFrequently: true });
  // The same photo and the same sliders always give the same picture.
  const dice = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // Halving again and again keeps every pixel's share; one big step would skip most of them.
  function shrink(source, w, h) {
    let from = source;
    while (from.width / 2 > w && from.height / 2 > h) {
      const half = sheet(from.width / 2, from.height / 2);
      pen(half).drawImage(from, 0, 0, half.width, half.height);
      from = half;
    }
    const to = sheet(w, h);
    const c = pen(to);
    c.imageSmoothingQuality = "high";
    c.drawImage(from, 0, 0, to.width, to.height);
    return c.getImageData(0, 0, to.width, to.height);
  }

  // How much ink each square of a w by h copy needs, 0 to 1, and in which colour. The photo's own darkest and
  // lightest parts become the ends of the scale, so a grey photo still gives a clear picture.
  function tones(source, w, h, { paper, ink, contrast }) {
    const { data, width, height } = shrink(source, w, h);
    const n = width * height;
    const bright = new Float32Array(n);
    for (let i = 0; i < n; i++) bright[i] = light(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    const sorted = Float32Array.from(bright).sort();
    const low = sorted[Math.floor(n * 0.02)];
    const span = Math.max(0.08, sorted[Math.min(n - 1, Math.floor(n * 0.98))] - low);
    const inkIsLight = !ink || light(...ink) > light(...paper);
    const power = mix(0.6, 3, contrast);
    const amount = bright.map((v) => {
      const t = clamp((v - low) / span);
      const curved = t < 0.5 ? 0.5 * (2 * t) ** power : 1 - 0.5 * (2 - 2 * t) ** power;
      return inkIsLight ? curved : 1 - curved;
    });
    // In the photo's own colours the ink is the colour at its brightest, and the amount makes it darker.
    const colour = (i) => {
      if (ink) return css(ink);
      const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
      const up = 255 / Math.max(r, g, b, 40);
      return css([Math.min(255, r * up), Math.min(255, g * up), Math.min(255, b * up)]);
    };
    return { amount, colour, data, width, height };
  }
  const fill = (canvas, paper) => {
    const c = canvas.getContext("2d");
    c.fillStyle = css(paper);
    c.fillRect(0, 0, canvas.width, canvas.height);
    return c;
  };

  // ------------------------------------------------------------- the effects --
  // draw(source, canvas, { a, b, paper, ink }): the two sliders go from 0 to 1. No ink means the photo's own colours.

  // A newspaper's dots, on a grid turned by 45 degrees.
  function dots(source, canvas, { a, b, paper, ink }) {
    const [W, H] = [canvas.width, canvas.height];
    const across = Math.round(mix(110, 22, Math.sqrt(a)));
    const cell = Math.min(W, H) / across;
    const t = tones(source, W / cell * 1.42, H / cell * 1.42, { paper, ink, contrast: b });
    const c = fill(canvas, paper);
    const step = cell / Math.SQRT2;
    for (let row = -1; row * step <= H + step; row++) {
      for (let x = (row & 1 ? step : 0); x <= W + step; x += step * 2) {
        const y = row * step;
        const i = Math.min(t.height - 1, Math.max(0, Math.floor((y / H) * t.height))) * t.width + Math.min(t.width - 1, Math.floor((x / W) * t.width));
        const r = Math.sqrt(t.amount[i]) * step * 1.12;
        if (r < step * 0.09) continue;
        c.fillStyle = t.colour(i);
        c.beginPath();
        c.arc(x, y, r, 0, 7);
        c.fill();
      }
    }
  }

  const RAMP = " .,:;i1tfLCG08@";
  function letters(source, canvas, { a, b, paper, ink }) {
    const [W, H] = [canvas.width, canvas.height];
    const rows = Math.round(mix(110, 24, Math.sqrt(a)) * (H / Math.min(W, H)));
    const tall = H / rows;
    const columns = Math.round(W / (tall * 0.6));
    const t = tones(source, columns, rows, { paper, ink, contrast: b });
    const c = fill(canvas, paper);
    c.font = `700 ${tall * 1.24}px ui-monospace, Menlo, Consolas, "Roboto Mono", monospace`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    for (let i = 0; i < t.amount.length; i++) {
      const sign = RAMP[Math.round(t.amount[i] * (RAMP.length - 1))];
      if (sign === " ") continue;
      c.fillStyle = t.colour(i);
      c.fillText(sign, ((i % t.width) + 0.5) * (W / t.width), (Math.floor(i / t.width) + 0.5) * (H / t.height));
    }
  }

  // Bill Atkinson's dither: each square is all ink or none, and passes most of what it got wrong on to its neighbours.
  function dither(source, canvas, { a, b, paper, ink }) {
    const [W, H] = [canvas.width, canvas.height];
    const short = Math.round(mix(420, 70, Math.sqrt(a)));
    const scale = short / Math.min(W, H);
    const t = tones(source, W * scale, H * scale, { paper, ink, contrast: b * 0.7 });
    const [w, h] = [t.width, t.height];
    const spread = (v) => {
      for (let i = 0; i < v.length; i++) {
        const on = v[i] > 0.5 ? 1 : 0;
        const off = (v[i] - on) / 8;
        v[i] = on;
        const x = i % w;
        if (x + 1 < w) v[i + 1] += off;
        if (x + 2 < w) v[i + 2] += off;
        if (x > 0) v[i + w - 1] += off;
        v[i + w] += off;
        if (x + 1 < w) v[i + w + 1] += off;
        v[i + 2 * w] += off;
      }
      return v;
    };
    const out = new ImageData(w, h);
    if (ink) {
      const v = spread(Float32Array.from(t.amount));
      for (let i = 0; i < w * h; i++) out.data.set([...(v[i] ? ink : paper), 255], i * 4);
    } else {
      // Red, green and blue on their own: eight colours make the whole photo.
      const power = mix(0.7, 1.6, b);
      for (let k = 0; k < 3; k++) {
        const v = spread(Float32Array.from({ length: w * h }, (_, i) => clamp((t.data[i * 4 + k] / 255 - 0.5) * power + 0.5)));
        for (let i = 0; i < w * h; i++) out.data[i * 4 + k] = v[i] * 255;
      }
      for (let i = 0; i < w * h; i++) out.data[i * 4 + 3] = 255;
    }
    const small = sheet(w, h);
    small.getContext("2d").putImageData(out, 0, 0);
    const c = canvas.getContext("2d");
    c.imageSmoothingEnabled = false;
    c.drawImage(small, 0, 0, W, H);
  }

  // The light split into slices, red to blue, each moved a little further. Where nothing changes they add up to the photo again.
  function slices(source, canvas, { a, b }) {
    const [W, H] = [canvas.width, canvas.height];
    const LAYERS = 12;
    const from = shrink(source, W, H).data;
    const reach = Math.min(W, H) * mix(0.01, 0.22, a * a);
    const turn = b * Math.PI;
    const share = Array.from({ length: LAYERS }, (_, i) => {
      const t = i / (LAYERS - 1);
      return [Math.max(0, 1 - 2 * t), 1 - Math.abs(2 * t - 1), Math.max(0, 2 * t - 1)];
    });
    const sum = [0, 1, 2].map((k) => share.reduce((n, s) => n + s[k], 0));
    const c = canvas.getContext("2d");
    const out = c.createImageData(W, H);
    const light = new Float32Array(W * H * 3);
    share.forEach((s, i) => {
      const [r, g, bl] = s.map((v, k) => v / sum[k]);
      const far = (i / (LAYERS - 1) - 0.5) * reach;
      const [dx, dy] = [Math.round(Math.cos(turn) * far), Math.round(Math.sin(turn) * far)];
      for (let y = 0, o = 0; y < H; y++) {
        const line = Math.max(0, Math.min(H - 1, y + dy)) * W;
        for (let x = 0; x < W; x++, o += 3) {
          const p = (line + Math.max(0, Math.min(W - 1, x + dx))) * 4;
          light[o] += from[p] * r;
          light[o + 1] += from[p + 1] * g;
          light[o + 2] += from[p + 2] * bl;
        }
      }
    });
    for (let i = 0, o = 0; i < out.data.length; i += 4, o += 3) {
      out.data[i] = light[o];
      out.data[i + 1] = light[o + 1];
      out.data[i + 2] = light[o + 2];
      out.data[i + 3] = 255;
    }
    c.putImageData(out, 0, 0);
  }

  // Tiles that split where there is something to see: big ones on a wall, small ones on a face.
  function tiles(source, canvas, { a, b, paper, ink }) {
    const [W, H] = [canvas.width, canvas.height];
    const unit = Math.min(W, H) / 256;
    const t = tones(source, W / unit, H / unit, { paper, ink, contrast: 0.45 });
    const px = (k) => (x, y) => t.data[(y * t.width + x) * 4 + k];
    const channels = [0, 1, 2].map(px);
    const smallest = mix(3, 14, a);
    const patience = mix(9, 26, a);
    const c = fill(canvas, paper);
    const gap = b * unit * 3;
    const big = 64;
    const split = (x, y, size) => {
      const [x1, y1] = [Math.min(t.width, x + size), Math.min(t.height, y + size)];
      if (x >= x1 || y >= y1) return;
      const step = Math.max(1, Math.floor(size / 12));
      const sum = [0, 0, 0];
      let [n, squares, ink1] = [0, 0, 0];
      for (let q = y; q < y1; q += step) {
        for (let p = x; p < x1; p += step, n++) {
          const v = channels.map((f) => f(p, q));
          v.forEach((one, k) => (sum[k] += one));
          squares += v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
          ink1 += t.amount[q * t.width + p];
        }
      }
      const mean = sum.map((v) => v / n);
      const busy = Math.sqrt(Math.max(0, squares / n - mean.reduce((s, v) => s + v * v, 0)));
      if (size / 2 >= smallest && busy > patience) {
        for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) split(x + (i * size) / 2, y + (j * size) / 2, size / 2);
        return;
      }
      c.fillStyle = ink ? css(paper.map((v, k) => mix(v, ink[k], ink1 / n))) : css(mean);
      const side = size * unit - gap;
      c.beginPath();
      c.roundRect(x * unit + gap / 2, y * unit + gap / 2, side, side, side * 0.22 * Math.min(1, b * 3));
      c.fill();
    };
    for (let y = 0; y < t.height; y += big) for (let x = 0; x < t.width; x += big) split(x, y, big);
  }

  // The mean of the squares up to r away, from a table of running sums.
  function nearby(v, w, h, r) {
    const sums = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0, line = 0; x < w; x++) sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + (line += v[y * w + x]);
    return v.map((_, i) => {
      const [x, y] = [i % w, Math.floor(i / w)];
      const [x0, x1, y0, y1] = [Math.max(0, x - r), Math.min(w, x + r + 1), Math.max(0, y - r) * (w + 1), Math.min(h, y + r + 1) * (w + 1)];
      return (sums[y1 + x1] - sums[y0 + x1] - sums[y1 + x0] + sums[y0 + x0]) / ((x1 - x0) * ((y1 - y0) / (w + 1)));
    });
  }

  // One thread that never leaves the paper. From where it is, it tries many ways to go and takes the one that crosses
  // the most ink still missing.
  function thread(source, canvas, { a, b, paper, ink, quick }) {
    const [W, H] = [canvas.width, canvas.height];
    const unit = Math.min(W, H) / 240;
    const t = tones(source, W / unit, H / unit, { paper, ink, contrast: 0.15 });
    const [w, h] = [t.width, t.height];
    // Edges count more than flat parts, or a pale flower would be an empty hole in a dark garden.
    const round = nearby(t.amount, w, h, 7);
    const need = t.amount.map((v, i) => clamp(v * 0.8 + (v - round[i]) * 3.2));
    const roll = dice(41);
    const lines = quick ? 500 : Math.round(mix(900, 7000, a) * ((w * h) / (240 * 320)));
    const wide = mix(0.25, 1.1, b);
    const used = mix(0.5, 0.24, a) * Math.min(1, wide * 1.6);
    const c = fill(canvas, paper);
    c.strokeStyle = css(ink);
    c.lineWidth = wide * unit;
    c.lineCap = c.lineJoin = "round";
    let [x, y] = [w / 2, h / 2];
    const along = (x1, y1, each) => {
      const n = Math.max(1, Math.round(Math.max(Math.abs(x1 - x), Math.abs(y1 - y))));
      for (let i = 1; i <= n; i++) each(Math.round(y + ((y1 - y) * i) / n) * w + Math.round(x + ((x1 - x) * i) / n));
      return n;
    };
    c.beginPath();
    c.moveTo((x + 0.5) * unit, (y + 0.5) * unit);
    for (let i = 0; i < lines; i++) {
      let [best, bx, by] = [-Infinity, x, y];
      for (let k = 0; k < 46; k++) {
        const far = 5 + roll() ** 2 * 70;
        const turn = roll() * Math.PI * 2;
        const [x1, y1] = [Math.max(0, Math.min(w - 1, Math.round(x + Math.cos(turn) * far))), Math.max(0, Math.min(h - 1, Math.round(y + Math.sin(turn) * far)))];
        let sum = 0;
        const n = along(x1, y1, (p) => (sum += need[p]));
        if (n > 2 && sum / n > best) [best, bx, by] = [sum / n, x1, y1];
      }
      along(bx, by, (p) => (need[p] -= used));
      [x, y] = [bx, by];
      c.lineTo((x + 0.5) * unit, (y + 0.5) * unit);
      if (i % 400 === 399) { // a path of thousands of corners is slow to draw at once
        c.stroke();
        c.beginPath();
        c.moveTo((x + 0.5) * unit, (y + 0.5) * unit);
      }
    }
    c.stroke();
  }

  const KINDS = [
    { id: "dots", label: "Dots", draw: dots, a: ["Dot size", 35], b: ["Contrast", 45], colours: true },
    { id: "letters", label: "Letters", draw: letters, a: ["Letter size", 25], b: ["Contrast", 45], colours: true },
    { id: "dither", label: "Dither", draw: dither, a: ["Square size", 30], b: ["Contrast", 35], colours: true },
    { id: "slices", label: "Slices", draw: slices, a: ["Spread", 55], b: ["Direction", 10], colours: false },
    { id: "tiles", label: "Tiles", draw: tiles, a: ["Tile size", 30], b: ["Gap", 35], colours: true },
    { id: "thread", label: "Thread", draw: thread, a: ["Thread length", 55], b: ["Thickness", 25], colours: true, inkOnly: true },
  ];
  const PAINTS = [
    { id: "photo", label: "Photo colours", of: () => ({ paper: [16, 16, 20], ink: null }) },
    { id: "ink", label: "Black on white", of: () => ({ paper: [255, 255, 255], ink: [18, 18, 20] }) },
    { id: "night", label: "White on black", of: () => ({ paper: [14, 14, 16], ink: [250, 250, 250] }) },
    {
      id: "scheme", label: "Your scheme",
      of: () => {
        const role = (name) => hex(getComputedStyle(document.documentElement).getPropertyValue(`--m3-${name}`).trim());
        return { paper: role("primary-container"), ink: role("on-primary-container") };
      },
    },
  ];

  const fit = (source, long) => {
    const k = long / Math.max(source.width, source.height);
    return sheet(source.width * k, source.height * k);
  };

  // --------------------------------------------------------------- the page --
  function tool() {
    const values = Object.fromEntries(KINDS.map((k) => [k.id, { a: k.a[1], b: k.b[1] }]));
    let [source, name, kind, paint] = [null, "", KINDS[0], "photo"];
    let round = 0;
    let due = 0;
    const input = h("input", { type: "file", accept: "image/*,.heic,.heif,.avif", hidden: true, "aria-label": "Photo" });
    const body = h("div", { class: "stack" });
    const view = h("section", { class: "page" }, input, body);
    const canvas = h("canvas", { class: "fx-picture", role: "img" });
    const settings = h("div", { class: "stack" });

    // The thread has no colours of its own to take from the photo, so it stays ink.
    const paintNow = () => PAINTS.find((p) => p.id === (kind.inkOnly && paint === "photo" ? "ink" : paint));
    const options = () => ({ a: values[kind.id].a / 100, b: values[kind.id].b / 100, ...paintNow().of() });
    const draw = () => {
      cancelAnimationFrame(due);
      due = requestAnimationFrame(() => {
        kind.draw(source, canvas, options());
        canvas.setAttribute("aria-label", `${name} as ${kind.label.toLowerCase()}`);
      });
    };

    async function take(list) {
      const mine = ++round;
      const file = [...list][0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (mine !== round) return;
        const [w, hgt] = [img.naturalWidth || 1024, img.naturalHeight || 1024];
        const k = Math.min(1, 4096 / Math.max(w, hgt)); // what a phone's canvas can hold
        if (source) source.width = source.height = 0; // Safari holds on to big canvases
        source = sheet(w * k, hgt * k);
        const c = pen(source);
        c.fillStyle = "#fff"; // see-through parts are paper
        c.fillRect(0, 0, source.width, source.height);
        c.drawImage(img, 0, 0, source.width, source.height);
        name = file.name;
        render();
      } catch {
        snack("This browser can't open that picture. Try a JPG or PNG.");
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    function slider(key) {
      const [label] = kind[key];
      const range = h("input", { class: "slider", type: "range", min: 0, max: 100, step: 1, value: values[kind.id][key], "aria-label": label });
      const out = h("output", {}, range.value);
      const show = () => range.style.setProperty("--fill", `${range.value}%`);
      range.oninput = () => {
        values[kind.id][key] = Number(range.value);
        out.textContent = range.value;
        show();
        draw();
      };
      show();
      return h("div", { class: "item stacked" }, h("span", { class: "item-title" }, label), h("div", { class: "slider-row" }, range, out));
    }
    function renderSettings() {
      const paints = PAINTS.filter((p) => !(kind.inkOnly && p.id === "photo"));
      const chips = h("div", { class: "chips", role: "radiogroup", "aria-label": "Colours" },
        ...paints.map((p) =>
          h("button", {
            class: "chip", type: "button", role: "radio", "aria-checked": String(p === paintNow()),
            onclick: ({ currentTarget }) => {
              paint = p.id;
              for (const chip of chips.children) chip.setAttribute("aria-checked", String(chip === currentTarget));
              draw();
            },
          }, h("span", { html: icon("check") }), p.label)),
      );
      settings.replaceChildren(
        h("div", { class: "list" }, slider("a"), slider("b")),
        ...(kind.colours ? [h("div", { class: "choice" }, h("h2", {}, "Colours"), chips)] : []),
      );
    }

    async function keep(button) {
      button.disabled = true;
      button.textContent = "Saving…";
      await new Promise((done) => setTimeout(done, 30)); // let the word show first
      try {
        // The photo's own size; a small one is drawn bigger, since dots and letters can be as sharp as you like.
        const long = kind.id === "slices" ? Math.max(source.width, source.height) : Math.max(2048, source.width, source.height);
        const big = fit(source, long);
        kind.draw(source, big, options());
        const type = kind.id === "slices" ? "image/jpeg" : "image/png";
        const blob = await new Promise((done) => big.toBlob(done, type, 0.93));
        big.width = big.height = 0;
        if (!blob) throw new Error("empty");
        await save([{ name: `${stem(name)}-${kind.id}.${type === "image/png" ? "png" : "jpg"}`, blob }]);
      } catch (error) {
        console.warn(error);
        snack("The picture is too big for this browser. Try a smaller one.");
      } finally {
        button.disabled = false;
        button.textContent = "Save picture";
      }
    }

    function render() {
      if (!source) {
        body.replaceChildren(
          h("button", { class: "pick", type: "button", onclick: () => input.click() },
            h("span", { class: "pick-icon", html: icon("effects") }),
            h("strong", {}, matchMedia("(hover: hover)").matches ? "Choose a photo or drop it here" : "Choose a photo"),
            h("span", { class: "supporting" }, "Turn it into dots, letters, tiles or one long thread. It never leaves your device."),
          ),
        );
        return;
      }
      const size = fit(source, Math.min(1400, Math.max(900, source.width, source.height)));
      [canvas.width, canvas.height] = [size.width, size.height];
      const kinds = h("div", { class: "fx-kinds", role: "radiogroup", "aria-label": "Effect" },
        ...KINDS.map((k) => {
          // A small square from the middle of their own photo, so the choice is by eye.
          const side = Math.min(source.width, source.height);
          const crop = sheet(240, 240);
          pen(crop).drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, 240, 240);
          const small = sheet(144, 144);
          k.draw(crop, small, { a: k.id === "slices" ? 0.7 : 0.9, b: k.b[1] / 100, quick: true, ...PAINTS[k.inkOnly ? 1 : 0].of() });
          return h("button", {
            class: "fx-kind", type: "button", role: "radio", "aria-checked": String(k === kind),
            onclick: ({ currentTarget }) => {
              kind = k;
              for (const one of kinds.children) one.setAttribute("aria-checked", String(one === currentTarget));
              currentTarget.scrollIntoView({ block: "nearest", inline: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
              renderSettings();
              draw();
            },
          }, small, k.label);
        }),
      );
      const button = h("button", { class: "btn filled big", type: "button", onclick: () => keep(button) }, "Save picture");
      renderSettings();
      body.replaceChildren(
        h("div", { class: "fx-stage" }, canvas),
        kinds,
        settings,
        h("div", { class: "actions fx-actions" }, button, h("button", { class: "btn tonal big", type: "button", onclick: () => input.click() }, "Change photo")),
      );
      draw();
    }
    input.onchange = () => {
      take(input.files);
      input.value = "";
    };
    // "Your scheme" follows the scheme.
    new MutationObserver(() => source && paint === "scheme" && draw()).observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    render();
    return { title: "Effects", icon: "effects", view, take: (files) => [...files].some((f) => f.type.startsWith("image/")) && (take([...files].filter((f) => f.type.startsWith("image/"))), true) };
  }
  return { tool, KINDS, PAINTS };
})();
