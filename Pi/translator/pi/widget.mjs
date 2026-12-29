import { TOOL } from "../shared/features.mjs";
import { cellWidth, clip } from "../src/kit/layout/cells.ts";
import { Line } from "../src/kit/layout/line.ts";

const WORDS = { on: ["ON ", "on ", "●"], off: ["OFF", "off", "○"], locked: ["LOCKED", "locked", "×"] };
const COLORS = { on: "success", off: "muted", locked: "warning" };
const STYLES = [
  { gap: "  ", framed: true, text: ({ label }, [word]) => `[${label}: ${word}]` },
  { gap: " · ", text: ({ label }, [, word]) => `${label} ${word}` },
  { gap: "    ", text: ({ short }, [, , sign]) => `${short} ${sign}` },
  { gap: "  ", text: ({ short }, [, , sign]) => `${short} ${sign}` },
  { gap: " ", text: (_control, [, , sign]) => sign },
];

export function createToggleWidget(tui, theme, { controls, hint, onToggle }) {
  let state,
    inputLocked,
    disposed = false,
    row,
    renderedWidth,
    pressed;
  const invalidate = () => {
    row = pressed = renderedWidth = undefined;
  };
  const switches = controls.map((control) => ({ ...control, toggle: () => onToggle(control.field) }));
  const locked = ({ field }) => field === "enabled" && inputLocked;
  const draw = (width) => {
    if (!state) return new Line(theme.fg("warning", `${TOOL} controls unavailable; check config`));
    // "on" and "off" occupy the same cells: switching never moves a neighbor.
    for (const style of STYLES) {
      const line = new Line(" ");
      for (const [index, control] of switches.entries()) {
        const now = locked(control) ? "locked" : state[control.field] ? "on" : "off";
        const text = theme.fg(COLORS[now], style.text(control, WORDS[now]));
        const action = locked(control) ? undefined : control.toggle;
        line.add(style.framed ? theme.bg("customMessageBg", text) : text, action);
        if (index < switches.length - 1) line.add(theme.fg("dim", style.gap), action);
      }
      if (line.width > width && style !== STYLES.at(-1)) continue;
      const note = "  " + (tui.mode === "fullscreen" ? "click to toggle" : hint);
      return note.trim() && line.width + cellWidth(note) <= width ? line.add(theme.fg("dim", note)) : line;
    }
  };
  return {
    update(config, isLocked = false) {
      if (disposed) return;
      if (state && config && inputLocked === isLocked && controls.every(({ field }) => state[field] === config[field]))
        return;
      state = config && Object.fromEntries(controls.map(({ field }) => [field, config[field]]));
      inputLocked = isLocked;
      invalidate();
      tui.requestRender();
    },
    invalidate,
    dispose() {
      disposed = true;
      state = undefined;
      invalidate();
    },
    render(width) {
      if (width !== renderedWidth) invalidate();
      if (disposed || width < 1) return [];
      renderedWidth = width;
      row ??= draw(width);
      return [clip(row.text, width)];
    },
    handleMouse({ type, button, x, y, width, shift, alt, ctrl }) {
      if (
        disposed ||
        tui.mode !== "fullscreen" ||
        !row ||
        width !== renderedWidth ||
        y !== 0 ||
        button !== "left" ||
        shift ||
        alt ||
        ctrl ||
        type === "drag"
      ) {
        pressed = undefined;
        return;
      }
      const action = row.at(x);
      if (type === "press") pressed = action;
      if (type === "click") {
        const same = action && action === pressed;
        pressed = undefined;
        if (same) {
          action();
          return { handled: true, render: true };
        }
      }
      // Claim the press without taking the keyboard from the editor.
      if ((type === "press" || type === "release") && action) return { handled: true, render: false };
    },
  };
}
