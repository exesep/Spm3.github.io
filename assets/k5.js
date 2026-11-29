/*
 * K5 UART protocol, Web Serial transport, and an in-memory virtual bootloader.
 *
 * Frame:  AB CD <len LE16> <payload> <crc LE16> DC BA
 * Payload and CRC are XOR-obfuscated with a 16-byte repeating key.
 * Radio-to-host frames carry 0xFFFF in place of the CRC.
 *
 * Protocol reference: k5prog by Jacek Lipkowski (SQ5BPF), GPL-3.0.
 */

export const K5_BAUD = 38400;
export const K5_BLOCK = 0x100;
export const K5_MAX_FLASH = 0xf000;
export const K5_MIN_RAW = 50000;

const XOR_KEY = new Uint8Array([
  0x16, 0x6c, 0x14, 0xe6, 0x2e, 0x91, 0x0d, 0x40,
  0x21, 0x35, 0xd5, 0x40, 0x13, 0x03, 0xe9, 0x80,
]);

const HELLO = new Uint8Array([0x14, 0x05, 0x04, 0x00, 0x6a, 0x39, 0x57, 0x64]);

export function crc16xmodem(data, crc = 0) {
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export function encodeFrame(payload, { radio = false } = {}) {
  const len = payload.length;
  const out = new Uint8Array(len + 8);
  out[0] = 0xab;
  out[1] = 0xcd;
  out[2] = len & 0xff;
  out[3] = (len >> 8) & 0xff;
  out.set(payload, 4);

  if (radio) {
    out[len + 4] = 0xff;
    out[len + 5] = 0xff;
  } else {
    const crc = crc16xmodem(payload);
    out[len + 4] = crc & 0xff;
    out[len + 5] = (crc >> 8) & 0xff;
  }

  for (let i = 0; i < len + 2; i++) out[4 + i] ^= XOR_KEY[i % XOR_KEY.length];

  out[len + 6] = 0xdc;
  out[len + 7] = 0xba;
  return out;
}

export function decodeFrame(bytes) {
  if (!bytes || bytes.length < 8) return null;
  if (bytes[0] !== 0xab || bytes[1] !== 0xcd) return null;

  const len = bytes[2] | (bytes[3] << 8);
  if (len > 4096 || bytes.length !== len + 8) return null;
  if (bytes[len + 6] !== 0xdc || bytes[len + 7] !== 0xba) return null;

  const work = bytes.slice(4, 4 + len + 2);
  for (let i = 0; i < work.length; i++) work[i] ^= XOR_KEY[i % XOR_KEY.length];

  const payload = work.slice(0, len);
  const crc = work[len] | (work[len + 1] << 8);
  if (crc !== 0xffff && crc !== crc16xmodem(payload)) return null;

  return payload;
}

export class FrameParser {
  constructor() {
    this.buf = new Uint8Array(0);
  }

  push(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;

    const frames = [];
    for (;;) {
      let start = -1;
      for (let i = 0; i + 1 < this.buf.length; i++) {
        if (this.buf[i] === 0xab && this.buf[i + 1] === 0xcd) {
          start = i;
          break;
        }
      }
      if (start < 0) {
        if (this.buf.length > 1) this.buf = this.buf.slice(-1);
        break;
      }
      if (start > 0) this.buf = this.buf.slice(start);
      if (this.buf.length < 4) break;

      const len = this.buf[2] | (this.buf[3] << 8);
      if (len > 4096) {
        this.buf = this.buf.slice(2);
        continue;
      }
      const total = len + 8;
      if (this.buf.length < total) break;

      const frame = decodeFrame(this.buf.slice(0, total));
      this.buf = this.buf.slice(total);
      if (frame) frames.push(frame);
    }

    if (this.buf.length > 8192) this.buf = this.buf.slice(-1024);
    return frames;
  }
}

export function isBeacon(payload) {
  return payload.length >= 8 && payload[0] === 0x18 && payload[1] === 0x05;
}

export function parseBeacon(payload) {
  let version = "";
  for (let i = 0x14; i < payload.length; i++) {
    const c = payload[i];
    if (c >= 0x20 && c <= 0x7e) version += String.fromCharCode(c);
    else break;
  }
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    const ascii = Array.from(payload, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : " ")).join("");
    const match = ascii.match(/(\d{1,2}\.\d{2}\.\d{2})/);
    version = match ? match[1] : "";
  }
  const major = version ? Number.parseInt(version.split(".")[0], 10) : null;
  return { version, major };
}

