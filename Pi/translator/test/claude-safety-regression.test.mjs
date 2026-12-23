import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { TRANSLATED, deferred, harness, markdown, elements, element, settle } from "./fixtures/claude-hooks.mjs";

test("Claude never draws one answer's whole translation under another answer with the same last row", async () => {
  const h = await harness();
  await h.step("unsafe-answer", [
    { uuid: "a-first", text: "Do not deploy this version." },
    { uuid: "a-last", text: "Done." },
  ]);
  await h.command("output", "on");
  const answer = await h.step("safe-answer", [
    { uuid: "b-first", text: "This version is safe to deploy." },
    { uuid: "b-last", text: "Done." },
  ]);
  assert.deepEqual(
    markdown(await h.render("a-last", "Done.")),
    [],
    "Output-OFF answer A must not inherit answer B's translation",
  );
  assert.deepEqual(markdown(await h.render("b-last", "Done.")), [TRANSLATED]);
  assert.deepEqual(markdown(await h.render("b-first", "This version is safe to deploy.")), []);
  assert.deepEqual(
    markdown(await h.render("unrelated", answer)),
    [],
    "Even identical whole text is not message identity",
  );
  assert.deepEqual(markdown(await h.render("b-last", "Done.", { isSummary: true })), []);
  assert.equal(h.notices.length, 1, "The native display-only notice remains available");
  const before = h.calls.length;
  await h.complete("safe-answer", "Done.");
  assert.equal(h.calls.length, before, "turn.complete does not translate the last row a second time");
  const beforeStates = h.drawn();
  await h.complete("synthetic-without-a-provider-row", answer);
  assert.equal(h.drawn(), beforeStates, "A fallback without message identity publishes no inline translation");
  assert.equal(h.notices.length, 2, "The identity-less fallback still gets its display-only notice");
  assert.deepEqual(markdown(await h.render("synthetic-row", answer)), []);
});

for (const noPersist of [false, true])
  test(`Claude overlapping independent controls retain both updates (memory=${noPersist})`, async () => {
    const h = await harness({ noPersist });
    const firstRead = deferred(),
      releaseFirst = deferred(),
      releaseSecond = deferred();
    let emptyReads = 0;
    h.beforeWorker = async (req) => {
      if (req.operation !== "config" || Object.keys(req.modes).length) return;
      if (++emptyReads === 1) {
        firstRead.resolve();
        await releaseFirst.promise;
      } else await releaseSecond.promise;
    };
    const first = h.command("input", "off");
    await firstRead.promise; // First command has read the old modes, but cannot write yet.
    const second = h.command("output", "on");
    await setImmediate(); // Drain runnable work; no elapsed-time race or sleeps.
    releaseFirst.resolve();
    await first;
    releaseSecond.resolve();
    await second;
    const status = await h.command("status");
    assert.match(status.text, /Input OFF/);
    assert.match(status.text, /Output ON/);
    assert.equal(emptyReads, 1, "The second command reads only after the first update commits");
    assert.deepEqual([...h.store], noPersist ? [] : [["modes:session-a", { enabled: false, outputEnabled: true }]]);
    if (noPersist)
      assert.deepEqual([h.storeReads, h.storeWrites], [[], []], "Memory modes never touch the persistent store");
  });

