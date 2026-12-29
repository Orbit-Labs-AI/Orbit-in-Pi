/** Documentation figures for Pi Background Task. Draw with: node scripts/pi/figures/draw.mjs pi-background-task */
import { FULL } from "../../../scripts/pi/figures/grid.mjs";

/** Sixteen pixels stand for a second; the names of the lanes stand left of zero. */
const ZERO = 152;
const second = (time) => ZERO + time * 16;
const TICKS = [0, 10, 20, 30, 40];

function lifecycle({ arrow, card, dot, pal, rule, text }) {
  const lane = (y, height, name, note) => [
    card({ x: FULL.x, y, width: FULL.width, height }),
    text({ x: 48, cy: y + height / 2 - 10, value: name, bold: true, color: pal.ink }),
    text({ x: 48, cy: y + height / 2 + 10, value: note, size: 13, color: pal.muted }),
  ];
  const message = (from, to, tone, value) => [
    card({ x: second(from), y: 120, width: second(to) - second(from), height: 44, radius: 8, tone }),
    text({ x: second(from) + 14, cy: 142, value, room: second(to) - second(from) - 20, color: pal.ink }),
  ];
  const task = (cy, from, to, name, state, color) => [
    dot({ cx: from + 16, cy, color }),
    text({ x: from + 28, cy, value: name, size: 13, mono: true, color: pal.ink }),
    text({ x: to - 16, cy, value: state, size: 13, color: pal.muted, anchor: "end" }),
  ];
  const [tests, server, edge] = [second(4), second(2), FULL.right - 1];
  return [
    lane(104, 76, { en: "Chat", zh: "对话" }, { en: "goes on", zh: "照常进行" }),
    lane(192, 112, { en: "Tasks", zh: "任务" }, { en: "in tmux", zh: "在 tmux 里" }),
    TICKS.map((time) => [
      rule({ from: [second(time), 308], to: [second(time), 314], color: pal.lineStrong }),
      text({ x: second(time), cy: 326, value: `${time} s`, size: 13, color: pal.muted, anchor: "middle" }),
    ]),
    message(0.5, 7.5, "well", { value: "task_start ×2", size: 13 }),
    message(8.5, 25.5, "well", { en: "Pi edits code and answers you", zh: "Pi 继续改代码、回答你的问题" }),
    message(26.5, 39.5, "well", [{ value: "completed ", color: pal.good }, "unit-tests · 22s"]),
    card({ x: tests, y: 204, width: second(26) - tests, height: 32, radius: 8, tone: "good" }),
    task(220, tests, second(26), "unit-tests", "42 passed", pal.good),
    `<path d="M${edge} 252H${server + 8}a8 8 0 0 0-8 8v16a8 8 0 0 0 8 8H${edge}z" fill="${pal.soft}"/>`,
    task(268, server, edge, "dev-server", { en: "still running", zh: "仍在运行" }, pal.solid),
    arrow({ from: [second(3), 164], via: [[second(3), 220]], to: [tests - 4, 220] }),
    arrow({ from: [second(1), 164], via: [[second(1), 268]], to: [server - 4, 268] }),
    arrow({ from: [second(26) + 4, 220], via: [[second(28), 220]], to: [second(28), 170], color: pal.solid }),
  ];
}

const STRIP = { x: 440, text: 456, right: 792 };
/** The bottom of the chat: the input field, and the tasks in the row below it. */
const INPUT = { y: 344, height: 36 };
const ROW = 404;

