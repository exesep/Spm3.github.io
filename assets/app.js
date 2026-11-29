import {
  K5Session,
  SerialLink,
  MockLink,
  bootloaderSupported,
  describeBootloader,
  parseNormalVersion,
} from "./k5.js";
import {
  inspectFirmware,
  makeTestImage,
  formatBytes,
  hex,
  shortHash,
} from "./firmware.js";

const $ = (selector) => document.querySelector(selector);

const els = {
  browserChip: $("#browser-chip"),
  dropzone: $("#dropzone"),
  fileInput: $("#file-input"),
  fileCard: $("#file-card"),
  fileState: $("#file-state"),
  fileExt: $("#file-ext"),
  replaceFileBtn: $("#replace-file-btn"),
  fileName: $("#file-name"),
  fileSize: $("#file-size"),
  fileHex: $("#file-hex"),
  fileBlocks: $("#file-blocks"),
  fileFlag: $("#file-flag"),
  fileSha: $("#file-sha"),
  fileVector: $("#file-vector"),
  fileTag: $("#file-tag"),
  fileWarning: $("#file-warning"),
  copySha: $("#copy-sha"),
  removeFileBtn: $("#remove-file-btn"),
  deviceRow: $("#device-row"),
  deviceStatus: $("#device-status"),
  deviceTitle: $("#device-title"),
  deviceSub: $("#device-sub"),
  deviceFacts: $("#device-facts"),
  factPort: $("#fact-port"),
  factBoot: $("#fact-boot"),
  factMode: $("#fact-mode"),
  deviceHint: $("#device-hint"),
  connectBtn: $("#connect-btn"),
  demoBtn: $("#demo-btn"),
  sumImage: $("#sum-image"),
  sumTarget: $("#sum-target"),
  sumReady: $("#sum-ready"),
  sumReadyCell: $("#sum-ready-cell"),
  progress: $("#progress"),
  progressPhase: $("#progress-phase"),
  progressPct: $("#progress-pct"),
  progressTrack: $("#progress-track"),
  progressFill: $("#progress-fill"),
  progressBlock: $("#progress-block"),
  progressRate: $("#progress-rate"),
  progressEta: $("#progress-eta"),
  flashResult: $("#flash-result"),
  resultIcon: $("#result-icon"),
  resultTitle: $("#result-title"),
  resultText: $("#result-text"),
  flashBtn: $("#flash-btn"),
  flashLabel: $("#flash-label"),
  flashLoader: $("#flash-loader"),
  flashLoaderFill: $("#flash-loader-fill"),
  writeNote: $("#write-note"),
  console: $("#console"),
  logCount: $("#log-count"),
  copyLogBtn: $("#copy-log-btn"),
  clearLogBtn: $("#clear-log-btn"),
  toastStack: $("#toast-stack"),
  dialog: $("#confirm-dialog"),
  dialogTitle: $("#dialog-title"),
  dialogClose: $("#dialog-close"),
  dialogCancel: $("#dialog-cancel"),
  confirmFile: $("#confirm-file"),
  confirmTarget: $("#confirm-target"),
  confirmSize: $("#confirm-size"),
  confirmSha: $("#confirm-sha"),
  dialogWarning: $("#dialog-warning"),
  confirmCheck: $("#confirm-check"),
  confirmCheckLabel: $("#confirm-check-label"),
  confirmFlash: $("#confirm-flash"),
};

const state = {
  file: null,
  link: null,
  session: null,
  port: null,
  mode: "idle",
  demo: false,
  beacon: null,
  normal: null,
  flashing: false,
  flashDone: false,
  flashError: null,
  connectionError: null,
  progress: null,
  logs: [],
  serialSupported: "serial" in navigator && window.isSecureContext,
};

const USB_NAMES = {
  "1a86:7523": "CH340",
  "1a86:5523": "CH341",
  "10c4:ea60": "CP210x",
  "0403:6001": "FT232",
  "067b:2303": "PL2303",
  "2341:0043": "Arduino",
};

