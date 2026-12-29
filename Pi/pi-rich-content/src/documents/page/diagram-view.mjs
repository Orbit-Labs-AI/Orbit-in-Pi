import { Article } from "./article.mjs";
import { markup, xml } from "./markup.mjs";
import { node, sourceText } from "./view.mjs";

const limit = 2000;
function number(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || Math.abs(n) > 1_000_000) throw new Error("Invalid drawing coordinate.");
  return n;
}

function svg(tag, attrs = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  return element;
}

function canvas({ nodes = [], edges = [] }) {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) throw new Error("Expected Canvas nodes and edges.");
  return {
    shapes: nodes.map((n) => ({ ...n, label: n.text ?? n.file ?? n.url ?? n.label })),
    links: edges.map((edge) => ({
      from: edge.fromNode,
      to: edge.toNode,
      label: edge.label,
      arrow: edge.toEnd !== "none",
    })),
  };
}

function excalidraw({ elements }) {
  if (!Array.isArray(elements)) throw new Error("Missing Excalidraw elements.");
  return {
    shapes: elements
      .filter((el) => !el.isDeleted)
      .map((el) => ({
        ...el,
        label: el.text,
        outline: el.type !== "text",
        arrow: el.type === "arrow",
      })),
    links: [],
  };
}

async function drawio(source) {
  let doc = xml(source);
  const page = doc.querySelector("diagram");
  if (page && !page.firstElementChild) {
    const { inflate } = await import("./zip-reader.mjs");
    const encoded = Uint8Array.from(atob(page.textContent.trim()), (ch) => ch.charCodeAt(0));
    doc = xml(decodeURIComponent(new TextDecoder().decode(await inflate(encoded, "deflate-raw", 4 * 1024 ** 2))));
  }
  const shapes = [],
    links = [];
  const graph = doc.querySelector("mxGraphModel");
  if (!graph) throw new Error("Missing draw.io graph.");
  for (const cell of graph.querySelectorAll("mxCell")) {
    const attr = (key) => cell.getAttribute(key);
    const label = markup(attr("value") ?? "").textContent;
    if (attr("edge") === "1") links.push({ from: attr("source"), to: attr("target"), label, arrow: true });
    if (attr("vertex") !== "1") continue;
    const geo = cell.querySelector("mxGeometry");
    if (!geo) continue;
    const type = /ellipse/.test(attr("style")) ? "ellipse" : "rectangle";
    shapes.push({
      id: cell.id,
      parent: attr("parent"),
      lane: /\bswimlane\b/.test(attr("style")),
      type,
      label,
      ...Object.fromEntries(["x", "y", "width", "height"].map((name) => [name, geo.getAttribute(name)])),
    });
  }
  const parents = new Map(shapes.map((shape) => [shape.id, shape]));
  for (const shape of shapes) {
    let parent = parents.get(shape.parent);
    let depth = 0;
    while (parent) {
      if (++depth > 64) throw new Error("Drawing containers exceed 64 levels or form a cycle.");
      shape.dx = (shape.dx ?? 0) + number(parent.x);
      shape.dy = (shape.dy ?? 0) + number(parent.y);
      parent = parents.get(parent.parent);
    }
  }
  for (const shape of shapes) {
    shape.x = number(shape.x) + (shape.dx ?? 0);
    shape.y = number(shape.y) + (shape.dy ?? 0);
  }
  return { shapes, links };
}

