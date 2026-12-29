// BOOKOO Themis Mini BLE protocol helpers.
// Source: github.com/BooKooCode/OpenSource, bookoo_mini_scale/protocols.md

export const SERVICE_UUID = 0x0ffe;
export const WEIGHT_CHAR_UUID = 0xff11;
export const COMMAND_CHAR_UUID = 0xff12;

// Full 128-bit forms. Some WebKit-based BLE browsers do not accept short numeric UUIDs.
export const uuid128 = (n) => `0000${n.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb`;
export const SERVICE_UUID_128 = uuid128(SERVICE_UUID);
export const WEIGHT_CHAR_UUID_128 = uuid128(WEIGHT_CHAR_UUID);
export const COMMAND_CHAR_UUID_128 = uuid128(COMMAND_CHAR_UUID);

export const COMMANDS = {
  tare: 0x01,
  startTimer: 0x04,
  stopTimer: 0x05,
  resetTimer: 0x06,
  tareAndStart: 0x07,
  setMode: 0x0c,
};

// Values for setMode (first data byte). Not in the Mini protocol doc. Taken from the
// Bookoo app log on a Mini, 2026-12-29 (app 3.8.5).
export const MODES = { flowRate: 0x00, timer: 0x01, auto: 0x02, singleWeight: 0x05 };

// XOR of all bytes before the checksum byte.
export function xorChecksum(bytes) {
  let sum = 0;
  for (const b of bytes) sum ^= b;
  return sum & 0xff;
}

// Build a 6-byte command: 03 0A cmd d2 d3 checksum.
export function buildCommand(cmd, d2 = 0, d3 = 0) {
  const body = [0x03, 0x0a, cmd, d2, d3];
  return new Uint8Array([...body, xorChecksum(body)]);
}

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

// Sign byte meaning is not stated in the doc. ASCII '-' (0x2d) or 0x01 is treated as negative.
// The raw sign byte is returned so the page can show it.
function isNegative(signByte) {
  return signByte === 0x2d || signByte === 0x01;
}

// Parse one 20-byte weight packet. Returns null if length or header is wrong.
export function parseWeightPacket(bytes) {
  if (bytes.length !== 20) return null;
  if (bytes[0] !== 0x03 || bytes[1] !== 0x0b) return null;
  const checksumOk = xorChecksum(bytes.slice(0, 19)) === bytes[19];
  const ms = (bytes[2] << 16) | (bytes[3] << 8) | bytes[4];
  const weightRaw = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];
  const flowRaw = (bytes[11] << 8) | bytes[12];
  return {
    checksumOk,
    ms,
    seconds: ms / 1000,
    weightSignByte: bytes[6],
    weight: (isNegative(bytes[6]) ? -1 : 1) * (weightRaw / 100),
    flowSignByte: bytes[10],
    flow: (isNegative(bytes[10]) ? -1 : 1) * (flowRaw / 100),
    battery: bytes[13],
    standbyMin: ((bytes[14] << 8) | bytes[15]) / 10,
    beeper: bytes[16],
    smoothing: bytes[17],
  };
}

// Detects start and end of a shot from the packet stream.
//
// Verified on a real scale in auto mode (2026-12-29): the timer runs on for about
// 1 s after the flow stops. Then the scale tares itself and reports time 0 and
// weight 0 while its display holds the result. So the result must come from the
// packets before the timer goes to 0.
//
// Start: the timer value rises.
// End: the timer drops (auto mode), or it stays frozen while the weight stays
// within weightTolerance for holdMs (timer stopped by hand).
//
// push() returns null or one of these events:
//   start:      ms, weight
//   end:        seconds (end of flow), weight (yield), timerSeconds (last timer value)
//   short:      timerSeconds. The timer stopped before minShotSeconds.
//   incomplete: gapMs, timerSeconds. No packets for more than maxGapMs. No result.
// End of flow: the first packet from which the weight stays within flowTolerance of the yield.
// Times use the packet arrival clock passed in as nowMs.
export class ShotDetector {
  constructor({ holdMs = 2000, weightTolerance = 0.1, minShotSeconds = 5, maxGapMs = 2000, flowTolerance = 0.2 } = {}) {
    this.holdMs = holdMs;
    this.weightTolerance = weightTolerance;
    this.minShotSeconds = minShotSeconds;
    this.maxGapMs = maxGapMs;
    this.flowTolerance = flowTolerance;
    this.reset();
  }

  reset() {
    this.samples = null;     // [ms, weight] while the timer rises; null when no shot is running
    this.lastMs = null;
    this.lastNow = null;
    this.waitForDrop = false; // after a gap: ignore the rest of that shot
    this.settleSince = null;  // when the weight last became still with a frozen timer
    this.settleWeight = null;
  }

