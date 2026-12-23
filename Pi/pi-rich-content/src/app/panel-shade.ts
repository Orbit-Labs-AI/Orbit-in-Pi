import type { Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, colorToHex, getTerminalColorMode, mixColors } from "@earendil-works/pi-tui";
import { restoreBackground } from "../markdown/background.ts";

/** Code and diagram panels get a slightly shaded background derived from the theme. */
export class PanelShade {
  #shade = { key: "", prefix: "" };

  paint({ colors, appearance }: Pick<Theme, "colors" | "appearance">, text: string): string {
    const mode = getTerminalColorMode();
    const key = [colorToHex(colors.toolPendingBg), colorToHex(colors.text), appearance, mode].join(":");
    if (this.#shade.key !== key) {
      const color = mixColors(colors.toolPendingBg, colors.text, appearance === "dark" ? 0.035 : 0.02);
      this.#shade = { key, prefix: backgroundAnsi(color, mode) };
    }
    const { prefix } = this.#shade;
    return `${prefix}${restoreBackground(text, prefix)}\x1b[49m`;
  }
}
