/** Documentation figures for Pi Rich Content. Draw with: node scripts/pi/figures/draw.mjs pi-rich-content */
import { FULL, split } from "../../../scripts/pi/figures/grid.mjs";

const CHAT = 58;
/** Where the separate viewer pane begins, the page in it, and what is written on the page. */
const VIEWER = 380;
const PAPER = { x: 412, y: 194, width: 364 };
const TEXT = { x: 440, right: 700 };
const REVENUE = [
  { name: { en: "North", zh: "北区" }, values: [4.3, 5.1, 6.2, 7.4], first: true },
  { name: { en: "West", zh: "西区" }, values: [3.1, 5.4, 4.4, 5.2] },
  { name: { en: "South", zh: "南区" }, values: [2.4, 2.9, 3.0, 3.3] },
];
/** Millions of euros on the axis of the chart. */
const revenueY = (value) => 398 - value * 11;

function chat({ card, chip, pal, pointer, rule, text }) {
  const file = (cy, value, name) => [
    chip({ x: CHAT, cy, value }),
    text({ x: 156, cy, value: name, size: 13, color: pal.muted }),
  ];
  return [
    text({ x: 46, cy: 158, value: "pi", size: 13, mono: true, bold: true, color: pal.ink }),
    text({
      x: VIEWER - 14,
      cy: 158,
      value: { en: "regular or fullscreen", zh: "常规或全屏" },
      size: 12,
      color: pal.muted,
      anchor: "end",
    }),
    rule({ from: [33, 176], to: [VIEWER, 176] }),
    card({ x: 44, y: 188, width: 324, height: 108, radius: 8, tone: "well" }),
    text({
      x: CHAT,
      cy: 210,
      value: { en: "Does the report match the sheet?", zh: "报告和表格里的数字一致吗？" },
      color: pal.ink,
    }),
    file(242, "[Word #1]", "annual-report.docx"),
    file(274, "[Sheet #2]", "revenue.xlsx"),
    pointer({ x: 129, y: 248 }),
    text({
      x: CHAT,
      cy: 324,
      value: { en: "Two of the three claims hold. The", zh: "三条结论里有两条成立，第三条的" },
    }),
    text({
      x: CHAT,
      cy: 346,
      value: [
        { en: "third is explained in ", zh: "依据在 " },
        { value: "summary.pdf", size: 13, mono: true, color: pal.accent },
        { en: ".", zh: " 里。" },
      ],
    }),
    card({ x: 44, y: 392, width: 324, height: 40, radius: 8 }),
    chip({ x: 52, cy: 412, value: "[PDF #3]" }),
    text({ x: 136, cy: 412, value: { en: "Check appendix 2", zh: "检查附录二" }, color: pal.ink }),
  ];
}

function chart({ dot, pal, rule, text }) {
  const x = (index) => TEXT.x + 4 + index * 80;
  return [
    [0, 4, 8].map((value) =>
      rule({
        from: [TEXT.x, revenueY(value)],
        to: [TEXT.right, revenueY(value)],
        color: value ? pal.line : pal.lineStrong,
      }),
    ),
    REVENUE.map(({ first, name, values }) => {
      const color = first ? pal.solid : pal.arrow;
      const points = values.map((value, index) => [x(index), revenueY(value)]);
      return [
        points.slice(1).map((to, index) => rule({ from: points[index], to, color, width: 2 })),
        points.map(([cx, cy]) => dot({ cx, cy, r: 3, color })),
        text({ x: x(3) + 12, cy: points[3][1], value: name, size: 13, color: first ? pal.accent : pal.muted }),
      ];
    }),
  ];
}

function page(parts) {
  const { pal, rule, text } = parts;
  const { width, x, y } = PAPER;
  return [
    text({ x: 396, cy: 158, value: "annual-report.docx", size: 13, mono: true, bold: true, color: pal.ink }),
    text({
      x: 794,
      cy: 158,
      value: "‹ 1/2 ›  Select  Open  Dock  More  Close",
      size: 12.5,
      color: pal.muted,
      anchor: "end",
    }),
    `<rect x="${VIEWER}" y="176" width="${807.5 - VIEWER}" height="242" fill="${pal.well}"/>`,
    `<path d="M${x} 418V${y + 6}q0-6 6-6h${width - 12}q6 0 6 6V418" fill="${pal.card}" stroke="${pal.line}"/>`,
    text({
      x: TEXT.x,
      cy: 222,
      value: { en: "Harbor Coffee: the year in numbers", zh: "港湾咖啡：这一年的数字" },
      size: 16,
      bold: true,
      color: pal.ink,
    }),
    text({
      x: TEXT.x,
      cy: 247,
      value: { en: "Revenue grew in every region.", zh: "每个地区的收入都有增长。" },
      size: 13,
    }),
    text({
      x: TEXT.x,
      cy: 284,
      value: { en: "Revenue by region, million euros", zh: "各地区收入，百万欧元" },
      size: 13,
      color: pal.muted,
    }),
    chart(parts),
    rule({ from: [VIEWER, 418], to: [807, 418] }),
    text({ x: 396, cy: 433, value: "~/harbor/annual-report.docx", size: 12, mono: true, color: pal.muted }),
    text({ x: 794, cy: 433, value: "Esc back to the chat", size: 12, color: pal.muted, anchor: "end" }),
  ];
}

