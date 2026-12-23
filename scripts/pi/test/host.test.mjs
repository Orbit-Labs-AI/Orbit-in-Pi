import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { discoverHost, findTsc, HostNotFoundError, hostPackageDir, hostTypesEntry } from "../host.mjs";
import { fakeHost, fakeManagedInstall, linkLauncher, tempDir, writeFiles } from "./support.mjs";

const empty = (t) => ({ home: tempDir(t), env: { PATH: "" } });

test("PI_SDK_PATH wins and may name the package directory or its entry", (t) => {
  const { sdkEntry } = fakeHost(tempDir(t));
  const { home } = empty(t);
  const byEntry = discoverHost({ home, env: { PI_SDK_PATH: sdkEntry } });
  assert.equal(byEntry.source, "PI_SDK_PATH");
  assert.equal(byEntry.version, "1.2.3");
  assert.equal(discoverHost({ home, env: { PI_SDK_PATH: join(sdkEntry, "..", "..") } }).sdkEntry, byEntry.sdkEntry);
});

test("a PI_SDK_PATH that names nothing fails instead of falling back", (t) => {
  const managed = tempDir(t);
  fakeManagedInstall(managed);
  assert.throws(
    () => discoverHost({ home: managed, env: { PI_SDK_PATH: "/nonexistent/sdk" } }),
    (error) => error instanceof HostNotFoundError && /nonexistent/.test(error.message),
  );
});

test("the managed install's current version comes next", (t) => {
  const home = tempDir(t);
  const install = fakeManagedInstall(home, "4.5.6");
  const found = discoverHost({ home, env: { PATH: "" } });
  assert.equal(found.source, "managed install");
  assert.equal(found.sdkEntry, realpathSync(install.sdkEntry));
});

test("a pi launcher on PATH leads to its own managed install", (t) => {
  const elsewhere = tempDir(t);
  const install = fakeManagedInstall(elsewhere, "7.0.0");
  const bin = linkLauncher(join(tempDir(t), "bin"), install.launcher);
  const found = discoverHost({ home: tempDir(t), env: { PATH: bin } });
  assert.match(found.source, /pi on PATH/);
  assert.equal(found.sdkEntry, realpathSync(install.sdkEntry));
});

test("without any host the error lists every place it looked", (t) => {
  assert.throws(
    () => discoverHost(empty(t)),
    (error) => {
      assert.ok(error instanceof HostNotFoundError);
      for (const tried of ["PI_SDK_PATH (unset)", "current-version", "pi on PATH (not found)"])
        assert.match(error.message, new RegExp(tried.replace(/[()]/g, "\\$&")));
      return true;
    },
  );
});

test("host packages and their declarations resolve next to the SDK", (t) => {
  const root = tempDir(t);
  const { sdkEntry } = fakeHost(root);
  const host = discoverHost({ home: tempDir(t), env: { PI_SDK_PATH: sdkEntry } });
  assert.equal(
    hostPackageDir("@earendil-works/pi-ai", host),
    realpathSync(join(root, "node_modules", "@earendil-works", "pi-ai")),
  );
  assert.match(hostTypesEntry("typebox", host), /build\/index\.d\.mts$/);
  assert.match(hostTypesEntry("@earendil-works/pi-tui", host), /dist\/index\.d\.ts$/);
  assert.throws(() => hostPackageDir("left-pad", host), /not installed next to the Pi SDK/);
});

test("the compiler comes from PI_TSC_PATH, then the tool, then Pi's tooling", (t) => {
  const home = tempDir(t);
  const tool = tempDir(t);
  writeFiles(tool, { "node_modules/typescript/bin/tsc": "" });
  writeFiles(home, { ".pi/agent/local/lsp/node_modules/typescript/bin/tsc": "" });
  const explicitDir = tempDir(t);
  writeFiles(explicitDir, { "tsc.js": "" });
  const explicit = join(explicitDir, "tsc.js");
  assert.equal(findTsc({ toolDir: tool, home, env: { PI_TSC_PATH: explicit }, repository: home }).path, explicit);
  assert.equal(
    findTsc({ toolDir: tool, home, env: {}, repository: home }).path,
    join(tool, "node_modules/typescript/bin/tsc"),
  );
  assert.equal(
    findTsc({ toolDir: tempDir(t), home, env: {}, repository: home }).path,
    join(home, ".pi/agent/local/lsp/node_modules/typescript/bin/tsc"),
  );
  assert.throws(
    () => findTsc({ toolDir: tempDir(t), home: tempDir(t), env: { PATH: "" }, repository: home }),
    /No TypeScript compiler/,
  );
});
