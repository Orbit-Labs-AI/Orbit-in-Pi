import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { guardClipboard } from "./clipboard.mjs";
import { guardNetwork } from "./network.mjs";

const HOST_KEEP = new Set(["PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SDK_PATH", "PI_TSC_PATH"]);
const HOST_STATE = /^(?:PI_|ORBIT_AGY_|RICH_MARKDOWN_|REX_)|^TMUX(?:_PANE)?$/;

/** Tests start without the user's tool settings and terminal context, so they pass wherever they run. */
function clearHostState() {
  for (const name of Object.keys(process.env)) {
    if (HOST_STATE.test(name) && !HOST_KEEP.has(name) && !name.startsWith("PI_TEST_")) delete process.env[name];
  }
}

function ownAgentDir(scope) {
  clearHostState();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-agent-"));
  process.env.PI_TEST_AGENT_DIR = dir;
  process.env.PI_TEST_AGENT_SCOPE = scope;
  process.env.PI_CODING_AGENT_DIR = dir;
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
}

/**
 * Each test file gets its own throw-away agent directory, whether or not the node --test runner loaded this
 * module (Node 26 loads --import modules only in the test files). A process that a test starts keeps the
 * environment the test gave it, including an agent directory it set explicitly.
 */
function isolateAgentDir() {
  const testFile = Boolean(process.env.NODE_TEST_CONTEXT);
  const own = process.env.PI_TEST_AGENT_DIR;
  if (testFile && (!own || process.env.PI_TEST_AGENT_SCOPE !== "file")) ownAgentDir("file");
  else if (!testFile && !own && !process.env.PI_CODING_AGENT_DIR) ownAgentDir("runner");
}

/** Node processes that tests start inherit the guard through NODE_OPTIONS. */
function guardChildren() {
  const flag = `--import=${import.meta.url}`;
  const options = process.env.NODE_OPTIONS ?? "";
  if (!options.includes(flag)) process.env.NODE_OPTIONS = `${options} ${flag}`.trim();
}

isolateAgentDir();
process.env.PI_OFFLINE = "1";
guardNetwork();
guardClipboard();
guardChildren();
