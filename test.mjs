// Run: node test.mjs
import assert from "node:assert/strict";
import { buildCommand, parseWeightPacket, xorChecksum, ShotDetector, DoseTracker, COMMANDS, MODES } from "./protocol.js";

// Command checksum: 03 0A 01 00 00 -> 03^0A^01 = 08
assert.deepEqual(Array.from(buildCommand(COMMANDS.tare)), [0x03, 0x0a, 0x01, 0x00, 0x00, 0x08]);
// Tare and start: 03^0A^07 = 0E
assert.equal(buildCommand(COMMANDS.tareAndStart)[5], 0x0e);

// Mode commands: same bytes as the Bookoo app log.
assert.deepEqual(Array.from(buildCommand(COMMANDS.setMode, MODES.flowRate)), [3, 10, 12, 0, 0, 5]);
assert.deepEqual(Array.from(buildCommand(COMMANDS.setMode, MODES.timer)), [3, 10, 12, 1, 0, 4]);
assert.deepEqual(Array.from(buildCommand(COMMANDS.setMode, MODES.auto)), [3, 10, 12, 2, 0, 7]);
assert.deepEqual(Array.from(buildCommand(COMMANDS.setMode, MODES.singleWeight)), [3, 10, 12, 5, 0, 0]);

function packet({ ms = 0, weight = 0, flow = 0, battery = 80, wSign = 0x2b, fSign = 0x2b } = {}) {
  const b = new Uint8Array(20);
  b[0] = 0x03; b[1] = 0x0b;
  b[2] = (ms >> 16) & 0xff; b[3] = (ms >> 8) & 0xff; b[4] = ms & 0xff;
  b[5] = 0x01; b[6] = wSign;
  const w = Math.round(weight * 100);
  b[7] = (w >> 16) & 0xff; b[8] = (w >> 8) & 0xff; b[9] = w & 0xff;
  b[10] = fSign;
  const f = Math.round(flow * 100);
  b[11] = (f >> 8) & 0xff; b[12] = f & 0xff;
  b[13] = battery;
  b[19] = xorChecksum(b.slice(0, 19));
  return b;
}

const p = parseWeightPacket(packet({ ms: 27500, weight: 36.4, flow: 1.25, battery: 77 }));
assert.equal(p.checksumOk, true);
assert.equal(p.seconds, 27.5);
assert.equal(p.weight, 36.4);
assert.equal(p.flow, 1.25);
assert.equal(p.battery, 77);

const neg = parseWeightPacket(packet({ weight: 0.5, wSign: 0x2d }));
assert.equal(neg.weight, -0.5);

const bad = packet({ weight: 10 }); bad[19] ^= 0xff;
assert.equal(parseWeightPacket(bad).checksumOk, false);
assert.equal(parseWeightPacket(new Uint8Array(19)), null);
assert.equal(parseWeightPacket(new Uint8Array(20)), null); // header 00 00

// Shot detector: 10 packets per second. Idle, run 28 s, then 2.5 s still.
const d = new ShotDetector();
const events = [];
let now = 0;
const feed = (ms, weight) => { const e = d.push(parseWeightPacket(packet({ ms, weight })), now); if (e) events.push(e); now += 100; };
for (let i = 0; i < 20; i++) feed(0, 18.0);              // idle, timer 0
for (let i = 1; i <= 280; i++) feed(i * 100, 18 + i * 0.13); // running 28 s
const endW = 18 + 280 * 0.13;
for (let i = 0; i < 30; i++) feed(28000, endW);           // still 3 s
assert.equal(events.length, 2);
assert.equal(events[0].type, "start");
assert.equal(events[1].type, "end");
assert.equal(events[1].timerSeconds, 28);
assert.equal(events[1].seconds, 27.9); // 0.13 g per packet: 27.9 s is the first within 0.2 g
assert.ok(Math.abs(events[1].weight - endW) < 0.01);

// A short timer blip under minShotSeconds gives "short", not "end".
const d2 = new ShotDetector(); const ev2 = []; now = 0;
const feed2 = (ms, w) => { const e = d2.push(parseWeightPacket(packet({ ms, weight: w })), now); if (e) ev2.push(e); now += 100; };
for (let i = 0; i < 5; i++) feed2(0, 5);
for (let i = 1; i <= 10; i++) feed2(i * 100, 5);
for (let i = 0; i < 30; i++) feed2(1000, 5);
assert.deepEqual(ev2.map((e) => e.type), ["start", "short"]);

