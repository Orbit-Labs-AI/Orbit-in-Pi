import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyPlan, buildPlan } from "../scripts/install.mjs";
import { takeExitCode } from "./fixtures/exit-code.mjs";
import {
  CHINESE_ARTIFACT_ANSWER,
  CHINESE_STORAGE_ANSWER,
  ENGLISH_ARTIFACT_PROMPT,
} from "./fixtures/language-gates.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Core tests remain runnable without a Pi installation. */
  }
}
const readRecords = (path) => readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
const journalFor = (sessionFile) => join(dirname(sessionFile), "prompt-translations", basename(sessionFile));
const isPreview = (entry) => entry.type === "custom" && entry.customType === "prompt-translation";

test(
  "real Pi: dual preview, durable session trace, resume isolation, and fail-closed submission",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to run integration test",
    timeout: 30000,
  },
  async (t) => {
    const { createAgentSession, DefaultResourceLoader, initTheme, ModelRuntime, SessionManager, SettingsManager } =
      await import(pathToFileURL(sdkPath).href);
    const dir = mkdtempSync(join(tmpdir(), "translator-integration-"));
    process.env.TRANSLATOR_CONFIG = join(dir, "translate.json");
    delete process.env.TRANSLATOR_DISABLE;
    writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ timeoutMs: 5000 }));
    const requests = [],
      recordsAtRequest = [],
      extensionErrors = [];
    let failTranslation = false;
    let mainAnswer = "OK";
    let activeJournal;
    let outputDelay = 0,
      outputsAtOnce = 0,
      mostOutputsAtOnce = 0;
    const messageText = (message) =>
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      requests.push(request);
      const isTranslation = JSON.stringify(request.messages[0]).includes("prompt translator");
      if (isTranslation) {
        recordsAtRequest.push(
          activeJournal && existsSync(activeJournal) ? readRecords(activeJournal).at(-1) : undefined,
        );
      }
      const isOutputTranslation = JSON.stringify(request.messages[0]).includes("response translator");
      const source = messageText(request.messages.at(-1));
      if (isTranslation && failTranslation) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            error: { message: "Fixture translation transport failure", type: "invalid_request_error" },
          }),
        );
      }
      const text = isTranslation
        ? source.startsWith("请检查")
          ? source.replace("请检查", "Please check")
          : "Please reply only with OK."
        : isOutputTranslation
          ? source === "OK"
            ? "好的，这是显示专用译文。"
            : source.replace("Read", "读取").replaceAll(" and ", " 和 ").replace("guide", "指南")
          : mainAnswer;
      if (isOutputTranslation && outputDelay) {
        mostOutputsAtOnce = Math.max(mostOutputsAtOnce, ++outputsAtOnce);
        await new Promise((resolve) => setTimeout(resolve, outputDelay));
        outputsAtOnce--;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish_reason) =>
        JSON.stringify({
          id: "test",
          object: "chat.completion.chunk",
          created: 1,
          model: "test",
          choices: [{ index: 0, delta, finish_reason }],
        });
      res.end(
        `data: ${chunk({ role: "assistant", content: text }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let session;
    try {
      const agentDir = join(dir, "pi agent");
      applyPlan(
        buildPlan(["pi"], {
          home: dir,
          piDir: agentDir,
          env: { TRANSLATOR_CONFIG: process.env.TRANSLATOR_CONFIG },
          sourceRoot: fileURLToPath(new URL("..", import.meta.url)),
        }),
      );
      const installedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
      const settings = SettingsManager.inMemory({
        ...installedSettings,
        retry: { enabled: false },
        compaction: { enabled: false },
      });
      const loader = new DefaultResourceLoader({
        cwd: dir,
        agentDir,
        settingsManager: settings,
        noExtensions: false,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      });
      const runtime = await ModelRuntime.create({
        authPath: join(dir, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(dir, "models-store.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerProvider("translate-test", {
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        api: "openai-completions",
        apiKey: "local-test-only",
        models: [
          {
            id: "test",
            name: "Local fixture",
            reasoning: true,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
          {
            id: "translator",
            name: "Pinned translator",
            reasoning: true,
            thinkingLevelMap: { xhigh: "xhigh" },
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
          {
            id: "plain",
            name: "Non-reasoning translator",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
      });
      const openSession = async (manager) => {
        session?.dispose();
        await loader.reload();
        assert.deepEqual(loader.getExtensions().errors, []);
        assert.equal(loader.getExtensions().extensions.length, 1);
        ({ session } = await createAgentSession({
          cwd: dir,
          agentDir,
          modelRuntime: runtime,
          model: runtime.getModel("translate-test", "test"),
          thinkingLevel: "max",
          noTools: "all",
          resourceLoader: loader,
          sessionManager: manager,
          settingsManager: settings,
        }));
        await session.bindExtensions({ mode: "print", onError: (error) => extensionErrors.push(error) });
        activeJournal = journalFor(manager.getSessionFile());
      };
      const manager = SessionManager.create(dir, join(dir, "sessions"));
      await openSession(manager);

      await session.prompt("Please establish an English-only conversation history.");
      assert.equal(requests.length, 1, "English should make only the main-agent request");
      assert.equal(existsSync(activeJournal), false, "English input creates no translation journal");
      const original = "  请只回复 OK。\r\n不要添加其他内容。\n";
      await session.prompt(original);
      assert.equal(requests.length, 3, "Chinese should make one translation and one main request");
      const translation = requests[1];
      const main = requests[2];
      assert.equal(translation.model, main.model, "Translation uses the session's current model");
      assert.equal(translation.reasoning_effort, "medium", "Translation thinks at medium");
      assert.equal(main.reasoning_effort, "high", "The main agent keeps its own level (max, clamped to the model)");
      assert.equal(translation.messages.length, 2, "Only translation system prompt plus submitted text");
      assert.equal(messageText(translation.messages.at(-1)), original);
      assert.ok(!translation.tools?.length, "Translation has no tools");
      assert.ok(
        !JSON.stringify(translation).includes("establish an English-only"),
        "No main history in translation request",
      );
      assert.ok(!JSON.stringify(main).includes("请只回复"), "Original never enters the main request");
      assert.ok(
        !JSON.stringify(main).includes("prompt translator"),
        "Translation instructions never enter main context",
      );
      assert.equal(messageText(main.messages.at(-1)), "Please reply only with OK.");
      assert.ok(
        !JSON.stringify(session.messages).includes("请只回复"),
        "Original is absent from model-visible session messages",
      );

      const previews = readRecords(manager.getSessionFile()).filter(isPreview);
      assert.equal(previews.length, 1);
      assert.equal(previews[0].data.original, original, "Exact original, including whitespace, persists in Pi's JSONL");
      assert.equal(previews[0].data.translated, "Please reply only with OK.");
      const deliveredRow = manager.getEntry(previews[0].data.userMessageId);
      assert.equal(deliveredRow.message.role, "user");
      assert.equal(
        previews[0].parentId,
        deliveredRow.id,
        "The persisted original follows the actual translated user row",
      );
      assert.ok(
        !readRecords(manager.getSessionFile())
          .filter((entry) => entry.type === "message")
          .some((entry) => JSON.stringify(entry).includes("请只回复")),
      );
      const journal = readRecords(activeJournal);
      assert.deepEqual(
        journal.map((entry) => entry.status),
        ["started", "translated"],
      );
      assert.equal(journal[0].original, original);
      assert.equal(journal[1].translated, previews[0].data.translated);
      assert.equal(journal[0].requestId, previews[0].data.requestId);
      assert.equal(journal[1].requestId, previews[0].data.requestId);
      assert.equal(recordsAtRequest[0].status, "started", "Original is on disk before the isolated request begins");
      assert.equal(recordsAtRequest[0].original, original);

      // Entries are drawn in interactive mode, where Pi has started its theme.
      initTheme("dark");
      const renderer = loader.getExtensions().extensions[0].entryRenderers.get("prompt-translation");
      const outputRenderer = loader.getExtensions().extensions[0].entryRenderers.get("output-translation");
      const theme = { fg: (_color, text) => text, bg: (_color, text) => text };
      const drawn = (component, width) =>
        component
          .render(width)
          .join("\n")
          .replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;:]*[A-Za-z]/gu, "");
      await t.test(
        "the prompt card shows only the original, collapsed or expanded; legacy session entries still render",
        () => {
          for (const expanded of [false, true]) {
            const rendered = drawn(renderer(previews[0], { expanded }, theme), 100);
            assert.ok(rendered.includes("请只回复 OK。"));
            assert.ok(rendered.includes("不要添加其他内容。"));
            assert.ok(
              !rendered.includes("Please reply only with OK."),
              "The English sent is the user message before the card",
            );
            assert.equal(rendered.includes(previews[0].data.requestId), expanded, "Trace details only when expanded");
          }
          const legacy = { data: { original: "旧的输入", translated: "Old input" } };
          const rendered = drawn(renderer(legacy, { expanded: false }, theme), 80);
          assert.ok(rendered.includes("旧的输入") && !rendered.includes("Old input"));
          // Styled Markdown reaches Pi's Markdown theme, so the registered renderer must pass a real one.
          const styled = drawn(
            renderer(
              { data: { original: "**粗体** 和 `代码`", translated: "Bold and code" } },
              { expanded: false },
              theme,
            ),
            80,
          );
          assert.ok(styled.includes("粗体") && styled.includes("代码") && !/\*\*|`/u.test(styled));
        },
      );
      await t.test("failure cards show the reason and the original input without expanding", () => {
        const rendered = drawn(
          renderer({ data: { original: "失败的输入", error: "Prompt NOT sent" } }, { expanded: false }, theme),
          80,
        );
        assert.ok(rendered.includes("失败的输入"));
        assert.ok(rendered.includes("Prompt NOT sent"));
      });

      // An exact history replay makes NO second translation call.
      await session.prompt(original);
      assert.equal(requests.length, 4);
      assert.ok(!JSON.stringify(requests[3]).includes("请只回复"));
      assert.equal(readRecords(manager.getSessionFile()).filter(isPreview).at(-1).data.reused, true);
      const beforeFailure = session.messages.length;
      failTranslation = true;
      let disposition;
      await session.prompt("这个输入绝不能进入主对话。", {
        preflightResult: (value) => {
          disposition = value;
        },
      });
      assert.equal(disposition, "handled");
      assert.equal(takeExitCode(), 1);
      assert.equal(requests.length, 5, "One attempt, since Pi's settings repeat none, and no main-agent request");
      assert.ok(JSON.stringify(requests[4].messages[0]).includes("prompt translator"));
      assert.equal(session.messages.length, beforeFailure, "Failure leaves the main trajectory unchanged");
      assert.ok(!JSON.stringify(session.messages).includes("这个输入"));
      assert.equal(
        readRecords(manager.getSessionFile()).filter(isPreview).at(-1).data.original,
        "这个输入绝不能进入主对话。",
      );

      await t.test("disk reopen/resume retains originals but never sends them to the model", async () => {
        const restored = SessionManager.open(manager.getSessionFile());
        const restoredPreviews = restored.getEntries().filter(isPreview);
        assert.equal(restoredPreviews[0].data.original, original);
        assert.equal(restoredPreviews[0].data.translated, "Please reply only with OK.");
        assert.equal(restoredPreviews.at(-1).data.status, "failed");
        assert.ok(!JSON.stringify(restored.buildSessionContext().messages).includes("请只回复"));
        await openSession(restored);
        const before = requests.length;
        await session.prompt("Continue in English.");
        assert.equal(requests.length, before + 1);
        assert.ok(!JSON.stringify(requests.at(-1)).includes("请只回复"));
        assert.ok(!JSON.stringify(requests.at(-1)).includes("这个输入"));
        await session.prompt(original);
        assert.equal(requests.length, before + 2, "Resumed history replay still makes only a main request");
      });

      await t.test("independent controls, suffix, and display-only output survive disk reopen", async () => {
        const before = requests.length;
        await session.prompt("/translator instruction on");
        await session.prompt("/translator output on");
        assert.equal(requests.length, before, "Commands never call a model");
        await session.prompt(original);
        assert.equal(requests.length, before + 2, "Cached prompt + main answer + isolated output translation");
        assert.match(messageText(requests[before].messages.at(-1)), /Use English for intermediate reasoning/);
        const outputRequest = requests[before + 1];
        assert.equal(outputRequest.messages.length, 2);
        assert.equal(outputRequest.reasoning_effort, "medium");
        assert.equal(messageText(outputRequest.messages.at(-1)), "OK");
        assert.ok(!outputRequest.tools?.length);
        const outputEntries = readRecords(manager.getSessionFile()).filter(
          (e) => e.customType === "output-translation",
        );
        assert.equal(outputEntries.at(-1).data.original, "OK");
        assert.equal(outputEntries.at(-1).data.translated, "好的，这是显示专用译文。");
        assert.ok(!JSON.stringify(session.messages).includes("显示专用译文"));
        const card = drawn(outputRenderer(outputEntries.at(-1), { expanded: false }, theme), 80);
        assert.ok(
          card.includes("好的，这是显示专用译文。") && !card.includes("OK"),
          "The answer card holds only the translation",
        );
        const inputEntry = readRecords(manager.getSessionFile()).filter(isPreview).at(-1).data;
        assert.equal(inputEntry.translated, "Please reply only with OK.");
        assert.match(inputEntry.submitted, /Simplified Chinese/);
        const restored = SessionManager.open(manager.getSessionFile());
        await openSession(restored);
        const resumedBefore = requests.length;
        await session.prompt("Continue with another answer.");
        assert.equal(requests.length, resumedBefore + 2, "Output mode restores on resume");
        assert.ok(!JSON.stringify(requests[resumedBefore]).includes("显示专用译文"));
        await session.prompt("/translator input off");
        await session.prompt("直接使用这次中文原文。");
        assert.equal(requests.length, resumedBefore + 4, "Input off leaves output translation on");
        assert.equal(messageText(requests[resumedBefore + 2].messages.at(-1)), "直接使用这次中文原文。");
        await session.prompt("/translator output off");
        await session.prompt("No output translation now.");
        assert.equal(requests.length, resumedBefore + 5);
      });

      await t.test(
        "entirely Chinese answers bypass output translation with no trace; a mixed one is translated",
        async () => {
          await session.prompt("/translator input on");
          await session.prompt("/translator output on");
          const outputJournal = join(
            dirname(manager.getSessionFile()),
            "output-translations",
            basename(manager.getSessionFile()),
          );
          const beforeJournal = readFileSync(outputJournal, "utf8");
          const beforeInputJournal = readFileSync(activeJournal, "utf8");
          const outputEntries = () =>
            readRecords(manager.getSessionFile()).filter((e) => e.customType === "output-translation");
          const beforeEntries = outputEntries();
          for (const text of [
            "已经完成。",
            "已完成，PR #3 已合并，见 `README.md`。",
            CHINESE_ARTIFACT_ANSWER,
            CHINESE_STORAGE_ANSWER,
          ]) {
            mainAnswer = text;
            const before = requests.length;
            await session.prompt(ENGLISH_ARTIFACT_PROMPT);
            assert.equal(requests.length, before + 1, "Only the main request; no input or output translation");
            assert.equal(
              messageText(requests.at(-1).messages.at(-1)),
              ENGLISH_ARTIFACT_PROMPT,
              "Input bypass adds no language suffix",
            );
            assert.equal(messageText(session.messages.at(-1)), text, "The original answer is retained");
          }
          assert.equal(readFileSync(outputJournal, "utf8"), beforeJournal);
          assert.equal(readFileSync(activeJournal, "utf8"), beforeInputJournal);
          assert.deepEqual(outputEntries(), beforeEntries);
          mainAnswer = `${CHINESE_ARTIFACT_ANSWER}\nFinal English row.`;
          const before = requests.length;
          await session.prompt("Check the current status.");
          assert.equal(
            requests.length,
            before + 2,
            "One English prose word makes it mixed: the main request plus a display translation",
          );
          assert.equal(messageText(session.messages.at(-1)), mainAnswer, "The original answer is retained");
          assert.equal(outputEntries().at(-1).data.original, mainAnswer);
          mainAnswer = "OK";
        },
      );

      await t.test("a long answer is translated in parts at once, then recorded once", async () => {
        const paragraphs = Array.from(
          { length: 40 },
          (_, i) => `Paragraph ${i} explains the reason and the result in plain words.`,
        );
        mainAnswer = paragraphs.join("\n\n");
        outputDelay = 50;
        const before = requests.length;
        await session.prompt("Write the long report.");
        outputDelay = 0;
        const parts = requests.slice(before + 1);
        assert.ok(parts.length > 1, "The answer goes out in parts");
        assert.ok(parts.every((request) => JSON.stringify(request.messages[0]).includes("response translator")));
        assert.ok(mostOutputsAtOnce > 1, "The parts run at the same time");
        const sent = parts.flatMap((request) => messageText(request.messages.at(-1)).split("\n\n"));
        assert.deepEqual(
          sent.toSorted(),
          paragraphs.toSorted(),
          "Cuts fall between paragraphs, and every paragraph is sent once",
        );
        const output = readRecords(manager.getSessionFile()).filter((e) => e.customType === "output-translation");
        assert.equal(output.filter((e) => e.data.original === mainAnswer).length, 1);
        assert.equal(output.at(-1).data.status, "translated");
        assert.equal(output.at(-1).data.translated, mainAnswer.replaceAll(" and ", " 和 "));
        assert.equal(messageText(session.messages.at(-1)), mainAnswer, "The original answer is retained");
        mainAnswer = "OK";
      });

      await t.test(
        "Chinese resources bypass input but are protected during English-output and Chinese-input translation",
        async () => {
          await session.prompt("/translator input on");
          mainAnswer = 'Read 报告.md and [guide](./资料/说明.md "中文标题") and `echo 中文`.';
          const before = requests.length;
          await session.prompt(mainAnswer);
          assert.equal(requests.length, before + 2, "Only the main model and output translator run");
          assert.equal(messageText(requests[before].messages.at(-1)), mainAnswer, "No input translation or suffix");
          // All recognized literal bytes, including the bare Chinese filename, stay local.
          const masked = messageText(requests[before + 1].messages.at(-1));
          assert.equal(
            masked.includes("./资料/说明.md") || masked.includes("echo 中文") || masked.includes("报告.md"),
            false,
          );
          const output = readRecords(manager.getSessionFile())
            .filter((e) => e.customType === "output-translation")
            .at(-1).data;
          assert.equal(output.original, mainAnswer);
          assert.equal(output.translated, '读取 报告.md 和 [指南](./资料/说明.md "中文标题") 和 `echo 中文`.');
          assert.equal(messageText(session.messages.at(-1)), mainAnswer);
          failTranslation = false;
          mainAnswer = "已经完成。";
          await session.prompt("请检查 报告.md");
          assert.equal(requests.length, before + 4, "Input translator and main model, but no output translator");
          assert.match(messageText(requests.at(-1).messages.at(-1)), /^Please check 报告\.md/);
          assert.equal(
            readRecords(manager.getSessionFile()).filter(isPreview).at(-1).data.translated,
            "Please check 报告.md",
          );
          failTranslation = true;
          mainAnswer = "OK";
        },
      );

      await t.test(
        "registered settings configure actual isolated requests without changing main model/thinking",
        async () => {
          const fresh = SessionManager.create(dir, join(dir, "sessions"));
          await openSession(fresh);
          const mainModel = session.model,
            mainThinking = session.thinkingLevel;
          const before = requests.length;
          const ext = loader.getExtensions().extensions[0];
          assert.deepEqual([...ext.commands.keys()], ["translator"]);
          await session.prompt("/translator model translate-test/translator");
          await session.prompt("/translator thinking max");
          await session.prompt("/translator output on");
          await session.prompt("/translator status");
          assert.equal(requests.length, before, "Settings never make a model call");
          failTranslation = false;
          await session.prompt("请只回复设置检查的结果。");
          assert.equal(requests.length, before + 3);
          assert.equal(requests[before].model, "translator");
          assert.equal(requests[before].reasoning_effort, "xhigh", "Requested max clamps to the pinned model's xhigh");
          assert.equal(requests[before + 1].model, "test");
          assert.equal(requests[before + 1].reasoning_effort, "high");
          assert.equal(requests[before + 2].model, "translator");
          assert.equal(requests[before + 2].reasoning_effort, "xhigh");
          assert.equal(session.model, mainModel);
          assert.equal(session.thinkingLevel, mainThinking);
          const restored = SessionManager.open(fresh.getSessionFile());
          await openSession(restored);
          await session.prompt("A fresh English answer after resume.");
          assert.equal(requests.at(-1).model, "translator", "Translator pin survives disk resume");
          assert.equal(requests.at(-1).reasoning_effort, "xhigh");
          await session.prompt("/translator model translate-test/plain");
          await session.prompt("Another English answer for non-reasoning output.");
          assert.equal(requests.at(-1).model, "plain");
          assert.equal(requests.at(-1).reasoning_effort, undefined);
          await session.prompt("/translator model follow");
          await session.prompt("/translator thinking low");
          await session.prompt("Follow the session model again.");
          assert.equal(requests.at(-1).model, "test");
          assert.equal(requests.at(-1).reasoning_effort, "low");
          assert.equal(session.model.id, "test");
          assert.equal(session.thinkingLevel, mainThinking);
          failTranslation = true;
        },
      );

      await t.test("a failed FIRST input survives disposal even when Pi creates no session file", async () => {
        const fresh = SessionManager.create(dir, join(dir, "sessions"));
        await openSession(fresh);
        const before = requests.length;
        await session.prompt("第一次输入也必须保留。", {
          preflightResult: (value) => {
            disposition = value;
          },
        });
        assert.equal(disposition, "handled");
        assert.equal(takeExitCode(), 1);
        assert.equal(
          requests.length,
          before + 1,
          "Only one isolated translator attempt; an API failure never reaches the main agent",
        );
        assert.ok(
          requests.slice(before).every((request) => JSON.stringify(request.messages[0]).includes("prompt translator")),
        );
        assert.equal(existsSync(fresh.getSessionFile()), false, "Pi has not persisted a conversation yet");
        session.dispose();
        session = undefined;
        const persisted = readRecords(activeJournal);
        assert.deepEqual(
          persisted.map((entry) => entry.status),
          ["started", "failed"],
        );
        assert.equal(persisted[0].original, "第一次输入也必须保留。");
        assert.equal(persisted[1].original, "第一次输入也必须保留。");
        assert.ok(persisted[1].error);
      });
      assert.deepEqual(extensionErrors, []);
    } finally {
      session?.dispose();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
