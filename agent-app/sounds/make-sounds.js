"use strict";
// Writes the sounds of the app's windows (« nouveau prospect », « c'est l'heure de rappeler », « vous a réécrit »), next to this file:
//   nouveau-prospect.wav  a cash-register kind of "ka-ching" (a clack, two bell strikes, coin pings)
//   bravo.wav             four rising bell notes, when she answers « Appeler maintenant »
//   rappel.wav            a two-note chime, twice (a callback whose time has come)
//   message.wav           two soft notes that rise (a prospect who writes again)
// All are made here from plain maths: no recording of anybody's is used. Run again only to
// change them:  node agent-app/sounds/make-sounds.js
const fs = require("fs");
const path = require("path");
const RATE = 44100;

function sound(seconds, draw) {
  const n = Math.round(RATE * seconds);
  const out = new Float64Array(n);
  let seed = 20261216;
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };
  const add = (start, length, fn) => { const from = Math.round(start * RATE); for (let i = 0; i < Math.round(length * RATE) && from + i < n; i += 1) out[from + i] += fn(i / RATE); };
  // a struck bell: a few partials, the high ones dying first
  const bell = (start, f0, amp, length) => add(start, length, (t) => {
    const attack = Math.min(1, t / 0.002);
    return attack * amp * [[1, 1, 0.36], [2.0, 0.5, 0.26], [2.76, 0.34, 0.19], [4.07, 0.2, 0.12], [5.2, 0.11, 0.08]]
      .reduce((sum, [ratio, level, tau]) => sum + level * Math.sin(2 * Math.PI * f0 * ratio * t) * Math.exp(-t / (tau * length / 1.1)), 0);
  });
  draw({ add, bell, noise });
  let peak = 0;
  for (let i = 0; i < n; i += 1) peak = Math.max(peak, Math.abs(out[i]));
  const fade = Math.round(0.03 * RATE);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) data.writeInt16LE(Math.round((out[i] / peak) * 0.86 * 32767 * (i > n - fade ? (n - i) / fade : 1)), i * 2);
  const head = Buffer.alloc(44); // PCM, 16 bits, mono
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const kaChing = sound(1.35, ({ add, bell, noise }) => {
  add(0, 0.09, (t) => noise() * Math.exp(-t / 0.011) * 0.42 + Math.sin(2 * Math.PI * 175 * t) * Math.exp(-t / 0.028) * 0.5); // the drawer's clack
  bell(0.035, 1318.51, 0.5, 0.5);  // "ka"
  bell(0.165, 2093.0, 0.72, 1.15); // "ching"
  [[0.31, 4186.0], [0.375, 4698.6], [0.45, 5274.0], [0.54, 4698.6]].forEach(([start, f]) => add(start, 0.25, (t) => 0.11 * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.06))); // coins
});
const bravo = sound(0.95, ({ bell }) => {
  [[0, 1046.5, 0.5], [0.085, 1318.51, 0.55], [0.17, 1567.98, 0.6], [0.255, 2093.0, 0.8]].forEach(([start, f, amp]) => bell(start, f, amp, 0.95 - start)); // do mi sol do
});
// "ding-dong", then once more, softer: a clock that reminds, not a sale.
const rappel = sound(2.1, ({ bell }) => {
  [[0, 1318.51, 0.7, 0.9], [0.32, 1046.5, 0.78, 1.0], [0.98, 1318.51, 0.42, 0.7], [1.3, 1046.5, 0.5, 0.8]].forEach(([start, f, amp, length]) => bell(start, f, amp, length)); // mi do, mi do
});
// Short and soft: it says "somebody of yours is back", and never covers a voice.
const message = sound(0.75, ({ bell }) => { [[0, 783.99, 0.5, 0.5], [0.13, 1174.66, 0.62, 0.6]].forEach(([start, f, amp, length]) => bell(start, f, amp, length)); }); // sol ré
fs.writeFileSync(path.join(__dirname, "message.wav"), message);
fs.writeFileSync(path.join(__dirname, "nouveau-prospect.wav"), kaChing);
fs.writeFileSync(path.join(__dirname, "rappel.wav"), rappel);
fs.writeFileSync(path.join(__dirname, "bravo.wav"), bravo);
console.log("nouveau-prospect.wav", kaChing.length, "bytes | bravo.wav", bravo.length, "bytes | rappel.wav", rappel.length, "bytes | message.wav", message.length, "bytes");
