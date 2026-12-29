import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../scripts/pi/testkit/model.mjs";
import { packedTool } from "../../../scripts/pi/testkit/packed.mjs";
import { PiSandbox } from "../../../scripts/pi/testkit/sandbox.mjs";
import { until } from "../../../scripts/pi/testkit/wait.mjs";

const root = join(import.meta.dirname, "..");
const userWords = ({ messages }) => messages.filter((m) => m.role === "user").map(textOf);
const first = "第一个提示";
const second = "接着说";

async function terminal(t, { woken = false } = {}) {
  const begun = Promise.withResolvers(),
    translation = Promise.withResolvers(),
    answer = Promise.withResolvers();
  const files = writeFiles(tempDir(t), {
    "fix.md": "---\ndescription: Bug\n---\nFix: $ARGUMENTS",
    // A task that ends while Pi translates, and wakes the agent as pi-background-task does.
    "task.ts": `export default (pi) => pi.on("input", ({ text }) => {
      if (text !== "${first}") return;
      setTimeout(() => pi.sendMessage({ customType: "task", content: "Task ended", display: true }, { triggerTurn: true }), 30);
    });`,
  });
  const pi = await PiSandbox.create(t, {
    extensions: [...(woken ? [join(files, "task.ts")] : []), join(packedTool(root), "pi/index.ts")],
    respond: (request) => {
      const last = userWords(request).at(-1);
      if (last === first) return translation.promise;
      if (last === second) return "Second.";
      return last === "Begin" ? begun.promise : answer.promise;
    },
  });
  t.after(() => {
    begun.resolve("Done.");
    translation.resolve("First.");
    answer.resolve("Done.");
  });
  pi.env.TRANSLATOR_CONFIG = join(pi.root, "translator.json");
  writeFileSync(pi.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: true, outputEnabled: false }));
  const ui = pi.terminal(t, { session: "flow", args: ["--prompt-template", join(files, "fix.md")] });
  const requests = pi.model.requests;
  await ui.see(/Input.*ON/iu);
  const asked = (text) => until(() => requests.some((request) => userWords(request).at(-1) === text), text);
  const send = async (text) => {
    ui.send(text);
    await asked(text);
  };
  /** Lets Pi answer once nothing waits for a translation, and says in which order the model got the prompts. */
  const delivered = async (count) => {
    await ui.see((view) => !/Translating|Next: |\+\d more/u.test(view), "every prompt on its way", 5000);
    answer.resolve("Done.");
    await until(() => userWords(requests.at(-1)).length === count, "the last prompt", { timeoutMs: 8000 });
    return userWords(requests.at(-1));
  };
  return { ui, requests, asked, send, begun, translation, delivered };
}

test(
  "the packed Translator opens the model picker and changes a switch while a prompt is translated, without a further call",
  { timeout: 15000 },
  async (t) => {
    const { ui, requests, send } = await terminal(t);
    await send(first);
    ui.send("/translator");
    await ui.see("this branch", "the settings panel", 5000);
    ui.clickOn("Model");
    await ui.see("Translation model", "the model picker", 3000);
    ui.key("Escape");
    await ui.see("this branch");
    ui.clickOn("Output");
    ui.key("Escape");
    await ui.see(/Output: ON/, "the changed switch", 3000);
    await ui.see(/Translating.*第一个提示/u, "the prompt still on its way: Escape was for the panel", 3000);
    assert.equal(requests.length, 1);
  },
);

test(
  "real Pi overlaps steering translations without letting a faster translation or English overtake",
  { timeout: 30000 },
  async (t) => {
    const { ui, send, begun, translation, delivered } = await terminal(t);
    await send("Begin");
    await send(first);
    await send(second);
    ui.send("Third.");
    translation.resolve("First.");
    const view = await ui.see(
      (view) => ["First.", "Second.", "Third."].every((word) => view.includes("Steering: " + word)),
      "all three in Pi's queue",
      5000,
    );
    const queue = ["First.", "Second.", "Third."];
    assert.deepEqual(
      [...view.matchAll(/Steering: (.*)/gu)].map((m) => m[1]),
      queue,
    );
    begun.resolve("Done.");
    assert.deepEqual(await delivered(4), ["Begin", ...queue]);
  },
);

test(
  "real Pi shows the next prompts during translation, then steers the new run instead of waiting for an answer",
  { timeout: 30000 },
  async (t) => {
    const { ui, send, asked, translation, delivered } = await terminal(t);
    await send(first);
    ui.send("/fix login");
    ui.send(second);
    const view = await ui.see("Next: " + second, "the last prompt", 3500);
    assert.match(view, /Translating.*第一个提示\n\s*Next: \/fix login\n/u);
    translation.resolve("First.");
    await asked(second);
    await ui.see("Steering: Second.", "the held prompt is now steering, its answer still to come", 5000);
    assert.deepEqual(await delivered(3), ["First.", "Fix: login", "Second."]);
  },
);

