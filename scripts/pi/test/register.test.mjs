import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fakeHost, tempDir } from "./support.mjs";

const register = new URL("../register.mjs", import.meta.url).href;

function run(t, code, env) {
  const result = spawnSync(process.execPath, [`--import=${register}`, "--input-type=module", "-e", code], {
    cwd: tempDir(t),
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: tempDir(t), ...env },
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
}

test("host packages, their subpaths and typebox resolve to the discovered Pi install", (t) => {
  const { sdkEntry } = fakeHost(tempDir(t));
  const code = [
    'const names = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-ai/providers/all", "@earendil-works/pi-tui", "typebox"];',
    "const markers = await Promise.all(names.map(async (name) => (await import(name)).marker));",
    "console.log(markers.join(','));",
  ].join("\n");
  const result = run(t, code, { PI_SDK_PATH: sdkEntry });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "sdk,ai,ai/providers/all,tui,typebox");
});

test("other specifiers resolve as usual, without looking for a host", (t) => {
  const result = run(t, 'const { sep } = await import("node:path"); console.log(sep);', {
    PI_SDK_PATH: "/nonexistent/sdk",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "/");
});

test("a host import without any Pi install fails with the discovery report", (t) => {
  const result = run(t, 'await import("@earendil-works/pi-ai");', { PATH: "" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Pi host not found/);
});
