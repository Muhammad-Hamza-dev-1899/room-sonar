// Echo signal processing. Pure functions and classes, no browser APIs, so the
// same code runs in the app and in the Node tests.

export const SPEED_OF_SOUND = 343; // m/s at about 20 °C

export const BANDS = {
  strong: { f0: 2000, f1: 14000 }, // audible, sharp (about 3 cm)
  quiet: { f0: 17000, f1: 21000 }, // near-silent, softer (about 9 cm)
};

const TAU = 2 * Math.PI;

export class FFT {
  constructor(n) {
    if (n < 2 || (n & (n - 1)) !== 0) throw new Error("FFT size must be a power of two");
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((TAU * i) / n);
      this.sin[i] = Math.sin((TAU * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  transform(re, im, inverse = false) {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const stride = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * stride];
          const wi = inverse ? sin[k * stride] : -sin[k * stride];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

// One period of a sweep that loops without a click. Built in the frequency
// domain: flat level across the band, delay rising steadily with frequency.
export function makeProbe({ fs, n, f0, f1 }) {
  const k0 = Math.ceil((f0 * n) / fs);
  const k1 = Math.floor((Math.min(f1, fs * 0.48) * n) / fs);
  const count = k1 - k0 + 1;
  const xr = new Float64Array(count);
  const xi = new Float64Array(count);
  const edge = Math.max(4, Math.round(count * 0.05));
  const fft = new FFT(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < count; i++) {
    const phase = (-Math.PI * i * i) / count;
    const rim = Math.min(i, count - 1 - i);
    const level = rim < edge ? 0.5 - 0.5 * Math.cos((Math.PI * (rim + 1)) / (edge + 1)) : 1;
    xr[i] = level * Math.cos(phase);
    xi[i] = level * Math.sin(phase);
    re[k0 + i] = xr[i];
    im[k0 + i] = xi[i];
  }
  fft.transform(re, im, true);
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(re[i]));
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = re[i] / peak;
  return { fs, n, f0, f1, k0, count, xr, xi, samples, fft };
}

// Turns one recorded period into a complex echo profile: sample index = delay.
export function readEchoes(probe, frame) {
  const { n, k0, count, xr, xi, fft } = probe;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = frame[i];
  fft.transform(re, im);
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let i = 0; i < count; i++) {
    const k = k0 + i;
    const w = 0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / count);
    outRe[k] = w * (re[k] * xr[i] + im[k] * xi[i]);
    outIm[k] = w * (im[k] * xr[i] - re[k] * xi[i]);
  }
  fft.transform(outRe, outIm, true);
  return { re: outRe, im: outIm };
}

const magAt = (p, i) => Math.hypot(p.re[i], p.im[i]);

// The loudest arrival is sound going straight from speaker to mic. It marks
// time zero, so unknown audio latency cancels out.
export function lockDirect(profile, previous = null) {
  const n = profile.re.length;
  let best = 0;
  let bestMag = -1;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const m = magAt(profile, i);
    sum += m;
    if (m > bestMag) { bestMag = m; best = i; }
  }
  const prominence = bestMag / (sum / n + 1e-30);
  if (previous !== null && magAt(profile, previous) >= 0.6 * bestMag) {
    return { index: previous, level: magAt(profile, previous), prominence, moved: false };
  }
  return { index: best, level: bestMag, prominence, moved: previous !== null };
}

export class RangeGrid {
  constructor({ fs, maxRange = 8, step = 0.02, gap = 0.1 }) {
    this.step = step;
    this.bins = Math.round(maxRange / step);
    this.start = new Int32Array(this.bins);
    this.end = new Int32Array(this.bins);
    for (let b = 0; b < this.bins; b++) {
      const toSample = (d) => ((2 * d - gap) / SPEED_OF_SOUND) * fs;
      this.start[b] = Math.ceil(toSample(b * step));
      this.end[b] = Math.max(this.start[b] + 1, Math.ceil(toSample((b + 1) * step)));
    }
  }
  distance(b) { return (b + 0.5) * this.step; }
}

