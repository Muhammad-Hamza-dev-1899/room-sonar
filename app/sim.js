// A simulated box-shaped room. Produces what the microphone would record, for
// the tests and for the app's demo mode. Includes the things that make real
// rooms hard: repeated wall bounces, echoes of people off walls, reverberation,
// uneven speaker response, unknown latency and mic noise.

import { SPEED_OF_SOUND, FFT } from "./dsp.js";

export function random(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return next;
}

export class SimRoom {
  // Lengths in metres, origin in one corner. objects and people:
  // { x, y, z, size } where a person's x and y may be functions of time.
  constructor({
    width, depth, height = 2.6, reflect = 0.7, objects = [], people = [],
    noise = 0.002, reverb = 0.02, latency = 1234.5, gap = 0.1, seed = 1,
  }) {
    Object.assign(this, { width, depth, height, reflect, objects, people, noise, reverb, latency, gap });
    this.rand = random(seed);
    this.colour = Array.from({ length: 12 }, () => 10 ** ((this.rand() * 12 - 9) / 20));
    this.tailSeed = seed * 7919;
  }

  paths(pos, t) {
    const { width: W, depth: D, height: H, reflect } = this;
    const out = [];
    const images = (x, L) => {
      const list = [];
      for (let m = -2; m <= 2; m++) for (const p of [0, 1]) {
        list.push({ at: (1 - 2 * p) * x + 2 * m * L, bounces: Math.abs(m - p) + Math.abs(m) });
      }
      return list;
    };
    for (const ix of images(pos.x, W)) for (const iy of images(pos.y, D)) for (const iz of images(pos.z, H)) {
      const bounces = ix.bounces + iy.bounces + iz.bounces;
      if (bounces > 3) continue;
      const length = bounces ? Math.hypot(ix.at - pos.x, iy.at - pos.y, iz.at - pos.z) : this.gap;
      out.push({ length, gain: reflect ** bounces / Math.max(length, 0.05) });
    }
    const value = (v) => (typeof v === "function" ? v(t) : v);
    for (const thing of [...this.objects, ...this.people]) {
      const x = value(thing.x);
      const y = value(thing.y);
      const z = thing.z ?? 1.1;
      const direct = Math.max(0.2, Math.hypot(x - pos.x, y - pos.y, z - pos.z));
      out.push({ length: 2 * direct, gain: thing.size / direct ** 2 });
      const mirrored = [[-x, y, z], [2 * W - x, y, z], [x, -y, z], [x, 2 * D - y, z], [x, y, -z], [x, y, 2 * H - z]];
      for (const [mx, my, mz] of mirrored) {
        const via = Math.hypot(mx - pos.x, my - pos.y, mz - pos.z);
        out.push({ length: direct + via, gain: (1.4 * thing.size * reflect) / (direct * via) });
      }
    }
    return out;
  }

  // One recorded period with the device at pos. freshTail: true when the device
  // moves between readings, since late reverberation then changes too.
  record(probe, pos, t = 0, { freshTail = false } = {}) {
    const { fs, n, k0, count, xr, xi } = probe;
    const hr = new Float64Array(count);
    const hi = new Float64Array(count);
    for (const { length, gain } of this.paths(pos, t)) {
      const delay = (length / SPEED_OF_SOUND) * fs + this.latency;
      const step = (-2 * Math.PI * delay) / n;
      let cr = gain * Math.cos(step * k0);
      let ci = gain * Math.sin(step * k0);
      const sr = Math.cos(step);
      const si = Math.sin(step);
      for (let i = 0; i < count; i++) {
        hr[i] += cr;
        hi[i] += ci;
        const next = cr * sr - ci * si;
        ci = cr * si + ci * sr;
        cr = next;
      }
    }
    const tail = this.tail(probe, freshTail);
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < count; i++) {
      const c = (i / count) * (this.colour.length - 1);
      const j = Math.floor(c);
      const tone = this.colour[j] + (c - j) * (this.colour[j + 1] - this.colour[j]);
      const ar = tone * (hr[i] + tail.re[k0 + i]);
      const ai = tone * (hi[i] + tail.im[k0 + i]);
      re[k0 + i] = ar * xr[i] - ai * xi[i];
      im[k0 + i] = ar * xi[i] + ai * xr[i];
    }
    probe.fft.transform(re, im, true);
    // Scale so the direct sound is around 0.2 of full scale.
    const scale = (0.2 * this.gap * n) / Math.sqrt(count * 2);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = re[i] * scale + this.noise * this.rand.normal();
    return out;
  }

  tail(probe, fresh) {
    if (!fresh && this.savedTail?.n === probe.n) return this.savedTail;
    const { n, fs } = probe;
    const rand = fresh ? this.rand : random(this.tailSeed);
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    const start = Math.round(0.012 * fs);
    for (let i = start; i < n; i++) {
      re[Math.floor((i + this.latency) % n)] = this.reverb * rand.normal() * Math.exp(-(i - start) / (0.05 * fs));
    }
    new FFT(n).transform(re, im);
    const tail = { n, re, im };
    if (!fresh) this.savedTail = tail;
    return tail;
  }
}