function dot(source) {
  const body = /^\s*(?:strict\s+)?(?:di)?graph\b[^{]*\{([\s\S]*)\}\s*$/i.exec(source)?.[1];
  if (!body || body.length > 100_000) throw new Error("Expected a simple DOT graph up to 100,000 characters.");
  const shapes = new Map(),
    links = [];
  const statements = body.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (s) =>
    s.startsWith('"') ? s : "",
  );
  if (/[{}]|\bsubgraph\b|\[[^\]]*[;\n]/.test(statements))
    throw new Error("DOT clusters and compound statements need a full graph layout engine.");
  for (const piece of statements.split(/[;\n]/)) {
    const statement = piece.trim();
    if (!statement || /^(?:\/\/|#|graph\b|node\b|edge\b|\w+\s*=)/.test(statement)) continue;
    const [chain] = statement.split("[");
    const names = chain.split(/\s*(?:->|--)\s*/).map((id) => id.trim());
    if (names.some((id) => !/^(?:"[^"]+"|[\w\u0080-\uffff]+)$/.test(id)))
      throw new Error("Unsupported DOT node syntax.");
    const ids = names.map((id) => id.replace(/^"|"$/g, ""));
    const label = /\blabel\s*=\s*"([^"]*)"/.exec(statement)?.[1];
    for (const [i, id] of ids.entries()) {
      if (!shapes.has(id))
        shapes.set(id, {
          id,
          label: id,
          width: 150,
          height: 64,
          x: 200 * (shapes.size % 3),
          y: 120 * Math.floor(shapes.size / 3),
        });
      if (i) links.push({ from: ids[i - 1], to: id, label, arrow: chain.includes("->") });
      if (shapes.size + links.length > limit) throw new Error("The graph has too many nodes or connections.");
    }
    if (ids.length === 1 && label) shapes.get(ids[0]).label = label;
  }
  return { shapes: [...shapes.values()], links };
}

function labelLines(value, width, height, measure) {
  const lines = [];
  const maximum = Math.min(50, Math.max(1, Math.floor((height - 4) / 19)));
  const limit = Math.max(16, width - 12);
  let cut = false;
  for (const token of value.split(/(\n|\s+|[\u3000-\u9fff])/u)) {
    if (!token) continue;
    if (!lines.length) lines.push("");
    if (token.includes("\n")) {
      lines.push("");
      continue;
    }
    if (lines.at(-1) && measure(lines.at(-1) + token) > limit) lines.push("");
    for (const char of token) {
      if (measure(lines.at(-1) + char) > limit) lines.push("");
      if (lines.length > maximum) {
        cut = true;
        break;
      }
      if (lines.at(-1) || char.trim()) lines[lines.length - 1] += char;
    }
    if (cut) break;
  }
  lines.length = Math.min(lines.length, maximum);
  if (cut && lines.length) {
    let last = lines.at(-1);
    while (last && measure(last + "…") > limit) last = last.slice(0, -1);
    lines[lines.length - 1] = last + "…";
  }
  return lines;
}

function draw({ shapes, links }) {
  if (!shapes.length || shapes.length + links.length > limit)
    throw new Error("Expected 1 to 2,000 shapes and connections.");
  const scene = svg("svg", { role: "img", stroke: "currentColor", fill: "none", "stroke-width": 1.8 });
  const marker = svg("marker", { id: "tip", orient: "auto", markerWidth: 8, markerHeight: 8, refX: 8, refY: 4 });
  marker.append(svg("path", { d: "M0,0 L8,4 L0,8Z", fill: "currentColor", stroke: "none" }));
  scene.append(marker);
  const positions = new Map();
  const labels = [];
  for (const shape of shapes) {
    const x = number(shape.x),
      y = number(shape.y),
      w = Math.max(1, number(shape.width)),
      h = Math.max(1, number(shape.height));
    const cx = x + w / 2,
      cy = y + h / 2;
    positions.set(shape.id, { cx, cy, w, h });
    // Its label is drawn over everything, and still a part of it for who points at either.
    const own = { id: `shape-${positions.size}`, "pointer-events": "all", "aria-label": shape.label ?? "" };
    if (shape.points) {
      if (!Array.isArray(shape.points) || shape.points.length > 10_000) throw new Error("Too many points on a line.");
      const points = shape.points.map(([a, b]) => [x + number(a), y + number(b)].join(",")).join(" ");
      scene.append(svg("polyline", { points, "marker-end": shape.arrow ? "url(#tip)" : "none" }));
    } else if (shape.type === "ellipse") scene.append(svg("ellipse", { cx, cy, rx: w / 2, ry: h / 2, ...own }));
    else if (shape.type === "diamond")
      scene.append(svg("polygon", { points: `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`, ...own }));
    else if (shape.outline !== false) scene.append(svg("rect", { x, y, width: w, height: h, rx: 6, ...own }));
    if (shape.label) labels.push([cx, shape.lane ? y + 16 : cy, shape.label, w, shape.lane ? 26 : h, own.id]);
  }
  for (const { from, to, label, arrow } of links) {
    const a = positions.get(from),
      b = positions.get(to);
    if (!a || !b) continue;
    const dx = b.cx - a.cx,
      dy = b.cy - a.cy;
    if (!dx && !dy) continue;
    const ratio = (box) => 0.5 / Math.max(Math.abs(dx) / box.w, Math.abs(dy) / box.h);
    const start = ratio(a),
      end = ratio(b);
    scene.append(
      svg("line", {
        x1: a.cx + dx * start,
        y1: a.cy + dy * start,
        x2: b.cx - dx * end,
        y2: b.cy - dy * end,
        "marker-end": arrow ? "url(#tip)" : "none",
      }),
    );
    if (label) labels.push([a.cx + dx / 2, a.cy + dy / 2 - 12, label]);
  }
  const measure = document.createElement("canvas").getContext("2d");
  measure.font = "16px " + getComputedStyle(document.body).fontFamily;
  for (const [x, y, label, w, h, of] of labels) {
    const text = svg("text", {
      x,
      y,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      fill: "currentColor",
      stroke: "none",
      "font-size": 16,
    });
    const value = String(label);
    const shown = value.length > 500 ? value.slice(0, 499) + "…" : value;
    const lines = w ? labelLines(shown, w, h, (value) => measure.measureText(value).width) : [shown];
    text.setAttribute("aria-label", value);
    if (of) text.dataset.of = of;
    for (const [i, line] of lines.entries()) {
      const part = svg("tspan", { x, y: y + (i - (lines.length - 1) / 2) * 19 });
      part.textContent = line;
      text.append(part);
    }
    if (shown !== value || lines.at(-1)?.endsWith("…")) scene.dataset.shortened = "";
    scene.append(text);
  }
  return scene;
}

export async function openView(stage, options) {
  const source = await sourceText(options.source);
  if (!["drawio", "dot", "canvas", "excalidraw"].includes(options.format)) throw new Error("Unknown drawing syntax.");
  const graph =
    options.format === "drawio"
      ? await drawio(source)
      : options.format === "dot"
        ? dot(source)
        : options.format === "canvas"
          ? canvas(JSON.parse(source))
          : excalidraw(JSON.parse(source));
  const scene = draw(graph);
  const body = node("div", "drawing-sheet");
  body.append(scene);
  const view = new Article(stage, options, [{ title: options.name, body }]);
  const { x, y, width, height } = scene.getBBox();
  scene.setAttribute("viewBox", [x - 16, y - 16, width + 32, height + 32].join(" "));
  scene.setAttribute("width", "100%");
  const info = [
    "Basic shapes",
    scene.hasAttribute("data-shortened") ? "labels shortened" : "",
    options.format === "drawio" ? "first diagram" : "",
  ]
    .filter(Boolean)
    .join(", ");
  view.note = { text: info, title: "Simplified drawing: " + info + ". See Source for the original." };
  return view;
}