for (const woken of [true, false])
  test(
    "real Pi loses no prompt when a run has started before its translation is back: " +
      (woken ? "a task woke the agent" : "an earlier prompt was still being translated"),
    { timeout: 30000 },
    async (t) => {
      const { ui, asked, send, begun, translation, delivered } = await terminal(t, { woken });
      if (woken) {
        await send(first);
        await asked("Task ended");
      } else {
        await send("Begin");
        await send(first);
        begun.resolve("Done.");
        await ui.see(/Done\.[^]*Translating · escape to edit/u, "the run it was to steer is over", 5000);
      }
      const third = "Third" + ", at some length".repeat(20) + ".";
      ui.send(third);
      ui.send("/fix login");
      await ui.see("Next: /fix login", "the command in its place", 5000);
      ui.send(second);
      await ui.see(/Translating.*\n\s*Next: Third.*\n\s*\+2 more/u, "a row for each, and how many more", 5000);
      translation.resolve("First.");
      const begin = woken ? "Task ended" : "Begin";
      assert.deepEqual(await delivered(5), [begin, "First.", third, "Fix: login", "Second."]);
    },
  );

test(
  "real Pi expands skills and template slots around translated arguments without leaking definitions",
  { timeout: 30000 },
  async (t) => {
    const pi = await PiSandbox.create(t, {
      extensions: [join(packedTool(root), "pi/index.ts")],
      respond: ({ messages }) => {
        const source = textOf(messages.at(-1));
        if (!textOf(messages[0]).includes("prompt translator")) return "Finished.";
        return source
          .replaceAll("Safari 上 登录页的问题", "the login problem in Safari")
          .replaceAll("登录页的问题", "the login problem")
          .replaceAll("检查", "Review")
          .replaceAll("首页", "home page");
      },
    });
    pi.env.TRANSLATOR_CONFIG = join(pi.root, "translator.json");
    writeFileSync(pi.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: true, outputEnabled: false }));
    const skill = join(pi.root, "demo"),
      template = join(pi.root, "fix.md"),
      pair = join(pi.root, "pair.md");
    mkdirSync(skill);
    writeFileSync(join(skill, "SKILL.md"), "---\nname: demo\ndescription: Demo skill\n---\nUse the demo.\n");
    writeFileSync(template, "---\ndescription: Bug\n---\nFix: $ARGUMENTS\n");
    writeFileSync(pair, "---\ndescription: Compare\n---\nIssue: $1. Page: $2.\n");
    mkdirSync(join(pi.home, "项目", "前端"), { recursive: true });
    const ui = pi.terminal(t, {
      session: "args",
      args: ["--skill", skill, "--prompt-template", template, "--prompt-template", pair],
    });
    await ui.see(/Input.*ON/iu);
    const prompts = ["/skill:demo 检查 ~/项目/前端", "/fix Safari 上 登录页的问题", '/pair 登录页的问题 "首页"'];
    for (const [index, prompt] of prompts.entries()) {
      ui.send(prompt);
      await ui.see((view) => (view.match(/Finished\./gu) ?? []).length > index, prompt, 5000);
    }
    const inputs = pi.model.requests.filter(({ messages }) => textOf(messages[0]).includes("prompt translator"));
    const main = pi.model.requests.filter((request) => !inputs.includes(request)).map((r) => userWords(r).at(-1));
    assert.match(main[0], /Use the demo\.\n<\/skill>\n\nReview ~\/项目\/前端$/u);
    assert.equal(main[1].trim(), "Fix: the login problem in Safari", "one sentence, although it has spaces");
    assert.equal(main[2].trim(), "Issue: the login problem. Page: home page.");
    assert.equal(inputs.length, 3);
    for (const request of inputs)
      assert.doesNotMatch(userWords(request).at(-1), /\/skill:|\/fix|\/pair|Use the demo|Fix:|Issue:|项目/u);
    assert.deepEqual(
      pi
        .session("args")
        .filter((e) => e.customType === "prompt-translation")
        .map((e) => e.data.original),
      prompts,
    );
  },
);

for (const action of ["Escape", "cancel", "/reload", "/new", "/clone", "/fork"]) {
  test("real Pi gives an unsent prompt back on " + action, { timeout: 30000 }, async (t) => {
    const { ui, requests, send, begun, translation } = await terminal(t);
    // Only a conversation can be cloned or forked.
    begun.resolve("Done.");
    ui.send("Begin");
    await ui.see("Done.");
    await send(first);
    if (action === "Escape") ui.key("Escape");
    else if (action === "cancel") ui.type(process.platform === "darwin" ? "\x1b[107;6u" : "\x1b[99;7u");
    else ui.send(action);
    if (action === "/fork") {
      await ui.see("Fork from Message");
      ui.key("Enter");
    }
    const view = await ui.see(
      (view) => !/translating/iu.test(view) && ui.rows.slice(-8).some((line) => line.includes(first)),
      "the original in the editor",
      5000,
    );
    assert.ok((view.match(/NOT sent/gu) ?? []).length <= 1, "at most one notice");
    translation.resolve("First.");
    ui.type(" more");
    await ui.see(first + " more", "an editable prompt", 3000);
    assert.deepEqual(
      requests.map((request) => userWords(request).at(-1)),
      ["Begin", first],
    );
  });
}
