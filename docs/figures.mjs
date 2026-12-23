/** The picture on the front page. Draw with: node scripts/pi/figures/draw.mjs . */
import { hue } from "../scripts/pi/figures/theme.mjs";

const WINDOW = { x: 196, y: 132, width: 448, height: 396, right: 644 };
/** Where the chat ends and the strip beside it begins, and where the footer begins. */
const SPLIT = 428;
const FOOTER = 480;
const CHAT = { x: 212, right: 412 };
const STRIP = { x: 444, width: 184, right: 628 };

/** Which stretch of the window's edge a plugin fills, and what it does there. */
const LEFT = [
  {
    tool: "pi-rich-content",
    name: "Pi Rich Content",
    from: 180,
    to: 364,
    en: "Files, formulas, tables",
    zh: "附件、公式、表格",
  },
  { tool: "translator", name: "Translator", from: 392, to: 464, en: "Chinese to English", zh: "中文写，英文发" },
  { tool: "pi-metrics", name: "Pi Metrics", from: 492, to: 516, en: "Speed and cost", zh: "速度和花费" },
];
const RIGHT = [
  {
    tool: "pi-rich-content",
    name: "Pi Rich Content",
    from: 180,
    to: 304,
    en: "Read beside the chat",
    zh: "在对话旁边读文件",
  },
  {
    tool: "pi-background-task",
    name: "Pi Background Task",
    from: 328,
    to: 392,
    en: "Long jobs go on",
    zh: "长任务在后台跑",
  },
  { tool: "pi-antigravity", name: "Pi Antigravity", from: 416, to: 468, en: "Google's agents", zh: "Google 的多代理" },
  { tool: "pi-models", name: "Pi Models", from: 492, to: 516, en: "Several accounts", zh: "一家多个账号" },
];

function callout({ pal, rule, text }, { en, from, name, to, tool, zh }, side) {
  const { accent, solid } = hue(tool, pal.theme);
  const [edge, x, anchor] =
    side === "left" ? [WINDOW.x - 12, WINDOW.x - 24, "end"] : [WINDOW.right + 12, WINDOW.right + 24];
  const middle = (from + to) / 2;
  return [
    rule({ from: [edge, from], to: [edge, to], color: solid, width: 2 }),
    text({ x, cy: middle - 9, value: name, bold: true, color: accent, anchor }),
    text({ x, cy: middle + 10, value: { en, zh }, size: 13, color: pal.muted, anchor }),
  ];
}

const CASES = [
  [{ en: "Case", zh: "情形" }, "p", "v"],
  ["A", "0.6", "3.2"],
  ["B", "0.4", "1.1"],
];

function chat({ card, chip, formula, pal, rule, text }) {
  const say = (cy, value, look) => text({ x: CHAT.x, cy, value, size: 13, ...look });
  return [
    card({ x: 208, y: 180, width: 208, height: 34, radius: 8, tone: "well" }),
    chip({ x: 213, cy: 197, value: "[PDF #1]" }),
    text({ x: 296, cy: 197, value: { en: "Is it right?", zh: "这个结论对吗？" }, size: 13, color: pal.ink }),
    say(236, { en: "Yes, with one condition:", zh: "对，但要加一个条件：" }),
    formula({ cx: 312, cy: 270, tex: String.raw`\mathbb{E}[X] = p\,v > 0`, size: 17 }),
    CASES.map(([name, p, v], index) => {
      const cy = 306 + index * 24;
      const look = { cy, size: 13, bold: !index, color: index ? pal.body : pal.ink };
      return [
        text({ x: CHAT.x, value: name, ...look }),
        text({ x: 328, value: p, anchor: "end", ...look }),
        text({ x: CHAT.right, value: v, anchor: "end", ...look }),
      ];
    }),
    rule({ from: [CHAT.x, 318], to: [CHAT.right, 318], color: pal.lineStrong }),
    card({ x: 208, y: 392, width: 208, height: 72, radius: 8 }),
    say(416, "改第 3 页", { color: pal.ink, x: 222 }),
    text({ x: 222, cy: 442, value: "Fix page 3", size: 13, color: hue("translator", pal.theme).accent }),
  ];
}

