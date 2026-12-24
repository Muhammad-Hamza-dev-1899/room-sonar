import { MotionWatcher, RoomMapper } from "./dsp.js";
import { Compass, DeviceSource, SimSource, isPhone } from "./sources.js";
import { History, clock, drawGuide, drawPlan, metres } from "./views.js";

const $ = (id) => document.getElementById(id);
const TAU = 2 * Math.PI;
const SIGNAL_NEEDED = 12; // noise alone reads under 8, a working speaker and mic over 16
const TOO_QUIET = "The microphone can't hear the test sound. Unmute the speaker, turn the volume to about 70%, and unplug any headphones.";

let active = null; // the running scan or watch
let lastPlan = null;

function problem(text) {
  $("problem").textContent = text ?? "";
  $("problem").hidden = !text;
}

// Tracks whether the mic is actually picking up our own sound.
class SignalCheck {
  constructor() { this.bad = 0; }
  update(signal) {
    this.bad = signal < SIGNAL_NEEDED ? this.bad + 1 : 0;
    if (this.bad === 6) problem(TOO_QUIET);
    if (this.bad === 0 && $("problem").textContent === TOO_QUIET) problem(null);
    return this.bad === 0;
  }
}

// ---------------------------------------------------------------- mapping

const TICKS = 72;
const STOPS = 12;
const READINGS = 5; // per stop

function mapIdle() {
  $("map-title").textContent = "Not scanned yet";
  $("map-note").textContent = isPhone
    ? "Stand near the middle of the room and hold the phone flat at arm's length. After you press start, turn slowly on the spot for one full circle. You'll hear a repeating chirp."
    : "Stand near the middle of the room and hold the laptop out in front of you. After you press start, turn on the spot to each of 12 positions as the screen shows them. You'll hear a repeating chirp.";
  drawGuide($("plan"), { done: Array(TICKS).fill(false), title: "Ready", note: "One full turn takes about 30 seconds" });
}

async function startScan() {
  stopActive();
  problem(null);
  lastPlan = null;
  $("map-result").hidden = true;
  $("map-start").disabled = true;
  $("map-title").textContent = "Starting";
  const simulated = $("simulate").checked;
  $("map-badge").hidden = !simulated;

  const compass = new Compass();
  // Ask for the motion sensor first: iPhones only allow it straight after a tap.
  const smooth = simulated || (isPhone && await compass.start());
  const source = simulated
    ? new SimSource({ size: 8192, band: "strong", kind: "scan" })
    : new DeviceSource({ size: 8192, band: "strong" });
  const run = { stop() { source.stop(); compass.stop(); } };
  active = run;
  const check = new SignalCheck();
  const done = Array(TICKS).fill(false);
  let mapper;
  let frame = 0;
  let stop = 0;
  let wait = Math.round(2 / 0.17);
  let good = 0;
  let lastHeading = 0;

  const mark = (heading) => {
    const i = Math.round((heading / TAU) * TICKS);
    for (let k = -3; k <= 3; k++) done[(((i + k) % TICKS) + TICKS) % TICKS] = true;
  };

  const onFrame = (samples) => {
    if (active !== run) return;
    mapper ??= new RoomMapper(source.probe, { gap: source.gap });
    frame++;
    if (smooth) {
      if (simulated) source.heading = -(frame / 146) * TAU;
      const heading = simulated ? source.heading : compass.heading;
      const speed = Math.abs(Math.atan2(Math.sin(heading - lastHeading), Math.cos(heading - lastHeading))) / 0.17;
      lastHeading = heading;
      if (check.update(mapper.add(samples, heading).signal)) mark(heading);
      const share = done.filter(Boolean).length / TICKS;
      drawGuide($("plan"), {
        done, current: heading,
        title: !simulated && speed > 0.5 ? "Slower" : "Keep turning",
        note: `${Math.round(share * 100)}% of the circle`,
      });
      if (share === 1 && frame >= 100) finish();
      return;
    }
    const target = -(stop / STOPS) * TAU;
    const guide = { done, target };
    if (wait > 0) {
      wait--;
      guide.title = stop === 0 ? "Face any wall" : `Turn to ${clock(target)}`;
      guide.note = `Position ${stop + 1} of ${STOPS}`;
    } else {
      guide.title = "Hold still";
      guide.note = `Listening, position ${stop + 1} of ${STOPS}`;
      if (check.update(mapper.add(samples, target).signal)) good++;
      if (good >= READINGS) {
        mark(target);
        stop++;
        good = 0;
        wait = Math.round(2 / 0.17);
      }
    }
    drawGuide($("plan"), guide);
    if (stop === STOPS) finish();
  };

  const finish = () => {
    stopActive();
    $("map-title").textContent = "Working out the walls";
    $("map-note").textContent = "";
    setTimeout(() => showMap(mapper.solve(), source.truth), 30);
  };

  try {
    await source.start(onFrame);
    if (active !== run) { source.stop(); return; }
    $("map-title").textContent = "Scanning";
    $("map-note").textContent = simulated
      ? "A pretend person is turning on the spot in a pretend room, at double speed."
      : smooth
        ? "Turn slowly on the spot, keeping the phone flat and at arm's length."
        : "Keep the laptop at the same distance from your body. Imagine a clock on the floor: 12 is where you started.";
    $("map-start").hidden = true;
    $("map-stop").hidden = false;
  } catch (error) {
    stopActive();
    mapIdle();
    problem(error.message);
  }
}

