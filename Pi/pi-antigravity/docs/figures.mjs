/** Documentation figures for Pi Antigravity. Draw with: node scripts/pi/figures/draw.mjs pi-antigravity */
import { FULL, split } from "../../../scripts/pi/figures/grid.mjs";

/** Three steps in each row: what you type, the process that answers, what that process works with. */
const STEPS = split({ x: 48, width: 744 }, 3, 45);
const ROW = { height: 144, card: 88 };

function processes({ arrow, card, chip, meter, pal, text }) {
  const row = (y, title, tone) => [
    card({ x: FULL.x, y, width: FULL.width, height: ROW.height, tone }),
    text({ x: STEPS[0].x, cy: y + 22, value: title, size: 13, color: pal.muted }),
    STEPS.map(({ width, x }) => card({ x, y: y + 42, width, height: ROW.card, radius: 8 })),
  ];
  const step = (index, y, name, note) => [
    text({ x: STEPS[index].x + 16, cy: y + 70, value: name, bold: true, color: pal.ink }),
    note && text({ x: STEPS[index].x + 16, cy: y + 98, value: note, size: 13, color: pal.muted }),
  ];
  const next = (index, y, look) =>
    arrow({ from: [STEPS[index].right + 8, y + 86], to: [STEPS[index + 1].x - 8, y + 86], ...look });
  const [everyday, workflow] = [104, 264];
  const profile = (name) => [{ value: "agy " }, { value: name, bold: false, color: pal.muted }];
  return [
    row(everyday, { en: "An ordinary message", zh: "普通消息" }, "well"),
    step(
      0,
      everyday,
      { en: "“Fix the failing test”", zh: "“修好失败的测试”" },
      { en: "you can steer it as it runs", zh: "运行中随时可以插话" },
    ),
    step(1, everyday, profile("strict"), { en: "with Pi's prompt", zh: "用 Pi 的提示词" }),
    step(2, everyday, { en: "Pi's own tools", zh: "Pi 自己的工具" }),
    chip({ x: STEPS[2].x + 16, cy: everyday + 100, value: "codemode" }),
    chip({ x: STEPS[2].x + 102, cy: everyday + 100, value: "artifact" }),
    next(0, everyday),
    next(1, everyday, { both: true, color: pal.solid }),
    row(workflow, { en: "A workflow of Antigravity", zh: "Antigravity 的工作流" }, "soft"),
    step(
      0,
      workflow,
      { value: "/agy swarm …", mono: true, size: 13 },
      { en: "or boost, teamwork, goal", zh: "或 boost、teamwork、goal" },
    ),
    step(1, workflow, profile("orchestration"), { en: "with its own prompt and tools", zh: "用它自己的提示词和工具" }),
    step(2, workflow, { en: "Workers", zh: "多个工作代理" }),
    text({
      x: STEPS[2].right - 16,
      cy: workflow + 70,
      value: { en: "board in Rex", zh: "看板在 Rex 里" },
      size: 13,
      color: pal.muted,
      anchor: "end",
    }),
    split({ x: STEPS[2].x + 16, width: STEPS[2].width - 32 }, 3, 8).map(({ width, x }, index) =>
      meter({ x, cy: workflow + 100, width, share: [0.85, 0.5, 0.65][index] }),
    ),
    next(0, workflow),
    next(1, workflow, { color: pal.solid }),
  ];
}

const [PERSONAL, WORK] = split(FULL, 2, 72);
const ACCOUNTS = [
  { at: PERSONAL, id: "antigravity-1", label: { en: "Personal", zh: "个人" }, left: [78.2, 89.5] },
  { at: WORK, id: "antigravity-2", label: { en: "Work", zh: "工作" }, left: [96.4, 98.1] },
];
const WINDOWS = [
  { en: "5 hours", zh: "5 小时" },
  { en: "Week", zh: "每周" },
];

function accounts({ arrow, card, meter, pal, text }) {
  return [
    ACCOUNTS.map(({ at, id, label, left }) => [
      card({ x: at.x, y: 104, width: at.width, height: 164 }),
      text({ x: at.x + 20, cy: 132, value: id, mono: true, bold: true, color: pal.accent }),
      text({ x: at.right - 20, cy: 132, value: label, size: 13, color: pal.muted, anchor: "end" }),
      text({
        x: at.x + 20,
        cy: 162,
        value: { en: "Its own sign-in, conversations and quota", zh: "登录、对话和额度都是自己的" },
      }),
      left.map((percent, index) => {
        const cy = 202 + index * 30;
        return [
          text({ x: at.x + 20, cy, value: WINDOWS[index], size: 13, color: pal.muted }),
          meter({ x: at.x + 84, cy, width: 180, share: percent / 100 }),
          text({ x: at.right - 20, cy, value: `${percent.toFixed(1)}%`, size: 13, color: pal.ink, anchor: "end" }),
        ];
      }),
      arrow({ from: [at.center, 304], to: [at.center, 278] }),
    ]),
    arrow({ from: [PERSONAL.right + 10, 186], to: [WORK.x - 10, 186], both: true, color: pal.solid }),
    text({ x: FULL.center, cy: 166, value: "/model", size: 13, mono: true, color: pal.accent, anchor: "middle" }),
    card({ x: FULL.x, y: 312, width: FULL.width, height: 64, tone: "soft" }),
    text({ x: 52, cy: 344, value: "~/.gemini", mono: true, bold: true, color: pal.accent }),
    text({
      x: 156,
      cy: 344,
      value: {
        en: "One set of rules, skills, plugins, MCP servers and hooks, linked into both",
        zh: "规则、技能、插件、MCP 服务器和 Hook 只有一份，两个账号都链接到这里",
      },
    }),
  ];
}

export const figures = [
  {
    id: "processes",
    height: 440,
    title: {
      en: "Normal turns use Pi's tools; /agy swarm starts AGY workers",
      zh: "日常对话用 Pi 的工具，/agy swarm 启动 AGY 子代理",
    },
    subtitle: {
      en: "Both run in the same Pi session, each in an agy process of its own",
      zh: "两种方式在同一个 Pi 会话里使用，各有一个 agy 进程",
    },
    render: processes,
  },
  {
    id: "accounts",
    height: 408,
    title: {
      en: "Isolated Google accounts, one shared set of rules and skills",
      zh: "Google 账号彼此隔离，规则与技能自动共用",
    },
    subtitle: {
      en: "Switch in mid-conversation; the bars show what is left of each quota",
      zh: "对话中途可以切换；进度条是各账号剩余的额度",
    },
    render: accounts,
  },
];