const KEYS_HINT =
  '<span class="kbd">PTT</span><span class="plus">+</span><span class="kbd">POWER</span>' +
  "<span>to enter flash mode. The screen stays blank.</span>";

const LEVELS = { ERR: "err", WARN: "warn", OK: "ok", TX: "tx", SYS: "sys" };

/* ---------- logging ---------- */

function log(tag, message, level) {
  const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
  const line = { time, tag, message, level: level || LEVELS[tag] || "info" };
  state.logs.push(line);
  if (state.logs.length > 500) state.logs.shift();

  const row = document.createElement("div");
  row.className = `log-line ${line.level}`;

  const timeEl = document.createElement("span");
  timeEl.className = "log-time";
  timeEl.textContent = time;

  const tagEl = document.createElement("span");
  tagEl.className = "log-tag";
  tagEl.textContent = tag;

  const msgEl = document.createElement("span");
  msgEl.className = "log-msg";
  msgEl.textContent = message;

  row.append(timeEl, tagEl, msgEl);

  const nearBottom = els.console.scrollHeight - els.console.scrollTop - els.console.clientHeight < 48;
  els.console.appendChild(row);
  while (els.console.children.length > 500) els.console.firstChild.remove();
  if (nearBottom) els.console.scrollTop = els.console.scrollHeight;
  els.logCount.textContent = `${state.logs.length} line${state.logs.length === 1 ? "" : "s"}`;
}

function toast(message, type = "info") {
  while (els.toastStack.children.length >= 3) els.toastStack.firstChild.remove();
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  els.toastStack.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity .2s, transform .2s";
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    setTimeout(() => el.remove(), 220);
  }, 4200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/* ---------- firmware file ---------- */

async function loadFile(file) {
  if (!file) return;
  if (state.flashing) {
    els.fileInput.value = "";
    toast("Do not change the image while the radio is being written.", "error");
    return;
  }
  try {
    const info = await inspectFirmware(file);
    state.file = info;
    state.flashDone = false;
    state.flashError = null;
    state.progress = null;
    log("FILE", `${info.name} · ${formatBytes(info.size)} · ${info.blocks} blocks`);
    if (info.isDemo) log("DEMO", "Generated demo image loaded — not real firmware.");
    if (!info.vectorOk) log("WARN", "Vector table looks unusual. Verify this image matches the radio.", "warn");
    renderAll();
    toast("Firmware image loaded.", "ok");
  } catch (error) {
    log("ERR", error.message);
    toast(error.message, "error");
    els.fileInput.value = "";
  }
}

function clearFile() {
  if (!state.file) return;
  if (state.flashing) {
    toast("Do not remove the image while the radio is being written.", "error");
    return;
  }
  log("FILE", `${state.file.name} removed`);
  state.file = null;
  state.flashDone = false;
  state.flashError = null;
  state.progress = null;
  els.fileInput.value = "";
  renderAll();
}

/* ---------- connection ---------- */

async function connectSerial() {
  if (state.flashing) {
    toast("Do not change the connection while the radio is being written.", "error");
    return;
  }
  if (!state.serialSupported) {
    toast("Web Serial needs Chrome or Edge, served from localhost or HTTPS. Use the virtual demo to try the flow.", "error");
    return;
  }
  if (state.link) {
    await disconnect();
    return;
  }

  state.connectionError = null;
  state.mode = "requesting";
  renderAll();

  let port;
  try {
    port = await navigator.serial.requestPort();
  } catch (error) {
    state.mode = "idle";
    renderAll();
    if (error.name !== "NotFoundError") {
      log("ERR", `Port chooser failed: ${error.message}`);
      toast("Could not open the port chooser.", "error");
    }
    return;
  }

  state.port = port;
  await startLink(new SerialLink(port), { demo: false });
}

async function connectDemo() {
  if (state.flashing) {
    toast("Do not start the demo while a write is in progress.", "error");
    return;
  }
  if (state.link) await disconnect();
  if (!state.file) await loadFile(makeTestImage());
  await startLink(new MockLink(), { demo: true });
}

