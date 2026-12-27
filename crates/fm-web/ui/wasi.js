// The little operating system that fm-core and pandoc see in the browser: a
// clock, random numbers, arguments and files held in memory (WASI preview 1).
// Runs in a worker. A picked file is read from disk piece by piece, so a big
// video never has to fit in memory, and big results are handed to the browser
// as they grow.
"use strict";

(function (global) {
  const OK = 0, BADF = 8, EXIST = 20, INVAL = 28, ISDIR = 31, NOENT = 44, NOSYS = 52, NOTDIR = 54, NOTEMPTY = 55, ROFS = 69;
  const DIRECTORY = 3, REGULAR = 4;
  const WINDOW = 1 << 20; // how much of a picked file is read at a time
  const SPILL = 48 << 20; // results past this size move out of memory

  const readBlob = (blob, from, to) => new Uint8Array(new FileReaderSync().readAsArrayBuffer(blob.slice(from, to)));

  class File {
    // `source`: a Blob to read from, bytes, or nothing for a new empty file.
    constructor(source, readonly = false) {
      this.readonly = readonly;
      this.spilled = []; // Blobs holding the first `base` bytes
      this.base = 0;
      this.tail = new Uint8Array(0); // the bytes after them…
      this.used = 0; // …and how many are in use
      if (source instanceof Uint8Array) {
        this.tail = source;
        this.used = source.length;
      } else if (source) {
        this.spilled = [source];
        this.base = source.size;
      }
    }
    get size() {
      return this.base + this.used;
    }
    read(at, want) {
      if (at >= this.size || !want) return new Uint8Array(0);
      if (at >= this.base) {
        const from = at - this.base;
        return this.tail.subarray(from, Math.min(this.used, from + want));
      }
      const w = this.window;
      if (!w || at < w.at || at >= w.at + w.bytes.length) {
        const end = Math.min(this.base, at + Math.max(want, WINDOW));
        this.window = { at, bytes: readBlob(this.spilled.length === 1 ? this.spilled[0] : new Blob(this.spilled), at, end) };
      }
      const from = at - this.window.at;
      return this.window.bytes.subarray(from, from + want);
    }
    write(at, bytes) {
      if (at < this.base) this.unspill(); // an encoder going back to fill in its header
      const from = at - this.base;
      const end = from + bytes.length;
      if (end > this.tail.length) {
        const bigger = new Uint8Array(Math.max(end, this.tail.length * 2, 4096));
        bigger.set(this.tail.subarray(0, this.used));
        this.tail = bigger;
      }
      this.tail.set(bytes, from);
      this.used = Math.max(this.used, end);
      if (this.used >= SPILL && end === this.used && !this.rewound) {
        this.spilled.push(new Blob([this.tail.subarray(0, this.used)]));
        this.base += this.used;
        this.tail = new Uint8Array(0);
        this.used = 0;
      }
    }
    unspill() {
      const all = new Uint8Array(this.size);
      all.set(readBlob(new Blob(this.spilled), 0, this.base));
      all.set(this.tail.subarray(0, this.used), this.base);
      Object.assign(this, { spilled: [], base: 0, tail: all, used: all.length, window: null, rewound: true });
    }
    resize(size) {
      if (size < this.base) this.unspill();
      const used = size - this.base;
      if (used > this.used) this.write(size - 1, new Uint8Array(1));
      this.used = used;
    }
    blob(type = "") {
      return new Blob([...this.spilled, this.tail.subarray(0, this.used)], { type });
    }
    text() {
      return new TextDecoder().decode(this.read(0, this.size));
    }
  }

  class Exit extends Error {}

  // `root` is a Map of names to Files or further Maps.
  function wasi(args, root, print = () => {}) {
    let memory;
    const view = () => new DataView(memory.buffer);
    const bytes = (at, length) => new Uint8Array(memory.buffer, at, length);
    const encoder = new TextEncoder();
    const string = (at, length) => new TextDecoder().decode(bytes(at, length));
    const out = [new TextDecoder(), new TextDecoder()];
    const fds = [null, { stream: 0 }, { stream: 1 }, { node: root, name: "/" }];

    // Walks `path` from an open folder: the folder it is in, its last name and what is there.
    function find(fd, path) {
      const from = fds[fd]?.node;
      if (!(from instanceof Map)) return { error: from ? NOTDIR : BADF };
      const names = [];
      for (const name of path.split("/")) {
        if (name === "..") names.pop();
        else if (name && name !== ".") names.push(name);
      }
      let parent = from;
      let node = from;
      let name = "";
      for (const [i, part] of names.entries()) {
        if (!(node instanceof Map)) return { error: NOTDIR };
        parent = node;
        name = part;
        node = parent.get(part);
        if (!node && i < names.length - 1) return { error: NOENT };
      }
      return { parent, name, node };
    }
    const type = (node) => (node instanceof Map ? DIRECTORY : REGULAR);
    const ids = new WeakMap();
    let nextId = 1n;
    const id = (node) => ids.get(node) ?? (ids.set(node, nextId), nextId++);
    function stat(at, node) {
      const v = view();
      bytes(at, 64).fill(0);
      v.setBigUint64(at, 1n, true);
      v.setBigUint64(at + 8, id(node), true);
      v.setUint8(at + 16, type(node));
      v.setBigUint64(at + 24, 1n, true);
      v.setBigUint64(at + 32, BigInt(node instanceof Map ? 0 : node.size), true);
      return OK;
    }
    function list(pointers, buffer, values) {
      const v = view();
      for (const value of values) {
        const text = encoder.encode(value + "\0");
        v.setUint32(pointers, buffer, true);
        bytes(buffer, text.length).set(text);
        pointers += 4;
        buffer += text.length;
      }
      return OK;
    }
    function vectors(at, count) {
      const v = view();
      return Array.from({ length: count }, (_, i) => [v.getUint32(at + i * 8, true), v.getUint32(at + i * 8 + 4, true)]);
    }
    const argSize = args.reduce((n, a) => n + encoder.encode(a).length + 1, 0);

    const calls = {
      args_sizes_get: (count, size) => (view().setUint32(count, args.length, true), view().setUint32(size, argSize, true), OK),
      args_get: (pointers, buffer) => list(pointers, buffer, args),
      environ_sizes_get: (count, size) => (view().setUint32(count, 0, true), view().setUint32(size, 0, true), OK),
      environ_get: () => OK,
      random_get: (at, length) => {
        for (let i = 0; i < length; i += 65536) crypto.getRandomValues(bytes(at + i, Math.min(65536, length - i)));
        return OK;
      },
      clock_res_get: (_clock, at) => (view().setBigUint64(at, 1000000n, true), OK),
      clock_time_get: (clock, _precision, at) => {
        const now = clock === 0 ? Date.now() : performance.now();
        view().setBigUint64(at, BigInt(Math.round(now * 1e6)), true);
        return OK;
      },
      sched_yield: () => OK,
      proc_exit: (code) => {
        throw Object.assign(new Exit("exit"), { code });
      },
      fd_prestat_get: (fd, at) => {
        if (fd !== 3) return BADF;
        view().setUint32(at, 0, true);
        view().setUint32(at + 4, 1, true);
        return OK;
      },
      fd_prestat_dir_name: (_fd, at) => (bytes(at, 1).set([47]), OK),
      fd_fdstat_get: (fd, at) => {
        const open = fds[fd];
        if (!open && fd !== 0) return BADF;
        bytes(at, 24).fill(0);
        view().setUint8(at, open?.node ? type(open.node) : 2);
        view().setBigUint64(at + 8, ~0n & 0xffffffffffffffffn, true);
        view().setBigUint64(at + 16, ~0n & 0xffffffffffffffffn, true);
        return OK;
      },
      fd_fdstat_set_flags: () => OK,
      fd_filestat_get: (fd, at) => (fds[fd]?.node ? stat(at, fds[fd].node) : BADF),
      fd_filestat_set_size: (fd, size) => (fds[fd]?.node instanceof File ? (fds[fd].node.resize(Number(size)), OK) : BADF),
      fd_filestat_set_times: () => OK,
      fd_close: (fd) => (fds[fd] ? ((fds[fd] = undefined), OK) : BADF),
      fd_renumber: (from, to) => (fds[from] ? ((fds[to] = fds[from]), (fds[from] = undefined), OK) : BADF),
      fd_read: (fd, at, count, done) => {
        const open = fds[fd];
        let total = 0;
        if (open?.node instanceof Map) return ISDIR;
        if (open?.node) {
          for (const [to, length] of vectors(at, count)) {
            let filled = 0;
            while (filled < length) {
              const piece = open.node.read(open.at, length - filled);
              if (!piece.length) break;
              bytes(to + filled, piece.length).set(piece);
              filled += piece.length;
              open.at += piece.length;
            }
            total += filled;
            if (filled < length) break;
          }
        } else if (fd !== 0) return BADF;
        view().setUint32(done, total, true);
        return OK;
      },
      fd_write: (fd, at, count, done) => {
        const open = fds[fd];
        if (!open) return BADF;
        if (open.node?.readonly) return ROFS;
        let total = 0;
        for (const [from, length] of vectors(at, count)) {
          if (!length) continue;
          const piece = bytes(from, length);
          if (open.node) {
            if (open.append) open.at = open.node.size;
            open.node.write(open.at, piece);
            open.at += length;
          } else print(open.stream, out[open.stream].decode(piece.slice(), { stream: true }));
          total += length;
        }
        view().setUint32(done, total, true);
        return OK;
      },
      fd_seek: (fd, offset, whence, at) => {
        const open = fds[fd];
        if (!(open?.node instanceof File)) return open ? 70 : BADF;
        const to = Number(offset) + (whence === 0 ? 0 : whence === 1 ? open.at : open.node.size);
        if (to < 0) return INVAL;
        open.at = to;
        view().setBigUint64(at, BigInt(to), true);
        return OK;
      },
      fd_readdir: (fd, at, size, cookie, used) => {
        const folder = fds[fd]?.node;
        if (!(folder instanceof Map)) return folder ? NOTDIR : BADF;
        let done = 0;
        for (const [i, [name, node]] of [...folder].entries()) {
          if (i < Number(cookie)) continue;
          const text = encoder.encode(name);
          const entry = new Uint8Array(24 + text.length);
          const v = new DataView(entry.buffer);
          v.setBigUint64(0, BigInt(i + 1), true);
          v.setBigUint64(8, id(node), true);
          v.setUint32(16, text.length, true);
          v.setUint8(20, type(node));
          entry.set(text, 24);
          const piece = entry.subarray(0, size - done);
          bytes(at + done, piece.length).set(piece);
          done += piece.length;
          if (done >= size) break;
        }
        view().setUint32(used, done, true);
        return OK;
      },
      path_open: (fd, _look, at, length, flags, _rights, _inherit, fdflags, opened) => {
        const [create, folder, exclusive, truncate] = [flags & 1, flags & 2, flags & 4, flags & 8];
        const found = find(fd, string(at, length));
        if (found.error) return found.error;
        let { node } = found;
        if (!node) {
          if (!create) return NOENT;
          node = new File();
          found.parent.set(found.name, node);
        } else if (create && exclusive) return EXIST;
        if (folder && !(node instanceof Map)) return NOTDIR;
        if (truncate && node instanceof File) {
          if (node.readonly) return ROFS;
          found.parent.set(found.name, (node = new File()));
        }
        const free = fds.findIndex((open, i) => i > 3 && !open);
        const slot = free < 0 ? fds.length : free;
        fds[slot] = { node, at: 0, append: fdflags & 1 };
        view().setUint32(opened, slot, true);
        return OK;
      },
      path_filestat_get: (fd, _flags, at, length, to) => {
        const { node, error } = find(fd, string(at, length));
        return error ?? (node ? stat(to, node) : NOENT);
      },
      path_filestat_set_times: () => OK,
      path_create_directory: (fd, at, length) => {
        const { parent, name, node, error } = find(fd, string(at, length));
        if (error) return error;
        if (node) return EXIST;
        parent.set(name, new Map());
        return OK;
      },
      path_unlink_file: (fd, at, length) => {
        const { parent, name, node, error } = find(fd, string(at, length));
        if (error || !node) return error ?? NOENT;
        if (node instanceof Map) return ISDIR;
        parent.delete(name);
        return OK;
      },
      path_remove_directory: (fd, at, length) => {
        const { parent, name, node, error } = find(fd, string(at, length));
        if (error || !node) return error ?? NOENT;
        if (!(node instanceof Map)) return NOTDIR;
        if (node.size) return NOTEMPTY;
        parent.delete(name);
        return OK;
      },
      path_rename: (fd, at, length, toFd, toAt, toLength) => {
        const from = find(fd, string(at, length));
        const to = find(toFd, string(toAt, toLength));
        if (from.error || !from.node || to.error) return from.error ?? to.error ?? NOENT;
        from.parent.delete(from.name);
        to.parent.set(to.name, from.node);
        return OK;
      },
      path_readlink: () => INVAL, // nothing here is a link
      poll_oneoff: (from, to, count, done) => {
        // Only ever used to sleep; there is nothing to wait for.
        for (let i = 0; i < count; i++) {
          bytes(to + i * 32, 32).fill(0);
          view().setBigUint64(to + i * 32, view().getBigUint64(from + i * 48, true), true);
        }
        view().setUint32(done, count, true);
        return OK;
      },
    };
    return {
      imports: new Proxy(calls, { get: (all, name) => all[name] ?? (() => NOSYS) }),
      attach: (instance) => (memory = instance.exports.memory),
    };
  }

  // Every file under a folder, as [path, File].
  function* files(folder, prefix = "") {
    for (const [name, node] of folder) {
      if (node instanceof Map) yield* files(node, `${prefix}${name}/`);
      else yield [prefix + name, node];
    }
  }

  global.WASI = { File, Exit, wasi, files };
})(globalThis);