export function median(values) {
  const a = Float64Array.from(values).sort();
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---------------------------------------------------------------- movement

// Compares consecutive echo profiles. Walls and furniture cancel, moving
// bodies do not. One mic gives distance only, so results carry no direction.
export class MotionWatcher {
  constructor(probe, { maxRange = 6, gap = 0.1, minRange = 0.4, separation = 0.7 } = {}) {
    this.probe = probe;
    this.grid = new RangeGrid({ fs: probe.fs, maxRange, gap });
    this.minBin = Math.round(minRange / this.grid.step);
    this.separation = separation;
    this.frameSeconds = probe.n / probe.fs;
    this.reset();
  }

  reset() {
    this.direct = null;
    this.previous = null;
    this.power = null;
    this.settled = 0;
    this.tracks = [];
    this.recent = [];
    this.lastDistance = null;
  }

  push(frame) {
    const profile = readEchoes(this.probe, frame);
    const lock = lockDirect(profile, this.direct);
    if (lock.moved) this.reset();
    this.direct = lock.index;
    const { grid } = this;
    const env = new Float32Array(grid.bins);
    const motion = new Float32Array(grid.bins);
    const result = {
      env, motion, grid, mover: null, settling: true,
      signal: lock.prominence, level: lock.level,
    };
    const prev = this.previous;
    this.previous = profile;
    if (!prev) return result;

    const n = this.probe.n;
    const raw = new Float64Array(grid.bins);
    for (let b = 0; b < grid.bins; b++) {
      let e = 0;
      let d = 0;
      for (let s = grid.start[b]; s < grid.end[b]; s++) {
        const i = (((lock.index + s) % n) + n) % n;
        e = Math.max(e, magAt(profile, i));
        d += (profile.re[i] - prev.re[i]) ** 2 + (profile.im[i] - prev.im[i]) ** 2;
      }
      env[b] = e / lock.level;
      raw[b] = d / (grid.end[b] - grid.start[b]) / lock.level ** 2;
    }
    const i0 = lock.index;
    const jitter = Math.hypot(profile.re[i0] - prev.re[i0], profile.im[i0] - prev.im[i0]) / lock.level;

    const smooth = blur(raw, 1.5);
    if (!this.power) this.power = smooth;
    else for (let b = 0; b < grid.bins; b++) this.power[b] += 0.3 * (smooth[b] - this.power[b]);
    for (let b = 0; b < grid.bins; b++) motion[b] = Math.sqrt(this.power[b]);

    this.settled++;
    if (this.settled * this.frameSeconds < 1) return result;
    result.settling = false;

    const floor = median(motion.subarray(this.minBin));
    this.updateTracks(this.findMovers(motion, env, floor, jitter));
    result.floor = floor;
    // Only the nearest mover is trustworthy. Anything further out may be the
    // same person heard again via a wall, which is also why there is no count.
    const near = this.tracks.filter((t) => t.confirmed).sort((p, q) => p.distance - q.distance)[0];
    // Report it only if it was there for most of the last two seconds.
    this.recent.push(near ? 1 : 0);
    if (this.recent.length > 2 / this.frameSeconds) this.recent.shift();
    const steady = this.recent.reduce((a, b) => a + b, 0) / this.recent.length;
    if (near) this.lastDistance = near.distance;
    if (steady > 0.5) result.mover = { distance: this.lastDistance };
    return result;
  }

  findMovers(motion, env, floor, jitter) {
    const { grid, minBin } = this;
    const candidates = [];
    for (let b = Math.max(1, minBin); b < grid.bins - 1; b++) {
      const v = motion[b];
      if (v < motion[b - 1] || v < motion[b + 1]) continue;
      if (v < 1.6 * floor + 3 * jitter * env[b]) continue;
      const d = grid.distance(b);
      candidates.push({ distance: d, strength: v * d * d });
    }
    // Nearest first: the direct echo always arrives before its wall copies.
    const strongest = Math.max(0, ...candidates.map((c) => c.strength));
    const picked = [];
    for (const c of candidates) {
      if (c.strength < 0.2 * strongest) continue;
      if (picked.every((p) => Math.abs(p.distance - c.distance) >= this.separation)) picked.push(c);
    }
    return picked;
  }

  updateTracks(found) {
    const unused = new Set(found);
    for (const t of this.tracks) {
      let best = null;
      for (const f of unused) {
        const gap = Math.abs(f.distance - t.distance);
        if (gap < 0.45 && (!best || gap < Math.abs(best.distance - t.distance))) best = f;
      }
      if (best) {
        unused.delete(best);
        t.distance += 0.45 * (best.distance - t.distance);
        t.strength = best.strength;
        t.score = Math.min(t.score + 1, 10);
      } else t.score -= 1;
      if (t.score >= 5) t.confirmed = true;
    }
    this.tracks = this.tracks.filter((t) => t.score > 0);
    for (const f of unused) this.tracks.push({ ...f, score: 1, confirmed: false });
  }
}

// ---------------------------------------------------------------- room map

const HEADING_BINS = 72;
const ANGLES = 180;
const BLUR = 0.03; // metres; absorbs small errors in heading and arm length
const CLIP = 2.5; // times the typical level
const wrap = (i, n) => ((i % n) + n) % n;

// Collects echo profiles while the device is carried around a small circle at
// arm's length. A wall at angle a and distance D is heard at D - arm*cos(h - a)
// when the device is at heading h; that curve is what gives walls a direction.
export class RoomMapper {
  constructor(probe, { maxRange = 9, gap = 0.1, arm = 0.5 } = {}) {
    this.probe = probe;
    this.arm = arm;
    this.grid = new RangeGrid({ fs: probe.fs, maxRange, gap });
    this.sums = Array.from({ length: HEADING_BINS }, () => new Float64Array(this.grid.bins));
    this.hits = new Uint16Array(HEADING_BINS);
    this.direct = null;
    this.frames = 0;
  }

  // heading in radians, counter-clockwise
  add(frame, heading) {
    const { grid, probe } = this;
    const profile = readEchoes(probe, frame);
    const lock = lockDirect(profile, this.direct);
    this.direct = lock.index;
    const h = wrap(Math.round((heading / TAU) * HEADING_BINS), HEADING_BINS);
    const row = this.sums[h];
    const env = new Float32Array(grid.bins);
    for (let b = 0; b < grid.bins; b++) {
      let e = 0;
      for (let s = grid.start[b]; s < grid.end[b]; s++) {
        e = Math.max(e, magAt(profile, wrap(lock.index + s, probe.n)));
      }
      env[b] = e / lock.level;
      row[b] += env[b] * grid.distance(b); // undo fading with distance
    }
    this.hits[h]++;
    this.frames++;
    return { env, signal: lock.prominence, level: lock.level };
  }

  // Share of the circle with a reading within 15 degrees.
  coverage() {
    let covered = 0;
    for (let h = 0; h < HEADING_BINS; h++) {
      for (let k = -3; k <= 3; k++) if (this.hits[wrap(h + k, HEADING_BINS)]) { covered++; break; }
    }
    return covered / HEADING_BINS;
  }

  solve() {
    const rows = this.cleanRows();
    if (!rows) return null;
    // People do not hold a phone at exactly the arm length we assume, so try
    // several and keep the one that brings the walls into sharpest focus.
    let best = null;
    for (let arm = this.arm - 0.12; arm <= this.arm + 0.161; arm += 0.04) {
      const image = this.focus(rows, arm);
      const fit = this.fitRectangle(image);
      if (!best || fit.score > best.fit.score) best = { arm, image, fit };
    }
    const { walls } = best.fit;
    return {
      walls,
      objects: this.findObjects(best.image, walls),
      image: best.image,
      arm: best.arm,
      angles: ANGLES,
      grid: this.grid,
      width: walls[0].distance + walls[2].distance,
      depth: walls[1].distance + walls[3].distance,
      coverage: this.coverage(),
    };
  }

  cleanRows() {
    const { grid } = this;
    const rows = [];
    for (let h = 0; h < HEADING_BINS; h++) {
      if (!this.hits[h]) continue;
      const values = Float64Array.from(this.sums[h], (v) => v / this.hits[h]);
      rows.push({ heading: (h / HEADING_BINS) * TAU, values });
    }
    if (rows.length < 8) return null;

    // Floor, ceiling and the user's own body stay at one distance while
    // turning, so the per-distance median removes them.
    const column = new Float64Array(rows.length);
    for (let b = 0; b < grid.bins; b++) {
      for (let r = 0; r < rows.length; r++) column[r] = rows[r].values[b];
      const mid = median(column);
      for (const row of rows) row.values[b] = Math.max(0, row.values[b] - mid);
    }
    // Limit each reading, so a spot counts because many headings agree on it
    // and not because one heading was loud.
    for (const row of rows) {
      row.values = blur(row.values, BLUR / grid.step);
      const far = row.values.subarray(Math.round(0.6 / grid.step));
      const limit = CLIP * Math.sqrt(far.reduce((sum, v) => sum + v * v, 0) / far.length) + 1e-12;
      for (let b = 0; b < grid.bins; b++) row.values[b] = Math.min(1, row.values[b] / limit);
    }
    return rows;
  }

  // For every direction and distance: how well do all headings agree that
  // something reflects sound there? In units of spread above the clutter.
  focus(rows, arm) {
    const { bins, step } = this.grid;
    const image = new Float32Array(ANGLES * bins);
    for (let a = 0; a < ANGLES; a++) {
      const angle = (a / ANGLES) * TAU;
      const base = a * bins;
      for (const { heading, values } of rows) {
        const shift = (arm * Math.cos(heading - angle)) / step;
        const whole = Math.ceil(shift);
        const part = whole - shift;
        const from = Math.max(0, whole);
        const to = Math.min(bins, bins - 1 + whole);
        for (let b = from; b < to; b++) {
          const v = values[b - whole];
          image[base + b] += v + part * (values[b - whole + 1] - v);
        }
      }
    }
    const sample = [];
    const skip = Math.round(0.6 / step);
    for (let a = 0; a < ANGLES; a += 3) {
      for (let b = skip; b < bins; b += 3) sample.push(image[a * bins + b]);
    }
    const mid = median(sample);
    const spread = median(sample.map((v) => Math.abs(v - mid))) * 1.4826 + 1e-12;
    for (let i = 0; i < image.length; i++) image[i] = Math.max(0, (image[i] - mid) / spread);
    return image;
  }

  fitRectangle(image) {
    const { grid } = this;
    const at = (angle, distance) => {
      const a0 = Math.round((angle / TAU) * ANGLES);
      const b0 = Math.round(distance / grid.step - 0.5);
      let best = 0;
      for (let da = -2; da <= 2; da++) {
        const base = wrap(a0 + da, ANGLES) * grid.bins;
        for (let b = Math.max(0, b0 - 4); b <= Math.min(grid.bins - 1, b0 + 4); b++) {
          if (image[base + b] > best) best = image[base + b];
        }
      }
      return best;
    };
    const minBin = Math.round(0.6 / grid.step);
    const quarter = ANGLES / 4;

    const sideCandidates = (a) => {
      const line = new Float64Array(grid.bins);
      for (let da = -2; da <= 2; da++) {
        const base = wrap(a + da, ANGLES) * grid.bins;
        for (let b = 0; b < grid.bins; b++) line[b] = Math.max(line[b], image[base + b]);
      }
      const peaks = [];
      for (let b = minBin; b < grid.bins - 1; b++) {
        if (line[b] >= line[b - 1] && line[b] > line[b + 1]) peaks.push({ distance: grid.distance(b), score: line[b] });
      }
      peaks.sort((p, q) => q.score - p.score);
      const kept = [];
      for (const p of peaks) {
        if (kept.every((k) => Math.abs(k.distance - p.distance) > 0.25)) kept.push(p);
        if (kept.length === 4) break;
      }
      return kept.length ? kept : [{ distance: grid.distance(minBin), score: 0 }];
    };

    let best = null;
    const cap = (v) => Math.min(v, 40); // one very loud echo must not outvote the rest
    for (let a = 0; a < quarter; a++) {
      const sides = [0, 1, 2, 3].map((q) => sideCandidates(a + q * quarter));
      for (const p of sides[0]) for (const q of sides[1]) for (const r of sides[2]) for (const s of sides[3]) {
        const set = [p, q, r, s];
        let score = 0;
        for (const w of set) score += cap(w.score);
        // Real corners bounce sound straight back, so they back up a fit.
        for (let c = 0; c < 4; c++) {
          const u = set[c].distance;
          const v = set[(c + 1) % 4].distance;
          const angle = ((a + c * quarter) / ANGLES) * TAU + Math.atan2(v, u);
          score += 0.6 * cap(at(angle, Math.hypot(u, v)));
        }
        if (!best || score > best.score) best = { score, a, set };
      }
    }
    const walls = best.set.map((w, q) => ({
      angle: ((best.a + q * quarter) / ANGLES) * TAU,
      distance: w.distance,
      score: w.score,
      sure: w.score >= 7,
    }));
    return { walls, score: best.score };
  }

  findObjects(image, walls) {
    const { grid } = this;
    const peaks = [];
    for (let a = 0; a < ANGLES; a++) {
      const angle = (a / ANGLES) * TAU;
      for (let b = Math.round(0.6 / grid.step); b < grid.bins - 1; b++) {
        const v = image[a * grid.bins + b];
        if (v < 5.2) continue;
        const d = grid.distance(b);
        if (walls.some((w) => d * Math.cos(angle - w.angle) > w.distance - 0.3)) continue;
        peaks.push({ angle, distance: d, score: v, x: d * Math.cos(angle), y: d * Math.sin(angle) });
      }
    }
    peaks.sort((p, q) => q.score - p.score);
    const kept = [];
    for (const p of peaks) {
      if (p.score < 0.3 * peaks[0].score || kept.length === 8) break;
      if (kept.every((k) => Math.hypot(k.x - p.x, k.y - p.y) > 0.6)) kept.push(p);
    }
    return kept;
  }
}

function blur(values, sigma) {
  const radius = Math.ceil(sigma * 3);
  const kernel = [];
  let total = 0;
  for (let i = -radius; i <= radius; i++) {
    const k = Math.exp((-i * i) / (2 * sigma * sigma));
    kernel.push(k);
    total += k;
  }
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    for (let j = -radius; j <= radius; j++) {
      const x = i + j;
      if (x >= 0 && x < values.length) sum += values[x] * kernel[j + radius];
    }
    out[i] = sum / total;
  }
  return out;
}