function panes({ card, dot, meter, pal, pointer, rule, text, textBox, windowFrame }) {
  const mono = (cy, value, look) => text({ x: STRIP.text, cy, value, size: 13, mono: true, ...look });
  const pane = (y, name) => [
    mono(y + 20, name, { bold: true, color: pal.ink }),
    text({
      x: STRIP.right,
      cy: y + 20,
      value: { en: "read-only", zh: "只读" },
      size: 13,
      color: pal.muted,
      anchor: "end",
    }),
  ];
  const started = (cy, name) => [
    dot({ cx: 62, cy }),
    text({
      x: 76,
      cy,
      value: [
        { value: "task_start ", color: pal.muted },
        { value: name, color: pal.accent },
      ],
      size: 13,
      mono: true,
    }),
  ];
  const listed = (x, name) => [
    dot({ cx: x, cy: ROW }),
    text({ x: x + 12, cy: ROW, value: name, size: 13, mono: true, color: pal.ink }),
  ];
  const command = (x, name, about) => [
    text({ x, cy: 458, value: name, size: 13, mono: true, bold: true, color: pal.accent }),
    text({ x, cy: 480, value: about, size: 13, color: pal.muted }),
  ];
  return [
    windowFrame({ x: FULL.x, y: 104, width: FULL.width, height: 322, title: "Rex" }),
    rule({ from: [STRIP.x, 140], to: [STRIP.x, 426] }),
    rule({ from: [STRIP.x, 283], to: [FULL.right, 283] }),
    card({ x: 44, y: 152, width: 384, height: 40, radius: 8, tone: "well" }),
    text({
      x: 58,
      cy: 172,
      value: { en: "Start the dev server and run the tests", zh: "启动开发服务器，再跑一遍测试" },
      color: pal.ink,
    }),
    started(218, "dev-server"),
    started(244, "unit-tests"),
    textBox({
      x: 58,
      y: 268,
      width: 340,
      height: 60,
      leading: 22,
      value: {
        en: "Both run beside us. I read their output when I need it and look at the parser meanwhile.",
        zh: "两个任务都在旁边运行。\n我先看解析器，需要时再读输出。",
      },
    }),
    card({ x: 44, y: INPUT.y, width: 384, height: INPUT.height, radius: 8 }),
    rule({ from: [58, INPUT.y + 10], to: [58, INPUT.y + 26], color: pal.ink, width: 1.5 }),
    card({ x: 320, y: ROW - 13, width: 108, height: 26, radius: 6, tone: "soft" }),
    listed(222, "unit-tests"),
    listed(334, "dev-server"),
    pointer({ x: 398, y: ROW + 3 }),
    card({ x: STRIP.x + 8, y: 146, width: FULL.right - STRIP.x - 16, height: 28, radius: 6, tone: "soft" }),
    pane(140, "bg: dev-server"),
    mono(196, "VITE v6.1.0  ready in 240 ms"),
    mono(222, "→ Local: localhost:5173"),
    pane(283, "bg: unit-tests"),
    mono(339, "test_parser.py ........."),
    meter({ x: STRIP.text, cy: 368, width: 264, share: 48 / 62 }),
    text({ x: STRIP.right, cy: 368, value: "48 / 62", size: 13, color: pal.ink, anchor: "end" }),
    command(FULL.x, "/bg panes close", { en: "closes the panes; the tasks go on", zh: "关闭窗格，任务继续运行" }),
    command(STRIP.x, "/bg panes rw", { en: "lets you type into new panes", zh: "让新窗格接受你的输入" }),
  ];
}

export const figures = [
  {
    id: "lifecycle",
    height: 352,
    title: { en: "Chat keeps moving while tasks run below", zh: "任务在下方后台运行，上方对话不中断" },
    subtitle: {
      en: "A finished task sends one notice back into the conversation",
      zh: "任务结束后发回一条完成通知，常驻服务继续运行",
    },
    render: lifecycle,
  },
  {
    id: "panes",
    height: 510,
    title: {
      en: "In Rex, a click below the input field opens or closes a task's pane",
      zh: "在 Rex 里，点输入框下方的任务，就能打开或关闭它的窗格",
    },
    subtitle: {
      en: "Up to 8 task panes share one strip at the side and close when their task ends",
      zh: "最多 8 个任务窗格共用侧边一栏，任务结束后自动关闭",
    },
    render: panes,
  },
];