  // Returns an event object or null.
  push(packet, nowMs) {
    if (packet.checksumOk === false) return null;
    const gapMs = this.lastNow === null ? 0 : nowMs - this.lastNow;
    const rising = this.lastMs !== null && packet.ms > this.lastMs;
    const dropped = this.lastMs !== null && packet.ms < this.lastMs;
    this.lastMs = packet.ms;
    this.lastNow = nowMs;

    if (this.samples && gapMs > this.maxGapMs) {
      const timerSeconds = this.samples[this.samples.length - 1][0] / 1000;
      this.samples = null;
      this.waitForDrop = packet.ms !== 0;
      return { type: "incomplete", gapMs, timerSeconds };
    }
    if (this.waitForDrop) {
      if (dropped) this.waitForDrop = false;
      return null;
    }
    if (rising) {
      this.settleSince = null;
      if (this.samples) {
        this.samples.push([packet.ms, packet.weight]);
        return null;
      }
      this.samples = [[packet.ms, packet.weight]];
      return { type: "start", ms: packet.ms, weight: packet.weight };
    }
    if (!this.samples) return null;
    if (dropped) return this.finish();

    // Timer is frozen above 0.
    if (this.settleSince === null || Math.abs(packet.weight - this.settleWeight) > this.weightTolerance) {
      this.settleSince = nowMs;
      this.settleWeight = packet.weight;
      return null;
    }
    return nowMs - this.settleSince >= this.holdMs ? this.finish() : null;
  }

  finish() {
    const samples = this.samples;
    this.samples = null;
    this.settleSince = null;
    const [lastMs, weight] = samples[samples.length - 1];
    const timerSeconds = lastMs / 1000;
    if (timerSeconds < this.minShotSeconds) return { type: "short", timerSeconds };
    // Go back from the end to the first packet that is still at the yield weight.
    let i = samples.length - 1;
    while (i > 0 && Math.abs(samples[i - 1][1] - weight) <= this.flowTolerance) i--;
    return { type: "end", seconds: samples[i][0] / 1000, weight, timerSeconds };
  }
}

// Follows the bean dose in single weight mode: cup on, zero, fill, trim.
//
// ready is the dose that can be captured now, or null:
//   cup on the scale: the weight, if it was still for stableMs and is in the dose range
//   cup lifted: the last still weight before the lift. Lift: the weight falls below
//   -liftGrams, because the scale was zeroed with the cup on it.
// The page decides when the dose is final and calls capture().
export class DoseTracker {
  constructor({ stableMs = 500, minGrams = 5, maxGrams = 30, liftGrams = 5, maxGapMs = 2000 } = {}) {
    this.stableMs = stableMs;
    this.minGrams = minGrams;
    this.maxGrams = maxGrams;
    this.liftGrams = liftGrams;
    this.maxGapMs = maxGapMs;
    this.reset();
  }

  reset() {
    this.held = null;         // last still weight in the dose range
    this.lifted = false;      // the cup was lifted after held was set
    this.steady = false;      // the weight is still now
    this.stillWeight = null;
    this.stillSince = null;
    this.lastNow = null;
  }

  get ready() {
    return this.lifted || this.steady ? this.held : null;
  }

  // Returns the dose or null, and clears it.
  capture() {
    const weight = this.ready;
    if (weight !== null) this.reset();
    return weight;
  }

  push(packet, nowMs) {
    if (packet.checksumOk === false) return;
    if (packet.ms > 0) { this.reset(); return; } // a shot is running
    if (this.lastNow !== null && nowMs - this.lastNow > this.maxGapMs) {
      this.steady = false;
      this.stillSince = null;
      if (!this.lifted) this.held = null;
    }
    this.lastNow = nowMs;

    if (packet.weight < -this.liftGrams) {
      this.lifted = true;
      this.steady = false;
      this.stillSince = null;
      return;
    }
    // The scale resolution is 0.1 g, but some packets read 0.01 g low (28.09 for 28.1).
    if (this.stillSince === null || Math.abs(packet.weight - this.stillWeight) > 0.05) {
      this.stillSince = nowMs;
      this.stillWeight = packet.weight;
      this.steady = false;
    } else if (nowMs - this.stillSince >= this.stableMs) {
      this.steady = true;
      const w = Math.round(packet.weight * 10) / 10;
      if (w >= this.minGrams && w <= this.maxGrams) {
        this.held = w;
        this.lifted = false;
      } else if (!(this.lifted && w < this.minGrams)) {
        // Zeroed with beans in the cup, or out of range. An empty cup put back after
        // a lift keeps the dose, because the beans can be in the grinder already.
        this.held = null;
        this.lifted = false;
      }
    }
  }
}