for (const noPersist of [false, true]) {
  test(`Claude concurrent toggles read the previously committed value (memory=${noPersist})`, async () => {
    const h = await harness({ noPersist });
    const started = deferred(),
      release = deferred();
    let calls = 0;
    h.beforeWorker = async () => {
      if (++calls === 1) {
        started.resolve();
        await release.promise;
      }
    };
    const first = h.command("input", "toggle");
    await started.promise;
    const second = h.command("input", "toggle");
    await setImmediate();
    release.resolve();
    await Promise.all([first, second]);
    assert.match((await h.command("status")).text, /Input ON/);
    assert.equal(
      h.calls.filter((req) => req.modes.enabled === false).length,
      1,
      "The next toggle sees the first toggle's OFF value",
    );
  });

  // A toggle reads the configuration once and shows the result of its own change.
  for (const failure of noPersist ? ["config"] : ["config", "store"]) {
    test(`Claude queued controls recover after ${failure} failure (memory=${noPersist})`, async () => {
      const h = await harness({ noPersist });
      const started = deferred(),
        release = deferred();
      let calls = 0;
      h.beforeWorker = async () => {
        if (++calls === 1) {
          started.resolve();
          await release.promise;
          if (failure !== "store") throw new Error("Fixture failure");
        }
      };
      let writes = 0;
      h.beforeStore = async () => {
        if (failure === "store" && ++writes === 1) throw new Error("Fixture failure");
      };
      const first = assert.rejects(h.command("input", "off"), /Fixture failure/);
      await started.promise;
      const second = h.command("output", "on");
      await setImmediate();
      release.resolve();
      await first;
      await second;
      const status = await h.command("status");
      assert.match(status.text, /Input ON/);
      assert.match(status.text, /Output ON/);
      assert.ok(
        h.calls.every((req) => req.operation === "config"),
        "Recovery never starts a model turn",
      );
    });
  }

  test(
    `Claude cancels stale queued controls without blocking another session (memory=${noPersist})`,
    { timeout: 5000 },
    async () => {
      const h = await harness({ noPersist });
      const started = deferred(),
        release = deferred();
      let held = false;
      h.beforeWorker = async (req) => {
        if (req.sessionId === "session-a" && !held) {
          held = true;
          started.resolve();
          await release.promise;
        }
      };
      const first = h.command("input", "off");
      await started.promise;
      const queued = h.command("output", "on");
      await setImmediate();
      h.sessionId = "session-b";
      const next = await h.command("instruction", "on");
      assert.match(next.text, /Input ON.*Instruction ON.*Output OFF/);
      release.resolve();
      for (const result of await Promise.all([first, queued])) assert.match(result.text, /session changed/);
      assert.deepEqual(h.statuses, [], "No status line is pinned; the prompt hint carries it");
      assert.equal(await h.hint(), "  Translator · Input + Instruction");
      h.sessionId = "session-a";
      assert.match((await h.command("status")).text, /Input ON.*Instruction OFF.*Output OFF/);
      assert.equal(h.store.has("modes:session-a"), false);
      if (noPersist) assert.deepEqual([h.storeReads, h.storeWrites], [[], []]);
    },
  );

  test(
    `Claude a late update never overwrites the active session's band (memory=${noPersist})`,
    { timeout: 5000 },
    async () => {
      const h = await harness({ noPersist });
      const started = deferred(),
        release = deferred();
      let held = false;
      h.beforeStore = async () => {
        if (!held) {
          held = true;
          started.resolve();
          await release.promise;
        }
      };
      const first = h.command("input", "off");
      await started.promise; // The OFF value is being saved when the session switches.
      h.sessionId = "session-b";
      await h.command("output", "on");
      release.resolve();
      assert.match((await first).text, /session changed/);
      assert.deepEqual(h.statuses, [], "No status line is pinned; the prompt hint carries it");
      assert.equal(await h.hint(), "  Translator · Input + Output");
      const labels = (await h.band()).props.children.at(-1).props.children.map((button) => button.props.label);
      assert.deepEqual(labels, ["Input: ON", "Instruction: OFF", "Output: ON"]);
      h.sessionId = "session-a";
      assert.match(
        (await h.command("status")).text,
        /Input OFF.*Output OFF/,
        "The original session retains only its own update",
      );
    },
  );
}

const textOf = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(textOf).join("")
      : node?.props
        ? textOf(node.props.children)
        : "";
const shown = (tree, key) => textOf(elements(tree).find((node) => node.props?.key === `${key}-value`));

