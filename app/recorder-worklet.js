// Cuts the microphone stream into blocks exactly one sweep long.
class Recorder extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.size = processorOptions.size;
    this.block = new Float32Array(this.size);
    this.filled = 0;
  }

  process([input]) {
    // One channel only: averaging two mics would smear the echoes.
    const samples = input[0];
    if (!samples) return true;
    let read = 0;
    while (read < samples.length) {
      const take = Math.min(samples.length - read, this.size - this.filled);
      this.block.set(samples.subarray(read, read + take), this.filled);
      this.filled += take;
      read += take;
      if (this.filled === this.size) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(this.size);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("recorder", Recorder);
