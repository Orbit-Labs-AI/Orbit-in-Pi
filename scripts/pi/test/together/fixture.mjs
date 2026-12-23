import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MockAgy } from "../../../../Pi/pi-antigravity/test/support/agy.mjs";
import { cleanUp } from "../../testkit/cleanup.mjs";
import { readJson } from "../../testkit/files.mjs";
import { packedTool } from "../../testkit/packed.mjs";
import { FakeRex } from "../../testkit/rex.mjs";
import { PiSandbox } from "../../testkit/sandbox.mjs";
import { Terminal, TERMINAL_PLATFORM } from "../../testkit/terminal.mjs";
import { until } from "../../testkit/wait.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const rex = fileURLToPath(new URL("../../testkit/rex.mjs", import.meta.url));
const shell = (path) => "'" + path.replaceAll("'", "'\\''") + "'";
export const e2e = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 90_000 };
export const bundle = () => packedTool(root);
export const hasFooter = (screen) => /^\s*◷ TTFT/m.test(screen) && /^\s*◫ CTX/m.test(screen);

async function localMcp(t) {
  const tool = {
    name: "search",
    description: "Search the fixture",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  };
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return response.writeHead(405).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    const { method, params, id } = JSON.parse(body);
    if (id === undefined) return response.writeHead(202).end();
    let result;
    if (method === "initialize")
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      };
    if (method === "tools/list") result = { tools: [tool] };
    if (method === "tools/call" && params.name === tool.name)
      result = { content: [{ type: "text", text: "Local match: " + params.arguments.query }] };
    const payload = result ? { result } : { error: { code: -32601, message: "Method not found" } };
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanUp(t, () => server.close());
  return { mcpServers: { fixture: { url: "http://127.0.0.1:" + server.address().port } } };
}

export async function together(
  t,
  { installed = [bundle()], respond, files = {}, scenario = {}, settings = {}, env = {}, mcp = false } = {},
) {
  const agy = new MockAgy(t, scenario);
  // Keep task/AGY tmux sockets separate from both the host and other tests. Rex itself just records the layout.
  // On macOS the whole Unix socket path, including the background task's server name, must fit 103 bytes.
  const sockets = process.env.ORBIT_TEST_SOCKETS ?? mkdtempSync("/tmp/piall-");
  if (!process.env.ORBIT_TEST_SOCKETS) cleanUp(t, () => rmSync(sockets, { recursive: true, force: true }));
  const programs = {
    rex: `#!/bin/sh\nexec ${shell(process.execPath)} ${shell(rex)} "$@"\n`,
    agy: `#!/bin/sh\nif [ "$1" = --conversation ]; then echo "Swarm board"; exec cat; fi\nexec ${shell(agy.binary)} "$@"\n`,
    npm: "#!/bin/sh\nexit 1\n",
    python3: '#!/bin/sh\nprintf "%s\\n" "$1" >> "$PI_CODING_AGENT_DIR/notifications.log"\n',
  };
  const pi = await PiSandbox.create(t, {
    settings: { defaultProjectTrust: "always", defaultTools: ["+codemode"], packages: installed, ...settings },
    programs,
    respond,
    model: { input: ["text", "image"] },
    files: mcp ? { ...files, "mcp.json": await localMcp(t) } : files,
    env: {
      REX_BLOCK: FakeRex.PI,
      TMUX_TMPDIR: sockets,
      TERM_PROGRAM: "ghostty",
      PI_IMAGE_PROTOCOL: "kitty",
      PI_HYPERLINKS: "1",
      ...env,
    },
  });
  const state = join(pi.root, "rex.json");
  Object.assign(pi.env, { FAKE_REX_STATE: state, AGY_BIN: join(pi.bin, "agy") });
  if (!process.env.ORBIT_TEST_SOCKETS)
    cleanUp(t, () => {
      spawnSync("tmux", ["-L", "default", "kill-server"], { env: pi.env, stdio: "ignore", timeout: 3000 });
    });
  function picture() {
    try {
      return new FakeRex({ state: existsSync(state) ? readJson(state) : undefined }).picture;
    } catch {
      return "layout being written";
    }
  }
  const layout = (expected) =>
    until(
      () => picture() === expected,
      () => `${expected}; got ${picture()}`,
      { timeoutMs: 12000 },
    );
  const command = ({ session = "work", mode = "fullscreen", args = [] } = {}) => [
    process.execPath,
    ...pi
      .arguments({
        installed: true,
        session,
        args: ["-e", "builtin:codemode", "--tui-mode", mode, ...args],
      })
      .filter((arg) => !mcp || arg !== "--no-mcp"),
  ];
  const open = ({ columns = 200, rows = 52, ...options } = {}) =>
    Terminal.start(t, {
      env: pi.env,
      cwd: pi.project,
      columns,
      rows,
      command: command(options),
    });
  return { pi, open, picture, layout, agy, command };
}
