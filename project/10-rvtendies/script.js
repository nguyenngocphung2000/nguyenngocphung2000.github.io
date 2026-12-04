export function init() {
  const dropzone = document.getElementById("tendies-dropzone");
  const fileInput = document.getElementById("tendies-file-input");
  const statusEl = document.getElementById("tendies-status");
  const resultsEl = document.getElementById("tendies-results");

  if (!dropzone || !fileInput || !statusEl || !resultsEl) return;

  const IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg"];
  const VIDEO_EXT = ["mp4", "mov", "m4v"];
  const MAX_FRAMES = 145;
  const FRAME_CONCURRENCY = 4;

  const LAYERED_STATE_NAMES = ["Locked", "Unlock", "Sleep"];
  const LAYERED_IMG_EXT = ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg"];

  const MIME_BY_EXT = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
  };

  let activeObjectUrls = [];
  let activeObservers = [];
  let activeRunId = 0;
  const clockNodes = [];

  function registerUrl(url) {
    activeObjectUrls.push(url);
  }

  function yieldFrame() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  // ---------- interaction wiring ----------
  dropzone.addEventListener("click", () => {
    fileInput.value = "";
    fileInput.click();
  });
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.value = "";
      fileInput.click();
    }
  });
  ["dragenter", "dragover"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    }),
  );
  ["dragleave", "drop"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
    }),
  );
  dropzone.addEventListener("drop", (e) => {
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) processFiles(files);
  });
  fileInput.addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length) processFiles(files);
  });

  function setStatus(html, isErr = false) {
    if (!html) {
      statusEl.innerHTML = "";
      return;
    }
    const cls = isErr
      ? "bg-red-950/40 border-red-500/40 text-red-400"
      : "bg-slate-800/80 border-slate-600/50 text-slate-300";
    statusEl.innerHTML = `<div class="flex items-center gap-2.5 border rounded-2xl px-4 py-3 text-[12px] mb-4 ${cls}">${html}</div>`;
  }

  function extOf(name) {
    const m = String(name || "")
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/);
    return m ? m[1] : "";
  }

  function mimeFor(name) {
    return MIME_BY_EXT[extOf(name)] || "";
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes < 1024 * 1024 * 1024)
      return (bytes / 1024 / 1024).toFixed(1) + " MB";
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));
  }

  async function readAllChunks(readableStream) {
    const reader = readableStream.getReader();
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    return chunks;
  }

  // ================= Lightweight streaming ZIP reader =================
  class LazyZip {
    constructor(file) {
      this.file = file;
      this.entries = [];
    }

    async open() {
      const size = this.file.size;
      if (size < 22) throw new Error("File quá nhỏ, không phải ZIP hợp lệ.");
      const tailSize = Math.min(size, 65557);
      const tailBuf = await this.file.slice(size - tailSize, size).arrayBuffer();
      const tail = new DataView(tailBuf);
      let eocd = -1;
      for (let i = tail.byteLength - 22; i >= 0; i--) {
        if (tail.getUint32(i, true) === 0x06054b50) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0) {
        throw new Error(
          "Không đọc được cấu trúc ZIP (thiếu EOCD) — file có thể bị hỏng.",
        );
      }

      let cdEntries = tail.getUint16(eocd + 10, true);
      let cdSize = tail.getUint32(eocd + 12, true);
      let cdOffset = tail.getUint32(eocd + 16, true);

      if (
        cdEntries === 0xffff ||
        cdOffset === 0xffffffff ||
        cdSize === 0xffffffff
      ) {
        const locOffset = eocd - 20;
        if (locOffset >= 0 && tail.getUint32(locOffset, true) === 0x07064b50) {
          const z64EocdOffset = Number(tail.getBigUint64(locOffset + 8, true));
          const z64Buf = await this.file
            .slice(z64EocdOffset, z64EocdOffset + 56)
            .arrayBuffer();
          const z64 = new DataView(z64Buf);
          if (z64.getUint32(0, true) === 0x06064b50) {
            cdEntries = Number(z64.getBigUint64(32, true));
            cdSize = Number(z64.getBigUint64(40, true));
            cdOffset = Number(z64.getBigUint64(48, true));
          }
        }
      }

      if (cdOffset < 0 || cdSize <= 0 || cdOffset + cdSize > size) {
        throw new Error("Mục lục ZIP (Central Directory) không hợp lệ.");
      }

      const cdBuf = await this.file
        .slice(cdOffset, cdOffset + cdSize)
        .arrayBuffer();
      const cd = new DataView(cdBuf);
      const dec = new TextDecoder("utf-8");
      const entries = [];
      let p = 0;
      for (let i = 0; i < cdEntries && p + 46 <= cd.byteLength; i++) {
        if (cd.getUint32(p, true) !== 0x02014b50) break;
        const compMethod = cd.getUint16(p + 10, true);
        let compSize = cd.getUint32(p + 20, true);
        let uncompSize = cd.getUint32(p + 24, true);
        const nameLen = cd.getUint16(p + 28, true);
        const extraLen = cd.getUint16(p + 30, true);
        const commentLen = cd.getUint16(p + 32, true);
        let localOffset = cd.getUint32(p + 42, true);
        const nameStart = p + 46;
        if (nameStart + nameLen > cd.byteLength) break;
        const name = dec.decode(new Uint8Array(cdBuf, nameStart, nameLen));

        if (
          compSize === 0xffffffff ||
          uncompSize === 0xffffffff ||
          localOffset === 0xffffffff
        ) {
          let ep = nameStart + nameLen;
          const extraEnd = Math.min(cd.byteLength, ep + extraLen);
          while (ep + 4 <= extraEnd) {
            const id = cd.getUint16(ep, true);
            const sz = cd.getUint16(ep + 2, true);
            if (id === 0x0001 && ep + 4 + sz <= extraEnd) {
              let q = ep + 4;
              if (uncompSize === 0xffffffff && q + 8 <= ep + 4 + sz) {
                uncompSize = Number(cd.getBigUint64(q, true));
                q += 8;
              }
              if (compSize === 0xffffffff && q + 8 <= ep + 4 + sz) {
                compSize = Number(cd.getBigUint64(q, true));
                q += 8;
              }
              if (localOffset === 0xffffffff && q + 8 <= ep + 4 + sz) {
                localOffset = Number(cd.getBigUint64(q, true));
                q += 8;
              }
            }
            ep += 4 + sz;
          }
        }

        if (!name.endsWith("/")) {
          entries.push({ name, compMethod, compSize, uncompSize, localOffset });
        }
        p = nameStart + nameLen + extraLen + commentLen;
      }
      this.entries = entries;
      return entries;
    }

    async extract(entry, mimeType = "") {
      const type = mimeType || mimeFor(entry.name);
      if (entry.uncompSize === 0 || entry.compSize === 0) {
        return new Blob([], type ? { type } : undefined);
      }
      const headBuf = await this.file
        .slice(entry.localOffset, entry.localOffset + 30)
        .arrayBuffer();
      if (headBuf.byteLength < 30) throw new Error("Local header bị cắt.");
      const head = new DataView(headBuf);
      if (head.getUint32(0, true) !== 0x04034b50)
        throw new Error("Local header hỏng.");
      const nameLen = head.getUint16(26, true);
      const extraLen = head.getUint16(28, true);
      const dataStart = entry.localOffset + 30 + nameLen + extraLen;
      const compressedBlob = this.file.slice(
        dataStart,
        dataStart + entry.compSize,
      );
      if (entry.compMethod === 0) {
        return type
          ? this.file.slice(dataStart, dataStart + entry.compSize, type)
          : compressedBlob;
      }
      if (entry.compMethod === 8) {
        if (typeof DecompressionStream === "undefined") {
          throw new Error(
            "Trình duyệt không hỗ trợ giải nén trực tiếp — hãy cập nhật Safari/iOS mới nhất.",
          );
        }
        const stream = compressedBlob
          .stream()
          .pipeThrough(new DecompressionStream("deflate-raw"));
        const chunks = await readAllChunks(stream);
        return new Blob(chunks, type ? { type } : undefined);
      }
      throw new Error(
        "Kiểu nén không được hỗ trợ (method " + entry.compMethod + ").",
      );
    }

    async extractText(entry) {
      return (await this.extract(entry, "text/plain")).text();
    }
  }

  // ---------- descriptor name parsing ----------
  function tryParseName(text) {
    if (!text) return null;
    const keys = [
      "displayName",
      "name",
      "title",
      "wallpaperName",
      "extensionBundleID",
      "identifier",
    ];
    for (const k of keys) {
      const re = new RegExp(
        `<key>\\s*${k}\\s*</key>\\s*<string>([^<]*)</string>`,
        "i",
      );
      const m = text.match(re);
      if (m && m[1].trim()) return m[1].trim();
    }
    try {
      const obj = JSON.parse(text);
      for (const k of keys) {
        if (obj && typeof obj[k] === "string" && obj[k].trim())
          return obj[k].trim();
      }
    } catch (e) {
      /* not JSON */
    }
    return null;
  }

  // ---------- grouping ----------
  function cleanEntries(rawEntries) {
    return rawEntries.filter((e) => {
      const base = e.name.split("/").pop();
      return (
        !e.name.startsWith("__MACOSX/") &&
        !e.name.includes("/__MACOSX/") &&
        base !== ".DS_Store" &&
        !base.startsWith("._")
      );
    });
  }

  function detectGroups(entries) {
    let working = entries.map((e) => ({
      entry: e,
      parts: e.name.split("/").filter(Boolean),
    }));

    while (working.length > 0) {
      const firstSeg = working[0].parts[0];
      if (!firstSeg) break;
      const allSameRoot = working.every(
        (w) => w.parts.length >= 2 && w.parts[0] === firstSeg,
      );
      if (!allSameRoot) break;
      if (
        /^(container|descriptor|descriptors)/i.test(firstSeg) ||
        /\.ca$/i.test(firstSeg)
      ) {
        break;
      }
      const hasSubdirs = working.some((w) => w.parts.length >= 3);
      if (!hasSubdirs) break;
      working = working.map((w) => ({
        entry: w.entry,
        parts: w.parts.slice(1),
      }));
    }

    const groups = new Map();
    for (const { entry, parts } of working) {
      let key, type, label;
      const containerIdx = parts.findIndex((p) =>
        /^(container|descriptor|descriptors)/i.test(p),
      );
      if (containerIdx >= 0 && parts.length >= containerIdx + 2) {
        const cName = parts[containerIdx];
        type = /container/i.test(cName) ? "Container" : "Descriptor";
        if (/ordered/i.test(cName)) type += " · Ordered";
        key = parts.slice(0, containerIdx + 2).join("/");
        label = parts[containerIdx + 1];
      } else if (parts.length >= 2 && /\.ca$/i.test(parts[0])) {
        key = "__root_ca__";
        type = "Layered";
        label = "Wallpaper";
      } else if (parts.length >= 2) {
        key = parts[0];
        type = "Nhóm";
        label = parts[0];
      } else {
        key = "__root__";
        type = "Tệp gốc";
        label = parts[0] || entry.name;
      }
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          type,
          label,
          files: [],
        });
      }
      groups.get(key).files.push(entry);
    }
    return Array.from(groups.values());
  }

  function findFrameSequence(files) {
    const pattern = /^(.*?)(\d+)\.(png|jpg|jpeg|webp|gif|avif)$/i;
    const buckets = new Map();
    for (const f of files) {
      const ext = extOf(f.name);
      if (!IMAGE_EXT.includes(ext)) continue;
      const idx = f.name.lastIndexOf("/");
      const dir = idx >= 0 ? f.name.slice(0, idx) : "";
      const base = idx >= 0 ? f.name.slice(idx + 1) : f.name;
      const m = base.match(pattern);
      if (!m) continue;
      const key = dir + "|" + m[1] + "|" + ext;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({ num: parseInt(m[2], 10), entry: f });
    }
    let best = null;
    for (const [key, arr] of buckets) {
      if (arr.length < 3) continue;
      arr.sort((a, b) => a.num - b.num);
      const preferBg = /background/i.test(key);
      if (
        !best ||
        (preferBg && !best.preferBg) ||
        (preferBg === best.preferBg && arr.length > best.arr.length)
      ) {
        best = { arr, preferBg };
      }
    }
    return best ? best.arr.map((x) => x.entry) : null;
  }

  function downsample(frames, max) {
    if (frames.length <= max) return frames;
    const out = [];
    const step = frames.length / max;
    for (let i = 0; i < max; i++) out.push(frames[Math.floor(i * step)]);
    return out;
  }

  function tickClocks() {
    const now = new Date();
    const time = now.toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const date = now.toLocaleDateString("vi-VN", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    clockNodes.forEach(({ timeEl, dateEl }) => {
      timeEl.textContent = time;
      dateEl.textContent = date;
    });
  }
  const clockTimer = setInterval(tickClocks, 1000);

  function noMediaHtml() {
    return `<div class="tendies-no-media"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M4 4h16v16H4z"/><path d="m4 15 4-4 4 4 4-6 4 4"/></svg></div>`;
  }

  // ================= Layered CAML scene engine =================
  function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  function nums(v) {
    return String(v ?? "").match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
  }
  function pair(v, a = 0, b = 0) {
    const m = nums(v);
    return [Number.isFinite(m[0]) ? m[0] : a, Number.isFinite(m[1]) ? m[1] : b];
  }
  function rect(v) {
    const m = nums(v);
    return {
      x: num(m[0], 0),
      y: num(m[1], 0),
      w: num(m[2], 0),
      h: num(m[3], 0),
    };
  }
  function attr(el, name, fallback = null) {
    return el?.getAttribute(name) ?? fallback;
  }
  function direct(el, tag) {
    return Array.from(el?.children || []).filter((x) => x.localName === tag);
  }
  function first(el, tag) {
    return direct(el, tag)[0] || null;
  }
  function clamp01(v) {
    return Math.max(0, Math.min(1, num(v, 1)));
  }
  function easeFor(name) {
    const n = String(name || "").toLowerCase();
    if (n.includes("easeineaseout")) return "cubic-bezier(.42,0,.58,1)";
    if (n.includes("easein")) return "cubic-bezier(.42,0,1,1)";
    if (n.includes("easeout")) return "cubic-bezier(0,0,.58,1)";
    return "linear";
  }
  function sceneRole(name) {
    const n = String(name || "");
    if (/Foreground/i.test(n)) return 2;
    if (/Floating/i.test(n)) return 1;
    if (/Background/i.test(n)) return 0;
    return 1;
  }
  function findImageByHint(entries, hint, sceneDir = "") {
    if (!hint) return null;
    const raw = String(hint).replace(/\\/g, "/").toLowerCase();
    const clean = raw.replace(/^.*\//, "");
    const matches = (e) => {
      const n = e.name.toLowerCase();
      return (
        LAYERED_IMG_EXT.includes(extOf(n)) &&
        (n.endsWith("/" + raw) ||
          n === raw ||
          n.endsWith("/" + clean) ||
          n === clean)
      );
    };
    if (sceneDir) {
      const dirPrefix = sceneDir.toLowerCase() + "/";
      const inSameDir = entries.find(
        (e) => e.name.toLowerCase().startsWith(dirPrefix) && matches(e),
      );
      if (inSameDir) return inSameDir;
    }
    return entries.find(matches) || null;
  }
  function parseColorCss(val) {
    const m = nums(val);
    if (m.length < 3) return null;
    const r = Math.round(clamp01(m[0]) * 255);
    const g = Math.round(clamp01(m[1]) * 255);
    const b = Math.round(clamp01(m[2]) * 255);
    const a = m.length >= 4 ? clamp01(m[3]) : 1;
    if (a <= 0) return null;
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  function mapBlendMode(name) {
    const n = String(name || "").toLowerCase();
    if (!n) return "";
    if (n.includes("multiply")) return "multiply";
    if (n.includes("screen")) return "screen";
    if (n.includes("overlay")) return "overlay";
    if (n.includes("darken")) return "darken";
    if (n.includes("lighten")) return "lighten";
    if (n.includes("colordodge") || n === "plusl") return "color-dodge";
    if (n.includes("colorburn")) return "color-burn";
    if (n.includes("hardlight")) return "hard-light";
    if (n.includes("softlight")) return "soft-light";
    if (n.includes("difference")) return "difference";
    if (n.includes("exclusion")) return "exclusion";
    if (n.includes("hue")) return "hue";
    if (n.includes("saturation")) return "saturation";
    if (n.includes("color")) return "color";
    if (n.includes("luminosity")) return "luminosity";
    return "";
  }
  function parseScaleFromTransform(str) {
    if (!str) return null;
    const m = String(str).match(/scale\(([^)]+)\)/i);
    if (!m) return null;
    const parts = nums(m[1]);
    if (!parts.length) return null;
    return [parts[0], parts.length > 1 ? parts[1] : parts[0]];
  }
  function emptyVisual(layer) {
    return {
      position: [...layer.position],
      bounds: [...layer.bounds],
      opacity: layer.opacity,
      rotation: layer.rotation,
      rotationX: layer.rotationX,
      rotationY: layer.rotationY,
      scaleX: layer.scaleX,
      scaleY: layer.scaleY,
      z: layer.z,
      hidden: layer.hidden,
    };
  }
  function sameVisual(a, b) {
    return (
      a.position[0] === b.position[0] &&
      a.position[1] === b.position[1] &&
      a.bounds[0] === b.bounds[0] &&
      a.bounds[1] === b.bounds[1] &&
      a.opacity === b.opacity &&
      a.rotation === b.rotation &&
      a.rotationX === b.rotationX &&
      a.rotationY === b.rotationY &&
      a.scaleX === b.scaleX &&
      a.scaleY === b.scaleY &&
      a.z === b.z &&
      a.hidden === b.hidden
    );
  }
  function parseLayerAttr(el) {
    const rawBounds = attr(el, "bounds", null);
    const r = rect(rawBounds || "0 0 0 0");
    const p = pair(attr(el, "position", "0 0"));
    const ap = pair(attr(el, "anchorPoint", "0.5 0.5"), 0.5, 0.5);

    let bgColor = attr(el, "backgroundColor", null);
    if (!bgColor) {
      const bgNode = first(el, "backgroundColor");
      if (bgNode) bgColor = attr(bgNode, "value", bgNode.textContent || null);
    }

    const uniformScale = attr(el, "transform.scale", null);
    const tScale = parseScaleFromTransform(attr(el, "transform", null));
    const baseScale = uniformScale !== null ? num(uniformScale, 1) : 1;
    const scaleX = num(
      attr(el, "transform.scale.x", tScale ? tScale[0] : baseScale),
      baseScale,
    );
    const scaleY = num(
      attr(el, "transform.scale.y", tScale ? tScale[1] : baseScale),
      baseScale,
    );

    let blurRadius = 0;
    const filtersNode = first(el, "filters");
    if (filtersNode) {
      for (const f of direct(filtersNode, "CAFilter")) {
        const fType = (attr(f, "filter", "") || attr(f, "name", "")).toLowerCase();
        if (fType.includes("gaussianblur") || fType.includes("blur")) {
          const rad = num(attr(f, "inputRadius", "0"), 0);
          if (rad > 0) blurRadius = Math.max(blurRadius, rad);
        }
      }
    }

    return {
      id: attr(el, "id", ""),
      name: attr(el, "name", attr(el, "id", "layer")),
      hasExplicitBounds: rawBounds !== null,
      bounds: [r.w, r.h],
      boundsOrigin: [r.x, r.y],
      position: p,
      anchorPoint: ap,
      opacity: clamp01(attr(el, "opacity", "1")),
      z: num(attr(el, "zPosition", "0"), 0),
      rotation: num(attr(el, "transform.rotation.z", "0")),
      rotationX: num(attr(el, "transform.rotation.x", "0")),
      rotationY: num(attr(el, "transform.rotation.y", "0")),
      scaleX,
      scaleY,
      geometryFlipped: attr(el, "geometryFlipped", "0") === "1",
      masksToBounds:
        attr(el, "masksToBounds", "0") === "1" ||
        attr(el, "masksToBounds", "false") === "true",
      hidden:
        attr(el, "hidden", "0") === "1" ||
        attr(el, "hidden", "false") === "true",
      backgroundColor: bgColor ? parseColorCss(bgColor) : null,
      blendMode: mapBlendMode(attr(el, "compositingFilter", "")),
      blurRadius,
      caplayKind: attr(el, "caplayKind", ""),
      caplayFrameCount: Math.max(
        0,
        Math.floor(num(attr(el, "caplayFrameCount", "0"), 0)),
      ),
      caplayFPS: Math.max(1, num(attr(el, "caplayFPS", "30"), 30)),
      caplayDuration: Math.max(0, num(attr(el, "caplayDuration", "0"), 0)),
      caplayAutoReverses: attr(el, "caplayAutoReverses", "0") === "1",
      caplaySyncWWithState: attr(el, "caplaySyncWWithState", "0") === "1",
      image: null,
      animations: [],
      states: {},
      children: [],
      parentId: null,
      order: 0,
    };
  }
  function parseScalarVal(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim().toLowerCase();
    if (s === "true") return 1;
    if (s === "false") return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  function parseStateValue(node) {
    const v = first(node, "value");
    if (v) {
      return parseScalarVal(attr(v, "value", v.textContent || null));
    }
    return parseScalarVal(attr(node, "value", null));
  }
  function setKeyPath(target, keyPath, value) {
    if (value === null || value === undefined) return;
    switch (keyPath) {
      case "position.x":
        target.position[0] = value;
        break;
      case "position.y":
        target.position[1] = value;
        break;
      case "bounds.size.width":
        target.bounds[0] = value;
        break;
      case "bounds.size.height":
        target.bounds[1] = value;
        break;
      case "transform.rotation.z":
        target.rotation = value;
        break;
      case "transform.rotation.x":
        target.rotationX = value;
        break;
      case "transform.rotation.y":
        target.rotationY = value;
        break;
      case "transform.scale":
        target.scaleX = value;
        target.scaleY = value;
        break;
      case "transform.scale.x":
        target.scaleX = value;
        break;
      case "transform.scale.y":
        target.scaleY = value;
        break;
      case "opacity":
        target.opacity = clamp01(value);
        break;
      case "zPosition":
        target.z = value;
        break;
      case "hidden":
        target.hidden = !!value;
        break;
    }
  }

  function hasAncestorCALayer(el) {
    let cur = el.parentElement;
    while (cur) {
      if (cur.localName === "CALayer") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function parseCamlXml(text, sourceName, entries) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror"))
      throw new Error("CAML XML không hợp lệ");
    const layerNodes = Array.from(doc.getElementsByTagNameNS("*", "CALayer"));
    const byId = new Map();
    const roots = [];
    let order = 0;

    function parseAnimation(a) {
      const values = first(a, "values");
      const vals = values
        ? direct(values, "real")
            .concat(direct(values, "integer"), direct(values, "string"))
            .map((x) => num(attr(x, "value", x.textContent || "0"), 0))
        : [];
      if (vals.length < 2) return null;
      const speed = Math.max(0.001, num(attr(a, "speed", "1"), 1));
      const duration = Math.max(0.001, num(attr(a, "duration", "1"), 1)) / speed;
      return {
        keyPath: attr(a, "keyPath", ""),
        duration,
        delay: Math.max(0, num(attr(a, "beginTime", "0"), 0)) / speed,
        repeat: attr(a, "repeatCount", "0"),
        repeatForever:
          /inf/i.test(attr(a, "repeatCount", "0")) ||
          /inf/i.test(attr(a, "repeatDuration", "")),
        repeatDuration: /inf/i.test(attr(a, "repeatDuration", ""))
          ? Infinity
          : Math.max(0, num(attr(a, "repeatDuration", "0"), 0)) / speed,
        autoreverses: attr(a, "autoreverses", "0") === "1",
        values: vals,
        timing: easeFor(attr(a, "timingFunction", "")),
        calculationMode: attr(a, "calculationMode", "linear"),
      };
    }

    function parseLayer(el, parentId = null) {
      const layer = parseLayerAttr(el);
      layer.parentId = parentId;
      layer.order = order++;
      if (layer.id) byId.set(layer.id, layer);

      const contents = first(el, "contents");
      if (contents) {
        const cg = Array.from(contents.children).find(
          (x) => x.localName === "CGImage",
        );
        if (cg) {
          layer.image = attr(cg, "src", null);
        } else {
          layer.image = attr(contents, "src", null);
        }
      }

      const animations = first(el, "animations");
      if (animations) {
        for (const a of direct(animations, "animation")) {
          const pa = parseAnimation(a);
          if (pa) layer.animations.push(pa);
        }
      }
      const sub = first(el, "sublayers");
      layer.children = direct(sub, "CALayer").map((c) =>
        parseLayer(c, layer.id),
      );
      return layer;
    }

    const top = layerNodes.filter((el) => !hasAncestorCALayer(el));
    for (const el of top) roots.push(parseLayer(el, null));

    for (const state of Array.from(doc.getElementsByTagNameNS("*", "LKState"))) {
      const name = attr(state, "name", "");
      if (!LAYERED_STATE_NAMES.includes(name)) continue;
      for (const item of state.getElementsByTagNameNS("*", "LKStateSetValue")) {
        const id = attr(item, "targetId", "");
        const keyPath = attr(item, "keyPath", "");
        const value = parseStateValue(item);
        const base = byId.get(id);
        if (!base || value === null) continue;
        if (!base.states[name]) base.states[name] = {};
        if (!base.states[name].value)
          base.states[name].value = emptyVisual(base);
        setKeyPath(base.states[name].value, keyPath, value);
      }
    }

    const rootLayer =
      layerNodes.find((el) => attr(el, "id", "") === "__capRootLayer__") ||
      roots[0];
    const rb = rect(attr(rootLayer, "bounds", "0 0 390 844"));
    const states = {};
    for (const l of byId.values())
      for (const st of Object.keys(l.states)) states[st] = true;

    const lastSlash = sourceName.lastIndexOf("/");
    return {
      sourceEntry: sourceName,
      sourceDir: lastSlash >= 0 ? sourceName.slice(0, lastSlash) : "",
      width: rb.w || 390,
      height: rb.h || 844,
      rootFlipped: rootLayer
        ? attr(rootLayer, "geometryFlipped", "0") === "1"
        : false,
      roots,
      layers: Array.from(byId.values()),
      entries,
      states: Object.keys(states),
      transitionDurations: {},
    };
  }

  async function parseLayeredPackage(zip, entries) {
    const candidates = entries.filter(
      (e) => /\/main\.caml$/i.test(e.name) || /^main\.caml$/i.test(e.name),
    );
    const parsed = [];
    for (const e of candidates) {
      try {
        const text = await zip.extractText(e);
        if (!/<CALayer\b/i.test(text)) continue;
        const scene = parseCamlXml(text, e.name, entries);
        if (scene.layers.length || scene.roots.length) parsed.push(scene);
        await yieldFrame();
      } catch (err) {
        /* keep parsing other scenes */
      }
    }
    if (!parsed.length) return null;
    parsed.sort(
      (a, b) =>
        sceneRole(a.sourceEntry) - sceneRole(b.sourceEntry) ||
        a.sourceEntry.localeCompare(b.sourceEntry),
    );

    const visualStates = new Set();
    for (const sc of parsed) {
      for (const l of sc.layers) {
        const base = emptyVisual(l);
        for (const state of LAYERED_STATE_NAMES) {
          const sv = l.states?.[state]?.value;
          if (!sv) continue;
          if (!sameVisual(sv, base)) visualStates.add(state);
        }
      }
    }
    visualStates.add("Locked");
    const width =
      parsed.find((x) => sceneRole(x.sourceEntry) === 0)?.width ||
      parsed[0].width ||
      390;
    const height =
      parsed.find((x) => sceneRole(x.sourceEntry) === 0)?.height ||
      parsed[0].height ||
      844;
    return {
      width,
      height,
      scenes: parsed,
      layers: parsed.flatMap((s) => s.layers),
      states: [...LAYERED_STATE_NAMES].filter((s) => visualStates.has(s)),
      sourceEntry: parsed.map((s) => s.sourceEntry).join(" + "),
      entries,
    };
  }

  function stateFor(layer, state) {
    const s = layer.states?.[state]?.value;
    return s
      ? { ...s, position: [...s.position], bounds: [...s.bounds] }
      : emptyVisual(layer);
  }

  function mapLocalY(y, parentHeight, parentFlip) {
    return parentFlip ? y : parentHeight - y;
  }

  function cssTransform(v, sx, sy, parentFlip, parentH) {
    const rx = num(v.rotationX, 0);
    const ry = num(v.rotationY, 0);
    const rz = num(v.rotation, 0);
    const scx = num(v.scaleX, 1);
    const scy = num(v.scaleY, 1);
    const x = num(v.position?.[0], 0) * sx;
    const y = mapLocalY(num(v.position?.[1], 0), parentH, parentFlip) * sy;
    const ax = clamp01(v.anchorPoint?.[0] ?? 0.5) * 100;
    const rawAy = clamp01(v.anchorPoint?.[1] ?? 0.5);
    const ay = (parentFlip ? rawAy : 1 - rawAy) * 100;
    return `translate(${-ax}%, ${-ay}%) translate(${x}px,${y}px) rotateX(${rx}rad) rotateY(${ry}rad) rotateZ(${rz}rad) scale(${scx}, ${scy})`;
  }

  function styleFor(v, sx, sy, parentFlip, parentH, zVal = null) {
    return {
      width: Math.max(1, num(v.bounds?.[0], 1) * sx) + "px",
      height: Math.max(1, num(v.bounds?.[1], 1) * sy) + "px",
      opacity: String(clamp01(v.opacity)),
      ...(zVal !== null ? { zIndex: String(zVal) } : {}),
      visibility: v.hidden ? "hidden" : "visible",
      transform: cssTransform(v, sx, sy, parentFlip, parentH),
    };
  }

  function withAnimationValue(base, keyPath, value) {
    const v = emptyVisual({
      position: [...base.position],
      bounds: [...base.bounds],
      opacity: base.opacity,
      rotation: base.rotation,
      rotationX: base.rotationX,
      rotationY: base.rotationY,
      scaleX: base.scaleX,
      scaleY: base.scaleY,
      z: base.z,
      hidden: base.hidden,
    });
    setKeyPath(v, keyPath, value);
    return v;
  }

  async function renderLayeredScene(zip, scene, phone, mediaLayer) {
    mediaLayer.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "layer-stage";
    mediaLayer.appendChild(stage);
    const pw = phone.clientWidth || 390;
    const ph = phone.clientHeight || 844;
    const layerEls = new Map();
    const videoPlayers = [];
    const imagePromises = [];
    let visualOrder = 0;
    let renderedVisualCount = 0;

    function makeLayer(layer, parent, parentCtx, sceneDir, sx, sy) {
      const el = document.createElement("div");
      el.className = "scene-layer";
      el.dataset.layerId = layer.id;
      if (layer.backgroundColor) {
        el.style.backgroundColor = layer.backgroundColor;
        renderedVisualCount++;
      }
      if (layer.blendMode) {
        el.style.mixBlendMode = layer.blendMode;
      }
      if (layer.blurRadius > 0) {
        el.style.filter = `blur(${Math.max(1, layer.blurRadius * sx)}px)`;
      }
      if (layer.masksToBounds) {
        el.style.overflow = "hidden";
      }

      const orderIdx = visualOrder++;
      const layerZ = Math.round(num(layer.z, 0) * 1000) + orderIdx;
      layerEls.set(layer.id || "anon-" + orderIdx, {
        el,
        layer,
        parentCtx,
        sx,
        sy,
        orderIdx,
      });
      parent.appendChild(el);

      const axPct = clamp01(layer.anchorPoint?.[0] ?? 0.5) * 100;
      const rawAy = clamp01(layer.anchorPoint?.[1] ?? 0.5);
      const ayPct = (parentCtx.flip ? rawAy : 1 - rawAy) * 100;
      el.style.transformOrigin = `${axPct}% ${ayPct}%`;
      el.style.zIndex = String(layerZ);

      const base = stateFor(layer, "Locked");
      if (!layer.hasExplicitBounds && layer.image && base.bounds[0] === 0 && base.bounds[1] === 0) {
        base.bounds = [parentCtx.w || scene.width, parentCtx.h || scene.height];
      }

      if (
        String(layer.caplayKind).toLowerCase() === "video" &&
        layer.children?.length
      ) {
        const frameEntries = layer.children
          .map((ch) => findImageByHint(scene.entries, ch.image, sceneDir))
          .filter(Boolean)
          .sort((a, b) => {
            const ma = a.name.match(/(?:^|\/)(\d+)(?:\.[^.]+)$/);
            const mb = b.name.match(/(?:^|\/)(\d+)(?:\.[^.]+)$/);
            return (ma ? Number(ma[1]) : 0) - (mb ? Number(mb[1]) : 0);
          });
        if (frameEntries.length) {
          renderedVisualCount++;
          const img = document.createElement("img");
          img.alt = layer.name || layer.id;
          el.appendChild(img);
          videoPlayers.push({
            el,
            img,
            frameEntries,
            fps: layer.caplayFPS || 30,
            autoreverse: layer.caplayAutoReverses,
            idx: 0,
            urls: new Array(frameEntries.length).fill(null),
            ready: false,
            loading: false,
            raf: null,
            last: 0,
            direction: 1,
          });
        }
      } else {
        const imgEntry = findImageByHint(scene.entries, layer.image, sceneDir);
        if (imgEntry) {
          const p = zip
            .extract(imgEntry)
            .then((blob) => {
              renderedVisualCount++;
              const url = URL.createObjectURL(blob);
              registerUrl(url);
              const img = document.createElement("img");
              img.src = url;
              img.alt = layer.name || layer.id;
              el.appendChild(img);
            })
            .catch(() => {});
          imagePromises.push(p);
        }
      }

      Object.assign(
        el.style,
        styleFor(
          { ...base, anchorPoint: layer.anchorPoint },
          sx,
          sy,
          parentCtx.flip,
          parentCtx.h,
          layerZ,
        ),
      );
      const childCtx = {
        w: base.bounds[0] || layer.bounds[0] || parentCtx.w,
        h: base.bounds[1] || layer.bounds[1] || parentCtx.h,
        flip: layer.geometryFlipped,
      };
      if (String(layer.caplayKind).toLowerCase() !== "video") {
        for (const child of layer.children || []) {
          makeLayer(child, el, childCtx, sceneDir, sx, sy);
        }
      }
      return el;
    }

    for (const sc of scene.scenes) {
      const canvas = document.createElement("div");
      canvas.className = "scene-canvas";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      stage.appendChild(canvas);
      canvas.dataset.role = String(sceneRole(sc.sourceEntry));
      const scSx = pw / (sc.width || scene.width || 390);
      const scSy = ph / (sc.height || scene.height || 844);
      for (const root of sc.roots) {
        const synthetic =
          root.id === "__capRootLayer__" || /^Root Layer$/i.test(root.name || "");
        const rootCtx = {
          w: root.bounds?.[0] || sc.width,
          h: root.bounds?.[1] || sc.height,
          flip: root.geometryFlipped || sc.rootFlipped,
        };
        if (synthetic) {
          for (const child of root.children || [])
            makeLayer(child, canvas, rootCtx, sc.sourceDir, scSx, scSy);
        } else {
          makeLayer(
            root,
            canvas,
            { w: sc.width, h: sc.height, flip: sc.rootFlipped },
            sc.sourceDir,
            scSx,
            scSy,
          );
        }
      }
    }

    if (imagePromises.length) {
      await Promise.allSettled(imagePromises);
    }

    if (renderedVisualCount === 0) {
      stage.remove();
      return null;
    }

    let scenePaused = false;

    async function preloadVideoPlayer(vp) {
      if (vp.ready || vp.loading) return;
      vp.loading = true;
      let next = 0;
      async function worker() {
        while (next < vp.frameEntries.length) {
          const i = next++;
          try {
            const blob = await zip.extract(vp.frameEntries[i]);
            const url = URL.createObjectURL(blob);
            registerUrl(url);
            vp.urls[i] = url;
            if (i === 0 && !vp.img.src) {
              vp.img.src = url;
            }
          } catch (_) {}
        }
      }
      await Promise.all(
        Array.from(
          { length: Math.min(FRAME_CONCURRENCY, vp.frameEntries.length) },
          worker,
        ),
      );
      vp.ready = true;
      if (!vp.img.src) {
        const firstUrl = vp.urls.find(Boolean);
        if (firstUrl) vp.img.src = firstUrl;
      }
    }

    function startVideoLoops() {
      if (scenePaused) return;
      videoPlayers.forEach((vp) => {
        if (vp.raf !== null) return;
        preloadVideoPlayer(vp).then(() => {
          if (scenePaused || vp.raf !== null) return;
          vp.last = performance.now();
          const step = (now) => {
            if (scenePaused) {
              vp.raf = null;
              return;
            }
            if (now - vp.last >= 1000 / vp.fps) {
              if (vp.autoreverse) {
                let n = vp.idx + vp.direction;
                if (n >= vp.urls.length || n < 0) {
                  vp.direction *= -1;
                  n = vp.idx + vp.direction;
                }
                vp.idx = Math.max(0, Math.min(vp.urls.length - 1, n));
              } else {
                vp.idx = (vp.idx + 1) % vp.urls.length;
              }
              if (vp.urls[vp.idx]) vp.img.src = vp.urls[vp.idx];
              vp.last = now;
            }
            vp.raf = requestAnimationFrame(step);
          };
          vp.raf = requestAnimationFrame(step);
        });
      });
    }

    function stopVideoLoops() {
      videoPlayers.forEach((vp) => {
        if (vp.raf !== null) cancelAnimationFrame(vp.raf);
        vp.raf = null;
      });
    }

    function stopLoops() {
      stopVideoLoops();
      layerEls.forEach(({ el }) =>
        el.getAnimations().forEach((a) => {
          if (a.id?.startsWith("tendies-loop-")) a.cancel();
        }),
      );
    }

    function startContinuous() {
      if (scenePaused) return;
      layerEls.forEach(({ el, layer, parentCtx, sx, sy }) => {
        (layer.animations || []).forEach((a, idx) => {
          if (!a.keyPath || a.values.length < 2) return;
          const base = stateFor(layer, phone.dataset.state || "Locked");
          const frames = a.values.map((val) => {
            const vv = withAnimationValue(base, a.keyPath, val);
            vv.anchorPoint = layer.anchorPoint;
            return styleFor(vv, sx, sy, parentCtx.flip, parentCtx.h);
          });
          const duration = a.duration * 1000;
          const wa = el.animate(frames, {
            duration,
            iterations: a.repeatForever
              ? Infinity
              : Math.max(1, num(a.repeat, 1) + 1),
            delay: a.delay * 1000,
            easing: a.timing,
            direction: a.autoreverses ? "alternate" : "normal",
            fill: "both",
          });
          wa.id = "tendies-loop-" + layer.id + "-" + idx;
        });
      });
      startVideoLoops();
    }

    function applyState(state, animate = true) {
      stopLoops();
      const fromState = phone.dataset.state || "Locked";
      layerEls.forEach(({ el, layer, parentCtx, sx, sy, orderIdx }) => {
        const from = stateFor(layer, fromState);
        const target = stateFor(layer, state);
        const a = { ...from, anchorPoint: layer.anchorPoint };
        const b = { ...target, anchorPoint: layer.anchorPoint };
        const zVal = Math.round(num(target.z, 0) * 1000) + orderIdx;
        const startStyle = styleFor(a, sx, sy, parentCtx.flip, parentCtx.h, zVal);
        const endStyle = styleFor(b, sx, sy, parentCtx.flip, parentCtx.h, zVal);
        if (animate) {
          el.animate(
            [
              {
                width: startStyle.width,
                height: startStyle.height,
                opacity: startStyle.opacity,
                visibility: startStyle.visibility,
                transform: startStyle.transform,
              },
              {
                width: endStyle.width,
                height: endStyle.height,
                opacity: endStyle.opacity,
                visibility: endStyle.visibility,
                transform: endStyle.transform,
              },
            ],
            {
              duration: state === "Unlock" ? 780 : 560,
              easing: "cubic-bezier(.22,.8,.25,1)",
              fill: "forwards",
            },
          );
        } else {
          Object.assign(el.style, endStyle);
        }
      });
      phone.dataset.state = state;
      const cardRoot = phone.closest(".tendies-phone-card");
      if (cardRoot) {
        cardRoot
          .querySelectorAll(".tendies-state-btn")
          .forEach((b) =>
            b.classList.toggle("active", b.dataset.state === state),
          );
      }
      if (state !== "Sleep") {
        setTimeout(startContinuous, state === "Unlock" ? 800 : 20);
      }
    }

    return {
      applyState,
      layerEls,
      availableStates: scene.states,
      pause: () => {
        scenePaused = true;
        stopVideoLoops();
      },
      resume: () => {
        scenePaused = false;
        if ((phone.dataset.state || "Locked") !== "Sleep") {
          startVideoLoops();
        }
      },
    };
  }

  // ---------- phone card ----------
  function buildCard(zip, group, runId) {
    const card = document.createElement("div");
    card.className =
      "tendies-phone-card bg-slate-800/90 backdrop-blur-md p-3.5 rounded-3xl shadow-sm border border-slate-600/50 tendies-card flex flex-col gap-2.5";

    const phone = document.createElement("div");
    phone.className = "tendies-phone";

    const island = document.createElement("div");
    island.className = "tendies-island";
    phone.appendChild(island);

    const mediaLayer = document.createElement("div");
    mediaLayer.className = "tendies-media-layer";
    phone.appendChild(mediaLayer);

    const skeleton = document.createElement("div");
    skeleton.className = "tendies-skeleton";
    mediaLayer.appendChild(skeleton);

    const scrim = document.createElement("div");
    scrim.className = "tendies-scrim";
    phone.appendChild(scrim);

    const badge = document.createElement("div");
    badge.className = "tendies-type-badge";
    badge.textContent = group.type;
    phone.appendChild(badge);

    const hasCaml = group.files.some(
      (f) => /\/main\.caml$/i.test(f.name) || /^main\.caml$/i.test(f.name),
    );
    const videoFile = group.files.find((f) =>
      VIDEO_EXT.includes(extOf(f.name)),
    );
    const frameSeq = !videoFile ? findFrameSequence(group.files) : null;

    let motionBadge = null;
    if (hasCaml || videoFile || (frameSeq && frameSeq.length >= 3)) {
      motionBadge = document.createElement("div");
      motionBadge.className = "tendies-motion-badge";
      const label = hasCaml
        ? "Layer"
        : videoFile
          ? "Video"
          : `Động · ${frameSeq.length}`;
      motionBadge.innerHTML = `<span class="dot"></span><span>${label}</span>`;
      phone.appendChild(motionBadge);
    }

    const clock = document.createElement("div");
    clock.className = "tendies-lock-clock";
    const timeEl = document.createElement("div");
    timeEl.className = "time";
    const dateEl = document.createElement("div");
    dateEl.className = "date";
    clock.appendChild(timeEl);
    clock.appendChild(dateEl);
    phone.appendChild(clock);
    clockNodes.push({ timeEl, dateEl });

    const homeInd = document.createElement("div");
    homeInd.className = "tendies-home-indicator";
    phone.appendChild(homeInd);
    card.appendChild(phone);

    const info = document.createElement("div");
    info.className = "px-1";
    const nameEl = document.createElement("div");
    nameEl.className =
      "text-[11px] font-mono text-slate-400 leading-snug break-all line-clamp-2";
    nameEl.textContent = group.label;
    info.appendChild(nameEl);

    const sub = document.createElement("div");
    sub.className = "text-[10px] font-mono text-slate-500 mt-1";
    sub.textContent = `${group.files.length} tệp`;
    info.appendChild(sub);
    card.appendChild(info);

    let resolvedName = null;
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className =
      "tendies-copy-btn bg-blue-900/20 hover:bg-blue-900/35 text-blue-400 border border-blue-500/30 active:scale-95";
    copyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg><span>Sao chép tên</span>`;
    copyBtn.addEventListener("click", async () => {
      const toCopy = resolvedName || group.label;
      try {
        await navigator.clipboard.writeText(toCopy);
        const span = copyBtn.querySelector("span");
        span.textContent = "✅ Đã sao chép";
        copyBtn.classList.remove("bg-blue-900/20", "text-blue-400", "border-blue-500/30");
        copyBtn.classList.add("bg-green-500/20", "text-green-400", "border-green-500/40");
        setTimeout(() => {
          span.textContent = "Sao chép tên";
          copyBtn.classList.remove("bg-green-500/20", "text-green-400", "border-green-500/40");
          copyBtn.classList.add("bg-blue-900/20", "text-blue-400", "border-blue-500/30");
        }, 1600);
      } catch (e) {
        /* clipboard unavailable */
      }
    });
    card.appendChild(copyBtn);

    let mediaState = "idle";
    let visible = false;
    let rafId = null;

    async function resolveDisplayName() {
      const plistCandidates = group.files.filter((f) => {
        const e = extOf(f.name);
        return (e === "plist" || e === "json") && f.uncompSize < 512 * 1024;
      });
      for (const f of plistCandidates) {
        if (runId !== activeRunId) return;
        try {
          const txt = await zip.extractText(f);
          if (txt.startsWith("bplist")) continue;
          const name = tryParseName(txt);
          if (name) {
            resolvedName = name;
            nameEl.className =
              "text-[13px] font-bold text-slate-200 leading-snug line-clamp-2";
            nameEl.textContent = resolvedName;
            break;
          }
        } catch (e) {
          /* skip */
        }
      }
    }

    async function renderStaticFallback() {
      const mediaFiles = group.files.filter((f) =>
        IMAGE_EXT.includes(extOf(f.name)),
      );
      const preferred = mediaFiles.find((f) =>
        /(thumbnail|preview|poster|cover)/i.test(f.name),
      );
      const chosen = preferred || mediaFiles[0];
      if (chosen) {
        const blob = await zip.extract(chosen);
        const url = URL.createObjectURL(blob);
        registerUrl(url);
        const img = document.createElement("img");
        img.alt = group.label;
        img.onerror = () => {
          img.remove();
          skeleton.remove();
          mediaLayer.insertAdjacentHTML("beforeend", noMediaHtml());
        };
        img.src = url;
        skeleton.remove();
        mediaLayer.appendChild(img);
        return true;
      }
      skeleton.remove();
      mediaLayer.insertAdjacentHTML("beforeend", noMediaHtml());
      return false;
    }

    async function loadMedia() {
      if (mediaState !== "idle" || runId !== activeRunId) return;
      mediaState = "loading";
      resolveDisplayName();

      try {
        let layeredRendered = false;

        if (hasCaml) {
          let layeredScene = null;
          try {
            layeredScene = await parseLayeredPackage(zip, group.files);
          } catch (e) {
            layeredScene = null;
          }
          if (runId !== activeRunId) return;

          if (layeredScene) {
            if (motionBadge) {
              const videoLayers =
                layeredScene.layers?.filter(
                  (l) => String(l.caplayKind).toLowerCase() === "video",
                ) || [];
              const span = motionBadge.querySelector("span:last-child");
              if (span) {
                span.textContent = videoLayers.length
                  ? `Động · ${videoLayers.reduce((n, l) => n + (l.caplayFrameCount || l.children?.length || 0), 0)}f @ ${Math.round(videoLayers.reduce((n, l) => n + (l.caplayFPS || 0), 0) / videoLayers.length)}fps`
                  : `Layer · ${layeredScene.layers.length}`;
              }
            }

            const scene = await renderLayeredScene(
              zip,
              layeredScene,
              phone,
              mediaLayer,
            );
            if (scene) {
              layeredRendered = true;
              skeleton.remove();

              const availableStates = layeredScene.states || ["Locked"];
              if (availableStates.length > 1) {
                const controls = document.createElement("div");
                controls.className = "tendies-state-controls";
                availableStates.forEach((state) => {
                  const b = document.createElement("button");
                  b.type = "button";
                  b.className = "tendies-state-btn";
                  b.dataset.state = state;
                  b.textContent = state;
                  b.addEventListener("click", () => scene.applyState(state, true));
                  controls.appendChild(b);
                });
                card.insertBefore(controls, info);
              }

              const note = document.createElement("div");
              note.className = "tendies-layer-note";
              note.textContent =
                availableStates.length > 1
                  ? `Layered · ${layeredScene.layers.length} layer`
                  : `Layered tĩnh · ${layeredScene.layers.length} layer`;
              card.insertBefore(note, info);

              scene.applyState(
                availableStates.includes("Locked")
                  ? "Locked"
                  : availableStates[0],
                false,
              );
              card._layerScene = scene;
            }
          }
        }

        if (!layeredRendered) {
          if (videoFile) {
            const mediaFiles = group.files.filter((f) =>
              IMAGE_EXT.includes(extOf(f.name)),
            );
            const thumbEntry =
              mediaFiles.find((f) =>
                /(thumbnail|preview|poster|cover)/i.test(f.name),
              ) || mediaFiles[0];
            let thumbUrl = null;
            if (thumbEntry) {
              try {
                const tb = await zip.extract(thumbEntry);
                thumbUrl = URL.createObjectURL(tb);
                registerUrl(thumbUrl);
              } catch (_) {}
            }

            const blob = await zip.extract(videoFile);
            if (runId !== activeRunId) return;
            const url = URL.createObjectURL(blob);
            registerUrl(url);
            skeleton.remove();

            const vid = document.createElement("video");
            vid.src = url;
            if (thumbUrl) vid.poster = thumbUrl;
            vid.loop = true;
            vid.muted = true;
            vid.playsInline = true;
            vid.autoplay = true;

            const fallbackToPoster = () => {
              vid.remove();
              if (thumbUrl) {
                const img = document.createElement("img");
                img.src = thumbUrl;
                img.alt = group.label;
                mediaLayer.appendChild(img);
              } else {
                mediaLayer.insertAdjacentHTML("beforeend", noMediaHtml());
              }
              card._videoEl = null;
            };

            vid.addEventListener("error", fallbackToPoster);
            vid.addEventListener("loadeddata", () => {
              if (vid.videoWidth === 0 && vid.videoHeight === 0) {
                fallbackToPoster();
              }
            });

            mediaLayer.appendChild(vid);
            card._videoEl = vid;
            if (visible) vid.play().catch(() => {});
          } else if (frameSeq && frameSeq.length >= 3) {
            const frames = downsample(frameSeq, MAX_FRAMES);
            const img = document.createElement("img");
            img.alt = group.label;
            mediaLayer.appendChild(img);
            const urls = new Array(frames.length).fill(null);
            let nextIndex = 0;
            async function worker() {
              while (nextIndex < frames.length) {
                if (runId !== activeRunId) return;
                const i = nextIndex++;
                try {
                  const blob = await zip.extract(frames[i]);
                  const url = URL.createObjectURL(blob);
                  registerUrl(url);
                  urls[i] = url;
                  if (i === 0) {
                    img.src = url;
                    skeleton.remove();
                  }
                } catch (e) {
                  /* skip */
                }
              }
            }
            await Promise.all(
              Array.from(
                { length: Math.min(FRAME_CONCURRENCY, frames.length) },
                worker,
              ),
            );
            if (runId !== activeRunId) return;
            if (!img.src) {
              const firstUrl = urls.find(Boolean);
              if (firstUrl) {
                img.src = firstUrl;
                skeleton.remove();
              } else {
                img.remove();
                await renderStaticFallback();
              }
            }

            let idx = 0;
            let last = performance.now();
            const fps = 24;

            function step(now) {
              if (!visible || runId !== activeRunId) {
                rafId = null;
                return;
              }
              if (now - last >= 1000 / fps) {
                idx = (idx + 1) % urls.length;
                if (urls[idx]) img.src = urls[idx];
                last = now;
              }
              rafId = requestAnimationFrame(step);
            }
            card._resumeAnim = () => {
              if (rafId === null) {
                last = performance.now();
                rafId = requestAnimationFrame(step);
              }
            };
            if (motionBadge) motionBadge.classList.add("playing");
            card._resumeAnim();
          } else {
            await renderStaticFallback();
          }
        }
        mediaState = "ready";
      } catch (e) {
        mediaState = "error";
        skeleton.remove();
        mediaLayer.insertAdjacentHTML("beforeend", noMediaHtml());
      }
    }

    const io = new IntersectionObserver(
      (entriesList) => {
        const e = entriesList[0];
        visible = e.isIntersecting;
        if (visible) {
          loadMedia();
          card._resumeAnim && card._resumeAnim();
          card._layerScene && card._layerScene.resume();
          if (card._videoEl) card._videoEl.play().catch(() => {});
        } else {
          card._layerScene && card._layerScene.pause();
          if (card._videoEl) card._videoEl.pause();
        }
      },
      { rootMargin: "250px 0px" },
    );
    io.observe(card);
    activeObservers.push(io);

    return card;
  }

  // ---------- main pipeline ----------
  async function renderArchiveSection(fileOrBlob, displayName, parentEl, runId) {
    const section = document.createElement("div");
    section.className = "tendies-source-section";
    const head = document.createElement("div");
    head.className = "tendies-source-head";
    const bigNote =
      fileOrBlob.size > 300 * 1024 * 1024
        ? " · file lớn, ảnh hiện dần khi bạn cuộn tới"
        : "";
    head.innerHTML = `
      <h4 class="font-mono text-[14px] font-bold text-slate-200 m-0">${escapeHtml(displayName)}</h4>
      <span class="font-mono text-[11px] text-slate-400">${fmtSize(fileOrBlob.size)}${bigNote}</span>
    `;
    section.appendChild(head);

    const grid = document.createElement("div");
    grid.className = "tendies-grid";
    section.appendChild(grid);
    parentEl.appendChild(section);

    try {
      const zip = new LazyZip(fileOrBlob);
      const rawEntries = await zip.open();
      if (runId !== activeRunId) return;
      const entries = cleanEntries(rawEntries);

      const nestedArchives = entries.filter((e) =>
        ["tendies", "zip"].includes(extOf(e.name)),
      );
      const hasDirectContent = entries.some((e) => {
        const ext = extOf(e.name);
        return (
          IMAGE_EXT.includes(ext) ||
          VIDEO_EXT.includes(ext) ||
          /main\.caml$/i.test(e.name)
        );
      });

      if (nestedArchives.length > 0 && !hasDirectContent) {
        for (let i = 0; i < nestedArchives.length; i++) {
          if (runId !== activeRunId) return;
          const archEntry = nestedArchives[i];
          const placeholder = document.createElement("div");
          placeholder.className = "col-span-full";
          grid.appendChild(placeholder);

          let loaded = false;
          const loadNested = async () => {
            if (loaded || runId !== activeRunId) return;
            loaded = true;
            placeholder.innerHTML = `<div class="flex items-center gap-2 text-[12px] text-slate-400 bg-slate-800/60 border border-slate-600/50 rounded-2xl p-3.5"><span class="tendies-spinner"></span><span>Đang mở ${escapeHtml(archEntry.name)} (${fmtSize(archEntry.uncompSize)})…</span></div>`;
            try {
              const innerBlob = await zip.extract(archEntry);
              if (runId !== activeRunId) return;
              placeholder.innerHTML = "";
              await renderArchiveSection(
                innerBlob,
                archEntry.name,
                placeholder,
                runId,
              );
            } catch (innerErr) {
              placeholder.innerHTML = `<div class="text-[12px] text-red-400 bg-red-950/30 border border-red-500/30 rounded-2xl p-3.5">Không mở được ${escapeHtml(archEntry.name)} — ${escapeHtml(innerErr.message || "lỗi giải nén")}.</div>`;
            }
          };

          const nestedIo = new IntersectionObserver(
            (list) => {
              if (list[0].isIntersecting) {
                nestedIo.disconnect();
                loadNested();
              }
            },
            { rootMargin: "300px 0px" },
          );
          nestedIo.observe(placeholder);
          activeObservers.push(nestedIo);
        }
        return;
      }

      const groups = detectGroups(entries);
      if (groups.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-[12px] text-slate-400 bg-slate-800/60 border border-slate-600/50 rounded-2xl p-4">File này rỗng hoặc không đọc được nội dung.</div>`;
        return;
      }

      const frag = document.createDocumentFragment();
      for (let i = 0; i < groups.length; i++) {
        if (runId !== activeRunId) return;
        const card = buildCard(zip, groups[i], runId);
        frag.appendChild(card);
        if ((i + 1) % 24 === 0) {
          grid.appendChild(frag);
          await yieldFrame();
        }
      }
      grid.appendChild(frag);
    } catch (e) {
      head.insertAdjacentHTML(
        "afterend",
        `<div class="text-[12px] text-red-400 bg-red-950/30 border border-red-500/30 rounded-2xl p-3.5 mb-3">Không mở được file này — ${escapeHtml(e.message || "định dạng không hợp lệ")}.</div>`,
      );
    }
  }

  async function processFiles(files) {
    const runId = ++activeRunId;
    activeObservers.forEach((io) => io.disconnect());
    activeObservers = [];
    activeObjectUrls.forEach((u) => URL.revokeObjectURL(u));
    activeObjectUrls = [];
    clockNodes.length = 0;
    resultsEl.innerHTML = "";
    setStatus(
      `<span class="tendies-spinner"></span><span>Đang đọc mục lục ${files.length} file…</span>`,
    );

    for (const file of files) {
      if (runId !== activeRunId) return;
      await renderArchiveSection(file, file.name, resultsEl, runId);
    }

    if (runId === activeRunId) {
      tickClocks();
      setStatus("");
    }
  }

  return () => clearInterval(clockTimer);
}