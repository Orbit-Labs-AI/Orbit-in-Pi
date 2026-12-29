import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { pluginEntry } from "../../src/entry.ts";
import { CHANGELOG_ENTRY } from "../../src/lifecycle/changelog-notice.ts";
import { sample } from "../support/sample.mjs";
import { NAME, starts } from "../support/starts.mjs";

/** The releases of the bundle and of most plugins: the numbers in between were never published. */
const RELEASES = ["0.1.12", "0.1.11", "0.1.3", "0.1.2", "0.1.1", "0.1.0", "0.0.32"];
const BUNDLE = "@orbit-labs-ai/orbit-in-pi";
const pin = (version, name = NAME) => `npm:${name}@${version}`;
const plain = (name = NAME) => `npm:${name}`;

for (const [way, source] of [
  ["pi update", () => plain()],
  ["pi install with a version", (version) => pin(version)],
])
  test(
    "an update with " + way + " shows what is new since the version before, once, also over skipped numbers",
    async (t) => {
      const pi = starts(t, { releases: RELEASES });
      pi.install(source("0.1.0"), "0.1.0");
      assert.deepEqual([await pi.start(), await pi.start()], [[], []], "a first installation shows nothing");
      pi.install(source("0.1.11"), "0.1.11");
      assert.deepEqual([await pi.start(), await pi.start()], [["0.1.11", "0.1.3", "0.1.2", "0.1.1"], []]);
      pi.install(source("0.1.12"), "0.1.12");
      assert.deepEqual([await pi.start(), await pi.start()], [["0.1.12"], []]);
    },
  );

test("changing between a pinned and an unpinned source never brings old notes back", async (t) => {
  const pi = starts(t, { releases: RELEASES });
  pi.install(plain(), "0.0.32");
  await pi.start();
  pi.install(pin("0.1.3"), "0.1.3");
  assert.deepEqual(await pi.start(), ["0.1.3", "0.1.2", "0.1.1", "0.1.0"]);
  pi.install(plain(), "0.1.11");
  assert.deepEqual([await pi.start(), await pi.start()], [["0.1.11"], []]);
  pi.install(pin("0.1.3"), "0.1.3");
  assert.deepEqual(await pi.start(), [], "a downgrade");
  pi.install(pin("0.1.12"), "0.1.12");
  assert.deepEqual([await pi.start(), await pi.start()], [["0.1.12"], []]);
});

test("notes seen in one scope are not shown again in the other", async (t) => {
  const pi = starts(t, { releases: RELEASES });
  pi.install(plain(), "0.1.0");
  await pi.start();
  pi.install(pin("0.1.11"), "0.1.11", "project");
  assert.deepEqual([await pi.start(), await pi.start()], [["0.1.11", "0.1.3", "0.1.2", "0.1.1"], []]);
  pi.install(pin("0.1.12"), "0.1.12", "project");
  assert.deepEqual(await pi.start(), ["0.1.12"]);
  const { [pi.key(plain(), "user")]: user } = pi.records;
  assert.equal(user, "0.1.12", "the user's copy would show nothing older when it follows");
});

/** Its numbers started again lower, so Pi compares the releases of before with the ones after in the wrong order. */
for (const [product, before, archived] of [
  ["Background Task", "0.1.10", ["0.1.10", "0.1.9"]],
  ["Translator", "0.7.5", ["0.7.5", "0.7.4"]],
])
  for (const [way, source] of [
    ["in place", () => plain()],
    ["with a version", (version) => pin(version)],
  ])
    test(`from before the version reset (${product} ${before}) ${way}, the notes since then come once`, async (t) => {
      const releases = ["0.1.12", "0.1.11", "0.1.1", "0.1.0"];
      const pi = starts(t, {
        releases,
        archived,
        records: { [JSON.stringify({ source: source(before), scope: "user" })]: before },
      });
      pi.install(source("0.1.11"), "0.1.11");
      assert.deepEqual([(await pi.start()).toSorted(), await pi.start()], [["0.1.0", "0.1.1", "0.1.11"], []]);
      pi.install(source("0.1.12"), "0.1.12");
      assert.deepEqual([await pi.start(), await pi.start()], [["0.1.12"], []]);
    });

test("a session that goes on, and a run without an interface, leave the notes for the next new session", async (t) => {
  const pi = starts(t, { releases: RELEASES });
  pi.install(pin("0.1.0"), "0.1.0");
  await pi.start();
  pi.install(pin("0.1.11"), "0.1.11");
  assert.deepEqual(await pi.start({ messages: [{ type: "message" }] }), []);
  assert.deepEqual(await pi.start({ mode: "print" }), []);
  assert.deepEqual((await pi.start())[0], "0.1.11");
});