async function startLink(link, { demo }) {
  state.link = link;
  state.demo = demo;
  state.mode = "opening";
  state.beacon = null;
  state.normal = null;
  state.connectionError = null;
  state.flashDone = false;
  state.flashError = null;
  state.progress = null;

  const session = new K5Session(link, {
    onBeacon: (beacon) => handleBeacon(beacon),
    onFrame: (payload) => handleFrame(payload),
  });
  state.session = session;
  link.onClose((error) => handleLinkClose(link, error));
  renderAll();

  try {
    await link.open();
  } catch (error) {
    session.dispose();
    state.link = null;
    state.session = null;
    state.port = null;
    state.demo = false;
    try { await link.close(); } catch { /* port never opened */ }
    state.mode = "error";
    state.connectionError =
      error.name === "NetworkError" || /open/i.test(error.message)
        ? "Could not open the serial port. Close CHIRP, UV Studio, or any other app using it, then try again."
        : error.message;
    log("ERR", state.connectionError);
    toast("Could not open the serial port.", "error");
    renderAll();
    return;
  }

  state.mode = "waiting";
  log("USB", demo ? "Virtual HT opened · simulated bootloader" : "Serial port open · 38400 8N1");
  renderAll();

  if (!demo) {
    setTimeout(async () => {
      if (state.session !== session || state.mode !== "waiting") return;
      try {
        const reply = await session.hello();
        if (reply) handleFrame(reply);
      } catch { /* bootloader ignores the probe */ }
    }, 600);
  }
}

function handleBeacon(beacon) {
  const supported = bootloaderSupported(beacon.major);
  state.beacon = beacon;
  state.normal = null;
  state.mode = supported ? "ready" : "unsupported";
  log(
    "DEV",
    `Bootloader ${beacon.version || "unknown"} · ${describeBootloader(beacon.major)}`,
    supported ? "ok" : "warn",
  );
  renderAll();
}

function handleFrame(payload) {
  if (!payload || payload[0] === 0x18) return;
  if (state.beacon || state.mode !== "waiting") return;

  const version = parseNormalVersion(payload);
  if (!version || !/\d+\.\d+/.test(version)) return;

  state.normal = version;
  state.mode = "normal";
  log("DEV", `Normal-mode firmware ${version} — power-cycle into flash mode`, "warn");
  renderAll();
}

function handleLinkClose(link, error) {
  if (!link || state.link !== link) return;

  const wasFlashing = state.flashing;
  const wasDemo = state.demo;
  state.link = null;
  state.session?.dispose();
  state.session = null;
  state.port = null;
  state.beacon = null;
  state.normal = null;
  state.flashing = false;
  state.demo = false;

  if (wasFlashing) {
    state.flashError = error?.message || "The serial connection closed during the write";
    state.mode = "error";
    state.connectionError = "Connection lost during write. Do not power off the radio.";
    log("ERR", "Connection lost during write. Do not power off the radio.", "err");
    toast("Cable disconnected during the write.", "error");
  } else {
    state.mode = error ? "error" : "idle";
    state.connectionError = error ? `The serial port closed: ${error.message}` : null;
    if (error) {
      log("ERR", `Serial connection closed: ${error.message}`);
      toast("Serial connection closed.", "error");
    } else if (!wasDemo) {
      log("USB", "Serial port closed");
    }
  }
  closeConfirm();
  setTimeout(() => { link.close().catch(() => {}); }, 50);
  renderAll();
}

async function disconnect() {
  if (state.flashing) {
    toast("Do not disconnect while the radio is being written.", "error");
    return;
  }
  const link = state.link;
  const session = state.session;
  const wasDemo = state.demo;

  state.link = null;
  state.session = null;
  state.port = null;
  state.beacon = null;
  state.normal = null;
  state.mode = "idle";
  state.demo = false;
  state.flashDone = false;
  state.flashError = null;
  state.progress = null;
  state.connectionError = null;

  session?.dispose();
  if (link) {
    try { await link.close(); } catch { /* already closed */ }
    log("USB", wasDemo ? "Virtual HT disconnected" : "Serial port closed");
  }
  renderAll();
}

