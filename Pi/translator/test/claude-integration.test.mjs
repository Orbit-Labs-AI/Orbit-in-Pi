import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyPlan, buildPlan } from "../scripts/install.mjs";
import { readRecords } from "../shared/history.mjs";
import {
  CHINESE_ARTIFACT_ANSWER,
  CHINESE_STORAGE_ANSWER,
  ENGLISH_ARTIFACT_PROMPT,
} from "./fixtures/language-gates.mjs";
const version = spawnSync("claude", ["--version"], { encoding: "utf8" });
const plugin = fileURLToPath(new URL("../claude-code", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const messageText = (message) =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");

// Real host + local HTTP fixture, for both native Claude and optional Pi backends.
// Native mode also exercises the installer-created plugin discovery link.
for (const backend of ["pi", "native"])
  test(
    `real Claude (${backend}): prompt rewrite, notices, output isolation and cache on resume`,
    {
      skip: version.status !== 0 && "Claude Code not installed",
      timeout: 90000,
    },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "translation-claude-integration-"));
      const requests = [],
        translations = [];
      const model = "claude-sonnet-4-6";
      let mainAnswer = "Result ready.";
      const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ input_tokens: 20 }));
        }
        const input = JSON.parse(body);
        const system = JSON.stringify(input.system);
        const isInput = system.includes("prompt translator"),
          isOutput = system.includes("response translator");
        const translating = isInput || isOutput;
        (translating ? translations : requests).push(input);
        let text = mainAnswer;
        if (translating) {
          assert.equal(input.messages.length, 1, "Native completion gets only the current source text");
          assert.ok(!input.tools?.length, "Native completion has no tools");
          const source = messageText(input.messages[0]);
          text = isOutput
            ? source
                .replace("Result ready.", "测试结果已准备好（仅供显示）。")
                .replace("Read", "读取")
                .replaceAll(" and ", " 和 ")
                .replace("guide", "指南")
                .replace("This version is safe to deploy.", "这个版本可以安全部署。")
                .replace("Done.", "完成。")
            : source.includes("这个输入不能")
              ? "Literal omitted."
              : source.replaceAll("请检查", "Please check");
          text += "\n" + system.match(/__TRANSLATION_END_[a-f0-9]{32}__/)[0];
        }
        const usage = {
          input_tokens: 20,
          output_tokens: 4,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        };
        const content = (Array.isArray(text) ? text : [text]).map((text) => ({ type: "text", text }));
        const message = {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model,
          content,
          stop_reason: "end_turn",
          stop_sequence: null,
          usage,
        };
        if (!input.stream) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify(message));
        }
        const events = [
          { type: "message_start", message: { ...message, content: [], stop_reason: null } },
          ...content.flatMap(({ text }, index) => [
            { type: "content_block_start", index, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index, delta: { type: "text_delta", text } },
            { type: "content_block_stop", index },
          ]),
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
          { type: "message_stop" },
        ];
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      // Extend the default-only fake locally: no changes to the shared fixture.
      // It still asserts the exact effort expected at each stage of this test.
      const configurableFake = join(dir, "fake-pi.mjs");
      writeFileSync(
        configurableFake,
        readFileSync(fake, "utf8").replace(
          '"medium", "Default translation thinking level"',
          'process.env.TRANSLATION_FIXTURE_THINKING || "medium", "Expected translation thinking level"',
        ),
        { mode: 0o755 },
      );
      const configPath = join(dir, "translate.json");
      // Native requests run with the default (no deadline) on the real host; the Pi backend keeps a limit.
      writeFileSync(
        configPath,
        JSON.stringify({
          enabled: true,
          outputEnabled: true,
          appendLanguageInstruction: true,
          claudeBackend: backend,
          ...(backend === "pi" && { timeoutMs: 5000 }),
        }),
      );
      // Test this checkout, not whichever translator the developer installed in HOME.
      // The same compatibility symlink used by Orbit in Pi is exercised end to end.
      const hooksDir = join(dir, ".agents", "hooks");
      mkdirSync(hooksDir, { recursive: true });
      symlinkSync(fileURLToPath(new URL("..", import.meta.url)), join(hooksDir, "translator"), "dir");
      const env = {
        ...process.env,
        HOME: dir,
        CLAUDE_CONFIG_DIR: join(dir, "claude"),
        ANTHROPIC_API_KEY: "offline-fixture-only",
        ANTHROPIC_AUTH_TOKEN: "",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        CLAUDE_CODE_USE_BEDROCK: "0",
        CLAUDE_CODE_USE_VERTEX: "0",
        CLAUDE_CODE_USE_FOUNDRY: "0",
        TRANSLATOR_CONFIG: configPath,
        TRANSLATOR_PI: backend === "pi" ? configurableFake : "/no-pi-on-this-machine",
        TRANSLATOR_DISABLE: "0",
        TRANSLATOR_NO_PERSIST: "0",
        CLAUDE_CODE_PLUGIN_DIRS: "",
      };
      const observer = join(dir, "state-observer"),
        stateFile = join(dir, "answer-state.jsonl");
      if (backend === "native") {
        applyPlan(buildPlan(["claude"], { home: dir, env, sourceRoot: fileURLToPath(new URL("..", import.meta.url)) }));
        // Observe the real host's state writes without changing them. Provider UUIDs
        // are read back from its native transcript, never invented by this fixture.
        mkdirSync(join(observer, ".claude-plugin"), { recursive: true });
        mkdirSync(join(observer, "hooks"));
        writeFileSync(
          join(observer, ".claude-plugin", "plugin.json"),
          JSON.stringify({ name: "translation-state-observer", version: "1.0.0" }),
        );
        writeFileSync(join(observer, "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.js"] }));
        writeFileSync(
          join(observer, "hooks", "register.js"),
          `export function register(on) {
      on('state.set', { plugin: 'translator' }, async ($, e, next) => {
        const result = await next(e);
        await $.process.run(['node', '-e', 'require("node:fs").appendFileSync(process.argv[1], require("node:fs").readFileSync(0))', ${JSON.stringify(stateFile)}], { stdin: JSON.stringify(e) + '\\n' });
        return result;
      });
    }`,
        );
      }
      const run = (prompt, args) =>
        new Promise((resolve, reject) => {
          const child = spawn(
            "claude",
            [
              "-p",
              prompt,
              "--plugin-dir",
              backend === "pi" ? plugin : observer,
              "--setting-sources",
              backend === "native" ? "user" : "",
              "--strict-mcp-config",
              "--mcp-config",
              '{"mcpServers":{}}',
              "--tools",
              "",
              "--system-prompt",
              "You are the offline test fixture.",
              "--model",
              model,
              "--output-format",
              "json",
              "--debug-file",
              join(dir, "debug.log"),
              ...args,
            ],
            { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], timeout: 20000, killSignal: "SIGKILL" },
          );
          let out = "",
            err = "";
          child.stdout.on("data", (b) => {
            out += b;
          });
          child.stderr.on("data", (b) => {
            err += b;
          });
          child.on("error", reject);
          child.on("close", (code) =>
            code === 0 ? resolve(out) : reject(new Error(`Claude exited ${code}: ${err}\n${out}`)),
          );
        });
      try {
        const id = randomUUID();
        await run("请检查", ["--session-id", id]);
        assert.equal(requests.length, 1, "One main-agent request");
        assert.equal(translations.length, backend === "native" ? 2 : 0);
        for (const request of translations) {
          assert.equal(request.model, model, "Native translation uses the session's current model");
          assert.equal(request.output_config?.effort, "medium", "...at medium effort, not the session's own");
          assert.equal(request.max_tokens, 32000);
        }
        assert.ok(!JSON.stringify(requests[0]).includes("请检查"), "Chinese original must never enter main request");
        assert.match(JSON.stringify(requests[0]), /Please check/);
        assert.match(JSON.stringify(requests[0]), /Use English for intermediate reasoning/);
        let transcript;
        for (const workspace of readdirSync(join(dir, "claude", "projects"))) {
          const path = join(dir, "claude", "projects", workspace, `${id}.jsonl`);
          try {
            readFileSync(path);
            transcript = path;
          } catch {
            /* another workspace */
          }
        }
        assert.ok(transcript, "Claude must persist a native transcript");
        const notices = readRecords(transcript).filter((e) => e.type === "system");
        assert.ok(JSON.stringify(notices).includes("请检查"), "Original is retained in a native system notice");
        assert.ok(
          JSON.stringify(notices).includes("测试结果已准备好（仅供显示）。"),
          `Output translation is persisted locally; artifacts: ${dir}`,
        );
        const journal = join(dir, "claude-sessions", `${id}.jsonl`);
        assert.equal(
          readRecords(journal).filter((r) => r.direction === "output" && r.status === "translated").length,
          1,
        );
        // The stored English prompt row is linked to its translation, so the Chinese
        // original is drawn under it again after a resume. Display only: it is the
        // journal's, never the transcript's model-facing text.
        const promptRow = readRecords(transcript).find(
          (e) => e.type === "user" && JSON.stringify(e.message).includes("Please check"),
        );
        const inputDone = readRecords(journal).find((r) => r.direction === "input" && r.status === "translated");
        assert.ok(promptRow?.uuid, "Claude stores the translated prompt as a user row");
        assert.ok(
          readRecords(journal).some((r) => r.linkedRow === promptRow.uuid && r.requestId === inputDone.requestId),
          `The prompt row is linked to its translation; artifacts: ${dir}`,
        );
        assert.ok(
          !JSON.stringify(promptRow.message).includes("请检查"),
          "The stored prompt row holds only the English",
        );

        await run("请检查", ["--resume", id]);
        assert.equal(requests.length, 2);
        const inputs = readRecords(journal).filter((r) => r.direction === "input" && r.status === "translated");
        assert.equal(inputs.at(-1).reused, true, "A replay after resume avoids another input translation call");
        assert.ok(!JSON.stringify(requests[1]).includes("请检查"));
        assert.ok(
          !JSON.stringify(requests[1]).includes("仅供显示"),
          "Chinese output notice stays out after disk resume",
        );
        assert.ok(JSON.stringify(requests[1]).includes("Result ready."), "Original assistant text is still in context");
        await run("Continue in English.", ["--resume", id]);
        assert.equal(requests.length, 3);
        assert.ok(!JSON.stringify(requests.at(-1)).includes("仅供显示"));

        // Failure may be reported as a nonzero CLI result by the native host.
        try {
          await run("这个输入不能传给主模型 `blocked.ts`", ["--resume", id]);
        } catch (error) {
          assert.match(error.message, /Prompt NOT sent|No assistant|blocked|dropped/i);
        }
        assert.equal(requests.length, 3, "A translator failure makes no main request");
        await run("/translator input off", ["--resume", id]);
        assert.equal(requests.length, 3, "Native mod commands do not call a model");
        await run("直接发送中文原文。", ["--resume", id]);
        assert.equal(requests.length, 4);
        assert.ok(JSON.stringify(requests.at(-1).messages.at(-1)).includes("直接发送中文原文。"));
        assert.ok(
          !JSON.stringify(requests.at(-1).messages.at(-1)).includes("intermediate reasoning"),
          "Input OFF bypasses the language suffix too",
        );
        const outputCount = readRecords(journal).filter(
          (r) => r.direction === "output" && r.status === "translated",
        ).length;
        assert.equal(outputCount, 4, "Output remains enabled independently of input");
        await run("/translator output off", ["--resume", id]);
        await run("Continue without output translation.", ["--resume", id]);
        assert.equal(requests.length, 5);
        assert.equal(
          readRecords(journal).filter((r) => r.direction === "output" && r.status === "translated").length,
          outputCount,
        );
        if (backend === "native") {
          assert.equal(
            translations.length,
            6,
            "Two input calls (one marker failure), four display-only output translations",
          );
          assert.equal(
            translations.filter((r) => JSON.stringify(r.messages).includes("这个输入不能")).length,
            1,
            "The input with a missing literal fails immediately without repair",
          );
          assert.ok(
            translations.every((r) => !JSON.stringify(r.messages).includes("Continue in English")),
            "No main history in isolated translations",
          );
        }

        await run("/translator input on", ["--resume", id]);
        await run("/translator output on", ["--resume", id]);
        const beforeTranslations = translations.length;
        const beforeJournal = readFileSync(journal, "utf8");
        for (const text of [
          "已经完成。",
          "已完成，PR #3 已合并，见 `README.md`。",
          CHINESE_ARTIFACT_ANSWER,
          CHINESE_STORAGE_ANSWER,
        ]) {
          mainAnswer = text;
          const before = requests.length;
          const result = JSON.parse(await run(ENGLISH_ARTIFACT_PROMPT, ["--resume", id]));
          assert.equal(result.result, text, "Entirely Chinese answers are retained exactly");
          assert.equal(requests.length, before + 1, "Only the main request; no input or output translation");
          const submitted = messageText(requests.at(-1).messages.at(-1));
          assert.ok(
            submitted.endsWith(ENGLISH_ARTIFACT_PROMPT),
            "English prose with Chinese literal paths is submitted unchanged",
          );
          assert.doesNotMatch(
            submitted,
            /Use English for intermediate reasoning/,
            "Input bypass adds no language suffix",
          );
          assert.equal(translations.length, beforeTranslations);
          assert.equal(readFileSync(journal, "utf8"), beforeJournal, "Bypasses create no translation traces");
        }
        // One English prose word makes an answer mixed: it gets a display translation.
        mainAnswer = `${CHINESE_ARTIFACT_ANSWER}\nFinal English row.`;
        const beforeMixed = requests.length;
        const mixed = JSON.parse(await run("Check the current status.", ["--resume", id]));
        assert.equal(mixed.result, mainAnswer, "A mixed answer is retained exactly");
        assert.equal(requests.length, beforeMixed + 1, "The display translation never reaches the main model");
        assert.equal(
          readRecords(journal)
            .filter((r) => r.direction === "output" && r.status === "translated")
            .at(-1).original,
          mainAnswer,
        );
        assert.equal(translations.length, beforeTranslations + (backend === "native" ? 1 : 0));

        await run("/translator input on", ["--resume", id]);
        mainAnswer = 'Read 报告.md and [guide](./资料/说明.md "中文标题") and `echo 中文`.';
        const beforeLiteral = requests.length,
          beforeLiteralTranslations = translations.length;
        await run(mainAnswer, ["--resume", id]);
        assert.equal(requests.length, beforeLiteral + 1);
        // Claude may group the preceding slash-command notices with this user row.
        const submitted = messageText(requests.at(-1).messages.at(-1));
        assert.ok(submitted.endsWith(mainAnswer), "Han only in literals bypasses input unchanged");
        assert.doesNotMatch(
          submitted,
          /Use English for intermediate reasoning/,
          "A bypass must not add a language suffix",
        );
        const output = readRecords(journal)
          .filter((r) => r.direction === "output" && r.status === "translated")
          .at(-1);
        assert.equal(output.original, mainAnswer);
        assert.equal(output.translated, '读取 报告.md 和 [指南](./资料/说明.md "中文标题") 和 `echo 中文`.');
        assert.equal(
          translations.length,
          beforeLiteralTranslations + (backend === "native" ? 1 : 0),
          "Only output is translated",
        );
        if (backend === "native") {
          // Recognized bare Chinese filenames are masked with the other whitelisted bytes.
          const masked = messageText(translations.at(-1).messages[0]);
          assert.equal(
            masked.includes("./资料/说明.md") || masked.includes("echo 中文") || masked.includes("报告.md"),
            false,
            "The translator never receives whitelisted bytes",
          );
        }

        mainAnswer = "已经完成。";
        await run("请检查 报告.md", ["--resume", id]);
        assert.equal(requests.length, beforeLiteral + 2);
        assert.match(messageText(requests.at(-1).messages.at(-1)), /Please check 报告\.md/);
        const inputRecord = readRecords(journal)
          .filter((r) => r.direction === "input" && r.status === "translated")
          .at(-1);
        assert.equal(inputRecord.translated, "Please check 报告.md", "Chinese filename survives input translation");

        if (backend === "native") {
          await run("/translator output off", ["--resume", id]);
          // Every resume rebuilds earlier display rows from the journal; only a row id
          // never published before is a new translation identity.
          const answerStates = () => readRecords(stateFile).filter((r) => r.key === "answers");
          const freshAnswers = (index) => {
            const known = new Set(
              answerStates()
                .slice(0, index)
                .map((r) => r.id),
            );
            return answerStates()
              .slice(index)
              .filter((r) => !known.has(r.id));
          };
          const promptStates = () => readRecords(stateFile).filter((r) => r.key === "prompts");
          const beforePrompts = promptStates().length;
          const beforeStates = answerStates().length;
          mainAnswer = ["Do not deploy this version.", "Done."];
          await run("Evaluate the first version.", ["--resume", id]);
          const rowsA = readRecords(transcript)
            .filter((row) => row.type === "assistant")
            .slice(-2);
          assert.deepEqual(
            rowsA.map((row) => messageText(row.message)),
            mainAnswer,
            "Real provider text blocks become separate reply rows",
          );
          assert.deepEqual(freshAnswers(beforeStates), [], "Output OFF publishes no new translation identity");
          assert.ok(
            answerStates().length > beforeStates,
            "A resume restores the earlier Chinese answers from the journal",
          );
          assert.ok(
            promptStates()
              .slice(beforePrompts)
              .some((r) => r.id === `row:${promptRow.uuid}` && r.value.original === "请检查"),
            "A resume restores the original Chinese under the first English prompt row",
          );

          await run("/translator output on", ["--resume", id]);
          const beforeTranslations = translations.length;
          mainAnswer = ["This version is safe to deploy.", "Done."];
          await run("Evaluate the second version.", ["--resume", id]);
          const rowsB = readRecords(transcript)
            .filter((row) => row.type === "assistant")
            .slice(-2);
          assert.deepEqual(
            rowsB.map((row) => messageText(row.message)),
            mainAnswer,
          );
          const states = freshAnswers(beforeStates);
          const translated = "这个版本可以安全部署。\n完成。";
          // The final stored UUID, and the block id the terminal draws that row under once
          // an earlier message held several blocks: never a whole-answer or last-row text key.
          const finalRow = rowsB.at(-1).uuid;
          assert.deepEqual(
            states.map((state) => state.id).toSorted(),
            [`row:${finalRow}`, `row:${finalRow.slice(0, 24)}000000000000`].toSorted(),
            "Publish under the final stored UUID and its block id, in either order, for immediate subscribed rendering",
          );
          assert.ok(states.every((state) => state.value.translated === translated));
          assert.ok(
            rowsA.every((row) => states.every((state) => !state.id.startsWith(`row:${row.uuid.slice(0, 24)}`))),
            "Answer A has no translation association",
          );
          assert.equal(
            translations.length,
            beforeTranslations + 1,
            "One whole-answer translation, not a second last-row translation",
          );
          const outputs = readRecords(journal).filter(
            (row) => row.direction === "output" && row.status === "translated",
          );
          assert.equal(outputs.at(-1).original, mainAnswer.join("\n"));
          assert.equal(outputs.at(-1).translated, translated);
          assert.ok(
            readRecords(transcript).some(
              (row) => row.type === "system" && JSON.stringify(row).includes("这个版本可以安全部署。"),
            ),
            "Native notice is durable before resume",
          );
          mainAnswer = "已经完成。";
          await run("Continue after both evaluations.", ["--resume", id]);
          assert.ok(
            !JSON.stringify(requests.at(-1)).includes("这个版本可以安全部署。"),
            "Display-only translation is still absent from resumed model context",
          );
          assert.ok(JSON.stringify(requests.at(-1)).includes("Do not deploy this version."));
          assert.ok(JSON.stringify(requests.at(-1)).includes("This version is safe to deploy."));
        }

        // The real host applies session-only overrides to BOTH isolated directions,
        // not to the main request. Every completion still goes to our local fixture.
        const configured = readFileSync(configPath, "utf8");
        const pin = backend === "native" ? "claude-opus-4-6" : "fixture/translation-only";
        const beforeSettings = requests.length;
        for (const command of [
          `model ${pin}`,
          "thinking high",
          "output on",
          "input on",
          "model bad value",
          "thinking invalid",
        ]) {
          await run(`/translator ${command}`, ["--resume", id]);
        }
        const status = await run("/translator status", ["--resume", id]);
        assert.ok(status.includes(pin));
        assert.ok(status.includes("Thinking high"), "Malformed commands leave the previous settings unchanged");
        assert.equal(requests.length, beforeSettings, "Settings never start a main model turn");
        env.TRANSLATION_FIXTURE_THINKING = "high";
        mainAnswer = "Result ready.";
        await run("请检查 `override.ts`", ["--resume", id]);
        assert.equal(requests.at(-1).model, model, "The main conversation model is never changed");
        const pinnedTraces = readRecords(journal)
          .filter((row) => row.status === "translated")
          .slice(-2);
        assert.deepEqual(
          pinnedTraces.map((row) => row.direction),
          ["input", "output"],
        );
        assert.ok(
          pinnedTraces.every(
            (row) => row.model === (backend === "native" ? `claude-code/${pin}` : pin) && row.thinkingLevel === "high",
          ),
        );
        if (backend === "native")
          assert.ok(
            translations
              .slice(-2)
              .every((request) => request.model === pin && request.output_config?.effort === "high"),
          );
        assert.equal(readFileSync(configPath, "utf8"), configured);

        const otherStatus = await run("/translator status", ["--session-id", randomUUID()]);
        assert.ok(otherStatus.includes("follow"));
        assert.ok(otherStatus.includes("Thinking medium"), "A new session does not inherit the override");
        await run("/translator model follow", ["--resume", id]);
        await run("请检查 `follow.ts`", ["--resume", id]);
        const following = readRecords(journal)
          .filter((row) => row.status === "translated")
          .slice(-2);
        assert.ok(
          following.every(
            (row) => row.model === (backend === "native" ? `claude-code/${model}` : "Pi configured default"),
          ),
        );
        if (backend === "native")
          assert.ok(
            translations
              .slice(-2)
              .every((request) => request.model === model && request.output_config?.effort === "high"),
          );
        assert.equal(requests.at(-1).model, model);
        assert.equal(readFileSync(configPath, "utf8"), configured);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
      }
    },
  );
