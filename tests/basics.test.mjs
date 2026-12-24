import test from "node:test";
import assert from "node:assert/strict";
import { BANDS, FFT, SPEED_OF_SOUND, lockDirect, makeProbe, readEchoes } from "../app/dsp.js";
import { SimRoom, random } from "../app/sim.js";

const FS = 48000;
const scanProbe = makeProbe({ fs: FS, n: 8192, ...BANDS.strong });
const watchProbe = makeProbe({ fs: FS, n: 4096, ...BANDS.quiet });

test("FFT round trip restores the signal", () => {
  const rand = random(3);
  const re = Float64Array.from({ length: 256 }, () => rand.normal());
  const im = new Float64Array(256);
  const before = Float64Array.from(re);
  const fft = new FFT(256);
  fft.transform(re, im);
  fft.transform(re, im, true);
  for (let i = 0; i < 256; i++) assert.ok(Math.abs(re[i] - before[i]) < 1e-9);
});

for (const [name, probe, tolerance] of [["strong", scanProbe, 0.02], ["quiet", watchProbe, 0.03]]) {
  test(`${name} sweep: a single wall is measured within ${tolerance * 100} cm`, () => {
    for (const distance of [0.8, 1.7, 3.2, 5.0]) {
      const delay = Math.round(((2 * distance - 0.1) / SPEED_OF_SOUND) * FS);
      const frame = new Float32Array(probe.n);
      for (let i = 0; i < probe.n; i++) {
        frame[(i + 700) % probe.n] += 0.5 * probe.samples[i];
        frame[(i + 700 + delay) % probe.n] += 0.05 * probe.samples[i];
      }
      const profile = readEchoes(probe, frame);
      const lock = lockDirect(profile);
      assert.equal(lock.index, 700);
      let best = 0;
      let at = 0;
      for (let s = 60; s < 2400; s++) {
        const i = (700 + s) % probe.n;
        const m = Math.hypot(profile.re[i], profile.im[i]);
        if (m > best) { best = m; at = s; }
      }
      const measured = ((at / FS) * SPEED_OF_SOUND + 0.1) / 2;
      assert.ok(Math.abs(measured - distance) < tolerance, `${measured} vs ${distance}`);
    }
  });
}

test("noise only: the app can tell there is no usable signal", () => {
  const rand = random(9);
  const frame = Float32Array.from({ length: 4096 }, () => 0.01 * rand.normal());
  const noise = lockDirect(readEchoes(watchProbe, frame)).prominence;
  const real = lockDirect(readEchoes(watchProbe, new SimRoom({ width: 5, depth: 4.5, seed: 2 }).record(watchProbe, { x: 0.6, y: 2, z: 0.8 }))).prominence;
  assert.ok(noise < 8 && real > 16, `noise ${noise}, real ${real}`);
});