for (const noPersist of [false, true])
  test(`Claude menu, commands, and buttons share one serialized settings store (memory=${noPersist})`, async () => {
    const h = await harness({ noPersist });
    await h.start();
    assert.deepEqual(
      h.registered.map((command) => command.name),
      ["translator"],
    );
    assert.match((await h.command()).text, /settings opened/);
    assert.equal(h.opened[0].id, "translation-settings");
    assert.equal(h.opened[0].closeOnEscape, true);
    const pane = await h.pane();
    const band = await h.band();
    const invalidations = h.invalidations;
    await Promise.all([
      element(pane, "settings-input").onPress(),
      h.command("model", "claude-sonnet-4-6[1m]"),
      element(pane, "settings-thinking").onPress(),
      element(pane, "settings-thinking").onPress(),
      element(band, "translation-instruction").onPress(),
      h.command("output", "on"),
    ]);
    assert.match(
      (await h.command("status")).text,
      /Input OFF.*Instruction ON.*Output ON.*claude-sonnet-4-6\[1m\].*Thinking xhigh/,
    );
    assert.equal(shown(await h.pane(), "settings-thinking"), "xhigh");
    assert.equal(shown(await h.pane(), "settings-model"), "claude-sonnet-4-6[1m]");
    assert.deepEqual(
      elements(await h.pane()).filter((node) => node.type === "Select"),
      [],
      "The pane has no dropdowns",
    );
    // No hotkeys: a digit typed into an empty prompt box would press them.
    assert.deepEqual(
      elements(await h.band())
        .filter((node) => node.type === "Button")
        .map((node) => [node.props.label, node.props.hotkey]),
      [
        ["Input: OFF", undefined],
        ["Instruction: ON", undefined],
        ["Output: ON", undefined],
      ],
    );
    assert.ok(h.invalidations > invalidations, "All mounted render sites are invalidated after each update");
    assert.ok(
      h.calls.every((call) => ["config", "rows", "history"].includes(call.operation)),
      "Only settings reads, the display restore and the history pass; never a translation",
    );
    if (noPersist) assert.deepEqual([h.storeReads, h.storeWrites], [[], []]);
    else
      assert.deepEqual(h.store.get("modes:session-a"), {
        enabled: false,
        translatorModel: "claude-sonnet-4-6[1m]",
        thinkingLevel: "xhigh",
        appendLanguageInstruction: true,
        outputEnabled: true,
      });

    h.sessionId = "session-b";
    await h.resume();
    await element(pane, "settings-input").onPress();
    await element(band, "translation-instruction").onPress();
    assert.match((await h.command("status")).text, /Input ON.*Instruction OFF.*Output OFF.*follow.*Thinking medium/);
    assert.equal(h.store.has("modes:session-b"), false, "Stale pane and band callbacks never update the new session");
  });

for (const backend of ["native", "pi"])
  test(`Claude ${backend} settings reject malformed updates without changing any stored field`, async () => {
    const h = await harness({ backend });
    await h.command("output", "on");
    const previous = structuredClone([...h.store]);
    for (const args of [
      "cancel",
      "translate off",
      "status extra",
      "help extra",
      "input banana",
      "output on extra",
      "model a b",
      "model provider/",
      "model /model",
      "model --model",
      "thinking off",
      "thinking high extra",
      "thinking HIGH",
      ...(backend === "pi" ? ["model sonnet", "model provider//model"] : []),
    ]) {
      await h.command(args);
      assert.deepEqual([...h.store], previous, args);
    }
    for (const args of ["status", "help", "model", "thinking", "input status", "instruction status", "output status"]) {
      await h.command(args);
      assert.deepEqual([...h.store], previous, args);
    }
    await h.command("model", backend === "pi" ? "provider/nested/model" : "haiku");
    await h.command("thinking", "max");
    assert.equal(h.store.get("modes:session-a").thinkingLevel, "max");
    await h.command("model", "follow");
    const pane = await h.pane();
    assert.equal(shown(pane, "settings-model"), "follow");
    assert.match(
      (await h.command("status")).text,
      backend === "pi" ? /follow \(Pi configured default\)/ : /follow \(current session\)/,
    );
    if (backend === "pi") assert.ok(JSON.stringify(pane).includes("not the Claude session model"));
    const saved = structuredClone([...h.store]);
    await element(pane, "settings-model-id").onSubmit(" ");
    await element(pane, "settings-model-id").onSubmit("bad model extra");
    assert.deepEqual([...h.store], saved, "The Pane validates before writing, too");
    assert.equal(h.completions.length, 0);
  });

