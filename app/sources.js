// Where recordings come from: the real speaker and mic, or a simulated room.
// Both call onFrame(samples) once per sweep.

import { BANDS, makeProbe } from "./dsp.js";
import { SimRoom, random } from "./sim.js";

export const isPhone = matchMedia("(pointer: coarse)").matches;
// Rough distance between speaker and mic, in metres.
const GAP = isPhone ? 0.05 : 0.18;

export class DeviceSource {
  constructor({ size, band }) {
    this.size = size;
    this.band = band;
    this.gap = GAP;
  }

  async start(onFrame) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This page needs a secure address to use the microphone. Open it at http://localhost or over https.");
    }
    if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        // Call clean-up filters would remove the very echoes we need.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
      });
    } catch (error) {
      throw new Error(error.name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it from the icon in the address bar, then start again."
        : `Couldn't open a microphone (${error.message}).`);
    }
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    this.ctx = ctx;
    await ctx.resume();
    await ctx.audioWorklet.addModule("recorder-worklet.js");
    this.probe = makeProbe({ fs: ctx.sampleRate, n: this.size, ...BANDS[this.band] });

    const buffer = ctx.createBuffer(1, this.size, ctx.sampleRate);
    buffer.copyToChannel(this.probe.samples, 0);
    this.player = new AudioBufferSourceNode(ctx, { buffer, loop: true });
    this.volume = new GainNode(ctx, { gain: 0 });
    this.volume.gain.linearRampToValueAtTime(0.6, ctx.currentTime + 0.3);
    this.player.connect(this.volume).connect(ctx.destination);

    const recorder = new AudioWorkletNode(ctx, "recorder", { numberOfOutputs: 0, processorOptions: { size: this.size } });
    ctx.createMediaStreamSource(this.stream).connect(recorder);
    let skip = Math.ceil((0.8 * ctx.sampleRate) / this.size); // let sound and latency settle
    recorder.port.onmessage = ({ data }) => {
      if (this.stopped || skip-- > 0) return;
      onFrame(data);
    };
    this.player.start();
  }

  stop() {
    this.stopped = true;
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== "closed") this.ctx.close();
  }
}

export class SimSource {
  constructor({ size, band, kind }) {
    this.size = size;
    this.gap = 0.1;
    this.probe = makeProbe({ fs: 48000, n: size, ...BANDS[band] });
    const seed = Math.floor(Math.random() * 1e6);
    const rand = random(seed);
    this.rand = rand;
    const width = 3.4 + 2.4 * rand();
    const depth = 3.2 + 1.6 * rand();
    this.kind = kind;
    this.heading = 0;
    if (kind === "scan") {
      const c = { x: width * (0.4 + 0.2 * rand()), y: depth * (0.4 + 0.2 * rand()) };
      this.centre = c;
      const things = [{ x: 0.5, y: 0.6, size: 0.35 }, { x: width - 0.6, y: depth - 0.7, size: 0.35 }];
      this.room = new SimRoom({ width, depth, objects: things, seed });
      this.truth = {
        walls: [width - c.x, depth - c.y, c.x, c.y].map((distance, i) => ({ angle: (i * Math.PI) / 2, distance })),
      };
    } else {
      this.spot = { x: 0.5, y: depth / 2, z: 0.8 };
      const reach = Math.min(1, (width - 1.6) / 2);
      // Walks for ten seconds, stands still for six, repeats.
      const walked = (t) => Math.floor(t / 16) * 10 + Math.min(t % 16, 10);
      const person = {
        size: 0.15,
        x: (t) => 1.4 + reach + reach * Math.sin(walked(t) * 0.8),
        y: (t) => depth / 2 + 0.4 * Math.cos(walked(t) * 0.55),
      };
      this.room = new SimRoom({ width, depth, people: [person], seed });
    }
  }

  async start(onFrame) {
    let i = 0;
    const period = (this.size / 48000) * 1000;
    this.timer = setInterval(() => {
      const t = (i++ * this.size) / 48000;
      if (this.kind !== "scan") {
        onFrame(this.room.record(this.probe, this.spot, t));
        return;
      }
      const { rand, centre } = this;
      const actual = this.heading + 0.03 * Math.sin(3 * this.heading) + 0.02 * rand.normal();
      const reach = 0.53 + 0.02 * rand.normal();
      onFrame(this.room.record(this.probe, {
        x: centre.x + reach * Math.cos(actual),
        y: centre.y + reach * Math.sin(actual),
        z: 1.2 + 0.015 * rand.normal(),
      }, t, { freshTail: true }));
    }, this.kind === "scan" ? period / 2 : period);
  }

  stop() { clearInterval(this.timer); }
}

// Phone rotation sensor. heading is in radians, counter-clockwise from start.
export class Compass {
  async start() {
    const Sensor = globalThis.DeviceOrientationEvent;
    if (!Sensor) return false;
    if (typeof Sensor.requestPermission === "function") {
      const answer = await Sensor.requestPermission().catch(() => "denied");
      if (answer !== "granted") return false;
    }
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => { this.stop(); resolve(false); }, 900);
      this.listener = ({ alpha }) => {
        if (alpha === null) return;
        this.raw = (alpha * Math.PI) / 180;
        if (this.zero === undefined) { this.zero = this.raw; clearTimeout(giveUp); resolve(true); }
      };
      addEventListener("deviceorientation", this.listener);
    });
  }

  get heading() { return this.raw - this.zero; }
  stop() { removeEventListener("deviceorientation", this.listener); }
}