// Auto mode ends with the scale reporting time 0 while it flashes the result.
// Shot time must come from the last running timer value (14.2 s), not from 0.
{
  const d3 = new ShotDetector(); const ev3 = []; now = 0;
  const f3 = (ms, w) => { const e = d3.push(parseWeightPacket(packet({ ms, weight: w })), now); if (e) ev3.push(e); now += 100; };
  for (let i = 0; i < 10; i++) f3(0, 0);
  for (let i = 1; i <= 142; i++) f3(i * 100, i * 1.2);          // 14.2 s, ends near 170.4 g
  for (let i = 0; i < 40; i++) f3(0, 170.4 + (i < 5 ? i * 0.05 : 0.2)); // reset to 0, small drip, then still
  assert.deepEqual(ev3.map((e) => e.type), ["start", "end"]);
  assert.equal(ev3[1].seconds, 14.2);
  assert.ok(Math.abs(ev3[1].weight - 170.4) < 0.01);
}

// Frozen timer: weight still moving by more than 0.1 g delays the end.
{
  const d4 = new ShotDetector(); const ev4 = []; now = 0;
  const f4 = (ms, w) => { const e = d4.push(parseWeightPacket(packet({ ms, weight: w })), now); if (e) ev4.push(e); now += 100; };
  for (let i = 0; i < 5; i++) f4(0, 0);
  for (let i = 1; i <= 100; i++) f4(i * 100, i * 0.3);
  for (let i = 0; i < 30; i++) f4(10000, 30 + i * 0.3);         // keeps rising 3 s: no end yet
  assert.equal(ev4.filter((e) => e.type === "end").length, 0);
  for (let i = 0; i < 30; i++) f4(10000, 38.7);                 // then settles
  assert.equal(ev4.filter((e) => e.type === "end").length, 1);
}

// Timer rising again during the settle cancels it. A second shot after a reset still starts and ends.
{
  const d5 = new ShotDetector(); const ev5 = []; now = 0;
  const f5 = (ms, w) => { const e = d5.push(parseWeightPacket(packet({ ms, weight: w })), now); if (e) ev5.push(e); now += 100; };
  for (let i = 0; i < 5; i++) f5(0, 0);
  for (let i = 1; i <= 80; i++) f5(i * 100, i * 0.4);           // 8 s
  for (let i = 0; i < 10; i++) f5(8000, 32);                    // frozen 1 s, under the hold
  for (let i = 81; i <= 120; i++) f5(i * 100, 32 + (i - 80) * 0.4); // timer rises again to 12 s
  for (let i = 0; i < 30; i++) f5(0, 48);                       // reset to 0, still
  for (let i = 1; i <= 70; i++) f5(i * 100, i * 0.5);           // second shot, 7 s
  for (let i = 0; i < 30; i++) f5(0, 35);
  assert.deepEqual(ev5.map((e) => e.type), ["start", "end", "start", "end"]);
  assert.equal(ev5[1].seconds, 12);
  assert.equal(ev5[3].seconds, 7);
}

// No events while the scale is in weight mode (timer stays 0).
{
  const d6 = new ShotDetector(); now = 0; let any = false;
  for (let i = 0; i < 300; i++) { if (d6.push(parseWeightPacket(packet({ ms: 0, weight: i * 0.2 })), now)) any = true; now += 100; }
  assert.equal(any, false);
}

// Real scale, auto mode, 2026-12-29: end of a water pour, sampled every 0.5 s [timer s, weight g].
// The scale reports 0 s and 0 g after the stop with the glass still in place.
{
  const real = [[0, 0], [1.1, 3.7], [5.5, 46.7], [10, 90.5], [13.9, 125.7], [14.5, 131.6], [15, 136.6], [15.6, 138.3], [16.1, 138.3], [0, 0], [0, 0]];
  const d7 = new ShotDetector(); const ev7 = []; now = 0;
  for (const [s, w] of real) { const e = d7.push(parseWeightPacket(packet({ ms: Math.round(s * 1000), weight: w })), now); if (e) ev7.push(e); now += 500; }
  assert.deepEqual(ev7[1], { type: "end", seconds: 15.6, weight: 138.3, timerSeconds: 16.1 });
  assert.equal(ev7.length, 2);
}