function showMap(map, truth) {
  $("map-start").textContent = "Scan again";
  if (!map) {
    mapIdle();
    problem("That scan didn't collect enough readings. Try again and turn a full circle.");
    return;
  }
  const sure = map.walls.filter((w) => w.sure).length;
  $("map-title").textContent = `${sure < 2 ? "Possibly" : "About"} ${metres(map.width)} by ${metres(map.depth)}`;
  $("map-note").textContent = sure === 4
    ? "All four walls came through clearly."
    : sure >= 2
      ? `${sure} of 4 walls came through clearly. Dotted walls are a best guess.`
      : "The echoes were weak, so treat this as a rough guess. Scanning again from another spot usually helps.";
  lastPlan = { map, truth };
  drawPlan($("plan"), map, truth);
  $("k-truth").hidden = !truth;
  const rows = [
    ...map.walls.map((w) => ["Wall", w.angle, w.distance, w.sure ? "Clear" : "Best guess"]),
    ...map.objects.map((o) => ["Something solid", o.angle, o.distance, o.score > 6 ? "Likely" : "Faint"]),
  ];
  $("map-rows").replaceChildren(...rows.map(([what, angle, distance, confidence]) => row(what, clock(angle), metres(distance), confidence)));
  $("map-result").hidden = false;
}

function row(...cells) {
  const tr = document.createElement("tr");
  for (const text of cells) tr.append(Object.assign(document.createElement("td"), { textContent: text }));
  return tr;
}

// ---------------------------------------------------------------- watching

const history = new History($("history"));

function watchIdle() {
  $("watch-title").textContent = "Not watching";
  $("watch-note").textContent = "Put the device down where it won't be touched, facing into the room. It notices people who move, not people sitting still, and can't tell how many there are.";
}

async function startWatch() {
  stopActive();
  problem(null);
  history.clear();
  $("log-rows").replaceChildren();
  $("log").hidden = true;
  const simulated = $("simulate").checked;
  $("watch-badge").hidden = !simulated;
  $("watch-start").textContent = "Stop watching";
  $("watch-title").textContent = "Starting";
  const options = { size: 4096, band: $("band").value, kind: "watch" };
  const source = simulated ? new SimSource(options) : new DeviceSource(options);
  const run = { watch: true, stop: () => source.stop() };
  active = run;
  const check = new SignalCheck();
  let watcher;
  let episode = null;

  const onFrame = (samples) => {
    if (active !== run) return;
    watcher ??= new MotionWatcher(source.probe, { gap: source.gap });
    const result = watcher.push(samples);
    if (!check.update(result.signal)) {
      if (check.bad >= 6) $("watch-title").textContent = "No signal";
      return;
    }
    if (result.settling) { $("watch-title").textContent = "Learning the room"; return; }
    history.push(result, watcher.frameSeconds);
    const { mover } = result;
    $("watch-title").textContent = mover ? `Someone is moving, about ${metres(mover.distance)} away` : "No movement";
    if (mover) {
      if (!episode) {
        episode = { start: Date.now(), nearest: mover.distance, tr: row("", "", "") };
        $("log-rows").prepend(episode.tr);
        while ($("log-rows").children.length > 8) $("log-rows").lastChild.remove();
        $("log").hidden = false;
      }
      episode.nearest = Math.min(episode.nearest, mover.distance);
      const [started, lasted, nearest] = episode.tr.children;
      started.textContent = new Date(episode.start).toLocaleTimeString();
      lasted.textContent = `${Math.max(1, Math.round((Date.now() - episode.start) / 1000))} s`;
      nearest.textContent = metres(episode.nearest);
    } else episode = null;
  };

  try {
    await source.start(onFrame);
    if (active !== run) { source.stop(); return; }
    $("watch-note").textContent = simulated
      ? "A pretend person walks for ten seconds, then stands still for six."
      : "Keep the device still. Fans and curtains can also show up as movement.";
  } catch (error) {
    stopActive();
    problem(error.message);
  }
}

// ---------------------------------------------------------------- shared

function stopActive() {
  active?.stop();
  const wasWatching = active?.watch;
  active = null;
  $("map-start").disabled = false;
  $("map-start").hidden = false;
  $("map-stop").hidden = true;
  $("watch-start").textContent = "Start watching";
  if (wasWatching) watchIdle();
}

function selectTab(name) {
  const scanning = active && !active.watch;
  stopActive();
  problem(null);
  for (const tab of ["map", "watch"]) {
    const on = tab === name;
    $(`tab-${tab}`).setAttribute("aria-selected", on);
    $(`tab-${tab}`).tabIndex = on ? 0 : -1;
    $(`panel-${tab}`).hidden = !on;
  }
  if (name === "map") lastPlan ? drawPlan($("plan"), lastPlan.map, lastPlan.truth) : mapIdle();
  else if (scanning) lastPlan = null;
}

for (const name of ["map", "watch"]) {
  $(`tab-${name}`).onclick = () => selectTab(name);
  $(`tab-${name}`).onkeydown = (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const other = name === "map" ? "watch" : "map";
    selectTab(other);
    $(`tab-${other}`).focus();
  };
}
$("map-start").onclick = startScan;
$("map-stop").onclick = () => { stopActive(); problem(null); mapIdle(); };
$("watch-start").onclick = () => (active ? stopActive() : startWatch());
$("band").onchange = () => { if (active?.watch) startWatch(); };
$("simulate").onchange = () => {
  const watching = active?.watch;
  if (active && !watching) { stopActive(); mapIdle(); }
  if (watching) startWatch();
};
addEventListener("resize", () => {
  if ($("panel-map").hidden || active) return;
  lastPlan ? drawPlan($("plan"), lastPlan.map, lastPlan.truth) : mapIdle();
});
addEventListener("pagehide", stopActive);

watchIdle();
mapIdle();