/* ---------- rendering ---------- */

function canFlash() {
  return Boolean(
    state.file &&
    state.file.vectorOk &&
    (!state.file.isDemo || state.demo) &&
    state.beacon &&
    bootloaderSupported(state.beacon.major) &&
    !state.flashing,
  );
}

function updateBrowserChip() {
  els.browserChip.classList.toggle("ok", state.serialSupported);
  els.browserChip.classList.toggle("no", !state.serialSupported);
  const label = els.browserChip.querySelector("span");
  if (label) label.textContent = "made by pog8";
}

function renderFile() {
  const file = state.file;
  const locked = state.flashing;
  els.dropzone.hidden = Boolean(file);
  els.fileCard.hidden = !file;
  els.replaceFileBtn.hidden = !file;
  els.replaceFileBtn.disabled = locked;
  els.removeFileBtn.disabled = locked;
  els.fileInput.disabled = locked;
  els.fileState.textContent = file ? (file.vectorOk ? "Image ready" : "Check image") : "No image";

  if (!file) {
    els.fileInput.value = "";
    return;
  }

  els.fileName.textContent = file.name;
  els.fileName.title = file.name;
  els.fileExt.textContent = (file.name.split(".").pop() || "bin").slice(0, 3).toUpperCase();
  els.fileSize.textContent = formatBytes(file.size);
  els.fileHex.textContent = `0x${hex(file.size)}`;
  els.fileBlocks.textContent = `${file.blocks} blocks`;
  els.fileSha.textContent = file.sha;
  els.fileSha.title = file.sha;
  els.fileTag.textContent = file.tag || "Not found";
  els.fileVector.textContent = file.vectorOk
    ? `OK · SP ${hex(file.sp, 8)} / PC ${hex(file.pc, 8)}`
    : `Unusual · SP ${hex(file.sp, 8)} / PC ${hex(file.pc, 8)}`;

  els.fileFlag.className = "file-flag";
  if (file.isDemo) {
    els.fileFlag.textContent = "Demo";
    els.fileFlag.classList.add("demo");
  } else if (!file.vectorOk) {
    els.fileFlag.textContent = "Check";
    els.fileFlag.classList.add("warn");
  } else if (!file.tag) {
    els.fileFlag.textContent = "Custom";
  } else {
    els.fileFlag.textContent = "Raw";
  }

  const warnings = [];
  if (file.isDemo) warnings.push("Demo image generated locally. It can only be written to the virtual radio.");
  if (!file.vectorOk) warnings.push("Vector table does not look like a UV-K5 image. Flashing is disabled.");
  els.fileWarning.hidden = warnings.length === 0;
  els.fileWarning.textContent = warnings.join(" ");
}

function portLabel() {
  if (state.demo) return "VIRTUAL";
  const info = state.link?.getInfo?.();
  if (!info || info.vendorId == null || info.productId == null) return "USB serial";
  const vid = hex(info.vendorId);
  const pid = hex(info.productId);
  const chip = USB_NAMES[`${vid.toLowerCase()}:${pid.toLowerCase()}`] || "USB serial";
  return `${chip} ${vid}:${pid}`;
}

function setStatus(text, cls = "") {
  els.deviceStatus.className = `status-pill ${cls}`.trim();
  const label = els.deviceStatus.querySelector("span");
  if (label) label.textContent = text;
}

function setHint(kind) {
  if (kind === "ready") {
    els.deviceHint.textContent = "Beacon locked. Keep the cable connected and the radio powered.";
  } else if (kind === "normal") {
    els.deviceHint.textContent = "Hold PTT while switching on — not just press it.";
  } else if (kind === "unsupported") {
    els.deviceHint.textContent = "This bootloader/protocol is not supported. This flasher only speaks K5 UART bootloader 2.x–4.x.";
  } else if (kind === "demo") {
    els.deviceHint.textContent = "Virtual device — no USB traffic. Writes are verified in memory.";
  } else if (kind === "writing") {
    els.deviceHint.textContent = "Do not unplug the cable or power off the radio until the write completes.";
  } else {
    els.deviceHint.innerHTML = KEYS_HINT;
  }
}