test("the bundle shows its notes once, whichever of its plugins Pi loads, and a part of it on its own shows its own", async (t) => {
  const pi = starts(t, { packageName: BUNDLE, releases: RELEASES });
  const entries = ["Pi/pi-sample/index.ts", "Pi/pi-other/index.ts"];
  const identities = (root) => {
    const { name, version } = readJson(join(root, "package.json"));
    writeFiles(root, { "package.json": { name, version, pi: { extensions: entries.map((entry) => "./" + entry) } } });
    return ["pi-sample", "pi-other"].map((dataDir) =>
      sample(join(root, "Pi", dataDir), { packageName: "@orbit-labs-ai/" + dataDir, dataDir, version }),
    );
  };
  pi.install(pin("0.1.3", BUNDLE), "0.1.3");
  assert.deepEqual(await pi.start({ identities }), []);
  pi.install(pin("0.1.11", BUNDLE), "0.1.11");
  assert.deepEqual([await pi.start({ identities }), await pi.start({ identities })], [["0.1.11"], []]);
  pi.install(plain(BUNDLE), "0.1.12");
  assert.deepEqual([await pi.start({ identities }), await pi.start({ identities })], [["0.1.12"], []]);
});

test("Pi's setting for short notes counts here too", async (t) => {
  const pi = starts(t, { releases: RELEASES });
  pi.install(pin("0.1.0"), "0.1.0");
  await pi.start();
  const file = readJson(join(pi.agentDir, "settings.json"));
  writeFiles(pi.agentDir, { "settings.json": { ...file, collapseChangelog: true } });
  pi.install(pin("0.1.11"), "0.1.11");
  const host = recordingPi();
  pluginEntry(sample(join(pi.agentDir, "npm/node_modules", NAME), { version: "0.1.11" }), () => {})(host.pi);
  await host.emit("session_start", { reason: "startup" }, recordingContext(pi.agentDir).ctx);
  assert.deepEqual(
    host.entries.map(({ data }) => data.markdown),
    [`Updated ${NAME} to v0.1.11.`],
  );
});

test("two pinned plugins share the common notes once per release, keeping their own changes", async (t) => {
  const names = [NAME, "@orbit-labs-ai/pi-other"];
  const version = "0.1.12";
  const settings = {
    packages: names.map((name) => pin(version, name)),
    extensionChangelogVersions: Object.fromEntries(
      names.map((name) => [JSON.stringify({ source: pin("0.1.3", name), scope: "user" }), "0.1.3"]),
    ),
  };
  const agentDir = writeFiles(tempDir(t), { "settings.json": settings });
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const { ctx } = recordingContext(agentDir);
  const hosts = names.map((name) => {
    const root = join(agentDir, "npm/node_modules", name);
    const releases = [version, "0.1.11"].map(
      (v) => `## ${v}\n\n- Only in ${name} ${v}.\n\n### Shared by the Orbit plugins\n\n- Common ${v}.`,
    );
    writeFiles(root, {
      "package.json": { name, version },
      "CHANGELOG.md": releases.join("\n\n"),
    });
    const host = recordingPi();
    pluginEntry(sample(root, { packageName: name, version }), () => {})(host.pi);
    return host;
  });
  const event = { type: "session_start", reason: "startup" };
  for (const host of hosts) await host.emit("session_start", event, ctx);
  const [first, second] = hosts.map(({ entries }) => entries[0].data.markdown);
  assert.match(first, /Common 0\.1\.12[^]*Common 0\.1\.11/);
  assert.doesNotMatch(second, /Common|Shared by/);
  assert.match(second, /Only in @orbit-labs-ai\/pi-other 0\.1\.12[^]*Only in @orbit-labs-ai\/pi-other 0\.1\.11/);
});

test("a shared changelog entry has one renderer per session even when several packages load it", async (t) => {
  const agentDir = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const { ctx } = recordingContext(agentDir);
  const hosts = ["first", "second"].map((packageName) => {
    const host = recordingPi();
    pluginEntry(sample(join(agentDir, packageName), { packageName }), () => {})(host.pi);
    return host;
  });
  const event = { type: "session_start", reason: "startup" };
  for (const host of hosts) await host.emit("session_start", event, ctx);
  assert.deepEqual(
    hosts.map((host) => host.renderers.has(CHANGELOG_ENTRY)),
    [true, false],
  );
  // Pi builds the registry anew on reload. The first package might be gone by then.
  await hosts[1].emit("session_start", { type: "session_start", reason: "reload" }, ctx);
  assert.ok(hosts[1].renderers.has(CHANGELOG_ENTRY));
});