const JOBS = [
  { name: "dev-server", state: { en: "running", zh: "运行中" } },
  { name: "pytest", state: "48 / 62" },
  { name: "build", state: { en: "done", zh: "完成" }, done: true },
];

function strip({ card, dot, meter, pal, rule, text }) {
  const { mid, solid } = hue("pi-rich-content", pal.theme);
  const running = hue("pi-background-task", pal.theme).solid;
  const mono = (cy, value, look) => text({ x: STRIP.x, cy, value, size: 12.5, mono: true, color: pal.ink, ...look });
  const right = { x: STRIP.right, anchor: "end", color: pal.muted };
  const line = (y, width) => card({ x: 456, y, width, height: 5, radius: 2.5, tone: "line" });
  const bars = [30, 42, 37, 58];
  return [
    mono(186, "report.pdf"),
    mono(186, "1/12", right),
    card({ x: STRIP.x, y: 202, width: STRIP.width, height: 102, radius: 6 }),
    [52, 72, 64, 72, 40].map((width, index) => line(217 + index * 13, width)),
    bars.map((height, index) =>
      card({ x: 544 + index * 18, y: 288 - height, width: 12, height, radius: 2, color: index === 3 ? solid : mid }),
    ),
    rule({ from: [540, 288.5], to: [616, 288.5], color: pal.lineStrong }),
    JOBS.map(({ done, name, state }, index) => {
      const cy = 336 + index * 24;
      return [
        dot({ cx: STRIP.x + 4, cy, color: done ? pal.good : running }),
        mono(cy, name, { x: STRIP.x + 16 }),
        text({ ...right, cy, value: state, size: 13 }),
      ];
    }),
    mono(426, "/agy swarm"),
    text({ ...right, cy: 426, value: { en: "3 workers", zh: "3 个代理" }, size: 13 }),
    [0.9, 0.55, 0.7].map((share, index) =>
      meter({ x: STRIP.x + index * 64, cy: 454, width: 56, share, color: hue("pi-antigravity", pal.theme).solid }),
    ),
  ];
}

function overview(parts) {
  const { banner, pal, rule, text, windowFrame } = parts;
  const footer = (x, value, tool, anchor) =>
    text({ x, cy: 504, value, size: 12.5, mono: true, color: hue(tool, pal.theme).accent, anchor });
  return [
    windowFrame({ ...WINDOW, title: "pi" }),
    chat(parts),
    strip(parts),
    rule({ from: [SPLIT, 168], to: [SPLIT, FOOTER] }),
    rule({ from: [SPLIT, 316], to: [WINDOW.right, 316] }),
    rule({ from: [SPLIT, 404], to: [WINDOW.right, 404] }),
    rule({ from: [WINDOW.x, FOOTER], to: [WINDOW.right, FOOTER] }),
    footer(CHAT.x, "142 tok/s · 18% · $0.18", "pi-metrics"),
    footer(STRIP.right, "claude · account 2", "pi-models", "end"),
    LEFT.map((item) => callout(parts, item, "left")),
    RIGHT.map((item) => callout(parts, item, "right")),
    banner({
      x: 588,
      y: 100,
      width: 220,
      title: "Pi · harbor",
      body: "Ready for input",
      color: hue("pi-notify", pal.theme).accent,
    }),
  ];
}

export default [
  {
    id: "overview",
    preview: true,
    accent: "pi-rich-content",
    height: 560,
    title: { en: "One Pi window, and where each plugin works in it", zh: "一个 Pi 窗口，每个插件各管一处" },
    subtitle: { en: "Each installs on its own; take only what you need", zh: "都能单独安装，只装需要的就行" },
    render: overview,
  },
];
