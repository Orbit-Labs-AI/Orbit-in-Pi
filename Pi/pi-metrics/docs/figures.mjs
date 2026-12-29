/** Documentation figures for Pi Metrics. Draw with: node scripts/pi/figures/draw.mjs pi-metrics */
import { FULL } from "../../../scripts/pi/figures/grid.mjs";
import { formatCost } from "../src/usage/totals.ts";

/** One turn, in seconds. */
const TURN = { firstToken: 0.4, lastToken: 3.4, end: 4.6, tokens: 420 };
const second = (time) => FULL.x + (time / TURN.end) * FULL.width;
/** How many tokens one stroke in the stream stands for. */
const STROKE = 10;

function timing({ card, formula, pal, rule, text }) {
  const { end, firstToken, lastToken, tokens } = TURN;
  const strokes = tokens / STROKE;
  const part = (from, to, tone) =>
    card({ x: second(from) + 1, y: 136, width: second(to) - second(from) - 2, height: 48, radius: 8, tone });
  const time = (at, anchor) => text({ x: second(at), cy: 120, value: `${at} s`, size: 13, color: pal.muted, anchor });
  const name = (at, value, note, color = pal.ink) => [
    text({ x: second(at) + 1, cy: 206, value, bold: true, color }),
    text({ x: second(at) + 1, cy: 227, value: note, size: 13, color: pal.muted }),
  ];
  const footer = (x, sign, label, value) =>
    text({
      x,
      cy: 316,
      size: 13,
      mono: true,
      value: [
        { value: `${sign} `, color: pal.solid },
        { value: `${label} `, color: pal.muted },
        { value, bold: true, color: pal.ink },
      ],
    });
  return [
    time(0),
    time(firstToken, "middle"),
    time(lastToken, "middle"),
    time(end, "end"),
    part(0, firstToken, "line"),
    part(firstToken, lastToken, "soft"),
    part(lastToken, end, "line"),
    Array.from({ length: strokes }, (_, index) => {
      const x = second(firstToken + ((index + 0.5) / strokes) * (lastToken - firstToken));
      return rule({ from: [x, 148], to: [x, 172], color: pal.solid, width: 2 });
    }),
    name(0, "TTFT", { en: "0.4 s", zh: "0.4 秒" }),
    name(
      firstToken,
      { en: "The model writes", zh: "模型输出" },
      { en: "420 tokens in 3.0 s", zh: "3.0 秒，420 个 token" },
      pal.accent,
    ),
    name(lastToken, { en: "A tool runs", zh: "工具执行" }, { en: "1.2 s, not counted", zh: "1.2 秒，不计入" }),
    card({ x: FULL.x, y: 256, width: FULL.width, height: 92 }),
    rule({ from: [FULL.center, 272], to: [FULL.center, 332] }),
    formula({
      cx: (FULL.x + FULL.center) / 2,
      cy: 302,
      size: 17,
      tex: String.raw`\frac{420\ \text{tokens}}{3.0\ \text{s}} = 140\ \text{tok/s}`,
    }),
    text({ x: 444, cy: 286, value: { en: "In Pi's footer", zh: "Pi 页脚显示" }, size: 13, color: pal.muted }),
    footer(444, "◷", "TTFT", "400ms obs"),
    footer(612, "↯", "EFF TPS", "140.0 tok/s"),
  ];
}

const RUNS = [
  {
    name: { en: "Main session", zh: "主会话" },
    note: { en: "your own turns", zh: "当前对话" },
    cost: 0.082,
    main: true,
  },
  { name: { en: "Subagents", zh: "子代理" }, note: { en: "started by tools", zh: "由工具启动" }, cost: 0.041 },
  {
    name: { en: "Background pi -p", zh: "后台 pi -p" },
    note: { en: "started in a shell", zh: "从 shell 启动" },
    cost: 0.024,
  },
  {
    name: { en: "AGY Swarm", zh: "AGY Swarm" },
    note: { en: "reported per worker", zh: "按子代理上报" },
    cost: 0.036,
    estimate: true,
  },
];
const sum = (runs) => runs.reduce((total, { cost }) => total + cost, 0);
const TOTAL = sum(RUNS);
const ESTIMATED = sum(RUNS.filter(({ estimate }) => estimate));
const BARS = { x: 216, width: 464 };
const dollars = (value) => `$${value.toFixed(3)}`;

function rollups({ card, pal, rule, text }) {
  const width = (cost) => (cost / TOTAL) * BARS.width;
  const amount = (cy, cost, look) => text({ x: 748, cy, value: dollars(cost), color: pal.ink, anchor: "end", ...look });
  const bar = (x, cy, cost, color) =>
    card({ x: x + 1, y: cy - 10, width: width(cost) - 2, height: 20, radius: 4, color });
  let start = BARS.x;
  const rows = RUNS.map(({ cost, estimate, main, name, note }, index) => {
    const [x, cy] = [start, 124 + index * 46];
    start += width(cost);
    return [
      text({ x: FULL.x, cy: cy - 9, value: name, bold: true, color: pal.ink }),
      text({ x: FULL.x, cy: cy + 10, value: note, size: 13, color: pal.muted }),
      bar(x, cy, cost, main ? pal.solid : pal.mid),
      rule({ from: [start, cy + 12], to: [start, cy + 34], color: pal.lineStrong, dashed: true }),
      amount(cy, cost),
      estimate && text({ x: 756, cy, value: { en: "on plan", zh: "订阅内" }, size: 13, color: pal.muted }),
    ];
  });
  const [{ cost: main }] = RUNS;
  return [
    rows,
    rule({ from: [FULL.x, 294], to: [FULL.right, 294], color: pal.lineStrong }),
    text({ x: FULL.x, cy: 320, value: { en: "Grand Total", zh: "总计" }, bold: true, color: pal.ink }),
    bar(BARS.x, 320, main, pal.solid),
    bar(BARS.x + width(main), 320, TOTAL - main, pal.mid),
    amount(320, TOTAL, { bold: true }),
    card({ x: FULL.x, y: 352, width: FULL.width, height: 48, tone: "well" }),
    text({ x: 48, cy: 376, value: { en: "In Pi's footer", zh: "Pi 页脚显示" }, size: 13, color: pal.muted }),
    text({
      x: BARS.x,
      cy: 376,
      size: 13,
      mono: true,
      value: [
        { value: "◇ ", color: pal.solid },
        { value: "COST ", color: pal.muted },
        {
          value: formatCost({ cost: TOTAL, equivalentCost: ESTIMATED }, dollars),
          bold: true,
          color: pal.ink,
        },
      ],
    }),
  ];
}

export const figures = [
  {
    id: "timing",
    height: 380,
    title: { en: "Tool time stays out of model speed", zh: "工具执行耗时不计入模型生成速率" },
    subtitle: {
      en: "TTFT is the wait for the first token. EFF TPS counts only the time in which the model writes.",
      zh: "TTFT 是等到第一个 token 的时间。EFF TPS 只算模型输出的那一段。",
    },
    render: timing,
  },
  {
    id: "rollups",
    height: 432,
    title: { en: "Every child run is counted once in one Grand Total", zh: "主会话与所有子运行的开销汇总为一个总计" },
    subtitle: {
      en: "The plan covers the Swarm. Its value at API rates is not an extra charge.",
      zh: "Swarm 的用量在订阅内，按 API 价格折算的金额不会另行收取。",
    },
    render: rollups,
  },
];
