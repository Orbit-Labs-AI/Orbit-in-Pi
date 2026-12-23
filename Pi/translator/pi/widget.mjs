import { TOOL } from "../shared/features.mjs";

export function createToggleWidget(tui, theme, { controls, onToggle }, { visibleWidth, truncateToWidth }) {
  let state,
    inputLocked = false,
    disposed = false;
  let hitBoxes = [],
    renderedWidth,
    pressed;
  const invalidate = () => {
    hitBoxes = [];
    renderedWidth = undefined;
    pressed = undefined;
  };

  return {
    update(config, locked = false) {
      if (disposed) return;
      state = config && Object.fromEntries(controls.map(({ field }) => [field, config[field]]));
      inputLocked = locked;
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
      hitBoxes = [];
      if (renderedWidth !== width) pressed = undefined;
      renderedWidth = width;
      if (disposed || width < 1) return [];
      if (!state) return [theme.fg("warning", truncateToWidth(`${TOOL} controls unavailable; check config`, width))];

      const padding = width > 1 ? 1 : 0;
      const lines = [];
      let line = " ".repeat(padding),
        x = padding;
      for (const control of controls) {
        const locked = control.field === "enabled" && inputLocked;
        const value = locked ? "LOCKED" : state[control.field] ? "ON " : "OFF";
        const text = truncateToWidth(`[${control.label}: ${value}]`, width - padding);
        const size = visibleWidth(text);
        if (x > padding && x + 2 + size > width) {
          lines.push(line);
          line = " ".repeat(padding);
          x = padding;
        }
        if (x > padding) {
          line += "  ";
          x += 2;
        }
        hitBoxes.push({ field: control.field, x, y: lines.length, width: size, locked });
        line += theme.bg(
          "customMessageBg",
          theme.fg(locked ? "warning" : state[control.field] ? "success" : "muted", text),
        );
        x += size;
      }
      const hint = "  click to toggle";
      if (tui.mode === "fullscreen" && x + visibleWidth(hint) <= width) line += theme.fg("dim", hint);
      lines.push(line);
      if (tui.mode !== "fullscreen") {
        lines.push(theme.fg("dim", truncateToWidth(" Ctrl+Alt+T/L/Y; mouse requires fullscreen", width)));
      }
      return lines;
    },
    handleMouse(event) {
      if (disposed || !state || tui.mode !== "fullscreen" || event.width !== renderedWidth) return;
      if (event.type === "drag") {
        pressed = undefined;
        return;
      }
      if (event.button !== "left" || event.shift || event.alt || event.ctrl) {
        pressed = undefined;
        return;
      }
      const hit = hitBoxes.find((box) => event.y === box.y && event.x >= box.x && event.x < box.x + box.width);
      if (event.type === "press") {
        pressed = hit && !hit.locked ? hit.field : undefined;
        // Claim the click without taking focus from the editor.
        return hit ? { handled: true, render: false } : undefined;
      }
      if (event.type === "click") {
        const field = pressed;
        pressed = undefined;
        if (hit && !hit.locked && hit.field === field) {
          onToggle(field);
          return { handled: true, render: true };
        }
      }
      if (event.type === "release" && hit) return { handled: true, render: false };
    },
  };
}
