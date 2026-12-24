// Drawing: the floor plan, the turning guide and the movement history.

const NS = "http://www.w3.org/2000/svg";
const el = (name, attrs = {}, text) => {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
};
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export const metres = (d) => `${d.toFixed(1)} m`;

// Angles run counter-clockwise from the starting direction.
export function clock(angle) {
  const hour = ((Math.round((-angle * 6) / Math.PI) % 12) + 12) % 12;
  return `${hour || 12} o'clock`;
}

const tip = document.getElementById("tip");
function showTip(event, text) {
  tip.textContent = text;
  tip.hidden = false;
  const x = Math.min(event.clientX + 14, innerWidth - tip.offsetWidth - 8);
  tip.style.transform = `translate(${x}px, ${event.clientY + 16}px)`;
}
const hideTip = () => { tip.hidden = true; };

export function drawPlan(svg, map, truth) {
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();

  // Turn the drawing so the walls sit square on the page.
  const quarter = Math.PI / 2;
  const tilt = map.walls[0].angle - Math.round(map.walls[0].angle / quarter) * quarter;
  const vec = (angle, d) => ({ x: -Math.sin(angle - tilt) * d, y: -Math.cos(angle - tilt) * d });
  const cornersOf = (walls) => walls.map((w, i) => {
    const next = walls[(i + 1) % 4];
    const a = vec(w.angle, w.distance);
    const b = vec(next.angle, next.distance);
    return { x: a.x + b.x, y: a.y + b.y };
  });
  const corners = cornersOf(map.walls);
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = 52;
  const scale = Math.min((width - 2 * pad) / (x1 - x0), (height - 2 * pad) / (y1 - y0));
  const ox = width / 2 - ((x0 + x1) / 2) * scale;
  const oy = height / 2 - ((y0 + y1) / 2) * scale;
  const px = (p) => ({ x: ox + p.x * scale, y: oy + p.y * scale });

  svg.append(el("rect", {
    x: ox + x0 * scale, y: oy + y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale, fill: "var(--floor)",
  }));
  svg.append(el("image", {
    href: echoPicture(map, { x0, x1, y0, y1 }, tilt), preserveAspectRatio: "none",
    x: ox + x0 * scale, y: oy + y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale,
  }));

  if (truth) {
    const points = cornersOf(truth.walls).map(px).map((p) => `${p.x},${p.y}`).join(" ");
    svg.append(el("polygon", { points, class: "truth" }));
  }
  map.walls.forEach((wall, i) => {
    const a = px(corners[(i + 3) % 4]);
    const b = px(corners[i]);
    svg.append(el("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: wall.sure ? "wall" : "wall guess" }));
  });

  const bottom = oy + y1 * scale;
  const left = ox + x0 * scale;
  svg.append(el("text", { x: ox + ((x0 + x1) / 2) * scale, y: bottom + 30, class: "size", "text-anchor": "middle" }, metres(x1 - x0)));
  const sideY = oy + ((y0 + y1) / 2) * scale;
  svg.append(el("text", { x: left - 18, y: sideY, class: "size", "text-anchor": "middle", transform: `rotate(-90 ${left - 18} ${sideY})` }, metres(y1 - y0)));

  for (const thing of map.objects) {
    const p = px(vec(thing.angle, thing.distance));
    svg.append(el("circle", { cx: p.x, cy: p.y, r: 7, class: "thing" }));
  }

  const you = px({ x: 0, y: 0 });
  const ahead = px(vec(0, 26 / scale));
  svg.append(el("line", { x1: you.x, y1: you.y, x2: ahead.x, y2: ahead.y, class: "facing" }));
  svg.append(el("circle", { cx: you.x, cy: you.y, r: 6, class: "you" }));
  svg.append(el("text", { x: you.x + 11, y: you.y + 16, class: "label" }, "You"));

  svg.onpointerleave = hideTip;
  svg.onpointermove = (event) => {
    const box = svg.getBoundingClientRect();
    const mx = (event.clientX - box.left - ox) / scale;
    const my = (event.clientY - box.top - oy) / scale;
    const thing = map.objects.find((o) => {
      const p = vec(o.angle, o.distance);
      return Math.hypot(p.x - mx, p.y - my) * scale < 18;
    });
    if (thing) showTip(event, `Something solid, ${metres(thing.distance)} away`);
    else if (mx > x0 && mx < x1 && my > y0 && my < y1) showTip(event, `${metres(Math.hypot(mx, my))} from you`);
    else hideTip();
  };
}

// The raw echo strength behind the plan, as a one-colour tint.
function echoPicture(map, { x0, x1, y0, y1 }, tilt) {
  const w = 220;
  const h = Math.max(2, Math.round((w * (y1 - y0)) / (x1 - x0)));
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  const data = ctx.createImageData(w, h);
  const [r, g, b] = rgb(css("--echo"));
  const { image, angles, grid } = map;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = x0 + ((i + 0.5) / w) * (x1 - x0);
    const y = y0 + ((j + 0.5) / h) * (y1 - y0);
    const bin = Math.floor(Math.hypot(x, y) / grid.step);
    const angle = Math.atan2(-x, -y) + tilt;
    const a = ((Math.round((angle / (2 * Math.PI)) * angles) % angles) + angles) % angles;
    const v = bin * grid.step < 0.6 || bin >= grid.bins ? 0 : image[a * grid.bins + bin];
    data.data.set([r, g, b, 200 * Math.min(1, Math.max(0, v - 1.5) / 8)], 4 * (j * w + i));
  }
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL();
}

// Ring that fills in as each direction is covered.
export function drawGuide(svg, { done, target, current, title, note }) {
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();
  svg.onpointermove = null;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2 - 34;
  const at = (angle, r) => [cx - Math.sin(angle) * r, cy - Math.cos(angle) * r];
  done.forEach((filled, i) => {
    const angle = (i / done.length) * 2 * Math.PI;
    const [ax, ay] = at(angle, radius - 12);
    const [bx, by] = at(angle, radius);
    svg.append(el("line", { x1: ax, y1: ay, x2: bx, y2: by, class: filled ? "tick done" : "tick" }));
  });
  if (target !== undefined) {
    const [x, y] = at(target, radius + 16);
    svg.append(el("circle", { cx: x, cy: y, r: 9, class: "target" }));
  }
  if (current !== undefined) {
    const [ax, ay] = at(current, radius - 44);
    const [bx, by] = at(current, radius - 20);
    svg.append(el("line", { x1: ax, y1: ay, x2: bx, y2: by, class: "hand" }));
  }
  svg.append(el("text", { x: cx, y: cy, class: "guide-title", "text-anchor": "middle" }, title));
  svg.append(el("text", { x: cx, y: cy + 26, class: "guide-note", "text-anchor": "middle" }, note));
}

// Distance up the side, time along the bottom, newest on the right.
export class History {
  constructor(canvas, axis) {
    this.canvas = canvas;
    this.axis = axis;
    this.columns = 352;
    this.clear();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.redraw());
    canvas.addEventListener("pointerleave", hideTip);
    canvas.addEventListener("pointermove", (event) => {
      if (!this.rows.length) return;
      const box = canvas.getBoundingClientRect();
      const distance = (1 - (event.clientY - box.top) / box.height) * this.range;
      const ago = (1 - (event.clientX - box.left) / box.width) * this.columns * this.seconds;
      showTip(event, `${metres(distance)} away, ${ago < 1 ? "now" : `${Math.round(ago)} s ago`}`);
    });
  }

  clear() {
    this.rows = [];
    this.canvas.getContext("2d").clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  push({ motion, floor, grid }, seconds) {
    this.seconds = seconds;
    this.range = grid.bins * grid.step;
    const row = new Uint8Array(grid.bins);
    const ignore = 0.4 / grid.step; // too close: drowned out by the speaker itself
    for (let b = 0; b < grid.bins; b++) {
      const loudness = Math.log2(Math.max(1e-9, motion[b]) / floor);
      row[b] = b < ignore ? 0 : 255 * Math.min(1, Math.max(0, (loudness - 0.4) / 2.4));
    }
    this.rows.push(row);
    if (this.rows.length > this.columns) this.rows.shift();
    this.redraw();
  }

  redraw() {
    if (!this.rows.length) return;
    const bins = this.rows[0].length;
    const { canvas, columns } = this;
    canvas.width = columns;
    canvas.height = bins;
    const ctx = canvas.getContext("2d");
    const data = ctx.createImageData(columns, bins);
    const low = rgb(css("--floor"));
    const high = rgb(css("--echo-strong"));
    const offset = columns - this.rows.length;
    for (let c = 0; c < columns; c++) {
      const row = c >= offset ? this.rows[c - offset] : null;
      for (let b = 0; b < bins; b++) {
        const v = row ? row[b] / 255 : 0;
        const i = 4 * ((bins - 1 - b) * columns + c);
        for (let k = 0; k < 3; k++) data.data[i + k] = low[k] + v * (high[k] - low[k]);
        data.data[i + 3] = 255;
      }
    }
    ctx.putImageData(data, 0, 0);
  }
}