export function bootloaderSupported(major) {
  return major >= 2 && major <= 4;
}

export function describeBootloader(major) {
  if (major === null) return "Version not reported";
  if (major >= 2 && major <= 4) return "DP32G030 · supported";
  if (major === 1) return "PY32F030 · V2/K6 V2, not supported";
  if (major === 5) return "Encrypted bootloader, not supported";
  if (major >= 7) return "PY32F071 · V3/K1, not supported";
  return "Unknown bootloader family";
}

/* ---------- Web Serial link ---------- */

export class SerialLink {
  constructor(port) {
    this.port = port;
    this.kind = "usb";
    this.reader = null;
    this.writer = null;
    this.closing = false;
    this.opened = false;
    this.closed = false;
    this.pump = null;
    this.dataHandlers = new Set();
    this.closeHandlers = new Set();
  }

  getInfo() {
    const info = this.port.getInfo ? this.port.getInfo() : {};
    return { vendorId: info.usbVendorId ?? null, productId: info.usbProductId ?? null };
  }

  onData(fn) {
    this.dataHandlers.add(fn);
    return () => this.dataHandlers.delete(fn);
  }

  onClose(fn) {
    this.closeHandlers.add(fn);
    return () => this.closeHandlers.delete(fn);
  }

  async open() {
    await this.port.open({
      baudRate: K5_BAUD,
      dataBits: 8,
      stopBits: 1,
      parity: "none",
      flowControl: "none",
    });
    this.opened = true;
    this.pump = this._readLoop();
  }

  async _readLoop() {
    try {
      this.reader = this.port.readable.getReader();
      while (!this.closing) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length) {
          for (const fn of this.dataHandlers) fn(value);
        }
      }
    } catch (error) {
      if (!this.closing) this._finish(error);
    } finally {
      try { this.reader?.releaseLock(); } catch { /* already released */ }
      this.reader = null;
      if (!this.closing) this._finish();
    }
  }

  _finish(error = null) {
    if (this.closed) return;
    this.closed = true;
    for (const fn of this.closeHandlers) fn(error);
  }

  async write(bytes) {
    if (!this.port.writable) throw new Error("Serial port is not writable");
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      try { writer.releaseLock(); } catch { /* already released */ }
    }
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    try { await this.reader?.cancel(); } catch { /* reader may already be gone */ }
    try { await this.pump; } catch { /* handled in loop */ }
    try { await this.port.close(); } catch { /* port may already be gone */ }
    this._finish();
  }
}

/* ---------- Virtual bootloader ---------- */

export class MockLink {
  constructor({ version = "2.00.06", latency = 38 } = {}) {
    this.kind = "virtual";
    this.version = version;
    this.latency = latency;
    this.opened = false;
    this.closed = false;
    this.timer = null;
    this.dataHandlers = new Set();
    this.closeHandlers = new Set();
    this.flash = new Uint8Array(K5_MAX_FLASH);
    this.flash.fill(0xff);
    this.blocks = 0;
    this.maxAddr = 0;
    this.parser = new FrameParser();
  }

  getInfo() {
    return { vendorId: null, productId: null };
  }

  onData(fn) {
    this.dataHandlers.add(fn);
    return () => this.dataHandlers.delete(fn);
  }

  onClose(fn) {
    this.closeHandlers.add(fn);
    return () => this.closeHandlers.delete(fn);
  }

  _emit(bytes) {
    for (const fn of this.dataHandlers) fn(bytes);
  }

