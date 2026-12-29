/** The picture on the front page. Draw with: node scripts/pi/figures/draw.mjs . */
import { hue } from "../scripts/pi/figures/theme.mjs";

const PI = { x: 196, y: 180, width: 304, height: 412, right: 500 };
/** The viewer beside the chat, and the page in it. */
const VIEWER = { x: 520, y: 180, width: 288, height: 232, right: 808, bottom: 412 };
const CHAT = { x: 212, text: 220, right: 484 };
const BANNER = { x: 588, y: 104, width: 220 };

/** Which stretch of the window's edge a plugin fills, and what it does there. */
const LEFT = [
  {
    tool: "pi-rich-content",
    name: "Pi Rich Content",
    from: 228,
    to: 330,
    en: "Files and formulas",
    zh: "附件和公式",
  },
  { tool: "pi-antigravity", name: "Pi Antigravity", from: 344, to: 422, en: "Google's agents", zh: "Google 的多代理" },
  { tool: "translator", name: "Translator", from: 436, to: 496, en: "Chinese to English", zh: "中文写，英文发" },
  { tool: "pi-metrics", name: "Pi Metrics", from: 568, to: 584, en: "Speed and cost", zh: "速度和花费" },
];
const RIGHT = [
  {
    tool: "pi-background-task",
    name: "Pi Background Task",
    from: 506,
    to: 526,
    cy: 509,
    en: "Long jobs, one click away",
    zh: "长任务，一点就开",
  },
  {
    tool: "pi-models",
    name: "Pi Models",
    from: 546,
    to: 562,
    cy: 558,
    en: "Several accounts of one provider",
    zh: "一家服务商，多个账号",
  },
];

function names({ pal, text }, { en, name, tool, zh }, { anchor, cy, x }) {
  return [
    text({ x, cy: cy - 9, value: name, bold: true, color: hue(tool, pal.theme).accent, anchor }),
    text({ x, cy: cy + 10, value: { en, zh }, size: 13, color: pal.muted, anchor }),
  ];
}

function callout(parts, item, side) {
  const { pal, rule } = parts;
  const { from, to, tool, cy = (from + to) / 2 } = item;
  const [edge, x, anchor] = side === "left" ? [PI.x - 12, PI.x - 24, "end"] : [PI.right + 12, PI.right + 24];
  return [
    rule({ from: [edge, from], to: [edge, to], color: hue(tool, pal.theme).solid, width: 2 }),
    names(parts, item, { x, cy, anchor }),
  ];
}

/** Two agents of a Swarm, each in a color of its own as in the chat. */
function swarm({ pal, text }) {
  const [one, other] = [hue("pi-antigravity", pal.theme).accent, hue("pi-notify", pal.theme).accent];
  const [coordinator, figures] = [
    { value: "coordinator", bold: true, color: one },
    { value: "figures", bold: true, color: other },
  ];
  const message = (cy, from, to, said) => [
    text({ x: CHAT.text, cy, value: [from, { value: " → ", color: pal.muted }, to], size: 12.5, mono: true }),
    text({ x: CHAT.text, cy: cy + 20, value: said, size: 13 }),
  ];
  return [
    message(354, coordinator, figures, { en: "Check every number in the report", zh: "核对报告里的每个数字" }),
    message(396, figures, coordinator, { en: "One is wrong, on page 3", zh: "有一个错了，在第 3 页" }),
  ];
}

