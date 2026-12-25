import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { getNativeClipboard } from "@earendil-works/pi-tui";

// Replace only native services. Keys, clicks, links and text still go through Pi's own screen.
export default function terminalProbes(pi) {
  pi.registerCommand("fixture-idle", {
    description: "Acknowledge the end of the current answer",
    handler: async (tag, ctx) => {
      await ctx.waitForIdle();
      ctx.ui.notify("Fixture idle " + tag);
    },
  });
  pi.registerCommand("fixture-light", {
    description: "Change the fixture's theme",
    handler: async (_args, ctx) => {
      ctx.ui.setTheme("light");
      ctx.ui.notify("Theme now " + ctx.ui.theme.name);
    },
  });
  const helper = getNativeClipboard();
  if (helper) {
    helper.setText = async (text) => appendFileSync("copies", JSON.stringify(text) + "\n");
    helper.getText = async () => (existsSync("clipboard") ? readFileSync("clipboard", "utf8") : null);
    helper.isModifierPressed = (key) => (key === "command" || key === "control") && existsSync("modifier");
  }
  pi.on("session_start", (_event, ctx) => {
    const run = Symbol.for("orbit.rich.test.start");
    const n = (globalThis[run] = (globalThis[run] ?? 0) + 1);
    ctx.ui.setStatus("fixture", "Fixture ready" + (helper ? " · native modifiers" : "") + " · load " + n);
  });
}
