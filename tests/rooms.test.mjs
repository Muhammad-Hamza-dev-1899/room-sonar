import test from "node:test";
import assert from "node:assert/strict";
import { BANDS, RoomMapper, makeProbe } from "../app/dsp.js";
import { SimRoom, random } from "../app/sim.js";

const FS = 48000;
const probe = makeProbe({ fs: FS, n: 8192, ...BANDS.strong });

// A person turning with the device at arm's length, imperfectly.
function scan(room, centre, { seed = 5, stops = null, arm = 0.5, realArm = 0.54, seconds = 25 } = {}) {
  const mapper = new RoomMapper(probe, { arm });
  const rand = random(seed);
  const frames = stops ? stops * 5 : Math.round(seconds / (8192 / FS));
  const drift = (rand() - 0.5) * 0.1;
  for (let i = 0; i < frames; i++) {
    const turn = stops ? Math.floor(i / 5) / stops : i / frames;
    const heading = turn * 2 * Math.PI;
    const actual = heading + drift + 0.05 * Math.sin(3 * heading) + 0.02 * rand.normal();
    const reach = realArm + 0.02 * rand.normal();
    const pos = {
      x: centre.x + reach * Math.cos(actual) + 0.015 * rand.normal(),
      y: centre.y + reach * Math.sin(actual) + 0.015 * rand.normal(),
      z: 1.2 + 0.015 * rand.normal(),
    };
    mapper.add(room.record(probe, pos, 0, { freshTail: true }), heading);
  }
  return mapper.solve();
}

const rooms = [
  { width: 4.2, depth: 3.4, centre: { x: 1.8, y: 1.5 } },
  { width: 5.5, depth: 4.0, centre: { x: 2.4, y: 2.3 } },
  { width: 3.2, depth: 3.0, centre: { x: 1.4, y: 1.7 } },
  { width: 6.5, depth: 4.8, centre: { x: 3.6, y: 2.1 } },
];

for (const [i, r] of rooms.entries()) {
  for (const stops of [null, 12]) {
    test(`room ${r.width} x ${r.depth} m, ${stops ? "12 stops" : "smooth turn"}`, (t) => {
      const room = new SimRoom({ ...r, seed: 10 + i });
      let right = 0;
      const map = scan(room, r.centre, { seed: 20 + i, stops });
      // Which wall comes first is arbitrary, so match them up by direction.
      const truth = [r.width - r.centre.x, r.depth - r.centre.y, r.centre.x, r.centre.y];
      t.diagnostic(map.walls.map((w) => `${w.distance.toFixed(2)}${w.sure ? "" : "?"}`).join(" "));
      for (const w of map.walls) {
        const side = Math.round(w.angle / (Math.PI / 2)) % 4;
        const good = Math.abs(w.distance - truth[side]) < 0.15;
        assert.ok(good || !w.sure, `confident but wrong: ${w.distance.toFixed(2)} vs ${truth[side].toFixed(2)}`);
        if (good) right++;
      }
      assert.ok(right >= 3, `only ${right} of 4 walls right`);
    });
  }
}

test("furniture shows up where it stands", (t) => {
  const centre = { x: 2.4, y: 2.0 };
  const objects = [{ x: 3.7, y: 2.7, size: 0.3 }, { x: 1.2, y: 1.1, size: 0.3 }];
  const room = new SimRoom({ width: 5, depth: 4.2, objects, seed: 4 });
  const map = scan(room, centre, { seed: 8 });
  t.diagnostic(`room ${map.width.toFixed(2)} x ${map.depth.toFixed(2)}, objects ${map.objects.map((o) => `(${o.x.toFixed(2)}, ${o.y.toFixed(2)}) ${o.score.toFixed(0)}`).join(" ")}`);
  for (const o of objects) {
    const nearest = Math.min(...map.objects.map((m) => Math.hypot(m.x - (o.x - centre.x), m.y - (o.y - centre.y))));
    assert.ok(nearest < 0.35, `object missed by ${nearest.toFixed(2)} m`);
  }
});