test("Claude input env lock cannot be bypassed from commands, Pane, or band", async () => {
  const h = await harness({ locked: true });
  await h.command();
  assert.match((await h.command("input", "on")).text, /locked OFF/);
  await element(await h.pane(), "settings-input").onPress();
  await element(await h.band(), "translation-input").onPress();
  assert.deepEqual([...h.store], []);
  assert.equal(shown(await h.pane(), "settings-input"), "LOCKED");
  assert.match((await h.command("status")).text, /TRANSLATOR_DISABLE/);
});

for (const direction of ["input", "output"])
  for (const phase of ["worker", "model", "finish"]) {
    test(
      `Claude Cancel button cuts ${direction} during ${phase} and rejects even a late successful result`,
      { timeout: 5000 },
      async () => {
        const h = await harness({ native: true });
        const started = deferred(),
          release = deferred();
        h.completeModel = async () => {
          if (phase === "model") {
            started.resolve();
            await release.promise;
          }
          return { isAnswered: true, text: "Late success" };
        };
        h.beforeWorker = async (req) => {
          if (
            (phase === "worker" && req.operation === direction) ||
            (phase === "finish" && req.operation === "finish")
          ) {
            started.resolve();
            await release.promise;
          }
        };
        const running =
          direction === "input"
            ? h.prompt()
            : h.step("cancelled-turn", [{ uuid: "cancelled-row", text: "Original answer." }]);
        await started.promise;
        let band = await h.band();
        // The worker's first step shows Cancel after a moment; a model call shows it at once.
        for (let tries = 0; tries < 50 && !element(band, "translation-cancel"); tries++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          band = await h.band();
        }
        assert.equal(element(band, "translation-cancel").hotkey, undefined);
        await element(band, "translation-cancel").onPress();
        const result = await running;
        if (direction === "input") assert.match(result.drop, /NOT sent.*cancelled/);
        else assert.equal(result, "Original answer.");
        if (phase === "model") assert.equal(h.completions[0].signal.aborted, true);
        else assert.ok(h.spawnClosed > 0, "The active bridge stream is closed");
        release.resolve();
        await setImmediate();
        assert.deepEqual(h.entered, []);
        assert.deepEqual(h.notices, []);
        assert.equal(h.drawn(), 0);
        assert.equal(element(await h.band(), "translation-cancel"), undefined);
        if (direction === "output") {
          const calls = h.calls.length;
          await h.complete("cancelled-turn", "Original answer.");
          assert.equal(h.calls.length, calls, "Cancelled output is not retried through turn.complete");
        }
      },
    );
  }

for (const phase of ["state", "notice"])
  test(
    `Claude stops advertising cancellation once a completed translation begins ${phase} publication`,
    { timeout: 5000 },
    async () => {
      const h = await harness({ native: true });
      const translating = deferred(),
        releaseTranslation = deferred(),
        publishing = deferred(),
        releasePublication = deferred();
      h.completeModel = async () => {
        translating.resolve();
        await releaseTranslation.promise;
        return { isAnswered: true, text: "Complete translation" };
      };
      h[phase === "state" ? "beforeState" : "beforeNotice"] = async () => {
        publishing.resolve();
        await releasePublication.promise;
      };
      const running = h.step("committed-turn", [{ uuid: "committed-row", text: "Original answer." }]);
      try {
        await translating.promise;
        const staleCancel = element(await h.band(), "translation-cancel");
        assert.ok(staleCancel, "The actual translation is cancellable");
        releaseTranslation.resolve();
        await publishing.promise;
        assert.equal(
          element(await h.band(), "translation-cancel"),
          undefined,
          "An asynchronous, irreversible host write is not advertised as cancellable",
        );
        await staleCancel.onPress();
        releasePublication.resolve();
        assert.equal(await running, "Original answer.");
        assert.equal(h.drawn(), 1);
        assert.equal(h.notices.length, 1);
        assert.deepEqual(markdown(await h.render("committed-row", "Original answer.")), [TRANSLATED]);
      } finally {
        releaseTranslation.resolve();
        releasePublication.resolve();
        await running;
      }
    },
  );

