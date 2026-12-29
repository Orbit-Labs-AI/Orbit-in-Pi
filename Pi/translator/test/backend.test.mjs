import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { completeWithPi } from "../pi/backend.mjs";
import { DEFAULTS } from "../shared/core.mjs";

const context = {
  systemPrompt: "Isolated translation rules",
  messages: [{ role: "user", content: [{ type: "text", text: "请检查 ; $(touch NEVER)\nprivate source" }] }],
};
function fixture(t, code) {
  const dir = mkdtempSync(join(tmpdir(), "translation-backend-"));
  const binary = join(dir, "pi fixture.mjs");
  writeFileSync(binary, `#!${process.execPath}\n${code}\n`, { mode: 0o755 });
  const old = process.env.TRANSLATOR_PI;
  process.env.TRANSLATOR_PI = binary;
  t.after(() => {
    if (old === undefined) delete process.env.TRANSLATOR_PI;
    else process.env.TRANSLATOR_PI = old;
    rmSync(dir, { recursive: true, force: true });
  });
}

test("Pi subprocess receives all isolation flags, model override, and source only on stdin", async (t) => {
  fixture(
    t,
    `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { realpathSync } from 'node:fs';
    const args = process.argv.slice(2);
    for (const flag of ['--no-session', '--no-extensions', '--no-mcp', '--no-tools', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline']) assert.ok(args.includes(flag), flag);
    assert.ok(args.includes('--append-system-prompt'));
    assert.equal(args[args.indexOf('--append-system-prompt') + 1], '', 'Disable discovered APPEND_SYSTEM.md without changing auth paths');
    assert.equal(args[args.indexOf('--thinking') + 1], 'high');
    assert.equal(args[args.indexOf('--provider') + 1], 'fixture-provider');
    assert.equal(args[args.indexOf('--model') + 1], 'fixture-model');
    assert.equal(process.env.TRANSLATOR_DISABLE, '1');
    assert.equal(realpathSync(process.cwd()), realpathSync(tmpdir()));
    const input = readFileSync(0, 'utf8');
    assert.ok(input.includes('private source'));
    assert.ok(!args.some(arg => arg.includes('private source')));
    console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: 'Translated'}] } }));
  `,
  );
  const result = await completeWithPi(context, {
    config: { ...DEFAULTS, thinkingLevel: "high", provider: "fixture-provider", model: "fixture-model" },
  });
  assert.equal(result.content[0].text, "Translated");
});

test("backend failure does not expose private stderr in the caller's transcript", async (t) => {
  fixture(t, "console.error('SECRET USER TEXT'); process.exit(42);");
  await assert.rejects(completeWithPi(context, { config: DEFAULTS }), (error) => {
    assert.match(error.message, /exited 42/);
    assert.ok(!error.message.includes("SECRET USER TEXT"));
    return true;
  });
});

test("the failure a Pi process ends with is final and named, never its arbitrary stderr", async (t) => {
  fixture(
    t,
    `
    console.error('PRIVATE synthetic stderr');
    console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'HTTP 503 fixture unavailable', content: [] } }));
    process.exitCode = 1;
  `,
  );
  const response = await completeWithPi(context, { config: DEFAULTS });
  assert.equal(response.stopReason, "error");
  assert.equal(response.errorMessage, "HTTP 503 fixture unavailable");
  assert.ok(!JSON.stringify(response).includes("PRIVATE"));
  const { translatePrompt } = await import("../shared/core.mjs");
  let calls = 0;
  const result = await translatePrompt("请检查", {
    config: { ...DEFAULTS, cacheEnabled: false },
    complete: () => {
      calls++;
      return response;
    },
  });
  assert.equal(calls, 1, "that Pi repeated the request itself");
  assert.deepEqual([result.status, result.text], ["failed", undefined]);
  assert.match(result.error, /HTTP 503 fixture unavailable/);
});

test("backend malformed output fails instead of fabricating an assistant result", async (t) => {
  fixture(t, "console.log('not JSON'); console.log('{}');");
  await assert.rejects(completeWithPi(context, { config: DEFAULTS }), /no assistant response/);
});

test("backend oversized stdout is killed and rejected", async (t) => {
  fixture(t, "process.stdout.write('x'.repeat(9 * 1024 * 1024));");
  await assert.rejects(completeWithPi(context, { config: DEFAULTS }), /exceeded its limit/);
});

