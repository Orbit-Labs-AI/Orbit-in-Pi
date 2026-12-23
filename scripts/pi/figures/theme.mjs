/** The look of every drawing: Orbit's warm paper and night, and one hue for each tool, all equally light and strong. */

export const FONTS = Object.freeze({
  sans: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', monospace",
});

const PAPER = Object.freeze({
  theme: "light",
  canvas: "#faf9f5",
  card: "#ffffff",
  well: "#f5f2ec",
  line: "#e3dfd7",
  lineStrong: "#c2bdb1",
  arrow: "#8b857a",
  ink: "#211e18",
  body: "#48433b",
  muted: "#6e685f",
  good: "#2c6d3e",
  goodSoft: "#e5f5e8",
  bad: "#9d352f",
  badSoft: "#ffebe8",
  shadow: "#5a4a28",
  shadowOpacity: 0.12,
});

const NIGHT = Object.freeze({
  theme: "dark",
  canvas: "#161512",
  card: "#22201d",
  well: "#1d1b18",
  line: "#37342e",
  lineStrong: "#534f47",
  arrow: "#7e7a70",
  ink: "#f3f0e9",
  body: "#cecac1",
  muted: "#9e998f",
  good: "#9dd4a7",
  goodSoft: "#1c3422",
  bad: "#ffaba1",
  badSoft: "#422521",
  shadow: "#000000",
  shadowOpacity: 0.35,
});

/** For each tool, light and dark: words, a tint behind them, a pale and a full shade for bars, dots and lines. */
const HUES = Object.freeze({
  "pi-rich-content": ["#335c8f #e8f2fe #aac7eb #5c88c1", "#a5cafb #222f3f #465f7f #78a1d6"],
  "pi-metrics": ["#016965 #e3f5f4 #97d1cd #209993", "#87d8d3 #173332 #306965 #52b0ab"],
  "pi-background-task": ["#7b510d #faefe3 #ddbe9a #ab7c3c", "#e8bf8e #392b1a #735836 #c1955e"],
  "pi-antigravity": ["#5f4f8a #f1eefd #c6bde8 #8a7abc", "#cabef7 #2f2a3e #60577c #a293d1"],
  "pi-models": ["#824362 #fcecf3 #e3b5ca #b36c8f", "#f0b2cf #3b2730 #785062 #c987a6"],
  "pi-notify": ["#874631 #feede7 #e8b7a8 #ba7059", "#f6b6a2 #3d2821 #7b5245 #cf8b75"],
  translator: ["#356938 #e9f5e9 #adcfad #5e9660", "#a7d6a8 #233323 #486749 #7bae7c"],
});

/** The four shades of a tool's hue: `accent` for words, `soft`, `mid` and `solid` for areas and lines. */
export function hue(tool, theme) {
  const [accent, soft, mid, solid] = (HUES[tool] ?? HUES["pi-rich-content"])[theme === "dark" ? 1 : 0].split(" ");
  return { accent, soft, mid, solid };
}

export const palette = (tool, theme) => ({ ...(theme === "dark" ? NIGHT : PAPER), ...hue(tool, theme) });
