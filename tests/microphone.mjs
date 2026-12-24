// End-to-end check of the real microphone path. Runs the app in headless
// Chrome with a generated recording in place of the mic, so it needs no
// speaker and records nothing. Usage: node tests/microphone.mjs [scan|watch|silent]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BANDS, makeProbe } from "../app/dsp.js";
import { SimRoom, random } from "../app/sim.js";

const FS = 48000;
const mode = process.argv[2] ?? "watch";
const offset = ["scan", "watch", "silent"].indexOf(mode);
const port = 8790 + offset;
const debug = 9340 + offset;
const dir = mkdtempSync(join(tmpdir(), "room-sonar-"));

function recording() {
  const parts = [];
  if (mode === "scan") {
    const probe = makeProbe({ fs: FS, n: 8192, ...BANDS.strong });
    const rand = random(12);
    const room = new SimRoom({ width: 4.6, depth: 3.6, gap: 0.18, seed: 12 });
    // Same rhythm as the app: 12 blocks to turn, 5 to listen, after a short settling time.
    for (let i = 0; i < 5 + 13 * 17; i++) {
      const stop = Math.max(0, Math.floor((i - 7) / 17));
      const a = -(stop / 12) * 2 * Math.PI + 0.02 * rand.normal();
      parts.push(room.record(probe, { x: 2 + 0.52 * Math.cos(a), y: 1.7 + 0.52 * Math.sin(a), z: 1.2 }, 0, { freshTail: true }));
    }
  } else {
    const probe = makeProbe({ fs: FS, n: 4096, ...BANDS.quiet });
    const person = { size: 0.15, x: (t) => 2.4 + 0.6 * Math.sin(Math.min(t, 11)), y: () => 2 };
    const room = new SimRoom({ width: 5, depth: 4, gap: 0.18, people: [person], seed: 3 });
    const rand = random(1);
    for (let i = 0; i < 240; i++) {
      parts.push(mode === "silent"
        ? Float32Array.from({ length: 4096 }, () => 0.002 * rand.normal())
        : room.record(probe, { x: 0.5, y: 2, z: 0.8 }, (i * 4096) / FS));
    }
  }
  const samples = parts.flatMap((p) => Array.from(p));
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples.length * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(FS, 24); wav.writeUInt32LE(FS * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + 2 * i));
  writeFileSync(join(dir, "mic.wav"), wav);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
recording();
const server = spawn("python3", [new URL("../server.py", import.meta.url).pathname, "--port", port], { stdio: "ignore" });
const chrome = spawn("google-chrome", [
  "--headless=new", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--mute-audio",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${join(dir, "mic.wav")}`,
  "--autoplay-policy=no-user-gesture-required", `http://localhost:${port}/`,
], { stdio: "ignore", detached: true }); // own process group, so its helpers can be stopped too

let failed = true;
try {
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    await sleep(250);
    page = await fetch(`http://localhost:${debug}/json`).then((r) => r.json())
      .then((list) => list.find((t) => t.type === "page" && t.url.includes(`:${port}`))).catch(() => null);
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { socket.onopen = r; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) waiting.get(message.id)(message.result);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description);
  };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  await send("Runtime.enable");
  await sleep(500);

  const read = () => run(`({ title: document.getElementById("${mode === "scan" ? "map" : "watch"}-title").textContent, problem: document.getElementById("problem").textContent })`);
  const seen = [];
  if (mode === "scan") {
    await run(`document.getElementById("map-start").click()`);
    for (let i = 0; i < 100; i++) {
      await sleep(500);
      const now = await read();
      if (seen.at(-1) !== now.title) seen.push(now.title);
      if (now.problem) throw new Error(now.problem);
      if (/ by /.test(now.title)) break;
    }
    const rows = await run(`[...document.querySelectorAll("#map-rows tr")].map((r) => r.innerText.replace(/\\s+/g, " "))`);
    console.log(seen.join(" > "));
    console.log(rows.join("\n"));
    // Same rule as rooms.test.mjs: 3 of 4 walls right, and never wrong when "Clear".
    const truth = { "12 o'clock": 2.6, "9 o'clock": 1.9, "6 o'clock": 2.0, "3 o'clock": 1.7 };
    const walls = rows.filter((r) => r.startsWith("Wall")).map((r) => {
      const [, direction, distance] = r.match(/(\d+ o'clock) ([\d.]+) m/);
      return { clear: r.endsWith("Clear"), right: Math.abs(truth[direction] - distance) <= 0.15 };
    });
    failed = walls.filter((w) => w.right).length < 3 || walls.some((w) => w.clear && !w.right);
  } else {
    await run(`document.getElementById("tab-watch").click(); document.getElementById("watch-start").click()`);
    let problem = "";
    for (let i = 0; i < 34; i++) {
      await sleep(500);
      const now = await read();
      problem ||= now.problem;
      if (seen.at(-1) !== now.title) seen.push(now.title);
    }
    console.log(seen.join(" > "), problem && `\nwarning shown: ${problem}`);
    const moving = seen.findIndex((t) => /moving/.test(t));
    failed = mode === "silent" ? !/can't hear/.test(problem) || moving >= 0 : moving < 0 || !seen.slice(moving).includes("No movement");
  }
  if (errors.length) { failed = true; console.log("page errors:", errors.join("\n")); }
} catch (error) {
  console.log("error:", error.message);
} finally {
  const closed = new Promise((r) => chrome.once("exit", r));
  try { process.kill(-chrome.pid, "SIGKILL"); } catch {}
  server.kill();
  await Promise.race([closed, sleep(3000)]);
  await sleep(300);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { console.log("left behind:", dir); }
}
console.log(failed ? `${mode}: FAILED` : `${mode}: ok`);
process.exit(failed ? 1 : 0);
