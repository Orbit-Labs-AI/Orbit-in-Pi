/** Documentation figures for Pi Notify. Draw with: node scripts/pi/figures/draw.mjs pi-notify */
import { column, FULL, split } from "../../../scripts/pi/figures/grid.mjs";

/** What can happen in a session, in the order it is drawn; only the last one rings. */
const EVENTS = [
  { name: { en: "A retry", zh: "自动重试" }, note: { en: "after an error", zh: "出错之后" } },
  { name: { en: "A queued turn", zh: "排队的消息" }, note: { en: "starts by itself", zh: "自动接着跑" } },
  { name: { en: "A subagent ends", zh: "子代理结束" }, note: { en: "Pi goes on", zh: "Pi 继续工作" } },
  { name: { en: "You press Esc", zh: "你按下 Esc" }, note: { en: "you are here anyway", zh: "你就在旁边" } },
  { name: { en: "Pi is done", zh: "Pi 做完了" }, note: { en: "and waits for you", zh: "正在等你" }, rings: true },
];
const TRACK = 224;

function flow({ banner, bell, dot, pal, rule, text }) {
  const stops = split(FULL, EVENTS.length, 16);
  const last = stops.at(-1);
  return [
    rule({ from: [stops[0].center, TRACK], to: [last.center, TRACK], color: pal.lineStrong, width: 1.5 }),
    rule({ from: [last.center, 164], to: [last.center, TRACK], color: pal.solid, width: 1.5 }),
    EVENTS.map(({ name, note, rings }, index) => {
      const { center } = stops[index];
      return [
        dot({ cx: center, cy: TRACK, r: rings ? 8 : 6, color: rings ? pal.solid : pal.lineStrong, hollow: !rings }),
        !rings && bell({ cx: center, cy: TRACK - 30, silent: true, color: pal.arrow }),
        text({
          x: center,
          cy: TRACK + 30,
          value: name,
          bold: true,
          color: rings ? pal.accent : pal.ink,
          anchor: "middle",
        }),
        text({ x: center, cy: TRACK + 51, value: note, size: 13, color: pal.muted, anchor: "middle" }),
      ];
    }),
    banner({ ...column(8, 5), y: 104, title: "Pi · harbor", body: "Ready for input" }),
  ];
}

const [SHELL, PI, APP] = split(FULL, 3, 16);

function surfaces({ arrow, banner, pal, text, windowFrame }) {
  const source = (at, title, lines, notice) => [
    windowFrame({ x: at.x, y: 104, width: at.width, height: 120, title }),
    lines.map((value, index) =>
      text({ x: at.x + 16, cy: 166 + index * 26, value, size: 13, mono: true, color: pal.ink }),
    ),
    arrow({ from: [at.center, 234], to: [at.center, 262], color: pal.solid }),
    banner({ x: at.x, y: 272, width: at.width, ...notice }),
  ];
  const quiet = (value) => ({ value, color: pal.muted });
  return [
    source(SHELL, { en: "Command line", zh: "命令行" }, ['$ pi-notify "Tests done"', quiet("    --title CI")], {
      title: "CI",
      body: "Tests done",
    }),
    source(PI, "Pi", [quiet("$ npm test"), "42 passed"], { title: "Pi · harbor", body: "Ready for input" }),
    source(APP, { en: "Desktop app", zh: "桌面应用" }, ["notifier.notify({", quiet('  title: "Export" … })')], {
      title: "Export",
      body: "3 files saved",
    }),
  ];
}

export const figures = [
  {
    id: "flow",
    height: 308,
    title: { en: "Alerts only when Pi really waits for you", zh: "只在 Pi 真正停下来等你时才提醒" },
    subtitle: {
      en: "Retries, queued turns, stopped runs and subagents stay quiet",
      zh: "自动重试、排队轮次、手动中止与子代理都会保持安静",
    },
    render: flow,
  },
  {
    id: "surfaces",
    preview: true,
    height: 364,
    title: {
      en: "One macOS banner across terminal, Pi and desktop apps",
      zh: "命令行、Pi 与桌面应用共用同一套 macOS 横幅",
    },
    subtitle: {
      en: "Each asks macOS once and never falls back to a surprise dialog",
      zh: "三种入口都只向 macOS 请求一次通知，不会擅自改弹对话框",
    },
    render: surfaces,
  },
];
