import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";

const plugin = fileURLToPath(new URL("../..", import.meta.url));
const formulas = 16;
const group = (turn) =>
  Array.from({ length: formulas }, (_, index) => "$x_{" + ((turn - 1) * formulas + index) + "}$").join(" ");

test(
  "assistance preserves shell text and the ninth answer still gets all its formula images",
  { timeout: 90000 },
  async (t) => {
    const pi = await PiSandbox.create(t, {
      tools: [plugin],
      env: { PI_IMAGE_PROTOCOL: "kitty", TERM_PROGRAM: "ghostty" },
      respond: (_, turn) => "Group " + turn + ": " + group(turn),
    });
    const ui = pi.terminal(t, { mode: "regular", columns: 180, rows: 56, session: "typing" });
    await ui.see(/fixture/i, "the local model is ready");
    const first = "echo $HOME please, find all *.ts files and the _private field (check";
    ui.type(first);
    await ui.see("(check )", "the editor offers the closing bracket");
    for (let turn = 1; turn <= 9; turn++) {
      const prompt = turn === 1 ? first : "Next group " + turn;
      if (turn > 1) ui.type(prompt);
      ui.key("Enter");
      await ui.see((view) => {
        const line = view.split("\n").findLast((line) => line.includes("Group " + turn + ": "));
        return line?.match(/\u{10eeee}+/gu)?.length === formulas;
      }, "all formulas in group " + turn);
      const sent = pi.model.requests.at(-1).messages.findLast((message) => message.role === "user");
      assert.equal(textOf(sent), prompt);
    }
    const saved = pi.session("typing").find((entry) => entry.message?.role === "user").message;
    assert.equal(textOf(saved), first);
    await ui.exit();
  },
);

test(
  "Pi's Show images changes a formula in an earlier answer as soon as the editor returns",
  { timeout: 45000 },
  async (t) => {
    const pi = await PiSandbox.create(t, {
      tools: [plugin],
      env: { PI_IMAGE_PROTOCOL: "kitty", TERM_PROGRAM: "ghostty" },
      respond: () => "Formula: $x^2$.",
    });
    const ui = pi.terminal(t, { mode: "fullscreen", columns: 120, rows: 40, session: "images" });
    await ui.see(/fixture/i);
    ui.send("Show the formula");
    const picture = /Formula: [^\n]*\u{10eeee}/u;
    await ui.see(picture);
    for (const enabled of [false, true]) {
      ui.send("/settings");
      await ui.see("Show images");
      ui.clickOn("Show images");
      await ui.see(new RegExp("Show images\\s+" + enabled));
      ui.key("Escape");
      await ui.see(
        (text) => !text.includes("Show images") && (enabled ? picture : /Formula: x/).test(text),
        enabled ? "the picture again" : "the formula as text",
      );
    }
    await ui.exit();
  },
);

test("reload and undo never commit an offered bracket", { timeout: 30000 }, async (t) => {
  const reload = fileURLToPath(new URL("../support/editor-reload.ts", import.meta.url));
  const pi = await PiSandbox.create(t, { tools: [plugin], extensions: [reload], respond: () => "Received." });
  const ui = pi.terminal(t, { columns: 130, rows: 42, session: "reload" });
  await ui.see(/fixture/i);
  ui.send("/arm");
  await ui.see("Ready to reload");
  ui.type("check (pending");
  await ui.see("check (pending )");
  ui.type("\x18");
  await ui.see(/Reload complete|Reloaded/);
  ui.type("\x1f");
  ui.key("Enter");
  await ui.see("Received.");
  const user = pi.model.requests.at(-1).messages.findLast((m) => m.role === "user");
  assert.ok(!textOf(user).includes(")"), "undo must not restore a character nobody typed");
  await ui.exit();
});