function renderDevice() {
  const connected = Boolean(state.link);
  const mode = state.mode;
  const demo = state.demo;
  const beacon = state.beacon;

  els.deviceRow.classList.toggle("is-ready", mode === "ready");
  els.deviceRow.classList.toggle("is-demo", demo);
  els.deviceFacts.hidden = !connected || mode === "requesting" || mode === "opening";
  els.demoBtn.hidden = connected;

  els.factPort.textContent = portLabel();
  els.factBoot.textContent = beacon ? beacon.version || "unknown" : "—";
  els.factMode.textContent =
    mode === "waiting" ? "Listening" :
    mode === "normal" ? "Normal" :
    mode === "ready" || mode === "unsupported" ? "Flash" : "—";

  if (state.flashing) {
    setStatus("Writing", demo ? "demo" : "waiting");
    els.deviceTitle.textContent = demo ? "Writing to virtual HT" : "Writing firmware";
    els.deviceSub.textContent = "Keep the cable connected. Do not power off the radio.";
    setHint(demo ? "demo" : "writing");
  } else if (mode === "requesting") {
    setStatus("Choosing port", "waiting");
    els.deviceTitle.textContent = "Select a serial port";
    els.deviceSub.textContent = "Choose the USB serial device in the browser dialog.";
    setHint("keys");
  } else if (mode === "opening") {
    setStatus("Opening", "waiting");
    els.deviceTitle.textContent = "Opening serial port";
    els.deviceSub.textContent = "Negotiating 38,400 8N1 with the programming cable.";
    setHint("keys");
  } else if (mode === "waiting") {
    setStatus(demo ? "Demo" : "Waiting", demo ? "demo" : "waiting");
    els.deviceTitle.textContent = demo ? "Starting virtual HT" : "Listening for bootloader";
    els.deviceSub.textContent = demo
      ? "Spinning up the simulated bootloader."
      : "Power-cycle the radio while holding PTT. The screen should stay blank.";
    setHint(demo ? "demo" : "keys");
  } else if (mode === "normal") {
    setStatus("Normal mode", "waiting");
    els.deviceTitle.textContent = "Radio is in normal mode";
    els.deviceSub.textContent = `Firmware ${state.normal || "unknown"} answered. Power off, hold PTT, then switch on.`;
    setHint("normal");
  } else if (mode === "ready") {
    setStatus(demo ? "Demo ready" : "Ready", demo ? "demo" : "ready");
    els.deviceTitle.textContent = demo ? "Virtual UV-K5" : "UV-K5 bootloader";
    els.deviceSub.textContent = demo
      ? "Simulated bootloader. Writes stay in memory and are verified byte-for-byte."
      : "Beacon received. The radio is ready to be written.";
    setHint(demo ? "demo" : "ready");
  } else if (mode === "unsupported") {
    setStatus("Unsupported", "error");
    els.deviceTitle.textContent = `Bootloader ${beacon?.version || "unknown"}`;
    els.deviceSub.textContent =
      beacon?.major == null
        ? "The bootloader did not report a version. Use k5prog or UV Studio to identify the radio. Flashing is disabled."
        : `${describeBootloader(beacon.major)}. This radio needs a different flasher.`;
    setHint("unsupported");
  } else if (mode === "error") {
    setStatus("Error", "error");
    els.deviceTitle.textContent = "Connection closed";
    els.deviceSub.textContent = state.connectionError || "The serial port is no longer available.";
    setHint("keys");
  } else {
    setStatus("Offline");
    els.deviceTitle.textContent = "No radio connected";
    els.deviceSub.textContent = state.serialSupported
      ? "Plug in the programming cable and select its serial port."
      : "Web Serial is unavailable. Use Chrome/Edge on localhost or HTTPS, or run the virtual demo.";
    setHint("keys");
  }

  const label = els.connectBtn.querySelector("span");
  const busy = mode === "requesting" || mode === "opening";
  els.connectBtn.disabled = busy || state.flashing || (!state.serialSupported && !connected);
  els.connectBtn.title = state.flashing
    ? "The radio is being written. Do not disconnect."
    : !state.serialSupported && !connected
      ? "Web Serial requires Chrome or Edge, served from localhost or HTTPS."
      : "";
  if (label) {
    label.textContent = state.flashing
      ? "Writing…"
      : busy
        ? (mode === "requesting" ? "Choosing…" : "Opening…")
        : connected ? "Disconnect" : "Connect USB";
  }
}

