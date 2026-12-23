import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Takes another theme, as the choice in Pi's settings does. */
export default function themeExtension(pi: ExtensionAPI): void {
  pi.registerCommand("take-theme", {
    description: "Takes the theme with this name",
    handler: async (name, ctx) => void ctx.ui.setTheme(name),
  });
}