function viewer(parts) {
  const { arrow, key, pal, rule, text, windowFrame } = parts;
  const note = (x, value) => text({ x, cy: 478, value, size: 13, color: pal.muted });
  return [
    windowFrame({ x: 32, y: 104, width: 776, height: 344, title: "Rex" }),
    chat(parts),
    page(parts),
    rule({ from: [VIEWER, 140], to: [VIEWER, 447], color: pal.lineStrong, width: 1.5 }),
    rule({ from: [VIEWER, 176], to: [807, 176] }),
    arrow({ from: [288, 242], to: [404, 242], color: pal.solid }),
    key({ x: 32, cy: 478, value: "⌘" }),
    note(66, { en: "and a click open the file in its default app", zh: "加单击，用默认应用打开" }),
    note(VIEWER, {
      en: "PDF, Office, CSV, SQLite, Parquet, notebooks, diffs, code, media",
      zh: "PDF、Office、CSV、SQLite、Parquet、笔记本、补丁、代码、影音",
    }),
  ];
}

const COLUMNS = split(FULL, 3, 40);
/** A screenshot and what `balanced` aims at, in pixels, drawn on one scale. */
const SCREENSHOT = { width: 3456, height: 2160 };
const TARGET = 2000;
const SCALE = 1 / 48;

const ROWS = { document: 136, picture: 268, height: 108 };
/** The bottom right corner of a card, where the small drawings stand. */
const corner = (index, y, width, height) => ({
  x: COLUMNS[index].right - 16 - width,
  y: y + 92 - height,
  width,
  height,
});

function attachments({ arrow, card, chip, pal, rule, text, textBox }) {
  const heading = (index, value) => text({ x: COLUMNS[index].x, cy: 118, value, size: 13, color: pal.muted });
  const name = (index, y, value, look) =>
    text({ x: COLUMNS[index].x + 16, cy: y + 26, value, bold: true, color: pal.ink, ...look });
  const note = (index, y, value) =>
    textBox({
      x: COLUMNS[index].x + 16,
      y: y + 47,
      width: 164,
      height: 40,
      value,
      size: 13,
      leading: 22,
      color: pal.muted,
    });
  const sheet = (index, y, tone) => {
    const at = corner(index, y, 36, 45);
    return [
      card({ ...at, radius: 4, tone }),
      [14, 20, 17].map((width, line) => {
        const cy = at.y + 13 + line * 9;
        return rule({ from: [at.x + 8, cy], to: [at.x + 8 + width, cy], color: pal.arrow, width: 1.5 });
      }),
    ];
  };
  const picture = (index, y, pixels, tone) => {
    const width = pixels * SCALE;
    return card({ ...corner(index, y, width, (width * SCREENSHOT.height) / SCREENSHOT.width), radius: 4, tone });
  };
  const rows = [ROWS.document, ROWS.picture];
  return [
    heading(0, { en: "Your file", zh: "你的文件" }),
    heading(1, { en: "What happens", zh: "处理方式" }),
    heading(2, { en: "What the model works with", zh: "模型拿到的" }),
    rows.map((y) => [
      COLUMNS.map(({ width, x }, index) =>
        card({ x, y, width, height: ROWS.height, tone: index === 2 ? "soft" : "card" }),
      ),
      [0, 1].map((index) =>
        arrow({ from: [COLUMNS[index].right + 8, y + 54], to: [COLUMNS[index + 1].x - 8, y + 54] }),
      ),
    ]),
    name(0, ROWS.document, "report.docx", { mono: true }),
    note(0, ROWS.document, { en: "stays in its folder", zh: "留在原来的文件夹" }),
    sheet(0, ROWS.document, "line"),
    name(1, ROWS.document, { en: "The viewer opens it", zh: "查看器打开它" }),
    note(1, ROWS.document, { en: "in place,\nwithout the network", zh: "直接读原文件，\n不会联网" }),
    card({ ...corner(1, ROWS.document, 72, 45), radius: 4 }),
    sheet(1, ROWS.document, "line"),
    name(2, ROWS.document, { en: "A working copy", zh: "一份工作副本" }),
    note(2, ROWS.document, {
      en: "in the session's folder,\none per file, for its edits",
      zh: "放在会话文件夹里，\n每个文件一份，供它修改",
    }),
    sheet(2, ROWS.document, "card"),
    name(0, ROWS.picture, "screenshot.png", { mono: true }),
    note(0, ROWS.picture, "3456 px\n5.4 MB"),
    picture(0, ROWS.picture, SCREENSHOT.width, "line"),
    name(1, ROWS.picture, "balanced", { mono: true }),
    note(1, ROWS.picture, { en: "aims at 2000 px\nand 1.5 MB", zh: "目标 2000 px\n和 1.5 MB" }),
    picture(1, ROWS.picture, SCREENSHOT.width, "empty"),
    picture(1, ROWS.picture, TARGET, "line"),
    chip({ x: COLUMNS[2].x + 16, cy: ROWS.picture + 26, value: "[Image #1]", tone: "card" }),
    note(2, ROWS.picture, { en: "the smaller picture", zh: "缩小后的图片" }),
    picture(2, ROWS.picture, TARGET, "card"),
  ];
}

export const figures = [
  {
    id: "viewer",
    height: 508,
    title: {
      en: "Click an attachment or link to open it in a viewer pane beside the chat",
      zh: "点一下附件或文档链接，在对话旁单独开窗格查看",
    },
    subtitle: {
      en: "Splits in Rex, tmux, WezTerm or Kitty; falls back to Pi's dock or a private Chrome window",
      zh: "在 Rex、tmux、WezTerm 或 Kitty 里独立分屏；无法分屏时自动改用 Pi 的侧栏或独立浏览器窗口",
    },
    render: viewer,
  },
  {
    id: "attachments",
    height: 408,
    title: {
      en: "The viewer reads files in place. Pi tries to resize large pictures.",
      zh: "查看器直接读取原文件，Pi 会尝试压缩大图",
    },
    subtitle: {
      en: "GIFs stay as they are. Pi may also get the original image if compression fails or times out.",
      zh: "GIF 不压缩。压缩失败或超时，Pi 也可能收到原图。",
    },
    render: attachments,
  },
];