function formatRate(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "— B/s";
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function renderProgress() {
  const progress = state.progress;
  const visible = Boolean(progress && (state.flashing || state.flashError));
  els.progress.hidden = !visible;

  const pct = progress?.size ? Math.min(100, (progress.written / progress.size) * 100) : 0;
  els.flashLoader.hidden = false;
  els.flashLoaderFill.style.width = `${pct}%`;
  els.flashBtn.setAttribute("aria-busy", String(state.flashing));

  if (!visible) return;

  els.progressPhase.textContent = progress.phase || (state.flashing ? "Writing" : "Stopped");
  els.progressPct.innerHTML = `${Math.floor(pct)}<span>%</span>`;
  els.progressFill.style.width = `${pct}%`;
  els.progressTrack.setAttribute("aria-valuenow", String(Math.floor(pct)));
  els.progressBlock.textContent = `Block ${progress.block} / ${progress.total} · 0x${hex(progress.offset || 0)}`;

  const seconds = progress.elapsed / 1000;
  const rate = seconds > 0.15 ? progress.written / seconds : 0;
  els.progressRate.textContent = formatRate(rate);

  if (rate > 0 && progress.written < progress.size) {
    els.progressEta.textContent = `ETA ${formatDuration(((progress.size - progress.written) / rate) * 1000)}`;
  } else if (progress.written >= progress.size) {
    els.progressEta.textContent = "ETA 0:00";
  } else {
    els.progressEta.textContent = "ETA —";
  }
}

function renderResult() {
  const show = state.flashDone || state.flashError;
  els.flashResult.hidden = !show;
  if (!show) return;

  const isError = Boolean(state.flashError);
  els.flashResult.classList.toggle("error", isError);
  els.resultIcon.textContent = isError ? "!" : "✓";

  if (isError) {
    els.resultTitle.textContent = "Flash failed";
    els.resultText.textContent = `${state.flashError}. Do not power off the radio; keep the cable connected, reconnect if needed, and write again from the start. All risk is yours.`;
  } else if (state.demo) {
    els.resultTitle.textContent = "Selamat, ini berhasil";
    els.resultText.textContent = `All ${state.file.blocks} blocks verified in memory. No hardware was touched.`;
  } else {
    els.resultTitle.textContent = "Selamat, ini berhasil";
    els.resultText.textContent = `${state.file.blocks} blocks acknowledged. Power-cycle the radio before use.`;
  }
}

function renderWrite() {
  els.sumImage.textContent = state.file ? state.file.name : "None selected";

  if (state.beacon) {
    els.sumTarget.textContent = `${state.demo ? "Virtual HT" : "UV-K5"} · ${state.beacon.version || "unknown"}`;
  } else if (state.mode === "normal") {
    els.sumTarget.textContent = `Normal mode · ${state.normal || "unknown"}`;
  } else if (state.mode === "waiting" || state.mode === "opening" || state.mode === "requesting") {
    els.sumTarget.textContent = "Listening…";
  } else {
    els.sumTarget.textContent = "No device";
  }

  let checks = 0;
  if (state.file && (!state.file.isDemo || state.demo)) checks += 1;
  if (state.file?.vectorOk) checks += 1;
  if (state.beacon && bootloaderSupported(state.beacon.major)) checks += 1;
  els.sumReady.textContent = `${checks} / 3`;
  els.sumReadyCell.classList.toggle("is-ready", checks === 3);

  els.flashBtn.disabled = !canFlash() || state.flashing;
  els.flashLabel.textContent = state.flashing ? "Writing…" : state.flashDone ? "Flash again" : "Flash firmware";

  let note;
  if (state.flashing) {
    note = "Do not disconnect the cable or power off the radio.";
  } else if (state.flashError) {
    note = "Write stopped. Read the session log before retrying.";
  } else if (state.flashDone) {
    note = state.demo ? "Demo complete. No hardware was touched." : "Write complete. Power-cycle the radio now.";
  } else if (!state.file && !state.beacon) {
    note = "Select an image and connect a radio to continue.";
  } else if (!state.file) {
    note = "Select a raw .bin image to continue.";
  } else if (!state.file.vectorOk) {
    note = "Image vector table looks unusual. Verify it matches your radio.";
  } else if (state.file.isDemo && !state.demo) {
    note = "Demo image selected. Run the virtual demo or choose a real firmware .bin.";
  } else if (!state.beacon) {
    note = state.mode === "normal"
      ? "Power-cycle the radio into flash mode to continue."
      : "Connect the radio in flash mode to continue.";
  } else if (!bootloaderSupported(state.beacon.major)) {
    note = `This bootloader is not supported. ${describeBootloader(state.beacon.major)}.`;
  } else {
    note = `Ready. ${state.file.blocks} blocks will be written at 38,400 baud.`;
  }
  els.writeNote.textContent = note;
  els.writeNote.classList.toggle("ready", canFlash());

  renderResult();
  renderProgress();
}

function renderAll() {
  renderFile();
  renderDevice();
  renderWrite();
}

/* ---------- confirm + flash ---------- */

function openConfirm() {
  if (!canFlash() || state.flashing || els.dialog.open) return;

  els.confirmFile.textContent = state.file.name;
  els.confirmTarget.textContent = `${state.demo ? "Virtual HT" : "UV-K5"} · bootloader ${state.beacon.version || "unknown"}`;
  els.confirmSize.textContent = `${formatBytes(state.file.size)} · ${state.file.blocks} blocks`;
  els.confirmSha.textContent = shortHash(state.file.sha, 18, 6);
  els.confirmSha.title = state.file.sha;

  if (state.demo) {
    els.dialogTitle.textContent = "Write to the virtual radio?";
    els.dialogWarning.textContent =
      `This is a virtual radio. All ${state.file.blocks} blocks will be written to memory and verified byte-for-byte. No USB traffic is generated.`;
    els.confirmCheckLabel.textContent = "I understand this writes only to the virtual radio.";
    els.confirmFlash.textContent = "Write to virtual radio";
  } else {
    els.dialogTitle.textContent = "Write to the radio?";
    els.dialogWarning.textContent =
      `The application flash will be overwritten block by block. If the cable is unplugged or the battery dies mid-write, the radio may not boot.`;
    els.confirmCheckLabel.textContent = "I have a backup and this image matches my radio.";
    els.confirmFlash.textContent = "Write to radio";
  }

  els.confirmCheck.checked = false;
  els.confirmFlash.disabled = true;
  document.body.classList.add("dialog-open");
  els.dialog.showModal();
}

function closeConfirm() {
  if (els.dialog.open) els.dialog.close();
}

async function startFlash() {
  if (!canFlash() || !state.session) return;

  const file = state.file;
  const session = state.session;

  state.flashing = true;
  state.flashDone = false;
  state.flashError = null;
  state.connectionError = null;
  state.progress = {
    phase: "Handshake",
    block: 0,
    total: file.blocks,
    offset: 0,
    written: 0,
    size: file.size,
    elapsed: 0,
  };

  log("FLASH", `Writing ${file.name} to ${state.demo ? "virtual HT" : "UV-K5"} · ${file.blocks} blocks`);
  renderAll();

  try {
    await session.flash(file.bytes, {
      onStage: (stage) => {
        if (!state.progress) return;
        if (stage === "version") state.progress.phase = "Handshake";
        else if (stage === "writing") state.progress.phase = "Writing";
        else if (stage === "complete") state.progress.phase = "Complete";
        renderProgress();
      },
      onProgress: (progress) => {
        state.progress = { ...state.progress, ...progress, phase: "Writing" };
        renderProgress();
        if (progress.block % 16 === 0 || progress.block === progress.total) {
          log("TX", `Block ${progress.block}/${progress.total} · 0x${hex(progress.offset)} · ${formatBytes(progress.written)}`);
        }
      },
    });

    if (state.demo && state.link?.verify && !state.link.verify(file.bytes)) {
      throw new Error("Virtual device verification failed");
    }
    if (state.demo) log("OK", "Virtual flash verified byte-for-byte");

    state.flashDone = true;
    state.progress = {
      ...state.progress,
      phase: "Complete",
      block: file.blocks,
      written: file.size,
    };
    log("OK", `Write complete · ${file.blocks} blocks acknowledged`);
    toast("Selamat, ini berhasil", "ok");
  } catch (error) {
    state.flashError = state.flashError || error.message;
    if (state.progress) state.progress.phase = "Stopped";
    log("ERR", `Write stopped: ${state.flashError}`);
    toast("Write stopped. Check the session log.", "error");
  } finally {
    state.flashing = false;
    renderAll();
  }
}

/* ---------- init ---------- */

function init() {
  updateBrowserChip();

  els.connectBtn.addEventListener("click", connectSerial);
  els.demoBtn.addEventListener("click", connectDemo);

  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      els.fileInput.click();
    }
  });
  els.replaceFileBtn.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => loadFile(els.fileInput.files?.[0]));
  els.removeFileBtn.addEventListener("click", clearFile);

  for (const type of ["dragenter", "dragover"]) {
    els.dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      els.dropzone.classList.add("is-drag");
    });
  }
  for (const type of ["dragleave", "dragend"]) {
    els.dropzone.addEventListener(type, () => els.dropzone.classList.remove("is-drag"));
  }
  els.dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    els.dropzone.classList.remove("is-drag");
    const file = event.dataTransfer?.files?.[0];
    if (file) loadFile(file);
  });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => event.preventDefault());

  els.copySha.addEventListener("click", async () => {
    if (!state.file) return;
    const ok = await copyText(state.file.sha);
    toast(ok ? "SHA-256 copied." : "Could not copy the hash.", ok ? "ok" : "error");
  });
  els.copyLogBtn.addEventListener("click", async () => {
    if (!state.logs.length) return;
    const text = state.logs.map((line) => `[${line.time}] ${line.tag} ${line.message}`).join("\n");
    const ok = await copyText(text);
    toast(ok ? "Session log copied." : "Could not copy the log.", ok ? "ok" : "error");
  });
  els.clearLogBtn.addEventListener("click", () => {
    els.console.replaceChildren();
    state.logs = [];
    log("SYS", "Log cleared.");
  });

  els.flashBtn.addEventListener("click", openConfirm);
  els.dialogClose.addEventListener("click", closeConfirm);
  els.dialogCancel.addEventListener("click", closeConfirm);
  els.confirmCheck.addEventListener("change", () => {
    els.confirmFlash.disabled = !els.confirmCheck.checked;
  });
  els.confirmFlash.addEventListener("click", () => {
    if (!els.confirmCheck.checked) return;
    els.dialog.close();
    startFlash();
  });
  els.dialog.addEventListener("click", (event) => {
    if (event.target === els.dialog) closeConfirm();
  });
  els.dialog.addEventListener("close", () => {
    document.body.classList.remove("dialog-open");
  });

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    if (event.key === "Enter" && !els.dialog.open) {
      event.preventDefault();
      if (canFlash()) openConfirm();
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (state.flashing) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  if (state.serialSupported) {
    navigator.serial.addEventListener("disconnect", (event) => {
      if (state.port && event.target === state.port && state.link) {
        handleLinkClose(state.link, new Error("USB device removed"));
      }
    });
  }

  log("SYS", "HT/FLASH ready · K5 UART protocol · local only");
  if (!state.serialSupported) {
    log("WARN", "Web Serial is unavailable here. Use Chrome/Edge on desktop, or run the virtual demo.", "warn");
  }
  renderAll();
}

init();