function chat(parts) {
  const { card, chip, dot, formula, pal, rule, text } = parts;
  const color = (tool) => hue(tool, pal.theme);
  const mono = (cy, value, look) => text({ x: CHAT.text, cy, value, size: 12.5, mono: true, color: pal.ink, ...look });
  return [
    card({ x: CHAT.x, y: 228, width: CHAT.right - CHAT.x, height: 34, radius: 8, tone: "well" }),
    chip({ x: 217, cy: 245, value: "[PDF #1]" }),
    text({ x: 300, cy: 245, value: { en: "Is it right?", zh: "这个结论对吗？" }, size: 13, color: pal.ink }),
    text({ x: CHAT.text, cy: 282, value: { en: "Yes, with one condition:", zh: "对，但要加一个条件：" }, size: 13 }),
    formula({ cx: 348, cy: 312, tex: String.raw`\mathbb{E}[X] = p\,v > 0`, size: 17 }),
    swarm(parts),
    card({ x: CHAT.x, y: 436, width: CHAT.right - CHAT.x, height: 60, radius: 8 }),
    text({ x: 226, cy: 455, value: "改第 3 页", size: 13, color: pal.ink }),
    text({ x: 226, cy: 478, value: "Correct page 3", size: 13, color: color("translator").accent }),
    dot({ cx: 328, cy: 516, color: color("pi-background-task").solid }),
    mono(516, "dev-server", { x: 338 }),
    dot({ cx: 430, cy: 516, color: pal.good }),
    mono(516, "tests", { x: 440 }),
    rule({ from: [PI.x, 535], to: [PI.right, 535] }),
    mono(554, [
      { value: "~/harbor  ", color: pal.muted },
      { value: "claude-opus · account 2", color: color("pi-models").accent },
    ]),
    mono(576, "142 tok/s · 18% · $0.18", { color: color("pi-metrics").accent }),
  ];
}

/** A page of the report with a passage that has a comment. */
function viewer(parts) {
  const { card, pal, rule, text, windowFrame } = parts;
  const { accent, mid, soft, solid } = hue("pi-rich-content", pal.theme);
  const left = VIEWER.x + 20;
  const line = (y, width, tone = "line") => card({ x: left, y, width, height: 5, radius: 2.5, tone });
  const bars = [30, 42, 37, 58];
  const base = 382;
  return [
    windowFrame({ ...VIEWER, title: "report.pdf", panel: true }),
    text({ x: VIEWER.right - 20, cy: 198, value: "3 / 12", size: 13, color: pal.muted, anchor: "end" }),
    line(236, 104),
    line(250, 88),
    card({ x: left - 6, y: 264, width: 116, height: 33, radius: 4, color: soft }),
    line(271, 104, "line"),
    line(285, 80, "line"),
    [311, 325, 339, 353].map((y, index) => line(y, [104, 92, 104, 60][index])),
    bars.map((height, index) =>
      card({ x: 684 + index * 26, y: base - height, width: 18, height, radius: 2, color: index === 3 ? solid : mid }),
    ),
    rule({ from: [678, base + 0.5], to: [788, base + 0.5], color: pal.lineStrong }),
    card({ x: 660, y: 256, width: 132, height: 50, radius: 8, lift: true }),
    text({ x: 672, cy: 272, value: "#1", size: 13, bold: true, color: accent }),
    text({ x: 672, cy: 291, value: { en: "Use the new sum", zh: "换成新的总数" }, size: 13, color: pal.ink }),
    rule({ from: [VIEWER.x, 424], to: [VIEWER.right, 424], color: solid, width: 2 }),
    names(
      parts,
      {
        tool: "pi-rich-content",
        name: "Pi Rich Content",
        en: "Read and reply beside the chat",
        zh: "在对话旁边阅读和批注",
      },
      { x: VIEWER.x, cy: 449 },
    ),
  ];
}

function overview(parts) {
  const { banner, pal, rule, windowFrame } = parts;
  const { accent, solid } = hue("pi-notify", pal.theme);
  return [
    windowFrame({ ...PI, title: "pi" }),
    chat(parts),
    viewer(parts),
    LEFT.map((item) => callout(parts, item, "left")),
    RIGHT.map((item) => callout(parts, item, "right")),
    banner({ ...BANNER, title: "Pi · harbor", body: "Ready for input", color: accent }),
    rule({ from: [BANNER.x - 12, 112], to: [BANNER.x - 12, 156], color: solid, width: 2 }),
    names(
      parts,
      { tool: "pi-notify", name: "Pi Notify", en: "Calls you when Pi waits", zh: "Pi 等你时才提醒" },
      { x: BANNER.x - 24, cy: 134, anchor: "end" },
    ),
  ];
}

export default [
  {
    id: "overview",
    preview: true,
    accent: "pi-rich-content",
    height: 624,
    title: { en: "One Pi window, and where each plugin works in it", zh: "一个 Pi 窗口，每个插件各管一处" },
    subtitle: { en: "Each installs on its own; take only what you need", zh: "都能单独安装，只装需要的就行" },
    render: overview,
  },
];
