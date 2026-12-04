export function init() {
  function loadJSZip() {
    return new Promise((resolve, reject) => {
      if (window.JSZip) {
        resolve(window.JSZip);
        return;
      }
      const existing = document.getElementById("script-jszip");
      if (existing) {
        existing.addEventListener("load", () => resolve(window.JSZip));
        existing.addEventListener("error", () =>
          reject(new Error("Không thể tải thư viện JSZip.")),
        );
        return;
      }
      const s = document.createElement("script");
      s.id = "script-jszip";
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
      s.onload = () => resolve(window.JSZip);
      s.onerror = () => reject(new Error("Không thể tải thư viện JSZip."));
      document.head.appendChild(s);
    });
  }

  const dropzone = document.getElementById("te-dropzone");
  const fileInput = document.getElementById("te-file-input");
  const replaceInput = document.getElementById("te-replace-input");
  const statusEl = document.getElementById("te-status");
  const fileBadge = document.getElementById("te-file-badge");
  const dropTitle = document.getElementById("te-drop-title");
  const dropSub = document.getElementById("te-drop-sub");
  const workspace = document.getElementById("te-workspace");

  const listLocked = document.getElementById("te-list-locked");
  const listUnlock = document.getElementById("te-list-unlock");
  const listSleep = document.getElementById("te-list-sleep");
  const countLocked = document.getElementById("te-count-locked");
  const countUnlock = document.getElementById("te-count-unlock");
  const countSleep = document.getElementById("te-count-sleep");

  const modifiedBadge = document.getElementById("te-modified-badge");
  const auditBox = document.getElementById("te-audit-box");
  const uuidInput = document.getElementById("te-uuid-input");
  const copyUuidBtn = document.getElementById("te-btn-copy-uuid");
  const newUuidBtn = document.getElementById("te-btn-new-uuid");
  const exportNameInput = document.getElementById("te-export-name");
  const exportBtn = document.getElementById("te-btn-export");
  const exportStatus = document.getElementById("te-export-status");

  const modeBasicBtn = document.getElementById("te-mode-basic");
  const modeAnimBtn = document.getElementById("te-mode-anim");
  const panelBasic = document.getElementById("te-panel-basic");
  const panelAnim = document.getElementById("te-panel-anim");
  const animEmpty = document.getElementById("te-anim-empty");
  const animEditor = document.getElementById("te-anim-editor");
  const animFileSelect = document.getElementById("te-anim-file-select");
  const animScopeTabs = document.querySelectorAll(".te-scope-tab");
  const animCodeTextarea = document.getElementById("te-anim-code");
  const animApplyBtn = document.getElementById("te-anim-apply");
  const animResetFileBtn = document.getElementById("te-anim-reset-file");
  const animModifiedTag = document.getElementById("te-anim-modified-tag");
  const animStatusEl = document.getElementById("te-anim-status");

  const phone = document.getElementById("te-phone");
  const mediaLayer = document.getElementById("te-media-layer");
  const previewNote = document.getElementById("te-preview-note");
  const stateTabs = document.querySelectorAll(".te-state-tab");
  const clockTimeEl = document.getElementById("te-clock-time");
  const clockDateEl = document.getElementById("te-clock-date");

  if (!dropzone || !fileInput || !replaceInput) return;

  const IMAGE_EXT = ["png", "jpg", "jpeg", "webp"];
  const VIDEO_EXT = ["mp4", "mov", "m4v"];
  const MAX_FRAMES = 145;
  const LAYERED_STATE_NAMES = ["Locked", "Unlock", "Sleep"];

  let currentZip = null;
  let originalFileName = "";
  let detectedUuid = "";
  let detectedDisplayName = "";
  const assetStore = new Map();
  let extraObjectUrls = [];
  let categoryMap = { Locked: [], Unlock: [], Sleep: [] };
  let parsedScenes = null;
  let camlDocs = new Map(); // path -> { path, doc, origText, currentText, modified }
  let currentAnimScope = "ALL"; // "ALL" | "Locked" | "Unlock" | "Sleep"
  let fallbackMedia = { videoPath: null, frameSeqPaths: null, staticPath: null };
  let activeSceneController = null;
  let currentPreviewState = "Locked";
  let pendingReplacePath = null;

  function extOf(name) {
    const m = String(name || "")
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/);
    return m ? m[1] : "";
  }

  function baseNameOf(path) {
    const idx = path.lastIndexOf("/");
    return idx >= 0 ? path.slice(idx + 1) : path;
  }

  function mimeForExt(ext) {
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "webp") return "image/webp";
    return "image/png";
  }

  function setStatus(html, isErr = false) {
    if (!html) {
      statusEl.innerHTML = "";
      return;
    }
    const cls = isErr
      ? "bg-red-950/40 border-red-500/40 text-red-400"
      : "bg-slate-800/80 border-slate-600/50 text-slate-300";
    statusEl.innerHTML = `<div class="flex items-center gap-2.5 border rounded-2xl px-4 py-2.5 text-[12px] ${cls}">${html}</div>`;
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

  function tickClock() {
    const now = new Date();
    if (clockTimeEl) {
      clockTimeEl.textContent = now.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    }
    if (clockDateEl) {
      clockDateEl.textContent = now.toLocaleDateString("vi-VN", {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
    }
  }
  tickClock();
  const clockTimer = setInterval(tickClock, 1000);

  function cleanupStore() {
    if (activeSceneController && activeSceneController.stop) {
      activeSceneController.stop();
    }
    activeSceneController = null;
    for (const item of assetStore.values()) {
      if (item.origUrl) URL.revokeObjectURL(item.origUrl);
      if (item.currentUrl && item.currentUrl !== item.origUrl) {
        URL.revokeObjectURL(item.currentUrl);
      }
    }
    assetStore.clear();
    extraObjectUrls.forEach((u) => URL.revokeObjectURL(u));
    extraObjectUrls = [];
  }

  function readImageDimensions(blobUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () =>
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = blobUrl;
    });
  }

  async function convertAndOptimizeImage(file, targetExt, targetDims) {
    const srcUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () =>
          reject(new Error("Không đọc được định dạng ảnh vừa chọn."));
        el.src = srcUrl;
      });

      const srcW = img.naturalWidth || 1;
      const srcH = img.naturalHeight || 1;

      let outW = srcW;
      let outH = srcH;
      if (targetDims && targetDims.width > 0 && targetDims.height > 0) {
        outW = targetDims.width;
        outH = targetDims.height;
      } else {
        const MAX_DIM = 2048;
        if (outW > MAX_DIM || outH > MAX_DIM) {
          const r = Math.min(MAX_DIM / outW, MAX_DIM / outH);
          outW = Math.round(outW * r);
          outH = Math.round(outH * r);
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");

      const mime = mimeForExt(targetExt);
      if (mime === "image/jpeg") {
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, outW, outH);
      }

      const scale = Math.max(outW / srcW, outH / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (outW - drawW) / 2;
      const dy = (outH - drawH) / 2;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, dx, dy, drawW, drawH);

      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Lỗi xuất ảnh."))),
          mime,
          mime === "image/jpeg" ? 0.92 : undefined,
        );
      });
      return { blob, width: outW, height: outH };
    } finally {
      URL.revokeObjectURL(srcUrl);
    }
  }

  // ================= Layered CAML scene engine (lấy chuẩn từ web mẫu) =================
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
  function findAssetPathByHint(allPaths, hint) {
    if (!hint) return null;
    const clean = String(hint)
      .replace(/^.*[\\/]/, "")
      .toLowerCase();
    return (
      allPaths.find((p) => {
        const n = p.toLowerCase();
        return (
          IMAGE_EXT.includes(extOf(n)) &&
          (n.endsWith("/" + clean) || n === clean || n.includes("/" + clean))
        );
      }) || null
    );
  }
  function emptyVisual(layer) {
    return {
      position: [...layer.position],
      bounds: [...layer.bounds],
      opacity: layer.opacity,
      rotation: layer.rotation,
      rotationX: layer.rotationX,
      rotationY: layer.rotationY,
      z: layer.z,
    };
  }
  function parseLayerAttr(el) {
    const r = rect(attr(el, "bounds", "0 0 0 0"));
    const p = pair(attr(el, "position", "0 0"));
    const ap = pair(attr(el, "anchorPoint", "0.5 0.5"), 0.5, 0.5);
    return {
      id: attr(el, "id", ""),
      name: attr(el, "name", attr(el, "id", "layer")),
      bounds: [r.w, r.h],
      boundsOrigin: [r.x, r.y],
      position: p,
      anchorPoint: ap,
      opacity: clamp01(attr(el, "opacity", "1")),
      z: num(attr(el, "zPosition", "0"), 0),
      rotation: num(attr(el, "transform.rotation.z", "0")),
      rotationX: num(attr(el, "transform.rotation.x", "0")),
      rotationY: num(attr(el, "transform.rotation.y", "0")),
      geometryFlipped: attr(el, "geometryFlipped", "0") === "1",
      hidden: attr(el, "hidden", "0") === "1",
      caplayKind: attr(el, "caplayKind", ""),
      caplayFrameCount: Math.max(
        0,
        Math.floor(num(attr(el, "caplayFrameCount", "0"), 0)),
      ),
      caplayFPS: Math.max(1, num(attr(el, "caplayFPS", "30"), 30)),
      caplayDuration: Math.max(0, num(attr(el, "caplayDuration", "0"), 0)),
      caplayAutoReverses: attr(el, "caplayAutoReverses", "0") === "1",
      image: null,
      assetPath: null,
      animations: [],
      states: {},
      children: [],
    };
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

  function parseCamlXml(text, sourceName, allPaths) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror"))
      throw new Error("CAML XML không hợp lệ");
    const layerNodes = Array.from(doc.getElementsByTagNameNS("*", "CALayer"));
    const byId = new Map();
    const roots = [];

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
        autoreverses: attr(a, "autoreverses", "0") === "1",
        values: vals,
        timing: easeFor(attr(a, "timingFunction", "")),
      };
    }

    function parseLayer(el) {
      const layer = parseLayerAttr(el);
      byId.set(layer.id, layer);
      const contents = first(el, "contents");
      const cg =
        contents &&
        Array.from(contents.children).find((x) => x.localName === "CGImage");
      if (cg) {
        layer.image = attr(cg, "src", null);
        layer.assetPath = findAssetPathByHint(allPaths, layer.image);
      }
      const animations = first(el, "animations");
      if (animations) {
        for (const a of direct(animations, "animation")) {
          const pa = parseAnimation(a);
          if (pa) layer.animations.push(pa);
        }
      }
      const sub = first(el, "sublayers");
      layer.children = direct(sub, "CALayer").map((c) => parseLayer(c));
      return layer;
    }

    const top = layerNodes.filter((el) => !el.parentElement?.closest("CALayer"));
    for (const el of top) roots.push(parseLayer(el));

    for (const state of Array.from(doc.getElementsByTagNameNS("*", "LKState"))) {
      const name = attr(state, "name", "");
      if (!LAYERED_STATE_NAMES.includes(name)) continue;
      for (const item of state.getElementsByTagNameNS("*", "LKStateSetValue")) {
        const id = attr(item, "targetId", "");
        const keyPath = attr(item, "keyPath", "");
        const vNode = first(item, "value");
        const value = vNode ? num(attr(vNode, "value", "0"), 0) : null;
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

    return {
      sourceEntry: sourceName,
      width: rb.w || 390,
      height: rb.h || 844,
      rootFlipped: rootLayer
        ? attr(rootLayer, "geometryFlipped", "0") === "1"
        : false,
      roots,
      layers: Array.from(byId.values()),
    };
  }

  function stateFor(layer, state) {
    const s = layer.states?.[state]?.value;
    return s
      ? { ...s, position: [...s.position], bounds: [...s.bounds] }
      : emptyVisual(layer);
  }

  function cssTransform(v, sx, sy, parentFlip, parentH) {
    const rx = num(v.rotationX, 0);
    const ry = num(v.rotationY, 0);
    const rz = num(v.rotation, 0);
    const x = num(v.position?.[0], 0) * sx;
    const rawY = num(v.position?.[1], 0);
    const y = (parentFlip ? rawY : parentH - rawY) * sy;
    const ax = clamp01(v.anchorPoint?.[0] ?? 0.5) * 100;
    const ay = clamp01(v.anchorPoint?.[1] ?? 0.5) * 100;
    return `translate(${-ax}% , ${-ay}%) translate(${x}px,${y}px) rotateX(${rx}rad) rotateY(${ry}rad) rotateZ(${rz}rad)`;
  }

  function styleFor(v, sx, sy, parentFlip, parentH) {
    return {
      width: Math.max(1, num(v.bounds?.[0], 1) * sx) + "px",
      height: Math.max(1, num(v.bounds?.[1], 1) * sy) + "px",
      opacity: String(clamp01(v.opacity)),
      zIndex: String(Math.round(num(v.z, 0))),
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
      z: base.z,
    });
    setKeyPath(v, keyPath, value);
    return v;
  }

  function findFrameSequence(paths) {
    const pattern = /^(.*?)(\d+)\.(png|jpg|jpeg|webp)$/i;
    const buckets = new Map();
    for (const p of paths) {
      const ext = extOf(p);
      if (!IMAGE_EXT.includes(ext)) continue;
      const idx = p.lastIndexOf("/");
      const dir = idx >= 0 ? p.slice(0, idx) : "";
      const base = idx >= 0 ? p.slice(idx + 1) : p;
      const m = base.match(pattern);
      if (!m) continue;
      const key = dir + "|" + m[1] + "|" + ext;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({ num: parseInt(m[2], 10), path: p });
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
    return best ? best.arr.map((x) => x.path) : null;
  }

  async function renderLivePreview() {
    if (activeSceneController && activeSceneController.stop) {
      activeSceneController.stop();
    }
    mediaLayer.innerHTML = "";
    activeSceneController = null;

    // Đảm bảo phone đã có kích thước thực trong DOM
    const phoneW = phone.clientWidth || phone.getBoundingClientRect().width || 260;
    const phoneH = phone.clientHeight || phone.getBoundingClientRect().height || Math.round(phoneW * 844 / 390);

    if (parsedScenes && parsedScenes.scenes.length > 0) {
      const scene = parsedScenes;
      const stage = document.createElement("div");
      stage.className = "layer-stage";
      mediaLayer.appendChild(stage);

      const sx = phoneW / scene.width;
      const sy = phoneH / scene.height;
      const layerEls = new Map();
      const videoPlayers = [];
      const imgByAssetPath = new Map();
      let visualOrder = 0;

      function bindImgRef(path, img) {
        if (!imgByAssetPath.has(path)) imgByAssetPath.set(path, []);
        imgByAssetPath.get(path).push(img);
      }

      function makeLayer(layer, parent, parentCtx) {
        const el = document.createElement("div");
        el.className = "scene-layer";
        el.dataset.layerId = layer.id;
        layerEls.set(layer.id, { el, layer, parentCtx });
        parent.appendChild(el);
        el.style.transformOrigin = `${clamp01(layer.anchorPoint?.[0] ?? 0.5) * 100}% ${clamp01(layer.anchorPoint?.[1] ?? 0.5) * 100}%`;
        el.style.zIndex = String(
          Math.round(num(layer.z, 0) * 1000) + visualOrder++,
        );
        const base = stateFor(layer, "Locked");

        if (
          String(layer.caplayKind).toLowerCase() === "video" &&
          layer.children?.length
        ) {
          const framePaths = layer.children
            .map((ch) => ch.assetPath)
            .filter(Boolean)
            .sort((a, b) => {
              const ma = a.match(/(?:^|\/)(\d+)(?:\.[^.]+)$/);
              const mb = b.match(/(?:^|\/)(\d+)(?:\.[^.]+)$/);
              return (ma ? Number(ma[1]) : 0) - (mb ? Number(mb[1]) : 0);
            });
          if (framePaths.length) {
            const img = document.createElement("img");
            img.alt = layer.name || layer.id;
            const firstItem = assetStore.get(framePaths[0]);
            if (firstItem) img.src = firstItem.currentUrl;
            el.appendChild(img);
            videoPlayers.push({
              img,
              framePaths,
              fps: layer.caplayFPS || 30,
              autoreverse: layer.caplayAutoReverses,
              idx: 0,
              raf: null,
              last: 0,
              direction: 1,
            });
          }
        } else if (layer.assetPath && assetStore.has(layer.assetPath)) {
          const img = document.createElement("img");
          img.alt = layer.name || layer.id;
          img.src = assetStore.get(layer.assetPath).currentUrl;
          el.appendChild(img);
          bindImgRef(layer.assetPath, img);
        }

        Object.assign(
          el.style,
          styleFor(
            { ...base, anchorPoint: layer.anchorPoint },
            sx,
            sy,
            parentCtx.flip,
            parentCtx.h,
          ),
        );

        const childCtx = {
          h: base.bounds[1] || layer.bounds[1] || parentCtx.h,
          flip: layer.geometryFlipped,
        };
        if (String(layer.caplayKind).toLowerCase() !== "video") {
          for (const child of layer.children || []) makeLayer(child, el, childCtx);
        }
      }

      for (const sc of scene.scenes) {
        const canvas = document.createElement("div");
        canvas.className = "scene-canvas";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        stage.appendChild(canvas);
        canvas.dataset.role = String(sceneRole(sc.sourceEntry));
        for (const root of sc.roots) {
          const synthetic =
            root.id === "__capRootLayer__" || /^Root Layer$/i.test(root.name || "");
          const rootCtx = {
            h: root.bounds?.[1] || sc.height,
            flip: root.geometryFlipped || sc.rootFlipped,
          };
          if (synthetic) {
            for (const child of root.children || [])
              makeLayer(child, canvas, rootCtx);
          } else {
            makeLayer(root, canvas, { h: sc.height, flip: sc.rootFlipped });
          }
        }
      }

      function startVideoLoops() {
        videoPlayers.forEach((vp) => {
          if (vp.raf !== null) return;
          vp.last = performance.now();
          const step = (now) => {
            if (now - vp.last >= 1000 / vp.fps) {
              if (vp.autoreverse) {
                let n = vp.idx + vp.direction;
                if (n >= vp.framePaths.length || n < 0) {
                  vp.direction *= -1;
                  n = vp.idx + vp.direction;
                }
                vp.idx = Math.max(0, Math.min(vp.framePaths.length - 1, n));
              } else {
                vp.idx = (vp.idx + 1) % vp.framePaths.length;
              }
              const item = assetStore.get(vp.framePaths[vp.idx]);
              if (item) vp.img.src = item.currentUrl;
              vp.last = now;
            }
            vp.raf = requestAnimationFrame(step);
          };
          vp.raf = requestAnimationFrame(step);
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
        layerEls.forEach(({ el, layer, parentCtx }) => {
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

      let continuousTimer = null;
      function applyState(state, animate = true) {
        if (continuousTimer) clearTimeout(continuousTimer);
        stopLoops();
        const fromState = phone.dataset.state || "Locked";
        currentPreviewState = state;
        layerEls.forEach(({ el, layer, parentCtx }) => {
          const from = stateFor(layer, fromState);
          const target = stateFor(layer, state);
          const a = { ...from, anchorPoint: layer.anchorPoint };
          const b = { ...target, anchorPoint: layer.anchorPoint };
          const startStyle = styleFor(a, sx, sy, parentCtx.flip, parentCtx.h);
          const endStyle = styleFor(b, sx, sy, parentCtx.flip, parentCtx.h);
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
        stateTabs.forEach((b) =>
          b.classList.toggle("active", b.dataset.state === state),
        );
        previewNote.textContent = `Layered · ${scene.layers.length} layer · Chế độ ${state}`;
        if (state !== "Sleep") {
          continuousTimer = setTimeout(
            startContinuous,
            state === "Unlock" ? 800 : 20,
          );
        }
      }

      function refreshAsset(path) {
        const item = assetStore.get(path);
        const imgs = imgByAssetPath.get(path) || [];
        if (item) imgs.forEach((img) => (img.src = item.currentUrl));
      }

      activeSceneController = {
        applyState,
        refreshAsset,
        stop() {
          if (continuousTimer) clearTimeout(continuousTimer);
          stopLoops();
        },
      };
      applyState("Locked", false);
    } else if (fallbackMedia.videoPath && currentZip) {
      const blob = await currentZip.files[fallbackMedia.videoPath].async("blob");
      const url = URL.createObjectURL(blob);
      extraObjectUrls.push(url);
      const vid = document.createElement("video");
      vid.src = url;
      vid.loop = true;
      vid.muted = true;
      vid.playsInline = true;
      vid.autoplay = true;
      mediaLayer.appendChild(vid);
      vid.play().catch(() => {});
      previewNote.textContent = "Video nền";
      activeSceneController = {
        applyState(st) {
          currentPreviewState = st;
          stateTabs.forEach((b) =>
            b.classList.toggle("active", b.dataset.state === st),
          );
        },
        refreshAsset() {},
        stop() {
          vid.pause();
        },
      };
    } else if (
      fallbackMedia.frameSeqPaths &&
      fallbackMedia.frameSeqPaths.length >= 3
    ) {
      const seq = fallbackMedia.frameSeqPaths.slice(0, MAX_FRAMES);
      const img = document.createElement("img");
      const firstItem = assetStore.get(seq[0]);
      if (firstItem) img.src = firstItem.currentUrl;
      mediaLayer.appendChild(img);
      let idx = 0;
      let last = performance.now();
      let rafId = null;
      const step = (now) => {
        if (now - last >= 1000 / 24) {
          idx = (idx + 1) % seq.length;
          const it = assetStore.get(seq[idx]);
          if (it) img.src = it.currentUrl;
          last = now;
        }
        rafId = requestAnimationFrame(step);
      };
      rafId = requestAnimationFrame(step);
      previewNote.textContent = `Động · ${seq.length} khung hình`;
      activeSceneController = {
        applyState(st) {
          currentPreviewState = st;
          stateTabs.forEach((b) =>
            b.classList.toggle("active", b.dataset.state === st),
          );
        },
        refreshAsset() {},
        stop() {
          if (rafId !== null) cancelAnimationFrame(rafId);
        },
      };
    } else {
      const img = document.createElement("img");
      const pickForState = (st) => {
        const list = categoryMap[st];
        const p =
          (list && list[0]) ||
          fallbackMedia.staticPath ||
          Array.from(assetStore.keys())[0];
        return p && assetStore.get(p) ? assetStore.get(p).currentUrl : "";
      };
      img.src = pickForState("Locked");
      mediaLayer.appendChild(img);
      previewNote.textContent = "Ảnh tĩnh";
      activeSceneController = {
        applyState(st) {
          currentPreviewState = st;
          const src = pickForState(st);
          if (src) img.src = src;
          stateTabs.forEach((b) =>
            b.classList.toggle("active", b.dataset.state === st),
          );
        },
        refreshAsset() {
          const src = pickForState(currentPreviewState);
          if (src) img.src = src;
        },
        stop() {},
      };
    }
  }

  function categorizeImages(allImagePaths, scenes) {
    const sets = {
      Locked: new Set(),
      Unlock: new Set(),
      Sleep: new Set(),
    };

    if (scenes && scenes.scenes.length > 0) {
      for (const sc of scenes.scenes) {
        for (const l of sc.layers) {
          const p = l.assetPath;
          if (!p || !assetStore.has(p)) continue;
          for (const st of LAYERED_STATE_NAMES) {
            const v = stateFor(l, st);
            if (!v.hidden && v.opacity > 0) sets[st].add(p);
          }
        }
      }
    }

    for (const p of allImagePaths) {
      const lower = p.toLowerCase();
      const assigned =
        sets.Locked.has(p) || sets.Unlock.has(p) || sets.Sleep.has(p);
      if (assigned) continue;

      if (/sleep|aod|dim/i.test(lower)) sets.Sleep.add(p);
      else if (/unlock|home|floating|foreground/i.test(lower)) sets.Unlock.add(p);
      else sets.Locked.add(p);
    }

    if (sets.Unlock.size === 0 && sets.Locked.size > 0) {
      sets.Locked.forEach((p) => sets.Unlock.add(p));
    }
    if (sets.Sleep.size === 0 && sets.Locked.size > 0) {
      sets.Locked.forEach((p) => sets.Sleep.add(p));
    }

    return {
      Locked: Array.from(sets.Locked),
      Unlock: Array.from(sets.Unlock),
      Sleep: Array.from(sets.Sleep),
    };
  }

  function renderCategoryList(containerEl, countEl, paths) {
    countEl.textContent = `${paths.length} ảnh`;
    containerEl.innerHTML = "";

    if (!paths.length) {
      containerEl.innerHTML = `<div class="text-[11px] text-slate-500 italic py-2 text-center">Không có ảnh ở mục này.</div>`;
      return;
    }

    paths.forEach((path) => {
      const item = assetStore.get(path);
      if (!item) return;

      const row = document.createElement("div");
      row.className = `te-img-row${item.modified ? " is-modified" : ""}`;

      const nameWrap = document.createElement("div");
      nameWrap.className = "te-img-name-wrap";

      const nameEl = document.createElement("span");
      nameEl.className = "te-img-name";
      nameEl.title = item.name;
      nameEl.textContent = item.name;
      nameWrap.appendChild(nameEl);

      if (item.modified) {
        const tag = document.createElement("span");
        tag.className =
          "shrink-0 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40";
        tag.textContent = "Đã thay";
        nameWrap.appendChild(tag);
      }

      const actions = document.createElement("div");
      actions.className = "te-row-actions";

      if (item.modified) {
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className =
          "te-btn-mini bg-slate-700/80 hover:bg-slate-600 text-slate-300 border border-slate-500/50";
        resetBtn.textContent = "Hoàn tác";
        resetBtn.addEventListener("click", () => {
          if (item.currentUrl && item.currentUrl !== item.origUrl) {
            URL.revokeObjectURL(item.currentUrl);
          }
          item.currentBlob = item.origBlob;
          item.currentUrl = item.origUrl;
          item.modified = false;
          refreshAllLists();
          if (activeSceneController) activeSceneController.refreshAsset(path);
        });
        actions.appendChild(resetBtn);
      }

      const replaceBtn = document.createElement("button");
      replaceBtn.type = "button";
      replaceBtn.className =
        "te-btn-mini bg-blue-500/20 hover:bg-blue-500 text-blue-300 hover:text-white border border-blue-500/40";
      replaceBtn.textContent = "Thay ảnh";
      replaceBtn.addEventListener("click", () => {
        pendingReplacePath = path;
        replaceInput.value = "";
        replaceInput.click();
      });
      actions.appendChild(replaceBtn);

      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className =
        "te-btn-mini bg-green-500/20 hover:bg-green-500 text-green-300 hover:text-white border border-green-500/40";
      dlBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg><span>Tải</span>`;
      dlBtn.addEventListener("click", () => {
        const link = document.createElement("a");
        link.href = item.currentUrl;
        link.download = item.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
      });
      actions.appendChild(dlBtn);

      row.append(nameWrap, actions);
      containerEl.appendChild(row);
    });
  }

  function updateAuditSummary() {
    let modifiedCount = 0;
    for (const item of assetStore.values()) {
      if (item.modified) modifiedCount++;
    }
    let camlModCount = 0;
    for (const c of camlDocs.values()) {
      if (c.modified) camlModCount++;
    }
    const totalChanges = modifiedCount + camlModCount;
    modifiedBadge.textContent = `${totalChanges} thay đổi`;
    modifiedBadge.className =
      modifiedCount > 0
        ? "text-[10px] font-bold text-amber-300 bg-amber-900/30 px-2.5 py-0.5 rounded-full border border-amber-500/40"
        : "text-[10px] font-bold text-slate-300 bg-slate-700/60 px-2.5 py-0.5 rounded-full border border-slate-600/50";

    const uuidLine = detectedUuid
      ? `<div>• Mã gói (UUID): <code class="text-blue-300 font-mono">${escapeHtml(detectedUuid)}</code>${detectedDisplayName ? ` · <span class="text-slate-200">${escapeHtml(detectedDisplayName)}</span>` : ""}</div>`
      : "";
    auditBox.innerHTML = `
      ${uuidLine}
      <div>• Tổng số ảnh trong gói: <strong class="text-slate-100">${assetStore.size}</strong> (giữ nguyên đường dẫn &amp; tên file gốc).</div>
      <div>• Ảnh đã thay đổi: <strong class="${modifiedCount > 0 ? "text-amber-400" : "text-slate-100"}">${modifiedCount}</strong> (đã tự động chuẩn hóa định dạng &amp; kích thước theo layer gốc).</div>
      <div>• Cấu trúc ZIP / CAML / Plist: <strong class="text-green-400">Hợp lệ &amp; sẵn sàng đóng gói</strong>.</div>
    `;
  }

  function refreshAllLists() {
    renderCategoryList(listLocked, countLocked, categoryMap.Locked);
    renderCategoryList(listUnlock, countUnlock, categoryMap.Unlock);
    renderCategoryList(listSleep, countSleep, categoryMap.Sleep);
    updateAuditSummary();
  }

  async function handleTendiesFile(file) {
    if (!file) return;
    setStatus(
      `<span class="te-spinner"></span><span>Đang đọc cấu trúc gói <strong>${escapeHtml(file.name)}</strong>…</span>`,
    );
    exportStatus.textContent = "";

    try {
      const JSZipLib = await loadJSZip();
      const zip = await JSZipLib.loadAsync(file);
      cleanupStore();
      currentZip = zip;
      originalFileName = file.name;

      const allPaths = Object.keys(zip.files).filter((p) => {
        if (zip.files[p].dir) return false;
        const base = baseNameOf(p);
        return (
          !p.startsWith("__MACOSX/") &&
          base !== ".DS_Store" &&
          !base.startsWith("._")
        );
      });

      const imagePaths = allPaths.filter((p) => IMAGE_EXT.includes(extOf(p)));
      const videoPath = allPaths.find((p) => VIDEO_EXT.includes(extOf(p))) || null;

      if (!imagePaths.length && !videoPath) {
        throw new Error("Không tìm thấy tệp ảnh hoặc video nào bên trong gói .tendies này.");
      }

      for (const p of imagePaths) {
        const blob = await zip.files[p].async("blob");
        const ext = extOf(p);
        const typedBlob = new Blob([blob], { type: mimeForExt(ext) });
        const url = URL.createObjectURL(typedBlob);
        const dims = await readImageDimensions(url);
        assetStore.set(p, {
          path: p,
          name: baseNameOf(p),
          ext,
          origBlob: typedBlob,
          origUrl: url,
          origDims: dims,
          currentBlob: typedBlob,
          currentUrl: url,
          modified: false,
        });
      }

      camlDocs.clear();
      const camlPaths = allPaths.filter((p) => /\/main\.caml$/i.test(p));
      const scenes = [];
      for (const cp of camlPaths) {
        try {
          const xmlText = await zip.files[cp].async("text");
          if (!/<CALayer\b/i.test(xmlText)) continue;
          const sc = parseCamlXml(xmlText, cp, allPaths);
          if (sc.layers.length) {
            const doc = new DOMParser().parseFromString(xmlText, "application/xml");
            camlDocs.set(cp, { path: cp, doc, origText: xmlText, currentText: xmlText, modified: false });
            scenes.push(sc);
          }
        } catch (e) {
          /* ignore */
        }
      }

      if (scenes.length) {
        scenes.sort(
          (a, b) =>
            sceneRole(a.sourceEntry) - sceneRole(b.sourceEntry) ||
            a.sourceEntry.localeCompare(b.sourceEntry),
        );
        const bgScene = scenes.find((x) => sceneRole(x.sourceEntry) === 0);
        parsedScenes = {
          width: bgScene?.width || scenes[0].width || 390,
          height: bgScene?.height || scenes[0].height || 844,
          scenes,
          layers: scenes.flatMap((s) => s.layers),
        };
      } else {
        parsedScenes = null;
      }
      buildAnimFileSelector();

      const frameSeqPaths = !parsedScenes && !videoPath ? findFrameSequence(imagePaths) : null;
      const preferredStatic = imagePaths.find((p) =>
        /(thumbnail|preview|poster|cover)/i.test(p),
      );
      fallbackMedia = {
        videoPath,
        frameSeqPaths,
        staticPath: preferredStatic || imagePaths[0] || null,
      };

      // Trích xuất UUID / ID gói từ đường dẫn descriptor/container hoặc plist/json
      detectedUuid = "";
      detectedDisplayName = "";
      const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      for (const p of allPaths) {
        const parts = p.split("/").filter(Boolean);
        if (parts.length >= 2 && /^(container|descriptor|descriptors)/i.test(parts[0])) {
          detectedUuid = parts[1];
          break;
        }
        const m = p.match(uuidRegex);
        if (m) {
          detectedUuid = m[0];
          break;
        }
      }
      for (const p of allPaths) {
        const e = extOf(p);
        if (e !== "plist" && e !== "json") continue;
        try {
          const txt = await zip.files[p].async("text");
          if (txt.startsWith("bplist")) continue;
          const keys = ["displayName", "name", "title", "wallpaperName", "extensionBundleID", "identifier"];
          for (const k of keys) {
            const re = new RegExp(`<key>\\s*${k}\\s*</key>\\s*<string>([^<]*)</string>`, "i");
            const m = txt.match(re);
            if (m && m[1].trim()) {
              if (!detectedDisplayName) detectedDisplayName = m[1].trim();
              if (!detectedUuid && uuidRegex.test(m[1])) detectedUuid = m[1].match(uuidRegex)[0];
            }
          }
        } catch (err) { /* skip */ }
      }
      if (uuidInput) uuidInput.value = detectedUuid;

      categoryMap = categorizeImages(imagePaths, parsedScenes);

      const cleanStem = file.name.replace(/\.tendies$/i, "").replace(/\.zip$/i, "");
      exportNameInput.value = `custom ${cleanStem}`;

      fileBadge.textContent = file.name;
      fileBadge.className =
        "text-[10px] font-bold text-green-300 bg-green-900/30 px-2.5 py-0.5 rounded-full border border-green-500/40";
      dropTitle.textContent = `Đã nạp: ${file.name}`;
      dropSub.textContent = `${imagePaths.length} ảnh — bấm vào đây để chọn gói .tendies khác`;

      workspace.hidden = false;
      currentPreviewState = "Locked";
      refreshAllLists();

      // Đợi 1 frame sau khi bỏ hidden để phone.clientWidth có kích thước thực
      requestAnimationFrame(() => {
        renderLivePreview();
      });

      setStatus("");
    } catch (err) {
      setStatus(
        escapeHtml(err?.message || "Không thể đọc file .tendies này."),
        true,
      );
    }
  }

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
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
    const f = e.dataTransfer?.files?.[0];
    if (f) handleTendiesFile(f);
  });
  fileInput.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) handleTendiesFile(f);
    fileInput.value = "";
  });

  replaceInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const targetPath = pendingReplacePath;
    pendingReplacePath = null;
    if (!file || !targetPath || !assetStore.has(targetPath)) return;

    const item = assetStore.get(targetPath);
    setStatus(
      `<span class="te-spinner"></span><span>Đang tối ưu &amp; chuẩn hóa ảnh cho <strong>${escapeHtml(item.name)}</strong>…</span>`,
    );
    try {
      const { blob } = await convertAndOptimizeImage(
        file,
        item.ext,
        item.origDims,
      );
      if (item.currentUrl && item.currentUrl !== item.origUrl) {
        URL.revokeObjectURL(item.currentUrl);
      }
      item.currentBlob = blob;
      item.currentUrl = URL.createObjectURL(blob);
      item.modified = true;

      refreshAllLists();
      if (activeSceneController) {
        activeSceneController.refreshAsset(targetPath);
      }
      setStatus("");
    } catch (err) {
      setStatus(
        escapeHtml(err?.message || "Không thể xử lý ảnh đã chọn."),
        true,
      );
    }
  });

  stateTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      const st = btn.dataset.state;
      if (activeSceneController) activeSceneController.applyState(st, true);
    });
  });

  if (copyUuidBtn) {
    copyUuidBtn.addEventListener("click", async () => {
      const val = (uuidInput?.value || "").trim();
      if (!val) return;
      try {
        await navigator.clipboard.writeText(val);
        const old = copyUuidBtn.textContent;
        copyUuidBtn.textContent = "✅ Đã chép";
        setTimeout(() => {
          copyUuidBtn.textContent = old;
        }, 1600);
      } catch (e) { /* ignore */ }
    });
  }

  if (newUuidBtn) {
    newUuidBtn.addEventListener("click", () => {
      if (!uuidInput) return;
      const generated =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID().toUpperCase()
          : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
              const r = (Math.random() * 16) | 0;
              return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
            }).toUpperCase();
      uuidInput.value = generated;
    });
  }


  // ================= Tab Chỉnh Animation: Show & Edit Code CAML =================
  function formatXmlString(xml) {
    try {
      const reg = /(>)(<)(\/*)/g;
      let formatted = "";
      let pad = 0;
      xml = xml.replace(reg, "$1\n$2$3");
      xml.split("\n").forEach((node) => {
        let indent = 0;
        if (node.match(/.+<\/\w[^>]*>$/)) {
          indent = 0;
        } else if (node.match(/^<\/\w/)) {
          if (pad !== 0) pad -= 1;
        } else if (node.match(/^<\w([^>]*[^\/])?>.*$/)) {
          indent = 1;
        } else {
          indent = 0;
        }
        formatted += "  ".repeat(pad) + node.trim() + "\n";
        pad += indent;
      });
      return formatted.trim();
    } catch {
      return xml;
    }
  }

  function buildAnimFileSelector() {
    if (!animFileSelect || !animEmpty || !animEditor) return;
    animFileSelect.innerHTML = "";
    currentAnimScope = "ALL";
    animScopeTabs.forEach((b) =>
      b.classList.toggle("active", b.dataset.scope === "ALL"),
    );

    if (!parsedScenes || !parsedScenes.scenes.length) {
      animEmpty.hidden = false;
      animEditor.hidden = true;
      return;
    }

    parsedScenes.scenes.forEach((sc) => {
      const roleName = /Foreground/i.test(sc.sourceEntry)
        ? "Foreground"
        : /Floating/i.test(sc.sourceEntry)
          ? "Floating"
          : "Background";
      const opt = document.createElement("option");
      opt.value = sc.sourceEntry;
      opt.textContent = `${roleName} · ${baseNameOf(sc.sourceEntry)} (${sc.layers.length} layer)`;
      animFileSelect.appendChild(opt);
    });

    animEmpty.hidden = false;
    animEmpty.hidden = true;
    animEditor.hidden = false;
    loadAnimCodeToEditor();
  }

  function loadAnimCodeToEditor() {
    if (!animFileSelect || !animCodeTextarea) return;
    const cp = animFileSelect.value;
    const entry = camlDocs.get(cp);
    if (!entry) return;

    if (animModifiedTag) {
      animModifiedTag.textContent = entry.modified ? "Đã chỉnh sửa" : "Nguyên bản";
      animModifiedTag.className = entry.modified
        ? "text-[10px] font-bold text-amber-300 bg-amber-900/30 px-2.5 py-0.5 rounded-full border border-amber-500/40 uppercase"
        : "text-[10px] font-bold text-blue-400 bg-blue-900/20 px-2.5 py-0.5 rounded-full border border-blue-500/30 uppercase";
    }

    if (currentAnimScope === "ALL") {
      animCodeTextarea.value = entry.currentText;
      if (animStatusEl) {
        animStatusEl.textContent = `Đang hiển thị toàn bộ mã XML của ${baseNameOf(cp)}.`;
        animStatusEl.className = "text-[11px] text-slate-400";
      }
    } else {
      const states = Array.from(entry.doc.getElementsByTagNameNS("*", "LKState"));
      const stNode = states.find((s) => s.getAttribute("name") === currentAnimScope);
      if (stNode) {
        animCodeTextarea.value = formatXmlString(new XMLSerializer().serializeToString(stNode));
        if (animStatusEl) {
          animStatusEl.textContent = `Đang xem khối hiệu ứng trạng thái "${currentAnimScope}".`;
          animStatusEl.className = "text-[11px] text-slate-400";
        }
      } else {
        animCodeTextarea.value = `<LKState name="${currentAnimScope}">\n  <elements/>\n</LKState>`;
        if (animStatusEl) {
          animStatusEl.textContent = `File này chưa có khối <LKState name="${currentAnimScope}"> — bạn có thể viết thêm rồi bấm Áp Dụng.`;
          animStatusEl.className = "text-[11px] text-amber-300";
        }
      }
    }
  }

  async function applyAnimCodeChanges() {
    if (!animFileSelect || !animCodeTextarea) return;
    const cp = animFileSelect.value;
    const entry = camlDocs.get(cp);
    if (!entry) return;

    const rawCode = animCodeTextarea.value.trim();
    if (!rawCode) throw new Error("Mã XML không được để trống.");

    let updatedText = "";
    if (currentAnimScope === "ALL") {
      const testDoc = new DOMParser().parseFromString(rawCode, "application/xml");
      if (testDoc.querySelector("parsererror") || !testDoc.getElementsByTagNameNS("*", "CALayer").length) {
        throw new Error("Mã CAML XML không hợp lệ hoặc thiếu thẻ <CALayer>.");
      }
      entry.doc = testDoc;
      updatedText = rawCode;
    } else {
      const ns = entry.doc.documentElement.namespaceURI || "http://www.apple.com/CoreAnimation/1.0";
      const wrapped = rawCode.includes("xmlns=")
        ? rawCode
        : rawCode.replace(/^<LKState\b/i, `<LKState xmlns="${ns}"`);
      const parsedStateDoc = new DOMParser().parseFromString(wrapped, "application/xml");
      if (parsedStateDoc.querySelector("parsererror") || parsedStateDoc.documentElement.localName !== "LKState") {
        throw new Error(`Mã <LKState name="${currentAnimScope}"> không hợp lệ.`);
      }

      const doc = entry.doc;
      const imported = doc.importNode(parsedStateDoc.documentElement, true);
      const states = Array.from(doc.getElementsByTagNameNS("*", "LKState"));
      const existing = states.find((s) => s.getAttribute("name") === currentAnimScope);

      if (existing && existing.parentNode) {
        existing.parentNode.replaceChild(imported, existing);
      } else {
        let statesContainer = Array.from(doc.getElementsByTagNameNS("*", "states"))[0];
        if (!statesContainer) {
          const rootLayer = Array.from(doc.getElementsByTagNameNS("*", "CALayer"))[0];
          statesContainer = doc.createElementNS(ns, "states");
          rootLayer.appendChild(statesContainer);
        }
        statesContainer.appendChild(imported);
      }
      updatedText = new XMLSerializer().serializeToString(doc);
    }

    entry.currentText = updatedText;
    entry.modified = updatedText !== entry.origText;

    const allPaths = Array.from(assetStore.keys());
    const idx = parsedScenes.scenes.findIndex((s) => s.sourceEntry === cp);
    if (idx >= 0) {
      parsedScenes.scenes[idx] = parseCamlXml(updatedText, cp, allPaths);
      parsedScenes.layers = parsedScenes.scenes.flatMap((s) => s.layers);
    }

    const targetPreviewState =
      currentAnimScope !== "ALL" ? currentAnimScope : currentPreviewState;
    await renderLivePreview();
    if (activeSceneController && targetPreviewState !== "Locked") {
      activeSceneController.applyState(targetPreviewState, true);
    }
    loadAnimCodeToEditor();
    updateAuditSummary();
  }

  if (modeBasicBtn && modeAnimBtn && panelBasic && panelAnim) {
    modeBasicBtn.addEventListener("click", () => {
      modeBasicBtn.classList.add("active");
      modeAnimBtn.classList.remove("active");
      panelBasic.hidden = false;
      panelAnim.hidden = true;
    });
    modeAnimBtn.addEventListener("click", () => {
      modeAnimBtn.classList.add("active");
      modeBasicBtn.classList.remove("active");
      panelAnim.hidden = false;
      panelBasic.hidden = true;
    });
  }

  if (animFileSelect) {
    animFileSelect.addEventListener("change", loadAnimCodeToEditor);
  }

  animScopeTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentAnimScope = btn.dataset.scope;
      animScopeTabs.forEach((b) =>
        b.classList.toggle("active", b.dataset.scope === currentAnimScope),
      );
      loadAnimCodeToEditor();
      if (activeSceneController && currentAnimScope !== "ALL") {
        activeSceneController.applyState(currentAnimScope, true);
      }
    });
  });

  if (animApplyBtn) {
    animApplyBtn.addEventListener("click", async () => {
      try {
        await applyAnimCodeChanges();
        animStatusEl.textContent = "Đã áp dụng code mới lên Review thời gian thực!";
        animStatusEl.className = "text-[11px] text-green-400";
      } catch (err) {
        animStatusEl.textContent = err?.message || "Lỗi phân tích XML.";
        animStatusEl.className = "text-[11px] text-red-400";
      }
    });
  }

  if (animResetFileBtn) {
    animResetFileBtn.addEventListener("click", async () => {
      const cp = animFileSelect?.value;
      const entry = camlDocs.get(cp);
      if (!entry) return;
      entry.currentText = entry.origText;
      entry.doc = new DOMParser().parseFromString(entry.origText, "application/xml");
      entry.modified = false;
      const allPaths = Array.from(assetStore.keys());
      const idx = parsedScenes.scenes.findIndex((s) => s.sourceEntry === cp);
      if (idx >= 0) {
        parsedScenes.scenes[idx] = parseCamlXml(entry.origText, cp, allPaths);
        parsedScenes.layers = parsedScenes.scenes.flatMap((s) => s.layers);
      }
      await renderLivePreview();
      loadAnimCodeToEditor();
      updateAuditSummary();
      animStatusEl.textContent = "Đã khôi phục nguyên bản file hiệu ứng.";
      animStatusEl.className = "text-[11px] text-slate-300";
    });
  }

  exportBtn.addEventListener("click", async () => {
    if (!currentZip) return;
    exportBtn.disabled = true;
    exportStatus.textContent = "Đang rà soát và đóng gói tệp .tendies mới...";

    try {
      const JSZipLib = await loadJSZip();
      for (const [path, item] of assetStore.entries()) {
        if (item.modified) {
          const buf = await item.currentBlob.arrayBuffer();
          currentZip.file(path, buf);
        }
      }
      for (const [cp, camlEntry] of camlDocs.entries()) {
        if (camlEntry.modified) {
          const serialized = new XMLSerializer().serializeToString(camlEntry.doc);
          currentZip.file(cp, serialized);
        }
      }

      const targetUuid = (uuidInput?.value || "").trim();
      let zipToExport = currentZip;

      // Nếu người dùng đổi UUID mới -> tạo bản ZIP mới đổi đường dẫn & nội dung plist/json
      if (detectedUuid && targetUuid && targetUuid !== detectedUuid) {
        const clonedZip = new JSZipLib();
        const oldRe = new RegExp(detectedUuid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        const allKeys = Object.keys(currentZip.files);
        for (const oldPath of allKeys) {
          const entry = currentZip.files[oldPath];
          const newPath = oldPath.replace(oldRe, targetUuid);
          if (entry.dir) {
            clonedZip.folder(newPath);
          } else {
            const e = extOf(oldPath);
            if (e === "plist" || e === "json") {
              const txt = await entry.async("text");
              if (!txt.startsWith("bplist")) {
                clonedZip.file(newPath, txt.replace(oldRe, targetUuid));
              } else {
                clonedZip.file(newPath, await entry.async("uint8array"));
              }
            } else {
              clonedZip.file(newPath, await entry.async("uint8array"));
            }
          }
        }
        zipToExport = clonedZip;
      }

      const rawName = (exportNameInput.value || "").trim();
      const baseStem =
        rawName.replace(/\.tendies$/i, "").trim() ||
        `custom ${originalFileName.replace(/\.tendies$/i, "")}`;
      const finalFileName = `${baseStem}.tendies`;

      const outBlob = await zipToExport.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      const url = URL.createObjectURL(outBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = finalFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);

      exportStatus.textContent = `Đã đóng gói xong: ${finalFileName}`;
    } catch (err) {
      exportStatus.textContent =
        "Lỗi đóng gói: " + (err?.message || "Không xác định");
    } finally {
      exportBtn.disabled = false;
    }
  });

  return () => {
    clearInterval(clockTimer);
    cleanupStore();
  };
}