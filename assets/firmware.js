export const K5_MIN_RAW = 50000;
export const K5_MAX_FLASH = 0xf000;

export class FirmwareError extends Error {
  constructor(message) {
    super(message);
    this.name = "FirmwareError";
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb.toFixed(kb >= 100 ? 1 : 2)} KB`;
}

export function hex(value, width = 4) {
  return value.toString(16).toUpperCase().padStart(width, "0");
}

export function shortHash(hash, head = 12, tail = 4) {
  if (!hash) return "—";
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

function findEmbeddedTag(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    text += c >= 32 && c < 127 ? String.fromCharCode(c) : " ";
  }
  const match = text.match(/k5[_-](\d{1,2}\.\d{2}\.\d{2})/i);
  return match ? `k5_${match[1]}` : null;
}

function hasDemoMarker(bytes) {
  const marker = "HTFLASH-DEMO";
  outer: for (let i = 0; i <= bytes.length - marker.length; i++) {
    for (let j = 0; j < marker.length; j++) {
      if (bytes[i + j] !== marker.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

export async function inspectFirmware(file) {
  if (!file) throw new FirmwareError("No file selected");
  if (!/\.(bin|raw)$/i.test(file.name)) {
    throw new FirmwareError("Choose a raw .bin or .raw file — other file types are not firmware images.");
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.length === 0x10000) {
    throw new FirmwareError("This looks like a packed vendor image (64 KB). Use a raw .bin from a firmware release.");
  }
  if (bytes.length < K5_MIN_RAW) {
    throw new FirmwareError(`Image is ${formatBytes(bytes.length)}. A raw UV-K5 firmware is at least 50 KB.`);
  }
  if (bytes.length > K5_MAX_FLASH) {
    throw new FirmwareError(`Image is ${formatBytes(bytes.length)}. The writable region ends at 0xF000 (60 KB).`);
  }

  let allSame = true;
  for (let i = 1; i < bytes.length; i++) {
    if (bytes[i] !== bytes[0]) {
      allSame = false;
      break;
    }
  }
  if (allSame) throw new FirmwareError("Image is empty (all bytes are identical).");
  if (!globalThis.crypto?.subtle) {
    throw new FirmwareError("SHA-256 is unavailable here. Serve the page over HTTPS or localhost.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sp = view.getUint32(0, true);
  const pc = view.getUint32(4, true);
  const spOk = sp >= 0x20000000 && sp < 0x20040000;
  const pcOk = (pc & 1) === 1 && pc < K5_MAX_FLASH;
  const vectorOk = spOk && pcOk;

  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const blocks = Math.ceil(bytes.length / 0x100);

  return {
    name: file.name,
    size: bytes.length,
    bytes,
    sha,
    sp,
    pc,
    vectorOk,
    tag: findEmbeddedTag(bytes),
    blocks,
    padded: blocks * 0x100,
    isDemo: file.isDemo === true || hasDemoMarker(bytes),
  };
}

export function makeTestImage() {
  const size = 0xe400;
  const bytes = new Uint8Array(size);
  let seed = 0x4b35464c;

  for (let i = 0; i < size; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes[i] = (seed >>> 16) & 0xff;
  }

  // A plausible Cortex-M vector table: SRAM stack pointer, Thumb reset vector.
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x20001388, true);
  view.setUint32(4, 0x000000d5, true);
  bytes.fill(0x00, 8, 0x100);

  // Keep a recognisable tag near the end, like a real build.
  const tag = new TextEncoder().encode("k5_2.01.23");
  bytes.set(tag, 0xe200);
  bytes.set(new TextEncoder().encode("HTFLASH-DEMO"), 0xe210);

  const file = new File([bytes], "demo-uvk5-image.bin", { type: "application/octet-stream" });
  file.isDemo = true;
  return file;
}