// Packets stop for more than 2 s: incomplete, and the rest of that shot gives no event. The next shot works.
for (const resumeRunning of [false, true]) {
  const d8 = new ShotDetector(); const ev8 = []; now = 0;
  const f8 = (ms, w) => { const e = d8.push(parseWeightPacket(packet({ ms, weight: w })), now); if (e) ev8.push(e); now += 100; };
  f8(0, 0);
  for (let i = 1; i <= 98; i++) f8(i * 100, i * 0.8);
  now += 5000;
  if (resumeRunning) for (let i = 150; i <= 200; i++) f8(i * 100, i * 0.8);
  for (let i = 0; i < 30; i++) f8(0, 0);
  assert.deepEqual(ev8.map((e) => e.type), ["start", "incomplete"]);
  for (let i = 1; i <= 80; i++) f8(i * 100, i * 0.5);
  f8(0, 0);
  assert.deepEqual(ev8.map((e) => e.type), ["start", "incomplete", "start", "end"]);
}

// A packet with a bad checksum has no effect on the result.
{
  const d9 = new ShotDetector(); const ev9 = []; now = 0;
  const f9 = (b) => { const e = d9.push(parseWeightPacket(b), now); if (e) ev9.push(e); now += 100; };
  f9(packet());
  for (let i = 1; i <= 100; i++) f9(packet({ ms: i * 100, weight: i * 0.4 }));
  const corrupt = packet({ ms: 9000000, weight: 40 }); corrupt[19] ^= 0xff;
  f9(corrupt);
  f9(packet());
  assert.equal(ev9[1].timerSeconds, 10);
}

// Dose tracking. Each step is [weight, number of packets], 10 packets per second. Returns ready at the end.
function dose(steps, ms = 0) {
  const d = new DoseTracker(); let t = 0;
  for (const [w, n] of steps) for (let i = 0; i < n; i++) {
    d.push(parseWeightPacket(packet({ ms, weight: Math.abs(w), wSign: w < 0 ? 0x2d : 0x2b })), t);
    t += 100;
  }
  return d.ready;
}
const trim = [[60, 20], [0, 20], [9, 1], [18.2, 10], [17.6, 10], [17.4, 10], [17.5, 10]];
assert.equal(dose(trim), 17.5);                                     // cup on the scale
assert.equal(dose([...trim, [-60, 200]]), 17.5);                    // lifted for 20 s
assert.equal(dose([...trim, [17.6, 3]]), null);                     // changed, not steady yet
assert.equal(dose([...trim, [22, 3], [8.3, 1], [-60, 10]]), 17.5);  // touched just before the lift
assert.equal(dose([...trim, [-60, 100], [17.2, 10]]), 17.2);        // lifted, trimmed, put back
assert.equal(dose([...trim, [-60, 20], [0, 50]]), 17.5);            // empty cup put back
assert.equal(dose([...trim, [0, 10]]), null);                       // zeroed with beans in the cup
assert.equal(dose([...trim, [0, 10], [-77.5, 10]]), null);
assert.equal(dose([[0, 10], [40.2, 10], [-60, 10]]), null);         // out of range
assert.equal(dose([[0, 10], [-60, 50]]), null);                     // empty cup lifted
assert.equal(dose(trim, 5000), null);                               // timer running
{
  // A packet gap keeps a lifted dose and drops one that was on the scale. capture() clears it.
  for (const [last, want] of [[-60, 17.5], [17.5, null]]) {
    const d = new DoseTracker(); let t = 0;
    const f = (w, n) => { for (let i = 0; i < n; i++) { d.push(parseWeightPacket(packet({ weight: Math.abs(w), wSign: w < 0 ? 0x2d : 0x2b })), t); t += 100; } };
    f(0, 10); f(17.5, 10); f(last, 5); t += 30000; f(last, 1);
    assert.equal(d.ready, want);
    if (want) { assert.equal(d.capture(), want); assert.equal(d.ready, null); }
  }
}

console.log("all tests passed");
