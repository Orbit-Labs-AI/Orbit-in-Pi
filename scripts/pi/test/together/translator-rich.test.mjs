import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { Mailbox } from "../../../../Pi/pi-rich-content/src/replies/mailbox.ts";
import { textOf } from "../../testkit/model.mjs";
import { packedTool } from "../../testkit/packed.mjs";
import { PiSandbox } from "../../testkit/sandbox.mjs";

const plugins = resolve(import.meta.dirname, "../../../../Pi");
const quote = "缓存按路径建立索引。";
const later = "稍后说明";
const reply = { passages: [{ text: quote, source: { kind: "answer", title: "your answer" } }], comment: "为什么？" };
const lastUser = ({ messages }) => textOf(messages.findLast(({ role }) => role === "user"));
const draft = (ui) => ui.rows.slice(-10).join("\n");
const back = (ui) =>
  ui.see(() => /请核对.*\[PDF #\d+\].*\[Reply #\d+\]/u.test(draft(ui)), "Chinese with both chips in the editor", 5000);

for (const first of ["Translator", "Rich Content"]) {
  test(
    "a Chinese prompt keeps a file, quotation and reply comment through Esc, /tree and resume: " +
      first +
      " loaded first",
    { timeout: 45000 },
    async (t) => {
      const extensions = [
        join(packedTool(join(plugins, "translator")), "pi/index.ts"),
        join(packedTool(join(plugins, "pi-rich-content")), "index.ts"),
      ];
      const hold = Promise.withResolvers(),
        waiting = Promise.withResolvers(),
        never = Promise.withResolvers();
      const translations = [],
        delivered = [];
      const pi = await PiSandbox.create(t, {
        extensions: first === "Translator" ? extensions : extensions.reverse(),
        files: { "pi-rich-content/letters/.keep": "" },
        respond(request) {
          const words = lastUser(request);
          if (words === later) {
            waiting.resolve();
            return never.promise;
          }
          if (textOf(request.messages[0]).includes("prompt translator")) {
            translations.push(words);
            return words.replace("请核对", "Review").replace("为什么？", "Why?");
          }
          if (words === "Start") return quote;
          if (words === "Hold") return hold.promise;
          delivered.push(words);
          return "Received " + delivered.length + ".";
        },
      });
      t.after(() => {
        hold.resolve("Released.");
        never.resolve("Explain later.");
      });
      pi.env.TRANSLATOR_CONFIG = join(pi.root, "translator.json");
      writeFileSync(
        pi.env.TRANSLATOR_CONFIG,
        JSON.stringify({ enabled: true, appendLanguageInstruction: true, outputEnabled: false }),
      );
      const dir = join(pi.project, "文档");
      mkdirSync(dir);
      const file = join(dir, "报告 2026.pdf");
      writeFileSync(file, "%PDF-1.4\n%fixture");
      const open = () => pi.terminal(t, { session: "work", columns: 130, rows: 44 });
      const ui = open();
      await ui.see(/Input.*ON/iu);
      ui.send("Start");
      await ui.see(
        (view) =>
          view.includes(quote) &&
          !view.includes("Working") &&
          pi.session("work").some((entry) => entry.type === "session"),
        "first answer saved",
        6000,
      );
      ui.send("Hold");
      await ui.see("Working");
      ui.type("请核对 ");
      ui.type("\x1b[200~" + file + "\x1b[201~");
      await ui.see("[PDF #1]");
      // A comment arriving from the viewer takes the same real path into the editor as one from a side conversation.
      const sender = new Mailbox(
        { agentDir: pi.agentDir, ctx: { sessionManager: { getSessionId: () => "aside" } } },
        {},
      );
      sender.send(pi.session("work").find((entry) => entry.type === "session").id, reply);
      await back(ui);
      ui.key("Enter");
      await ui.see("Steering:", "the translated prompt in Pi's queue", 5000);
      ui.key("Escape");
      await ui.see((view) => !view.includes("Working") && !view.includes("Steering:"), "the queue is empty", 5000);
      await back(ui);
      hold.resolve("Released.");
      assert.deepEqual(delivered, []);
      ui.key("Enter");
      await ui.see("Received 1.", "resubmitted prompt", 5000);
      ui.send("/tree");
      await ui.see(/user: Review/u, "the delivered row", 5000);
      ui.key("Up", "Enter");
      await ui.see("Summarize branch?");
      ui.key("Enter");
      await ui.see("Navigated to selected point");
      await back(ui);
      ui.key("Enter");
      await ui.see("Received 2.", "the prompt from /tree", 5000);
      await ui.exit();
      const again = open();
      await again.see("Received 2.");
      again.key("Up");
      await back(again);
      again.key("Enter");
      await again.see("Received 3.", "the prompt recalled after restart", 5000);

      assert.ok(translations.length);
      for (const words of translations)
        assert.match(words.replace(/__PT_[a-f\d]+_\d+__/gu, "•"), /^请核对\s*•\s*•\n\n•\n为什么？$/u);
      assert.equal(delivered.length, 3);
      for (const words of delivered) {
        assert.match(words, /^Review\s*\[PDF #\d+\]\s*\[Reply #\d+\]/u);
        assert.ok(words.includes("> " + quote + "\n\nWhy?"), words);
        assert.match(words, /Simplified Chinese\.\n\n\[PDF #\d+: /u);
        assert.ok(words.includes(file + "]"), words);
        assert.equal(words.split(quote).length, 2);
      }
      const card = pi.session("work").findLast((entry) => entry.customType === "prompt-translation");
      assert.match(card.data.original, /请核对.*\[PDF #\d+\].*\[Reply #\d+\]\n\n\[Reply #\d+\] 为什么？/u);
      assert.doesNotMatch(JSON.stringify(card.data), /报告 2026|缓存按路径/u);
      // A prompt that is still translated follows the forked message, which has to be known by its whole text before.
      again.send(later);
      await waiting.promise;
      again.send("/fork");
      await again.see("Fork from Message");
      again.key("Enter");
      await again.see("Forked to new session");
      const both = /请核对.*\[PDF #\d+\] \[Reply #\d+\]\s+稍后说明/u;
      await again.see(() => both.test(draft(again)), "both prompts in Chinese, with their chips", 5000);
      // Ctrl+D ends Pi only from an empty field.
      again.key("C-c");
      await again.see(() => !draft(again).includes(later));
      await again.exit();
    },
  );
}