  _beaconPayload() {
    const payload = new Uint8Array(36);
    payload.set([
      0x18, 0x05, 0x20, 0x00, 0x01, 0x02, 0x02, 0x06,
      0x1c, 0x53, 0x50, 0x4a, 0x37, 0x47, 0xff, 0x0f,
      0x8c, 0x00, 0x53, 0x00,
    ]);
    const version = new TextEncoder().encode(this.version);
    payload.set(version.slice(0, 11), 0x14);
    payload[0x23] = 0x20;
    return payload;
  }

  _send(payload, delay = 0) {
    setTimeout(() => {
      if (!this.closed) this._emit(encodeFrame(payload, { radio: true }));
    }, delay);
  }

  async open() {
    this.opened = true;
    setTimeout(() => this._send(this._beaconPayload()), 180);
    this.timer = setInterval(() => this._send(this._beaconPayload()), 900);
  }

  async write(bytes) {
    const payload = decodeFrame(bytes);
    if (!payload) return;

    if (payload[0] === 0x30) {
      this._send(this._beaconPayload(), 80);
      return;
    }

    if (payload[0] === 0x19) {
      const hi = payload[8];
      const lo = payload[9];
      const offset = (hi << 8) | lo;
      const maxAddr = payload[10] << 8;
      const len = payload[12] | (payload[13] << 8);
      this.maxAddr = maxAddr;

      if (offset + 0x100 <= this.flash.length && len > 0 && len <= 0x100) {
        this.flash.set(payload.slice(16, 16 + 0x100), offset);
        this.blocks += 1;
      }

      const ack = new Uint8Array([
        0x1a, 0x05, 0x08, 0x00, 0x8a, 0x8d, 0x9f, 0x1d,
        hi, lo, 0x00, 0x00,
      ]);
      this._send(ack, this.latency);
    }
  }

  verify(source) {
    if (!this.maxAddr) return false;
    for (let i = 0; i < source.length; i++) {
      if (this.flash[i] !== source[i]) return false;
    }
    for (let i = source.length; i < this.maxAddr; i++) {
      if (this.flash[i] !== 0x00) return false;
    }
    return true;
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const fn of this.closeHandlers) fn(null);
  }
}

/* ---------- protocol session ---------- */

export class K5Session {
  constructor(link, { onLog = () => {}, onBeacon = () => {}, onFrame = () => {} } = {}) {
    this.link = link;
    this.onLog = onLog;
    this.onBeacon = onBeacon;
    this.onFrame = onFrame;
    this.parser = new FrameParser();
    this.queue = [];
    this.waiters = new Set();
    this.inboundSeq = 0;
    this.inboundWaiters = new Set();
    this.beacon = null;
    this.normal = null;
    this.disposed = false;

    this.unsubscribe = link.onData((chunk) => this._ingest(chunk));
  }

  _ingest(chunk) {
    if (this.disposed) return;
    for (const payload of this.parser.push(chunk)) {
      this.inboundSeq += 1;
      this.onFrame(payload);
      if (isBeacon(payload)) {
        const beacon = parseBeacon(payload);
        if (!this.beacon || this.beacon.version !== beacon.version) {
          this.beacon = beacon;
          this.onBeacon(beacon);
        }
        this._wakeInbound();
        continue;
      }
      this.queue.push(payload);
      if (this.queue.length > 32) this.queue.shift();
      this._wake();
      this._wakeInbound();
    }
  }

