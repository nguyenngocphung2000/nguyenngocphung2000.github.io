export function init() {
  function loadExternalScript(id, src) {
    return new Promise((resolve, reject) => {
      if (window.JSZip) {
        resolve(window.JSZip);
        return;
      }
      const existing = document.getElementById(id);
      if (existing) {
        existing.addEventListener("load", () => resolve(window.JSZip));
        existing.addEventListener("error", () =>
          reject(new Error("Không thể tải thư viện JSZip.")),
        );
        return;
      }
      const scriptEl = document.createElement("script");
      scriptEl.id = id;
      scriptEl.src = src;
      scriptEl.onload = () => resolve(window.JSZip);
      scriptEl.onerror = () =>
        reject(new Error("Không thể tải thư viện JSZip."));
      document.head.appendChild(scriptEl);
    });
  }

  const encoder = new TextEncoder();
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const utf16 = new TextDecoder("utf-16be", { fatal: true, ignoreBOM: true });
  const header = encoder.encode("3105PATCH\0");
  const plistHeader = encoder.encode("bplist00");
  const maximumBytes = 256 * 1024 * 1024;
  const identifierPattern =
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const versionIsSupported = (value) =>
    Number.isInteger(value) && value >= 1 && value <= 9;
  const bytesOfLength = (value, length) =>
    value instanceof Uint8Array && value.length === length;
  const bytesMatch = (left, right) =>
    left.length === right.length &&
    left.every((byte, index) => byte === right[index]);
  const isRecord = (value) =>
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === null;

  function readPlist(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const trailer = bytes.length - 32;
    const invalid = () =>
      new Error("Dữ liệu trong gói bị hỏng hoặc dùng kiểu plist chưa hỗ trợ.");

    function unsigned(start, width) {
      if (start < 0 || width < 1 || width > 8 || start + width > bytes.length)
        throw invalid();
      let value = 0;
      for (let index = start; index < start + width; index++) {
        value = value * 256 + bytes[index];
      }
      if (!Number.isSafeInteger(value)) throw invalid();
      return value;
    }

    if (trailer < 9 || !bytesMatch(bytes.subarray(0, 8), plistHeader))
      throw invalid();
    const offsetWidth = bytes[trailer + 6];
    const referenceWidth = bytes[trailer + 7];
    const count = unsigned(trailer + 8, 8);
    const root = unsigned(trailer + 16, 8);
    const offsets = unsigned(trailer + 24, 8);
    const readableWidth = (width) => width >= 1 && width <= 8;
    if (
      !readableWidth(offsetWidth) ||
      !readableWidth(referenceWidth) ||
      count < 1 ||
      root >= count ||
      offsets < 9 ||
      offsets > trailer ||
      count > Math.floor((trailer - offsets) / offsetWidth)
    ) {
      throw invalid();
    }

    const cache = new Map();
    const reading = new Set();

    function checkRange(start, length) {
      if (!Number.isSafeInteger(length) || length < 0 || start + length > offsets)
        throw invalid();
    }

    function readObject(reference, depth) {
      if (cache.has(reference)) return cache.get(reference);
      if (reference >= count || reading.has(reference) || depth > 128)
        throw invalid();
      reading.add(reference);
      const position = unsigned(
        offsets + reference * offsetWidth,
        offsetWidth,
      );
      if (position < 8 || position >= offsets) throw invalid();

      const type = bytes[position] >> 4;
      const info = bytes[position] & 15;
      let start = position + 1;
      let length = info;
      let value;

      if ([4, 5, 6, 7, 10, 13].includes(type) && info === 15) {
        checkRange(start, 1);
        const marker = bytes[start++];
        if (marker >> 4 !== 1 || (marker & 15) > 3) throw invalid();
        const width = 2 ** (marker & 15);
        checkRange(start, width);
        length = unsigned(start, width);
        start += width;
      }

      switch (type) {
        case 0:
          if (info === 0) value = null;
          else if (info === 8 || info === 9) value = info === 9;
          else throw invalid();
          break;
        case 1: {
          const width = 2 ** info;
          checkRange(start, width);
          if (width < 8) value = unsigned(start, width);
          else if (width === 8) value = view.getBigInt64(start);
          else if (width === 16)
            value =
              (view.getBigInt64(start) << 64n) |
              view.getBigUint64(start + 8);
          else throw invalid();
          if (
            typeof value === "bigint" &&
            value >= BigInt(Number.MIN_SAFE_INTEGER) &&
            value <= BigInt(Number.MAX_SAFE_INTEGER)
          ) {
            value = Number(value);
          }
          break;
        }
        case 2:
          if (info !== 2 && info !== 3) throw invalid();
          checkRange(start, 2 ** info);
          value =
            info === 2 ? view.getFloat32(start) : view.getFloat64(start);
          break;
        case 3:
          if (info !== 3) throw invalid();
          checkRange(start, 8);
          value = new Date(
            Date.UTC(2001, 0, 1) + view.getFloat64(start) * 1000,
          );
          break;
        case 4:
        case 5:
        case 6:
        case 7: {
          const byteLength = type === 6 ? length * 2 : length;
          checkRange(start, byteLength);
          const data = bytes.subarray(start, start + byteLength);
          value =
            type === 4 ? data : (type === 6 ? utf16 : utf8).decode(data);
          break;
        }
        case 10:
        case 13: {
          const referenceCount = length * (type === 13 ? 2 : 1);
          checkRange(start, referenceCount * referenceWidth);
          const child = (index) =>
            readObject(
              unsigned(start + index * referenceWidth, referenceWidth),
              depth + 1,
            );
          if (type === 10) {
            value = [];
            for (let index = 0; index < length; index++) value.push(child(index));
          } else {
            value = Object.create(null);
            for (let index = 0; index < length; index++) {
              const key = child(index);
              if (typeof key !== "string" || Object.hasOwn(value, key))
                throw invalid();
              value[key] = child(length + index);
            }
          }
          break;
        }
        default:
          throw invalid();
      }

      cache.set(reference, value);
      reading.delete(reference);
      return value;
    }

    return readObject(root, 0);
  }

  function readEnvelope(bytes) {
    if (!bytesMatch(bytes.subarray(0, header.length), header))
      throw new Error("Hãy chọn gói .3105 hợp lệ.");
    const envelope = readPlist(bytes.subarray(header.length));
    if (!isRecord(envelope) || !versionIsSupported(envelope.schemaVersion)) {
      throw new Error("Công cụ hỗ trợ gói .3105 từ phiên bản 1 đến 9.");
    }
    const malformed = () => new Error("Thông tin mã hóa trong gói bị hỏng.");
    if (
      typeof envelope.packageID !== "string" ||
      !identifierPattern.test(envelope.packageID) ||
      typeof envelope.isPasswordProtected !== "boolean" ||
      !bytesOfLength(envelope.keyFingerprint, 32) ||
      !(envelope.encryptedPayload instanceof Uint8Array) ||
      envelope.encryptedPayload.length < 28
    ) {
      throw malformed();
    }

    if (envelope.isPasswordProtected) {
      const iterations = envelope.kdfIterations;
      if (
        !versionIsSupported(envelope.keyAADVersion ?? envelope.schemaVersion) ||
        !bytesOfLength(envelope.kdfSalt, 16) ||
        !bytesOfLength(envelope.wrappedContentKey, 60) ||
        !Number.isInteger(iterations) ||
        iterations < 100000 ||
        iterations > 1000000
      ) {
        throw malformed();
      }
    } else if (!bytesOfLength(envelope.publicContentKey, 32)) {
      throw malformed();
    }
    return envelope;
  }

  async function openData(key, ciphertext, envelope, version, kind) {
    const additionalData = encoder.encode(
      `3105PATCH/v${version}/${kind}/${envelope.packageID}`,
    );
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: ciphertext.subarray(0, 12),
          additionalData,
          tagLength: 128,
        },
        key,
        ciphertext.subarray(12),
      ),
    );
  }

  async function decryptPackage(envelope, passwordValue) {
    let contentKey = envelope.publicContentKey;
    if (envelope.isPasswordProtected) {
      const passwordBytes = encoder.encode(passwordValue);
      if (passwordBytes.length === 0)
        throw new Error("Nhập mật khẩu của gói để giải nén.");
      if (passwordBytes.length > 1024)
        throw new Error("Mật khẩu của gói dài tối đa 1.024 byte.");
      const passwordKey = await crypto.subtle.importKey(
        "raw",
        passwordBytes,
        "PBKDF2",
        false,
        ["deriveKey"],
      );
      const wrappingKey = await crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: envelope.kdfSalt,
          iterations: envelope.kdfIterations,
        },
        passwordKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
      try {
        contentKey = await openData(
          wrappingKey,
          envelope.wrappedContentKey,
          envelope,
          envelope.keyAADVersion ?? envelope.schemaVersion,
          "key",
        );
      } catch {
        throw new Error("Mật khẩu sai hoặc gói .3105 bị hỏng.");
      }
    }

    const fingerprint = new Uint8Array(
      await crypto.subtle.digest("SHA-256", contentKey),
    );
    if (!bytesMatch(fingerprint, envelope.keyFingerprint))
      throw new Error("Khóa không khớp với gói .3105.");
    const key = await crypto.subtle.importKey(
      "raw",
      contentKey,
      "AES-GCM",
      false,
      ["decrypt"],
    );
    let decoded;
    try {
      decoded = await openData(
        key,
        envelope.encryptedPayload,
        envelope,
        envelope.schemaVersion,
        "payload",
      );
    } catch {
      throw new Error("Dữ liệu trong gói .3105 bị hỏng.");
    }
    return readPlist(decoded);
  }

  const invalidName = /[<>:"/\\|?*\u0000-\u001f\u007f]/u;
  const reservedName =
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu;
  const validPart = (name) =>
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 255 &&
    !invalidName.test(name) &&
    !/[. ]$/.test(name) &&
    !reservedName.test(name);

  function pathParts(path) {
    if (typeof path !== "string" || encoder.encode(path).length > 4096) {
      throw new Error("Gói chứa đường dẫn quá dài hoặc sai định dạng.");
    }
    const parts = path.split("/");
    if (!parts.every(validPart))
      throw new Error(`Đường dẫn không thể lưu an toàn: ${path}`);
    return parts;
  }

  function targetScope(record) {
    const kind = record.containerKind ?? "application";
    const containers = {
      app: "Application",
      application: "Application",
      appGroup: "AppGroup",
      systemAppGroup: "SystemAppGroup",
    };
    if (
      typeof kind !== "string" ||
      !Object.hasOwn(containers, kind) ||
      !validPart(record.bundleID)
    ) {
      throw new Error("Gói chứa thông tin thư mục ứng dụng sai định dạng.");
    }
    return [containers[kind], record.bundleID];
  }

  function makeEntries(records, separateScopes) {
    const entries = new Map();
    for (const record of records) {
      const parts = separateScopes
        ? [...record.scope, ...record.parts]
        : record.parts;
      let parent = "";
      for (let index = 0; index < parts.length; index++) {
        const name = parts[index];
        const path = parent ? `${parent}/${name}` : name;
        const data = index === parts.length - 1 ? record.data : null;
        const key = path.normalize("NFC").toLowerCase();
        const existing = entries.get(key);
        if (
          existing &&
          (existing.path !== path || existing.data !== null || data !== null)
        ) {
          throw new Error(`Các mục trong gói trùng đường dẫn: ${path}`);
        }
        if (!existing)
          entries.set(key, { path, name, parent, data, depth: index });
        parent = path;
      }
    }
    return [...entries.values()].sort((left, right) =>
      left.path < right.path ? -1 : 1,
    );
  }

  async function prepareExport(payload, envelope) {
    const project = payload?.project;
    const digestMap = payload?.replacementDigests;
    const malformed = () =>
      new Error("Thông tin tệp và thư mục bên trong gói bị hỏng.");
    if (
      !isRecord(project) ||
      typeof project.id !== "string" ||
      project.id.toLowerCase() !== envelope.packageID.toLowerCase() ||
      !Array.isArray(project.rules) ||
      !Array.isArray(project.directories ?? []) ||
      !isRecord(digestMap)
    ) {
      throw malformed();
    }

    const records = [];
    const scopes = new Set();
    const digests = new Map(
      Object.entries(digestMap).map(([id, digest]) => [
        id.toLowerCase(),
        digest,
      ]),
    );

    function addRecord(record, data) {
      if (!isRecord(record)) throw malformed();
      const scope = targetScope(record);
      scopes.add(scope.join("/"));
      records.push({ scope, parts: pathParts(record.relativePath), data });
    }

    for (const directory of project.directories ?? []) addRecord(directory, null);
    for (const rule of project.rules) {
      if (
        !isRecord(rule) ||
        typeof rule.id !== "string" ||
        !(rule.replacementData instanceof Uint8Array)
      ) {
        throw malformed();
      }
      const expected = digests.get(rule.id.toLowerCase());
      if (!bytesOfLength(expected, 32)) throw malformed();
      const actual = new Uint8Array(
        await crypto.subtle.digest("SHA-256", rule.replacementData),
      );
      if (!bytesMatch(actual, expected))
        throw new Error(
          `Tệp không vượt qua kiểm tra toàn vẹn: ${rule.relativePath}`,
        );
      addRecord(rule, rule.replacementData);
    }

    if (records.length === 0)
      throw new Error("Gói này không chứa tệp hay thư mục để xuất.");
    return makeEntries(records, scopes.size > 1);
  }

  function exportName(fileName) {
    const stem = fileName
      .replace(/\.3105$/i, "")
      .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, "_")
      .slice(0, 90)
      .trim()
      .replace(/[. ]+$/, "");
    return validPart(stem) ? `${stem}_giai_nen` : "Goi_3105_giai_nen";
  }

  async function createOutputFolder(parent, baseName) {
    while (true) {
      const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
      const name = `${baseName}_${suffix}`;
      try {
        await parent.getDirectoryHandle(name);
      } catch (error) {
        if (error.name === "NotFoundError")
          return parent.getDirectoryHandle(name, { create: true });
        if (error.name !== "TypeMismatchError") throw error;
      }
    }
  }

  async function saveTree(parent, baseName, entries) {
    const root = await createOutputFolder(parent, baseName);
    const directories = new Map([["", root]]);
    try {
      for (const entry of entries) {
        const folder = directories.get(entry.parent);
        if (entry.data === null) {
          directories.set(
            entry.path,
            await folder.getDirectoryHandle(entry.name, { create: true }),
          );
        } else {
          const file = await folder.getFileHandle(entry.name, { create: true });
          const stream = await file.createWritable();
          try {
            await stream.write(entry.data);
            await stream.close();
          } catch (error) {
            await stream.abort().catch(() => {});
            throw error;
          }
        }
      }
    } catch {
      try {
        await parent.removeEntry(root.name, { recursive: true });
      } catch {
        throw new Error(
          `Chưa lưu đủ dữ liệu trong thư mục ${root.name}. Bạn có thể tải ZIP để lấy toàn bộ.`,
        );
      }
      throw new Error("Chưa ghi được dữ liệu. Chọn thư mục khác hoặc tải ZIP.");
    }
    return root.name;
  }

  const byId = (id) => document.getElementById(id);
  const form = byId("p3105-extract-form");
  const picker = byId("p3105-dropzone");
  const input = byId("p3105-file-input");
  const fileNameEl = byId("p3105-file-name");
  const fileHintEl = byId("p3105-file-hint");
  const passwordField = byId("p3105-password-field");
  const passwordInput = byId("p3105-password");
  const showPasswordBtn = byId("p3105-show-password");
  const extractBtn = byId("p3105-btn-extract");
  const resultSection = byId("p3105-result");
  const treeEl = byId("p3105-tree");
  const summaryEl = byId("p3105-summary");
  const saveZipBtn = byId("p3105-save-zip");
  const saveFolderBtn = byId("p3105-save-folder");
  const sourceStatusEl = byId("p3105-source-status");
  const resultStatusEl = byId("p3105-result-status");

  if (!form || !picker || !input) return;

  const formatNumber = new Intl.NumberFormat("vi-VN");
  const hasCrypto = Boolean(window.crypto?.subtle);
  const hasPicker = typeof window.showDirectoryPicker === "function";
  let envelope = null;
  let entries = null;
  let outputName = "";
  let busy = false;

  function setStatus(element, message, error = false) {
    element.textContent = message;
    element.dataset.error = String(error);
  }

  function setBusy(value) {
    busy = value;
    input.disabled = busy || !hasCrypto;
    extractBtn.disabled = busy || !envelope || entries !== null;
    passwordInput.disabled = busy || entries !== null;
    showPasswordBtn.disabled = passwordInput.disabled;
    saveZipBtn.disabled = busy || !entries;
    saveFolderBtn.disabled = busy || !entries;
  }

  function setPasswordVisibility(visible) {
    passwordInput.type = visible ? "text" : "password";
    showPasswordBtn.textContent = visible ? "Ẩn" : "Hiện";
    showPasswordBtn.setAttribute("aria-pressed", String(visible));
  }

  async function selectPackage(file) {
    if (!file || busy || !hasCrypto) return;
    entries = null;
    envelope = null;
    resultSection.hidden = true;
    treeEl.replaceChildren();
    outputName = exportName(file.name);
    fileNameEl.textContent = file.name;
    fileHintEl.textContent = `${formatNumber.format(file.size)} byte`;
    passwordInput.value = "";
    setPasswordVisibility(false);
    passwordField.hidden = true;
    setBusy(true);
    setStatus(sourceStatusEl, "Đang đọc gói…");
    try {
      if (file.size > maximumBytes)
        throw new Error("Chọn gói có dung lượng tối đa 256 MiB.");
      envelope = readEnvelope(new Uint8Array(await file.arrayBuffer()));
      passwordField.hidden = !envelope.isPasswordProtected;
      setStatus(
        sourceStatusEl,
        envelope.isPasswordProtected
          ? "Gói yêu cầu mật khẩu."
          : "Gói đã sẵn sàng để giải nén.",
      );
    } catch (error) {
      setStatus(sourceStatusEl, error.message, true);
    } finally {
      setBusy(false);
    }
    if (envelope?.isPasswordProtected) passwordInput.focus();
  }

  function showTree(items) {
    const fragment = document.createDocumentFragment();
    let fileCount = 0;
    let byteCount = 0;
    for (const item of items) {
      const row = document.createElement("li");
      row.style.setProperty("--depth", item.depth);
      const icon = document.createElement("span");
      icon.className =
        item.data === null ? "p3105-folder-icon" : "p3105-file-icon";
      icon.setAttribute("aria-hidden", "true");
      const title = document.createElement("span");
      title.textContent = item.name;
      title.title = item.path;
      row.append(icon, title);
      if (item.data !== null) {
        fileCount++;
        byteCount += item.data.length;
        const size = document.createElement("span");
        size.className = "p3105-size";
        size.textContent = `${formatNumber.format(item.data.length)} byte`;
        row.append(size);
      }
      fragment.append(row);
    }
    treeEl.replaceChildren(fragment);
    const directoryCount = items.length - fileCount;
    summaryEl.textContent = `${formatNumber.format(fileCount)} tệp · ${formatNumber.format(directoryCount)} thư mục · ${formatNumber.format(byteCount)} byte`;
    setStatus(
      resultStatusEl,
      hasPicker ? "" : "Tải ZIP rồi giải nén để tạo cây thư mục trên máy.",
    );
    resultSection.hidden = false;
  }

  input.addEventListener("change", () => {
    const file = input.files[0];
    input.value = "";
    selectPackage(file);
  });

  picker.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!busy) picker.classList.add("is-dragover");
  });
  picker.addEventListener("dragleave", () =>
    picker.classList.remove("is-dragover"),
  );
  picker.addEventListener("drop", (event) => {
    event.preventDefault();
    picker.classList.remove("is-dragover");
    if (event.dataTransfer.files.length === 1) {
      selectPackage(event.dataTransfer.files[0]);
    } else if (!busy) {
      setStatus(sourceStatusEl, "Chọn một gói .3105 mỗi lần.", true);
    }
  });

  showPasswordBtn.addEventListener("click", () =>
    setPasswordVisibility(passwordInput.type === "password"),
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!envelope || busy || entries) return;
    setBusy(true);
    setStatus(sourceStatusEl, "Đang giải mã và kiểm tra dữ liệu…");
    try {
      const payload = await decryptPackage(envelope, passwordInput.value);
      entries = await prepareExport(payload, envelope);
      showTree(entries);
      passwordInput.value = "";
      passwordField.hidden = true;
      envelope = null;
      setStatus(sourceStatusEl, "Đã giải nén và kiểm tra toàn vẹn.");
    } catch (error) {
      entries = null;
      setStatus(sourceStatusEl, error.message, true);
    } finally {
      setBusy(false);
    }
    if (entries) saveZipBtn.focus({ preventScroll: true });
    else if (!passwordField.hidden) passwordInput.focus();
  });

  saveZipBtn.addEventListener("click", async () => {
    if (!entries || busy) return;
    if (entries.length >= 65535) {
      setStatus(
        resultStatusEl,
        "Cây thư mục vượt giới hạn số mục của ZIP. Dùng nút Lưu ra thư mục.",
        true,
      );
      return;
    }
    setBusy(true);
    setStatus(resultStatusEl, "Đang tạo ZIP…");
    try {
      const JSZipLib = await loadExternalScript(
        "script-jszip",
        "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
      );
      const zip = new JSZipLib();
      for (const entry of entries) {
        if (entry.data === null) zip.folder(entry.path);
        else zip.file(entry.path, entry.data, { createFolders: false });
      }
      const blob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        platform: "DOS",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${outputName}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setStatus(resultStatusEl, `Đã tạo ${outputName}.zip.`);
    } catch (err) {
      setStatus(
        resultStatusEl,
        err?.message ||
          "Chưa tạo được ZIP. Thử lưu trực tiếp ra thư mục hoặc mở lại công cụ.",
        true,
      );
    } finally {
      setBusy(false);
    }
  });

  saveFolderBtn.addEventListener("click", async () => {
    if (!entries || busy) return;
    setBusy(true);
    try {
      const parent = await window.showDirectoryPicker({ mode: "readwrite" });
      setStatus(resultStatusEl, "Đang lưu tệp và thư mục…");
      const folder = await saveTree(parent, outputName, entries);
      setStatus(resultStatusEl, `Đã lưu cây thư mục vào ${folder}.`);
    } catch (error) {
      if (error.name === "AbortError")
        setStatus(resultStatusEl, "Đã hủy chọn thư mục.");
      else
        setStatus(
          resultStatusEl,
          error.message || "Chọn thư mục khác hoặc tải ZIP.",
          true,
        );
    } finally {
      setBusy(false);
    }
  });

  saveFolderBtn.hidden = !hasPicker;
  setBusy(false);
  if (!hasCrypto) {
    setStatus(
      sourceStatusEl,
      "Mở trang qua HTTPS hoặc localhost trong Chrome/Edge/Safari để giải nén.",
      true,
    );
  }
}