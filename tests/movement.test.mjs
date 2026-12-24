import test from "node:test";
import assert from "node:assert/strict";
import { BANDS, MotionWatcher, makeProbe } from "../app/dsp.js";
import { SimRoom } from "../app/sim.js";

const FS = 48000;
const probe = makeProbe({ fs: FS, n: 4096, ...BANDS.quiet });

function watch(room, pos, seconds) {
  const watcher = new MotionWatcher(probe);
  const results = [];
  for (let i = 0; i < seconds / watcher.frameSeconds; i++) {
    results.push(watcher.push(room.record(probe, pos, i * watcher.frameSeconds)));
  }
  return results;
}

const share = (list, fn) => list.filter(fn).length / list.length;

const walker = (x, y, reach, speed, phase = 0) => ({
  x: (t) => x + reach * Math.sin((speed / reach) * t + phase),
  y: (t) => y + 0.3 * Math.cos((speed / reach) * 0.7 * t + phase),
  size: 0.15,
});
const base = { width: 5, depth: 4.5, objects: [{ x: 4, y: 1, size: 0.3 }] };
const desk = { x: 0.6, y: 2, z: 0.8 };

test("still room: nobody reported", () => {
  const out = watch(new SimRoom({ ...base, seed: 2 }), desk, 15).filter((r) => !r.settling);
  assert.ok(share(out, (r) => !r.mover) > 0.98);
});

test("a person walking is noticed, at about the right distance", (t) => {
  const person = walker(2.4, 2.2, 0.8, 0.7);
  const room = new SimRoom({ ...base, people: [person], seed: 3 });
  let seen = 0;
  let close = 0;
  let total = 0;
  watch(room, desk, 20).forEach((r, i) => {
    const time = (i * 4096) / FS;
    if (time < 3) return;
    total++;
    if (!r.mover) return;
    seen++;
    const truth = Math.hypot(person.x(time) - desk.x, person.y(time) - desk.y, 1.1 - desk.z);
    if (Math.abs(r.mover.distance - truth) < 0.4) close++;
  });
  t.diagnostic(`noticed ${(seen / total).toFixed(2)} of the time, distance right ${(close / seen).toFixed(2)}`);
  assert.ok(seen / total > 0.9);
  assert.ok(close / seen > 0.8);
});

test("goes quiet again after the person stops", () => {
  const moving = walker(2.2, 2.2, 0.6, 0.7);
  const person = { size: 0.15, x: (t) => moving.x(Math.min(t, 8)), y: (t) => moving.y(Math.min(t, 8)) };
  const out = watch(new SimRoom({ ...base, people: [person], seed: 5 }), desk, 16);
  const at = (from, to) => out.slice(Math.round((from * FS) / 4096), Math.round((to * FS) / 4096));
  assert.ok(share(at(3, 8), (r) => r.mover) > 0.8);
  assert.ok(share(at(11, 16), (r) => !r.mover) > 0.9);
});
