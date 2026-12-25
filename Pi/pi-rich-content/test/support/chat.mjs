import assert from "node:assert/strict";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { fullscreen } from "./fullscreen.mjs";
import { piVersion, sdk, styledTheme, tui } from "./host.mjs";

/** Pi's fullscreen chat with these answers, as the plugin draws them, and a mouse. */
export function answered(
  t,
  sources,
  { pictures = true, frames = "open", streaming = false, columns, prompt, margin = 1 } = {},
) {
  const caps = tui.getCapabilities();
  const cell = tui.getCellDimensions();
  tui.setCapabilities({ images: pictures ? "kitty" : null, trueColor: true, hyperlinks: true });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => pictures,
    placeholders: () => pictures,
    foreground: () => "#dddddd",
    frames: () => frames,
    math: (request) => typesetCells({ ...request, ...request.cells }),
    sequence: () => {},
    warn: () => assert.fail("native fallback"),
  });
  const root = new tui.Container();
  const transforms = [adapter.transform.bind(adapter)];
  if (prompt) root.addChild(new sdk.UserMessageComponent(prompt, styledTheme, 1, transforms));
  const messages = [sources].flat().map((text, index) => {
    const message = {
      role: "assistant",
      content: [{ type: "text", text }],
      stopReason: "stop",
      timestamp: 1000 + index,
    };
    const answer = new sdk.AssistantMessageComponent(message, false, styledTheme, "Thinking", margin, transforms);
    answer.updateContent(message, streaming);
    root.addChild(answer);
    return answer;
  });
  const shown = fullscreen(t, root, columns);
  const { terminal } = shown;
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(caps);
    tui.setCellDimensions(cell);
  });
  const mouse = (button, [x, y], end = "M") => terminal.input(`\x1b[<${button};${x + 1};${y + 1}${end}`);
  return {
    ...shown,
    adapter,
    messages,
    root,
    /** All rows of the chat, as a person reads them. */
    rows: () => root.render(terminal.columns).map((row) => tui.stripTerminalSequences(row)),
    move: (to) => mouse(35, to),
    press(from) {
      mouse(0, from);
      mouse(0, from, "m");
    },
    drag(from, to) {
      mouse(0, from);
      mouse(32, to);
      mouse(0, to, "m");
    },
  };
}