  _wakeInbound() {
    for (const waiter of [...this.inboundWaiters]) {
      if (this.inboundSeq <= waiter.after) continue;
      this.inboundWaiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  waitForInbound(after, timeout = 5000) {
    if (this.inboundSeq > after) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        after,
        resolve,
        timer: setTimeout(() => {
          this.inboundWaiters.delete(waiter);
          reject(new Error("Radio did not answer the version message"));
        }, timeout),
      };
      this.inboundWaiters.add(waiter);
    });
  }

  _wake() {
    for (const waiter of [...this.waiters]) {
      const index = this.queue.findIndex(waiter.predicate);
      if (index < 0) continue;
      const [payload] = this.queue.splice(index, 1);
      this.waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(payload);
    }
  }

  waitFor(predicate, timeout = 6000) {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);

    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error("Radio did not respond in time"));
        }, timeout),
      };
      this.waiters.add(waiter);
    });
  }

  async send(payload) {
    await this.link.write(encodeFrame(payload));
  }

  async hello() {
    await this.send(HELLO);
    return this.waitFor(() => true, 1600).catch(() => null);
  }

  async flash(bytes, { onStage = () => {}, onProgress = () => {} } = {}) {
    if (!this.beacon) throw new Error("Radio is not in bootloader mode");
    if (!bootloaderSupported(this.beacon.major)) {
      throw new Error(`Bootloader ${this.beacon.version} is not supported by this flasher`);
    }
    if (bytes.length < K5_MIN_RAW || bytes.length > K5_MAX_FLASH) {
      throw new Error("Firmware size is outside the raw UV-K5 range");
    }

    const maxAddr = Math.ceil(bytes.length / K5_BLOCK) * K5_BLOCK;
    const totalBlocks = maxAddr / K5_BLOCK;
    if (maxAddr > K5_MAX_FLASH) throw new Error("Firmware exceeds the 0xF000 flash limit");

    onStage("version");
    const version = new Uint8Array(20);
    version.set([0x30, 0x05, 0x10, 0x00]);
    const tag = "*.01.23";
    for (let i = 0; i < tag.length; i++) version[4 + i] = tag.charCodeAt(i);
    const inbound = this.inboundSeq;
    await this.send(version);
    try {
      await this.waitForInbound(inbound, 10000);
    } catch {
      throw new Error("Radio did not acknowledge the image version. Check the cable and try again.");
    }

    onStage("writing");
    const started = performance.now();

    for (let block = 0; block < totalBlocks; block++) {
      const offset = block * K5_BLOCK;
      const length = Math.min(K5_BLOCK, bytes.length - offset);

      // The bootloader always expects a full 256-byte payload; the tail is zero-padded.
      const payload = new Uint8Array(16 + K5_BLOCK);
      payload.set([0x19, 0x05, 0x0c, 0x01, 0x8a, 0x8d, 0x9f, 0x1d]);
      payload[8] = (offset >> 8) & 0xff;
      payload[9] = offset & 0xff;
      payload[10] = (maxAddr >> 8) & 0xff;
      payload[11] = 0x00;
      payload[12] = length & 0xff;
      payload[13] = (length >> 8) & 0xff;
      payload[14] = 0x00;
      payload[15] = 0x00;
      payload.set(bytes.subarray(offset, offset + length), 16);

      await this.send(payload);
      const addressHi = payload[8];
      const addressLo = payload[9];

      try {
        await this.waitFor(
          (reply) => reply[0] === 0x1a && reply.length >= 10 && reply[8] === addressHi && reply[9] === addressLo,
          8000,
        );
      } catch {
        throw new Error(`No write confirmation for block 0x${offset.toString(16).padStart(4, "0")}`);
      }

      onProgress({
        block: block + 1,
        total: totalBlocks,
        offset,
        written: Math.min((block + 1) * K5_BLOCK, bytes.length),
        size: bytes.length,
        elapsed: performance.now() - started,
      });
    }

    onStage("complete");
  }

  dispose() {
    this.disposed = true;
    this.unsubscribe?.();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("Session closed"));
    }
    this.waiters.clear();
    for (const waiter of this.inboundWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("Session closed"));
    }
    this.inboundWaiters.clear();
    this.queue.length = 0;
  }
}

export function parseNormalVersion(payload) {
  if (!payload || isBeacon(payload)) return "";
  let text = "";
  for (let i = 4; i < payload.length && text.length < 16; i++) {
    const c = payload[i];
    if (c >= 0x20 && c <= 0x7e) text += String.fromCharCode(c);
    else if (text) break;
  }
  return text.trim();
}