// An interrupt stops both where the turn waits for the answer (no surface draws);
// a session change stops the prompt's translation, never the answer's.
for (const source of ["signal", "session"])
  test(
    `Claude ${source} cancellation reaches the input controller, and the output one only for an interrupt`,
    { timeout: 5000 },
    async () => {
      const h = await harness({ native: true });
      const first = deferred(),
        second = deferred(),
        release = deferred();
      let calls = 0;
      h.completeModel = async () => {
        (++calls === 1 ? first : second).resolve();
        await release.promise;
        return { isAnswered: true, text: "Late success" };
      };
      const stop = new AbortController();
      const input = h.prompt(stop.signal);
      await first.promise;
      const output = h.step("active-turn", [{ uuid: "row", text: "Original answer." }], stop.signal);
      await second.promise;
      if (source === "signal") stop.abort();
      else {
        h.sessionId = "session-b";
        await h.resume();
      }
      assert.match((await input).drop, /NOT sent.*cancelled/);
      if (source === "session") release.resolve();
      assert.equal(await output, "Original answer.");
      assert.deepEqual(
        h.completions.map((call) => call.signal.aborted),
        [true, source === "signal"],
      );
      release.resolve();
      await setImmediate();
      assert.deepEqual(h.entered, []);
      assert.deepEqual(h.notices, [], "No notice lands in another session");
      assert.equal(h.drawn(), source === "signal" ? 0 : 1, "A session change keeps the answer's Chinese");
      assert.equal(element(await h.band(), "translation-cancel"), undefined);
    },
  );

for (const direction of ["input", "output"])
  test(`Claude rejects cross-session ${direction} worker results before submission or drawing`, async () => {
    const h = await harness();
    h.workerResult = () => ({
      status: "translated",
      text: "Please check.",
      data: {
        sessionId: "different-session",
        direction,
        original: "Source",
        translated: TRANSLATED,
        requestId: "wrong-session",
      },
    });
    if (direction === "input") assert.match((await h.prompt()).drop, /Prompt NOT sent/);
    else assert.equal(await h.step("turn", [{ uuid: "row", text: "Original answer." }]), "Original answer.");
    assert.deepEqual(h.entered, []);
    assert.deepEqual(h.notices, []);
    assert.equal(h.drawn(), 0);
  });

test("Claude draws the original Chinese under the English prompt row, display only, and links it for resume", async () => {
  const h = await harness();
  const requestId = randomUUID();
  h.workerResult = (req) =>
    req.operation === "input"
      ? {
          status: "translated",
          text: "Please check.",
          data: {
            direction: "input",
            sessionId: req.sessionId,
            original: "请检查",
            translated: "Please check.",
            requestId,
          },
        }
      : undefined;
  await h.submitStored("prompt-row-1");
  assert.deepEqual(
    h.entered.map((e) => e.text),
    ["请检查"],
    "The typed text enters, so Claude Code's own prompt history keeps it",
  );
  assert.equal(h.read(), "Please check.", "The stored row, all the model reads, is the English");
  const drawn = JSON.stringify(await h.renderPrompt("prompt-row-1", "Please check."));
  assert.ok(drawn.includes("请检查") && drawn.includes("Translator · Input · original · display only"), drawn);
  assert.equal(
    (await h.renderPrompt("another-row", "Please check.")).type,
    "original",
    "Only the stored row gets the drawing",
  );
  await setImmediate();
  assert.ok(
    h.calls.some((c) => c.operation === "link" && c.row === "prompt-row-1" && c.requestId === requestId),
    "The row is linked in the session journal",
  );
});

test("Claude rebuilds prompt and answer displays from the session journal on resume", async () => {
  const h = await harness();
  h.workerResult = (req) =>
    req.operation === "rows"
      ? {
          status: "rows",
          rows: [
            { row: "u-1", direction: "input", original: "请检查", translated: "Please check." },
            { row: "a-1", direction: "output", original: "Done.", translated: "完成。" },
          ],
        }
      : undefined;
  await h.resume();
  await settle();
  assert.ok(JSON.stringify(await h.renderPrompt("u-1", "Please check.")).includes("请检查"));
  assert.ok(JSON.stringify(await h.render("a-1", "Done.")).includes("完成。"));
});
