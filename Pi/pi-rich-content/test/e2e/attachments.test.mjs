import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { writePdf } from "../support/pdf.mjs";
import { graphics, openedOutside, paste, richPi } from "../support/pi.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

const tty = { skip: !TERMINAL_PLATFORM };
const panel = /│ .*\bClose\b/;
const WIDTH = 180;
async function closeViewer(ui) {
  ui.clickOn("Close");
  await ui.see((view) => !panel.test(view) && view.includes("─".repeat(WIDTH)), "the editor fills the chat again");
}

async function openAndClose(ui, match, what, offset = 1) {
  const rows = ui.rows;
  const row = rows.findIndex((line) => match.test(line));
  assert.ok(row !== -1, `Missing ${match} in ${ui.screen}`);
  const col = rows[row].search(match) + offset;
  ui.click(col, row);
  await ui.see(
    (view) =>
      /│.*\u{10eeee}/u.test(view) &&
      view.split("\n").some((line) => panel.test(line) && line.slice(line.indexOf("│")).includes(what)),
    `${match} displays ${what} beside the chat`,
  );
  await closeViewer(ui);
}

test(
  "a PDF opens beside the chat from the editor, the entire bar, the sent text and its caption; Command opens the original",
  tty,
  async (t) => {
    const pi = await richPi(t, { env: graphics, respond: (_req, n) => "Received " + n + "." });
    const pdf = writePdf(join(pi.home, "draft one.pdf"));
    const ui = pi.terminal(t, { columns: WIDTH, session: "docs" });
    await ui.see("Fixture ready");
    ui.type("Read ");
    paste(ui, pdf);
    await ui.see("Read [PDF #1]");
    assert.ok(ui.ansi.includes(pathToFileURL(pdf).href), ui.ansi);
    await openAndClose(ui, /Read \[PDF #1\]/, "draft one.pdf", 7);
    await openAndClose(ui, /\[PDF #1\] draft one\.pdf/, "draft one.pdf");
    await openAndClose(ui, /draft one\.pdf/, "draft one.pdf", 5);
    assert.deepEqual(openedOutside(pi), []);
    assert.ok(!existsSync(join(pi.agentDir, "pi-rich-content", "artifacts")));
    ui.key("Enter");
    await ui.see("Received 1.");
    await openAndClose(ui, /Read \[PDF #1\]/, "draft one.pdf", 7);
    await openAndClose(ui, /\[PDF #1\] draft one\.pdf/, "draft one.pdf");
    if (ui.screen.includes("native modifiers")) {
      writeFileSync(join(pi.project, "modifier"), "");
      ui.clickOn("[PDF #1]");
      await ui.see(() => openedOutside(pi).length, "Command-click uses the system opener", 3000);
      assert.deepEqual(openedOutside(pi), [pdf]);
    }
    ui.key("Up");
    await ui.see("Read [PDF #2]", "the prompt comes back with a fresh number");
    ui.key("Enter");
    await ui.see("Received 2.");
    const prompts = pi.model.requests.map(({ messages }) => textOf(messages.findLast((m) => m.role === "user")));
    assert.equal(prompts[0].replaceAll("PDF #1", "PDF #2"), prompts[1]);
    assert.ok(prompts[0].includes("[PDF #1: " + pdf + "]"));
    assert.match(prompts[0], /Attached files stay as they are/);
    await ui.exit();
  },
);

test("reload keeps the sent PDF clickable and the draft PDF attached to its own label", tty, async (t) => {
  const reload = fileURLToPath(new URL("../support/editor-reload.ts", import.meta.url));
  const pi = await richPi(t, { env: graphics, extensions: [reload], respond: (_, turn) => "Received " + turn + "." });
  const sent = writePdf(join(pi.project, "sent.pdf"));
  const draft = writePdf(join(pi.project, "draft.pdf"));
  const ui = pi.terminal(t, { columns: WIDTH, rows: 60, session: "reload" });
  await ui.see(/fixture/i);
  ui.type("First ");
  paste(ui, sent);
  ui.key("Enter");
  await ui.see("Received 1.");
  ui.send("/arm");
  await ui.see("Ready to reload");
  ui.type("Next ");
  paste(ui, draft);
  await ui.see("Next [PDF #2]");
  ui.type("\x18");
  await ui.see(/Reload complete|Reloaded/);
  await ui.see(
    (view) => view.includes("[PDF #1] sent.pdf") && view.includes("[PDF #2] draft.pdf"),
    "both captions survive reload",
    3000,
  );
  await openAndClose(ui, /First \[PDF #1\]/, "sent.pdf", 7);
  await openAndClose(ui, /Next \[PDF #2\]/, "draft.pdf", 7);
  ui.key("Enter");
  await ui.see("Received 2.");
  const prompt = textOf(pi.model.requests.at(-1).messages.findLast((m) => m.role === "user"));
  assert.ok(prompt.includes("[PDF #2: " + draft + "]"));
  assert.ok(!prompt.includes(sent));
  await ui.exit();
});

test(
  "a clicked image opens at its own session number and the viewer reaches earlier and draft images",
  tty,
  async (t) => {
    const pi = await richPi(t, {
      env: graphics,
      model: { input: ["text", "image"] },
      respond: (_, n) => "Seen " + n + ".",
    });
    const ui = pi.terminal(t, { columns: WIDTH, rows: 66, session: "pictures" });
    await ui.see("Fixture ready");
    for (const n of [1, 2, 3]) {
      const path = join(pi.project, "view-" + n + ".png");
      writeFileSync(path, noisePng(60 + n, 32));
      ui.type("Inspect ");
      paste(ui, path);
      await ui.see("Inspect [Image #" + n + "]");
      if (n === 3) break;
      ui.key("Enter");
      await ui.see("Seen " + n + ".");
    }
    const check = (n) =>
      ui.see(
        (view) =>
          view
            .split("\n")
            .some(
              (line) => line.includes("│ [Image #" + n + "]") && line.includes(n + "/3") && line.includes("Close"),
            ) && view.includes(60 + n + "×32"),
        "display image " + n + " of 3",
        5000,
      );
    ui.clickOn("[Image #2]");
    await check(2);
    ui.clickOn("‹");
    await check(1);
    ui.clickOn("›");
    await check(2);
    ui.clickOn("›");
    await check(3);
    await closeViewer(ui);
    ui.key("Enter");
    await ui.see("Seen 3.");
    ui.send("/reload");
    await ui.see("load 2", "the session is restored");
    ui.send("/rich view");
    await check(3);
    ui.clickOn("›");
    await check(1);
    await closeViewer(ui);
    ui.send("/fixture-idle after-viewer");
    await ui.see("Fixture idle after-viewer", "the editor has the keyboard again");
    await ui.exit();
  },
);

test("both thumbnails of a draft and a sent prompt open the picture that was clicked", tty, async (t) => {
  const pi = await richPi(t, { env: graphics, model: { input: ["text", "image"] } });
  const ui = pi.terminal(t, { columns: WIDTH, rows: 60 });
  await ui.see("Fixture ready");
  const names = ["red.png", "blue.png"];
  const paths = names.map((name, i) => {
    const path = join(pi.project, name);
    writeFileSync(path, noisePng(64 + i, 40));
    return path;
  });
  ui.type("Compare ");
  paste(ui, paths.join("\n"));
  await ui.see("Compare [Image #1] [Image #2]");
  for (const sent of [false, true]) {
    if (sent) {
      ui.key("Enter");
      await ui.see("Done.");
    }
    for (const name of names) {
      await ui.see((view) => view.includes(name), "thumbnail for " + name, 4000);
      const row = ui.rows.findIndex((line) => line.includes(name)) + 1;
      // Pi uses Kitty placements here, not text cells. tmux reserves blank rows under the caption.
      assert.ok(!ui.rows[row].trim(), ui.screen);
      const column = 2;
      ui.click(column, row);
      await ui.see(
        (view) =>
          view.split("\n").some((line) => line.includes("│ [Image #") && line.includes(name) && line.includes("Close")),
        name + " opens in the viewer",
        4000,
      );
      await closeViewer(ui);
    }
    if (ui.screen.includes("native modifiers")) {
      const modifier = join(pi.project, "modifier");
      writeFileSync(modifier, "");
      const index = Number(sent);
      const row = ui.rows.findIndex((line) => line.includes(names[index]));
      ui.click(2, row + 1);
      await ui.see(
        () => openedOutside(pi).includes(paths[index]),
        "Command-click on a thumbnail opens the corresponding file",
        3000,
      );
      if (!sent) {
        ui.clickOn("blue.png");
        await ui.see(
          () => openedOutside(pi).includes(paths[1]),
          "Command-click on the draft bar uses the system app",
          3000,
        );
      }
      rmSync(modifier);
      rmSync(join(pi.home, "opened"));
    }
  }
  await ui.exit();
});

test(
  "answer links open a PDF and a web page beside the chat, but a source link goes to Pi's opener",
  tty,
  async (t) => {
    const pi = await richPi(t, {
      env: graphics,
      respond: () =>
        ["book.pdf", "board.html", "source.ts"]
          .map((name) => "[" + name + "](" + pathToFileURL(join(pi.project, name)).href + ")")
          .join(" "),
    });
    writePdf(join(pi.project, "book.pdf"));
    writeFileSync(join(pi.project, "board.html"), "<p>Board</p>");
    writeFileSync(join(pi.project, "source.ts"), "export {};");
    const ui = pi.terminal(t, { columns: WIDTH });
    await ui.see("Fixture ready");
    ui.send("List files");
    await ui.see("source.ts");
    await openAndClose(ui, /book\.pdf/, "book.pdf");
    await openAndClose(ui, /board\.html/, "board.html");
    ui.clickOn("source.ts");
    await ui.see(() => openedOutside(pi).length, "Pi opens the source", 3000);
    assert.match(openedOutside(pi)[0], /source\.ts/);
    await ui.exit();
  },
);
