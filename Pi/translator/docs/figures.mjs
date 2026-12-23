/** Documentation figures for Translator. Draw with: node scripts/pi/figures/draw.mjs translator */
import { FULL } from "../../../scripts/pi/figures/grid.mjs";

const SCREEN = { x: 32, width: 412, right: 444 };
const MODEL = { x: 508, width: 300, right: 808 };

function conversation({ arrow, card, pal, text, windowFrame }) {
  const message = (at, y, value) => [
    card({ x: at.x + 12, y, width: at.width - 24, height: 40, radius: 8, tone: "well" }),
    text({ x: at.x + 26, cy: y + 20, value, color: pal.ink }),
  ];
  const answer = (at, cy, value) => text({ x: at.x + 26, cy, value, color: pal.ink });
  const translation = (y, way, value) => [
    card({ x: SCREEN.x + 12, y, width: SCREEN.width - 24, height: 64, radius: 8, tone: "soft" }),
    text({ x: SCREEN.x + 26, cy: y + 20, value: `Translator · ${way}display only`, size: 13, color: pal.muted }),
    text({ x: SCREEN.x + 26, cy: y + 44, value, color: pal.accent }),
    card({ x: MODEL.x + 12, y, width: MODEL.width - 24, height: 64, radius: 8, tone: "empty" }),
    text({
      x: MODEL.x + MODEL.width / 2,
      cy: y + 32,
      value: { en: "not in the conversation", zh: "不在对话里" },
      size: 13,
      color: pal.muted,
      anchor: "middle",
    }),
  ];
  const between = (y, from, to, value) => [
    arrow({ from: [from, y], to: [to, y], color: pal.solid }),
    text({ x: (from + to) / 2, cy: y - 18, value, size: 13, color: pal.muted, anchor: "middle" }),
  ];
  const [question, reply] = ["Which test failed?", "The parser test failed."];
  return [
    windowFrame({
      x: SCREEN.x,
      y: 104,
      width: SCREEN.width,
      height: 284,
      title: { en: "Your screen", zh: "你的屏幕" },
    }),
    windowFrame({
      x: MODEL.x,
      y: 104,
      width: MODEL.width,
      height: 284,
      title: { en: "What the main model reads", zh: "主模型读到的" },
      panel: true,
    }),
    message(SCREEN, 152, question),
    message(MODEL, 152, question),
    translation(200, "Input · original · ", "哪个测试失败了？"),
    answer(SCREEN, 288, reply),
    answer(MODEL, 288, reply),
    translation(312, "Output · ", "解析器测试失败了。"),
    between(172, SCREEN.right + 10, MODEL.x - 10, "Input"),
    between(288, MODEL.x - 10, SCREEN.right + 10, { en: "Answer", zh: "回答" }),
  ];
}

const NAME = "`src/parser.ts`";
const MARKER = "__PT_f7a1b02c_0__";
const STEPS = [
  { step: { en: "You type", zh: "你输入" }, prose: "请检查", literal: NAME },
  { step: { en: "Sent for translation", zh: "发给翻译模型" }, prose: "请检查", literal: MARKER, away: true },
  { step: { en: "Comes back", zh: "翻译模型返回" }, prose: "Please check", literal: MARKER, away: true },
  { step: { en: "Sent to the main model", zh: "发给主模型" }, prose: "Please check", literal: NAME },
];

function literals({ arrow, card, chip, dot, pal, text }) {
  const row = (index) => 132 + index * 64;
  return [
    card({ x: 72, y: row(1) - 28, width: FULL.right - 72, height: 120, tone: "well" }),
    text({
      x: FULL.right - 20,
      cy: (row(1) + row(2)) / 2,
      value: { en: "a separate request", zh: "单独的请求" },
      size: 13,
      color: pal.muted,
      anchor: "end",
    }),
    STEPS.map(({ away, literal, prose, step }, index) => {
      const cy = row(index);
      return [
        !away && card({ x: 72, y: cy - 28, width: FULL.right - 72, height: 56 }),
        dot({ cx: 44, cy, r: 5, color: away ? pal.lineStrong : pal.solid }),
        index > 0 && arrow({ from: [44, row(index - 1) + 11], to: [44, cy - 11] }),
        text({ x: 92, cy, value: step, bold: true, color: pal.ink }),
        text({ x: 292, cy, value: prose, color: pal.ink }),
        chip({ x: 392, cy, value: literal, tone: away ? "card" : "soft" }),
      ];
    }),
  ];
}

export const figures = [
  {
    id: "conversation",
    height: 420,
    title: {
      en: "You can read both languages while the model sees only English",
      zh: "你能看到中英对照，主模型只看到英文",
    },
    subtitle: {
      en: "With Input and Output on. The Chinese cards never enter the next turn.",
      zh: "同时开启 Input 和 Output 时，中文卡片不会进入下一轮对话。",
    },
    render: conversation,
  },
  {
    id: "literals",
    height: 384,
    title: { en: "The filename skips the translation step", zh: "文件名不经过翻译模型" },
    subtitle: {
      en: "Backticks keep a name intact. The marker is checked before the original goes back in.",
      zh: "用反引号标出要保留的内容。Translator 核对占位符后，再把原文放回去。",
    },
    render: literals,
  },
];
