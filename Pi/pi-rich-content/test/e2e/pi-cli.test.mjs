import assert from "node:assert/strict";
import { readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { host } from "../../../../scripts/pi/host.mjs";
import { readLines, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { graphics, richPi } from "../support/pi.mjs";

const CODE = "def double(x):\n    return x * 2";
const ANSWER = [
  "Energy $E=mc^2$ holds.",
  "",
  "$$\\int_0^1 x\\,dx = \\frac{1}{2}$$",
  "",
  "**“引用”**正文 and **结论： **Passed",
  "",
  "Tom &amp; Jerry &mdash; 5 &gt; 3",
  "",
  "```python",
  CODE,
  "```",
  "",
  "| Name | Score |",
  "|---|---|",
  "| Pi | 42 |",
].join("\n");

for (const mode of ["fullscreen", "regular"]) {
  test(
    `the packed plugin renders an answer in the real pi CLI (${mode} TUI) and /rich copy reaches the clipboard`,
    {
      skip: !TERMINAL_PLATFORM && `terminal checks need macOS or Linux, not ${process.platform}`,
      timeout: 90_000,
    },
    async (t) => {
      const f = await richPi(t, { respond: () => ANSWER });
      const ui = f.terminal(t, { mode, session: mode });
      await ui.see((view) => view.includes("Fixture ready"), "Pi started with the plugin and the fake clipboard");
      ui.send("Show the rich sample.");
      const view = await ui.see((view) => /Pi\s+42/.test(view) && view.includes("Tom & Jerry"), "the answer rendered");
      assert.match(view, /E\s*=\s*mc²/, "inline math is typeset");
      assert.ok(view.includes("∫") && !view.includes("\\int") && !view.includes("$$"), "display math is typeset");
      assert.ok(view.includes("“引用”正文") && /结论：\s*Passed/.test(view), "CJK bold renders");
      assert.doesNotMatch(view, /\*\*/, "no bold markers are left");
      assert.ok(view.includes("Tom & Jerry — 5 > 3") && !view.includes("&amp;"), "character references decode");
      assert.match(view, /─+ python ─+/, "the code block is framed with its language");
      assert.ok(view.includes("def double(x):") && view.includes("    return x * 2"), "code keeps its indentation");
      assert.match(view, /Name\s+Score/);
      await ui.see(
        () => f.session(mode).some((entry) => entry.message?.role === "assistant"),
        "the answer was committed before copying it",
      );
      ui.send("/rich copy last");
      await ui.see((view) => /Copied .*2 lines\./.test(view), "the last code block was copied");
      ui.send("/rich copy all");
      await ui.see(() => readLines(join(f.project, "copies")).length === 2, "the whole answer was copied");
      assert.deepEqual(readLines(join(f.project, "copies")), [CODE, ANSWER]);
      await ui.exit();
    },
  );
}

for (const mode of ["fullscreen", "regular"]) {
  test(
    `the input field renders Markdown and LaTeX, completes @ paths and submits its source in the real pi CLI (${mode} TUI)`,
    {
      skip: !TERMINAL_PLATFORM && `terminal checks need macOS or Linux, not ${process.platform}`,
      timeout: 90_000,
    },
    async (t) => {
      const f = await richPi(t, { respond: () => ANSWER });
      f.env.PI_HYPERLINKS = "1";
      writeFiles(f.project, { "src/main.ts": "export {};\n" });
      f.program(
        "fd",
        `#!/bin/sh\n[ "$1" = --version ] && { echo 'fd 10.0.0'; exit 0; }\nprintf 'src/\\nsrc/main.ts\\n'\n`,
      );
      const ui = f.terminal(t, { mode, session: mode });
      await ui.see((view) => view.includes("Fixture ready"), "Pi started with the plugin");
      assert.doesNotMatch(ui.screen, /Rich input is unavailable/);
      ui.type("**Plan** for $x^2$ in `src/main.ts`");
      ui.key("C-j");
      ui.key("C-j");
      ui.type("See ");
      // The first paragraph no longer holds the cursor: its markup and formula are drawn in the field.
      let view = await ui.see(
        (view) => /Plan for x² in src\/main\.ts/.test(view),
        "the paragraph above the cursor is rendered in the field",
      );
      assert.doesNotMatch(view, /\*\*|\$x/);
      ui.type("@mai");
      view = await ui.see((view) => /main\.ts\s+src\/main\.ts/.test(view), "the file list opened");
      assert.match(view, /Plan for x²/, "the list does not turn the draft back into source");
      ui.key("Tab");
      view = await ui.see((view) => /See src\/main\.ts/.test(view), "the path was inserted");
      assert.doesNotMatch(view, /@src|@mai/, "without the @ that opened the list");
      ui.key("Enter");
      view = await ui.see(
        (view) => /Pi\s+42/.test(view) && view.includes("Tom & Jerry"),
        "the prompt was sent and answered",
      );
      assert.match(view, /Plan for x² in src\/main\.ts/, "the sent prompt is rendered like an answer");
      assert.doesNotMatch(view, /\*\*Plan|\$x\^2\$ in/);
      assert.ok(
        ui.ansi.includes(`file://${join(f.project, "src", "main.ts")}`),
        "the path in backticks opens the file",
      );
      const session = f.session(mode);
      const prompt = session.find((entry) => entry.message?.role === "user").message.content;
      assert.equal(
        Array.isArray(prompt) ? prompt[0].text : prompt,
        "**Plan** for $x^2$ in `src/main.ts`\n\nSee src/main.ts",
      );
      await ui.exit();
    },
  );
}

test(
  "formulas become images in the prompt, the answer and the input field of the real pi CLI with Kitty graphics",
  {
    skip: !TERMINAL_PLATFORM && `terminal checks need macOS or Linux, not ${process.platform}`,
    timeout: 90_000,
  },
  async (t) => {
    const f = await richPi(t, { respond: () => ANSWER });
    // tmux drops the image bytes and shows the placeholder cells, which is what these checks read.
    Object.assign(f.env, graphics);
    const ui = f.terminal(t, { mode: "regular" });
    const cells = (view) => view.split("\n").filter((line) => line.includes("\u{10eeee}")).length;
    await ui.see((view) => view.includes("Fixture ready"), "Pi started with the plugin");
    ui.type("Given $a^2+b^2=c^2$");
    ui.key("C-j");
    ui.key("C-j");
    ui.type("go");
    await ui.see((view) => cells(view) === 1, "the formula in the field is an image");
    ui.key("Enter");
    const view = await ui.see(
      (view) => /Pi\s+42/.test(view) && cells(view) >= 3,
      "the prompt and the answer show formula images",
    );
    assert.doesNotMatch(view, /\$a\^2|\\int/);
    await ui.exit();
  },
);

test(
  "even without a Pi module folder, an artifact opens beside the chat and sends clicks during compaction",
  {
    skip: !TERMINAL_PLATFORM && `terminal checks need macOS or Linux, not ${process.platform}`,
    timeout: 90_000,
  },
  async (t) => {
    let compacting = false,
      finish;
    const summary = new Promise((resolve) => {
      finish = () => resolve("The plans were compared.");
    });
    const f = await richPi(t, {
      env: graphics,
      settings: { compaction: { enabled: false, keepRecentTokens: 1 } },
      respond: ({ messages }) => {
        const last = messages.at(-1);
        if (textOf(messages[0]).includes("context summarization assistant")) {
          compacting = true;
          return summary;
        }
        if (last.role === "tool") return "Pick a plan in the page.";
        if (textOf(last).startsWith("From the artifact")) return "Plan B it is.";
        return {
          tool: "artifact",
          args: {
            title: "Two plans",
            html: '<button style="position:fixed;inset:0;width:100%" onclick="artifact.send(\'plan B\')">B</button>',
          },
        };
      },
    });
    // Standalone Pi embeds its host modules. Its package folder has no node_modules for a child to load.
    symlinkSync(join(host().sdkDir, "dist"), join(f.home, "dist"), "dir");
    f.env.PI_PACKAGE_DIR = f.home;
    const ui = f.terminal(t, { columns: 160, args: ["--no-builtin-tools"] });
    await ui.see((view) => view.includes("Fixture ready"), "Pi started with the plugin");
    ui.send("Compare the plans.");
    const view = await ui.see(
      (view) => /Pick a plan in the page/.test(view) && /Two plans .*Close/.test(view) && view.includes("\u{10eeee}"),
      "the page is drawn beside the answer",
    );
    assert.match(view, /artifact Two plans/);
    assert.match(view, /two-plans\.html/);
    const offered = f.model.requests[0].tools.map((tool) => tool.function).filter((tool) => tool.name === "artifact");
    assert.deepEqual(
      offered.map((tool) => Object.keys(tool.parameters.properties)),
      [["title", "html", "path"]],
    );
    const result = textOf(f.model.requests[1].messages.at(-1));
    assert.match(result, /^The user sees the page beside the chat\. File: .*two-plans\.html/);
    assert.match(result, /No errors\./);
    ui.click(120, 20);
    await ui.see((view) => /Plan B it is\./.test(view), "the click reached the model");
    assert.equal(textOf(f.model.requests.at(-1).messages.at(-1)), "From the artifact “Two plans”:\n\nplan B");
    ui.key("Escape");
    await ui.see((view) => /Click to type in the page/.test(view), "the chat has the keyboard again");
    ui.send("/compact");
    await ui.see(() => compacting, "Pi compacts");
    const received = () =>
      f.model.requests.filter(({ messages }) => textOf(messages.at(-1)) === "From the artifact “Two plans”:\n\nplan B")
        .length;
    ui.click(120, 20);
    await ui.see((view) => /Pi is busy; the message is sent when it is done/.test(view), "the message waits");
    assert.equal(received(), 1);
    finish();
    await ui.see(
      (view) => received() === 2 && /Sent to the chat/.test(view),
      "the message was sent after the compaction",
    );
    assert.doesNotMatch(ui.screen, /Cannot submit/);
    ui.key("Escape");
    await ui.see((view) => /Click to type in the page/.test(view), "and again");
    await ui.exit();
    assert.deepEqual(
      readdirSync(f.env.TMPDIR).filter((name) => name.startsWith("pi-rich-")),
      [],
      "its Chrome and profile went with Pi",
    );
  },
);
