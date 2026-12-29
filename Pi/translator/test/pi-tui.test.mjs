import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Unit tests remain runnable without Pi. */
  }
}
const hostRoot = sdkPath && join(dirname(sdkPath), "..");
const hostManifest =
  hostRoot && existsSync(join(hostRoot, "package.json"))
    ? JSON.parse(readFileSync(join(hostRoot, "package.json"), "utf8"))
    : undefined;
const cli = hostRoot && hostManifest?.bin?.pi ? join(hostRoot, hostManifest.bin.pi) : undefined;
const tmux = spawnSync("tmux", ["-V"], { encoding: "utf8" });
const source = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The real interactive Pi terminal, driven through tmux, against a local Messages
// API fixture: /tree and /fork set the editor to a prompt's stored row, which
// holds the English, and the person gets the original back.
test(
  "real Pi terminal: original history, Escape-retained output, later turns and explicit cancellation shortcut",
  {
    skip:
      !cli || !existsSync(cli) ? "Pi not installed; set PI_SDK_PATH to run" : tmux.status !== 0 && "tmux not installed",
    timeout: 90000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-pi-tui-")));
    const copy = join(dir, "translator"),
      agent = join(dir, "agent"),
      work = join(dir, "work");
    for (const part of ["pi", "shared", "src"])
      cpSync(join(source, part), join(copy, part), { recursive: true, dereference: true });
    cpSync(join(source, "package.json"), join(copy, "package.json"));
    mkdirSync(agent);
    mkdirSync(work);
    writeFileSync(
      join(agent, "settings.json"),
      JSON.stringify({ defaultProjectTrust: "never", radiusIntroShown: true }),
    );
    const requests = [],
      gates = new Map();
    let nextAnswer = "Result ready.";
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      const system = JSON.stringify(input.system ?? "");
      const last = input.messages.at(-1).content;
      const text =
        typeof last === "string"
          ? last
          : last
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      requests.push(input);
      const output = system.includes("response translator");
      if (output && gates.has(text)) {
        const gate = gates.get(text);
        gate.started = true;
        res.on("close", () => {
          gate.closed = true;
        });
        await gate.promise;
        if (res.destroyed) return;
      }
      const reply = system.includes("prompt translator")
        ? text.replace("请检查", "Please check.")
        : output
          ? text
              .replace("First completed answer.", "第一个完成的回答。")
              .replace("Second completed answer.", "第二个完成的回答。")
              .replace("Third completed answer.", "第三个完成的回答。")
              .replace("Fourth completed answer.", "第四个完成的回答。")
          : nextAnswer;
      const usage = { input_tokens: 20, output_tokens: 4 };
      const events = [
        {
          type: "message_start",
          message: {
            id: `msg_${randomUUID()}`,
            type: "message",
            role: "assistant",
            model: input.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage,
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    writeFileSync(
      join(agent, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `http://127.0.0.1:${server.address().port}`,
            api: "anthropic-messages",
            apiKey: "offline-fixture",
            models: [{ id: "fixture-model", name: "Fixture model" }],
          },
        },
      }),
    );
    const configPath = join(dir, "translator.json");
    writeFileSync(configPath, JSON.stringify({ enabled: true, outputEnabled: false }));
    const env = {
      HOME: dir,
      PATH: process.env.PATH,
      TERM: "xterm-256color",
      PI_CODING_AGENT_DIR: agent,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      PI_TELEMETRY: "0",
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
    const command = [
      "env",
      "-i",
      ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
      process.execPath,
      cli,
      "--provider",
      "fixture",
      "--model",
      "fixture-model",
      "--no-mcp",
      "--no-extensions",
      "-e",
      join(copy, "pi", "index.ts"),
    ]
      .map(quote)
      .join(" ");
    const socket = `translator-pi-test-${randomUUID().slice(0, 8)}`;
    const tm = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" });
    let socketPath;
    const screen = () => tm("capture-pane", "-p", "-t", "t");
    const waitScreen = async (pattern, ms = 30000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (pattern.test(screen())) return;
      assert.fail(`Timed out waiting for ${pattern}\n${screen()}`);
    };
    // The editor: the lines between the last two rules above the toggle bar.
    const editor = () => {
      const lines = screen().split("\n");
      const rules = lines
        .slice(
          0,
          lines.findLastIndex((line) => line.includes("[Input:")),
        )
        .flatMap((line, i) => (/^─{20,}/.test(line) ? [i] : []));
      return lines
        .slice(rules.at(-2) + 1, rules.at(-1))
        .join("\n")
        .trim();
    };
    const type = async (text) => {
      tm("send-keys", "-t", "t", "-l", text);
      await sleep(300);
    };
    const keys = async (...names) => {
      tm("send-keys", "-t", "t", ...names);
      await sleep(500);
    };
    try {
      tm("new-session", "-d", "-s", "t", "-x", "120", "-y", "40", "-c", work, command);
      socketPath = tm("display-message", "-p", "#{socket_path}").trim();
      await waitScreen(/\[Input: ON/);
      await type("请检查");
      await keys("Enter");
      await waitScreen(/Result ready\./);
      await waitScreen(/Translator · Input · original/);
      await type("/tree");
      await keys("Enter");
      await waitScreen(/user: Please check\./);
      await keys("Up"); // From the answer to the prompt.
      await keys("Enter");
      await waitScreen(/Summarize branch\?/);
      await keys("Enter"); // No summary
      await waitScreen(/Navigated to selected point/);
      assert.equal(editor(), "请检查", "/tree puts the original back, not the stored English");
      await keys(...Array(10).fill("BSpace"));
      assert.equal(editor(), "");
      await type("/fork");
      await keys("Enter");
      await waitScreen(/Fork from Message/);
      await keys("Enter");
      await waitScreen(/Forked to new session/);
      assert.equal(editor(), "请检查", "/fork puts the original back, not the stored English");
      await keys(...Array(10).fill("BSpace"));
      await type("/translator output on");
      await keys("Enter");
      await waitScreen(/Output: ON/);
      const hold = (text) => {
        const gate = Promise.withResolvers();
        gates.set(text, gate);
        return gate;
      };
      const waitStarted = async (gate) => {
        for (let i = 0; i < 100 && !gate.started; i++) await sleep(100);
        assert.equal(gate.started, true, screen());
      };
      nextAnswer = "First completed answer.";
      const first = hold(nextAnswer);
      await type("First lifecycle fixture.");
      await keys("Enter");
      await waitStarted(first);
      await keys("Escape");
      assert.ok(!first.closed, "Real Escape must not cancel a completed answer's translation request");
      nextAnswer = "Second completed answer.";
      await type("Second lifecycle fixture.");
      await keys("Enter");
      await waitScreen(/第二个完成的回答/);
      first.resolve();
      await waitScreen(/第一个完成的回答/);
      await waitScreen(/for “First completed answer\./);

      nextAnswer = "Third completed answer.";
      const third = hold(nextAnswer);
      await type("Explicit cancellation fixture.");
      await keys("Enter");
      await waitStarted(third);
      // Programmatically send the actual cancellation shortcut CSI-u key through the terminal,
      // not a direct invocation of the registered extension callback.
      tm("send-keys", "-t", "t", "-l", process.platform === "darwin" ? "\x1b[107;6u" : "\x1b[99;7u");
      await waitScreen(/Original answer retained/);
      for (let i = 0; i < 100 && !third.closed; i++) await sleep(50);
      assert.equal(third.closed, true, "Explicit translation cancellation aborts its HTTP exchange");
      assert.equal(screen().match(/Original answer retained/gu).length, 1, "The card alone says so");
      third.resolve();
      nextAnswer = "Fourth completed answer.";
      await type("Continue after explicit cancellation.");
      await keys("Enter");
      await waitScreen(/第四个完成的回答/);
      assert.ok(!screen().includes("第三个完成的回答"), "A cancelled request cannot publish a late success");
      for (const request of requests.filter((request) => !JSON.stringify(request.system).includes("translator"))) {
        assert.ok(
          !/第一个完成的回答|第二个完成的回答|第三个完成的回答|第四个完成的回答/.test(JSON.stringify(request)),
          "Display translations never enter later model requests",
        );
      }
    } finally {
      for (const gate of gates.values()) gate.resolve();
      try {
        tm("kill-server");
      } catch {
        /* Already gone. */
      }
      if (socketPath) rmSync(socketPath, { force: true }); // tmux may leave its socket file behind.
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
    }
  },
);