test("backend caller cancellation terminates a hanging subprocess", async (t) => {
  fixture(t, "setInterval(() => {}, 1000);");
  const controller = new AbortController();
  const pending = completeWithPi(context, { config: DEFAULTS, signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 30);
  try {
    await assert.rejects(pending, /abort/i);
  } finally {
    clearTimeout(timer);
  }
});

let cliPath;
try {
  if (process.env.PI_SDK_PATH) cliPath = join(dirname(process.env.PI_SDK_PATH), "cli.js");
  else {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    cliPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
  }
} catch {
  /* Host-dependent test explicitly skips without Pi. */
}

test(
  "real Pi backend wire prompt excludes global APPEND_SYSTEM and ancestor instructions",
  {
    skip: (!cliPath || !existsSync(cliPath)) && "Pi CLI not installed; set PI_SDK_PATH",
    timeout: 20000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-backend-isolation-"));
    const home = join(dir, "home"),
      agentDir = join(home, ".pi", "agent"),
      cwd = join(home, "work", "nested");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    for (const [path, name] of [
      [join(agentDir, "AGENTS.md"), "GLOBAL_AGENTS"],
      [join(agentDir, "SYSTEM.md"), "GLOBAL_SYSTEM"],
      [join(agentDir, "APPEND_SYSTEM.md"), "GLOBAL_APPEND_SYSTEM"],
      [join(home, "work", "AGENTS.md"), "ANCESTOR_AGENTS"],
      [join(cwd, "CLAUDE.md"), "LOCAL_CLAUDE"],
      [join(cwd, ".pi", "SYSTEM.md"), "PROJECT_SYSTEM"],
      [join(cwd, ".pi", "APPEND_SYSTEM.md"), "PROJECT_APPEND_SYSTEM"],
    ])
      writeFileSync(path, `ISOLATION_SENTINEL_${name}: never include this in a translator request.`);
    const requests = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish_reason) =>
        JSON.stringify({
          id: "isolation",
          object: "chat.completion.chunk",
          created: 1,
          model: "local",
          choices: [{ index: 0, delta, finish_reason }],
        });
      res.end(
        `data: ${chunk({ role: "assistant", content: "Translated" }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    // Pi resolves a synthetic provider naturally; no user auth is read or copied.
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "isolation-fixture": {
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
            api: "openai-completions",
            apiKey: "local-test-only",
            models: [
              {
                id: "local",
                name: "Local isolation fixture",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128000,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }),
    );
    const env = { HOME: home, PI_CODING_AGENT_DIR: agentDir, TMPDIR: cwd, PI_TELEMETRY: "0" };
    const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    });
    fixture(t, `await import(${JSON.stringify(pathToFileURL(cliPath).href)});`);
    const result = await completeWithPi(context, {
      signal: AbortSignal.timeout(10000),
      config: { ...DEFAULTS, provider: "isolation-fixture", model: "local" },
    });
    assert.equal(result.content[0].text, "Translated");
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.messages.length, 2, "Only system rules and the source, never session history");
    assert.equal(request.messages[0].role, "system");
    assert.ok(JSON.stringify(request.messages[0]).includes(context.systemPrompt));
    assert.ok(
      !JSON.stringify(request).includes("ISOLATION_SENTINEL"),
      "No discovered system append or context files on the wire",
    );
    assert.ok(JSON.stringify(request.messages[1]).includes("private source"));
    assert.ok(!request.tools?.length, "Translator must have no tools");
  },
);

test("a translation the Pi model refused is asked once more of the other family at the provider that answered", async (t) => {
  fixture(
    t,
    `
    const args = process.argv.slice(2);
    const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : undefined;
    const provider = args.includes('--provider') ? args[args.indexOf('--provider') + 1] : undefined;
    const message = model === 'sonnet'
      ? { role: 'assistant', stopReason: 'stop', provider, model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'Please check.' }] }
      : { role: 'assistant', stopReason: 'error', rawStopReason: 'refusal', provider: 'anthropic', model: 'claude-opus-5-5', content: [] };
    console.log(JSON.stringify({ type: 'message_end', message }));
  `,
  );
  const { translatePrompt } = await import("../shared/core.mjs");
  const { piCompletion } = await import("../pi/backend.mjs");
  const pi = piCompletion();
  const result = await translatePrompt("请检查", {
    config: { ...DEFAULTS, cacheEnabled: false },
    complete: pi.complete,
    fallback: pi.fallback,
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, "Please check.");
  assert.equal(pi.used.fallback, "anthropic/claude-sonnet-4-6");
});
