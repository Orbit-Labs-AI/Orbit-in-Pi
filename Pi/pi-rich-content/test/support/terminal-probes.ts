import { appendFileSync, existsSync } from "node:fs";
import { getNativeClipboard } from "@earendil-works/pi-tui";

// Replace only native services. Keys, clicks, links and text still go through Pi's own screen.
export default function terminalProbes(pi) {
  const helper = getNativeClipboard();
  if (helper) {
    helper.setText = async (text) => appendFileSync("copies", JSON.stringify(text) + "\n");
    helper.isModifierPressed = (key) => (key === "command" || key === "control") && existsSync("modifier");
  }
  pi.on("session_start", (_event, ctx) =>
    ctx.ui.setStatus("fixture", helper ? "Fixture ready · native modifiers" : "Fixture ready"),
  );
}
