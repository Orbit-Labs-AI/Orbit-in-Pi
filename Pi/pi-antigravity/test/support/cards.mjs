import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { plainTheme, recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { registerDrawing } from "../../src/transcript/registration.ts";

const plain = (rows) => rows.map((row) => stripVTControlCharacters(row).trimEnd());

/** Something in the chat as Pi draws it, which a click opens. */
class Drawn {
  constructor(component, width) {
    Object.assign(this, { component, width });
  }

  get rows() {
    return plain(this.component.render(this.width));
  }

  get text() {
    return this.rows.join("\n").trimStart();
  }

  /** Whether the click did something. */
  click() {
    const at = { type: "click", button: "left", x: 2, y: 0, width: this.width, height: this.rows.length };
    return this.component.handleMouse(at) !== undefined;
  }
}

/** Draws what the package stores in a session, as the extension registers it with Pi. */
export async function drawing() {
  // Pi has done this before any extension draws.
  initTheme("dark");
  const messages = new Map();
  const { pi, emit, renderers } = recordingPi({
    registerMessageRenderer: (type, render) => messages.set(type, render),
  });
  await registerDrawing(pi);
  await emit("session_start", {}, recordingContext("/project").ctx);
  const theme = {
    ...plainTheme,
    fg: (_color, text) => {
      assert.doesNotMatch(text, /\n/, "each line gets its own color");
      assert.doesNotMatch(text, /\x1b\[8m/, "stored control characters do not reach the theme");
      return text;
    },
  };
  const keyHint = (_key, what) => `ctrl+o ${what}`;
  const draw =
    (all, type, stored = (data) => data) =>
    (data, { expanded = false, width = 300 } = {}) =>
      new Drawn(all.get(type)(stored(data), { expanded, keyHint }, theme), width);
  return {
    card: draw(renderers, "antigravity-event", (data) => ({ data })),
    steer: draw(messages, "antigravity-steer"),
    reply: draw(messages, "antigravity-background"),
    oldSteer: draw(renderers, "antigravity-steer", (data) => ({ data })),
  };
}
