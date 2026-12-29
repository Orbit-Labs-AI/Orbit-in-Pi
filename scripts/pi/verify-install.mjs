#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { npmPack, stageVendor } from "./pack.mjs";
import { bundle } from "./rules/bundle.mjs";
import { listedFiles } from "./runtime.mjs";
import { installer, interactive, nextRelease, releases } from "./test/release-server.mjs";
import { commitAll, HARNESS, initRepo, readJson, tempDir, writeFiles } from "./test/support.mjs";

const ROOT = resolve(HARNESS, "../..");
const manifest = readJson(join(ROOT, "package.json"));
const SOURCE = "npm:" + manifest.name;
const REPO = "github.com/Orbit-Labs-AI/Orbit-in-Pi";
const GIT = "git:" + REPO;
const plugins = bundle(ROOT).folders;
const commands = {
  "pi-antigravity": ["agy", "commands.native", "on"],
  "pi-background-task": ["bg", "commands.aliases", "on"],
  "pi-metrics": ["metrics", "footer.enabled", "off"],
  "pi-notify": ["notify", "alert.mode", "dialog"],
  "pi-rich-content": ["rich", "artifacts.enabled", "off"],
  "pi-models": [],
  translator: ["translator"],
};

// Only this step may need the network. Pi and its children run behind the test kit's loopback guard.
function dependencies(t) {
  const dir = tempDir(t);
  const cache = join(dir, "cache");
  writeFiles(dir, { "package.json": { dependencies: manifest.dependencies } });
  execFileSync(
    "npm",
    ["install", "--cache", cache, "--no-fund", "--no-audit", "--ignore-scripts", "--legacy-peer-deps"],
    {
      cwd: dir,
    },
  );
  return { npm_config_cache: cache, npm_config_prefer_offline: "true" };
}

function gitSource(t) {
  const cwd = tempDir(t);
  const files = execFileSync("git", ["ls-files", "-z", "--", "Pi", "package.json", "package-lock.json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  for (const file of files.split("\0").filter(Boolean)) {
    const dest = join(cwd, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(ROOT, file), dest, { verbatimSymlinks: true });
  }
  for (const plugin of plugins) {
    const source = join(ROOT, plugin);
    stageVendor(source, join(cwd, plugin), readJson(join(source, "package.json")).orbit?.vendor);
  }
  initRepo(cwd);
  commitAll(cwd);
  return {
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "url." + pathToFileURL(cwd).href + ".insteadOf",
    GIT_CONFIG_VALUE_0: "https://" + REPO,
    GIT_CONFIG_KEY_1: "url." + pathToFileURL(cwd).href + ".insteadOf",
    GIT_CONFIG_VALUE_1: "https://" + REPO + ".git",
  };
}

function installed(pi, name) {
  return join(pi.agentDir, "npm", "node_modules", name);
}

async function install(t, env, source, registry) {
  const pi = await installer(t, env);
  if (registry) writeFiles(pi.home, { ".npmrc": "@orbit-labs-ai:registry=" + registry + "/\n" });
  writeFiles(pi.project, {
    "probe.ts": `
    import { writeFileSync } from "node:fs";
    export default function probe(pi) {
      pi.registerCommand("orbit-probe", {
        description: "Read Pi's command and tool registry",
        handler: async (_, ctx) => {
          writeFileSync("registered.json", JSON.stringify({
            commands: pi.getCommands().map(({ name, sourceInfo }) => [name, sourceInfo?.path]),
            tools: pi.getAllTools().map(({ name }) => name),
            decisions: !!ctx.modelRegistry.findOfType("classifier", "google-decisions", "gemini-decision-1"),
          }));
          ctx.ui.notify("Registry checked");
        },
      });
    }`,
  });
  await pi.cli(["install", source]);
  assert.deepEqual(pi.settings.packages, [source]);
  return pi;
}

async function start(t, pi, expected, { online = false, session = "work" } = {}) {
  const options = { installed: true, session, args: ["-e", join(pi.project, "probe.ts")], columns: 180, rows: 55 };
  const ui = online ? interactive(t, pi, options) : pi.terminal(t, options);
  await ui.see("fixture");
  ui.send("/orbit-probe");
  const view = await ui.see("Registry checked");
  assert.doesNotMatch(
    view,
    /Failed to load|Could not load|conflicts? with|already registered|duplicate (tool|command)/i,
  );
  const registrations = readJson(join(pi.project, "registered.json"));
  const names = Object.fromEntries(registrations.commands);
  for (const plugin of expected) {
    const [command] = commands[plugin];
    if (command) assert.ok(command in names, "/" + command + " missing\n" + view);
  }
  if (expected.includes("pi-background-task")) {
    for (const tool of ["start", "status", "logs", "send", "wait", "kill"])
      assert.ok(registrations.tools.includes("task_" + tool), JSON.stringify(registrations.tools));
  }
  return { ui, names, view, ...registrations };
}

async function standalone(t, env, entry) {
  const plugin = basename(entry.name);
  const [command, key, value] = commands[plugin];
  const source = "npm:" + entry.name + "@file:" + entry.file;
  const pi = await install(t, env, source);
  const root = installed(pi, entry.name);
  const data = join(pi.agentDir, plugin);
  const first = await start(t, pi, [plugin]);
  if (key) {
    if (command === "rich") assert.ok(first.tools.includes("artifact"));
    first.ui.send("/" + command + " set " + key + " " + value);
    await first.ui.see(key + " = " + value);
  } else if (plugin === "translator") {
    first.ui.send("/translator input off");
    await first.ui.see(/Input: OFF/i);
    first.ui.send("123");
    await first.ui.see("Done.");
  } else {
    assert.ok(first.decisions);
    writeFiles(data, { "config.json": { decisions: { enabled: false } } });
  }
  await first.ui.exit();

  const again = await start(t, pi, [plugin]);
  switch (plugin) {
    case "pi-antigravity":
      assert.ok("swarm" in again.names);
      break;
    case "pi-background-task":
      assert.ok("bg-tasks" in again.names);
      break;
    case "pi-metrics":
      assert.doesNotMatch(again.view, /TTFT/);
      break;
    case "pi-models":
      assert.equal(again.decisions, false);
      break;
    case "pi-notify":
      again.ui.send("/notify settings");
      await again.ui.see(/Alert · Kind[^\n]*dialog/);
      again.ui.key("Escape");
      await again.ui.see((view) => !view.includes("Pi Notify settings"));
      break;
    case "pi-rich-content":
      assert.ok(!again.tools.includes("artifact"));
      break;
    case "translator":
      assert.match(again.view, /Input: OFF/i);
      break;
  }

  if (plugin === "translator") {
    await again.ui.exit();
    await pi.cli(["remove", source]);
  } else {
    const flag = plugin === "pi-models";
    if (flag) await again.ui.exit();
    const ui = flag ? pi.terminal(t, { installed: true, args: ["--pi-models-uninstall"] }) : again.ui;
    if (!flag) ui.send("/" + command + " uninstall");
    await ui.see(/Uninstall Pi .+\?/);
    ui.key("Enter");
    await ui.see(flag ? "Restart Pi to unload it" : /Reloaded/i);
    await ui.exit();
  }
  assert.deepEqual(pi.settings.packages ?? [], []);
  assert.ok(!existsSync(data), "plugin data survived uninstall: " + data);
  assert.ok(!existsSync(root), "package survived uninstall: " + root);
}

async function removeOne(pi, ui, source) {
  ui.send("/metrics set footer.enabled off");
  await ui.see("footer.enabled = off");
  ui.send("/metrics uninstall");
  await ui.see("Disable Pi Metrics in " + source);
  ui.key("Enter");
  await ui.see((view) => /Reloaded/i.test(view) && !existsSync(join(pi.agentDir, "pi-metrics")), "Pi without Metrics");
  assert.deepEqual(pi.settings.packages, [{ source, extensions: ["-Pi/pi-metrics/index.ts"] }]);
  assert.ok(!existsSync(join(pi.agentDir, "pi-metrics")));
  ui.send("/bg set commands.aliases on");
  await ui.see("commands.aliases = on");
  await ui.exit();
  assert.ok(!existsSync(join(pi.agentDir, "pi-metrics")));
}

test("install the release in empty Pi homes", async (t) => {
  const folder = tempDir(t);
  const env = dependencies(t);
  const pack = (dir) => {
    const entry = npmPack(dir, { destination: folder });
    return { ...entry, file: join(folder, entry.filename) };
  };
  const single = plugins.map((plugin) => pack(join(ROOT, plugin)));
  const release = pack(ROOT);
  for (const entry of single) {
    assert.equal(entry.version, release.version, entry.name);
    const prefix = "Pi/" + basename(entry.name) + "/";
    assert.deepEqual(
      release.files
        .filter(({ path }) => path.startsWith(prefix))
        .map(({ path, size }) => [path.slice(prefix.length), size])
        .sort(),
      entry.files.map(({ path, size }) => [path, size]).sort(),
    );
    await t.test(entry.name, (t) => standalone(t, env, entry));
  }
  const all = plugins.map((dir) => basename(dir));
  await t.test("npm installs the bundle, updates it in place and disables just one plugin", async (t) => {
    const server = await releases(t, folder, manifest.name);
    const { dependencies } = JSON.parse(
      execFileSync("tar", ["-xOf", release.file, "package/package.json"], { encoding: "utf8" }),
    );
    server.add(release, { dependencies });
    const pi = await install(t, env, SOURCE, server.url);
    const root = installed(pi, manifest.name);
    assert.equal(readJson(join(root, "package.json")).version, release.version);
    const first = await start(t, pi, all, { online: true });
    assert.ok(first.decisions && first.tools.includes("artifact"));
    const next = nextRelease(t, ROOT, folder);
    server.add(next, { dependencies });
    first.ui.send("/metrics update");
    await first.ui.see("Update Orbit in Pi " + release.version + " → " + next.version);
    first.ui.key("Enter");
    await first.ui.see(/Reloaded/i);
    for (const dir of ["", ...plugins])
      assert.equal(readJson(join(root, dir, "package.json")).version, next.version, dir);
    await removeOne(pi, first.ui, SOURCE);
    const again = await start(
      t,
      pi,
      all.filter((name) => name !== "pi-metrics"),
    );
    assert.ok(!("metrics" in again.names));
    assert.ok("bg-tasks" in again.names);
    await again.ui.exit();
    const models = pi.terminal(t, { installed: true, args: ["--pi-models-uninstall"] });
    await models.see("Disable Pi Models in " + SOURCE);
    models.key("Enter");
    await models.see("Restart Pi to unload it");
    await models.exit();
    assert.ok(!existsSync(join(pi.agentDir, "pi-models")));
    assert.deepEqual(pi.settings.packages[0].extensions, ["-Pi/pi-metrics/index.ts", "-Pi/pi-models/index.ts"]);
  });

  await t.test(
    "Pi clones Git sources with the linked kit and browser builds, omitting development packages",
    async (t) => {
      const pi = await install(t, { ...env, ...gitSource(t) }, GIT);
      const root = join(pi.agentDir, "git", REPO);
      assert.ok(lstatSync(join(root, "Pi/pi-metrics/src/kit")).isSymbolicLink());
      const rich = join(root, "Pi/pi-rich-content");
      const { packageFolder } = await import(pathToFileURL(join(rich, "src/files/packages.ts")).href);
      for (const [name, files] of Object.entries(readJson(join(rich, "package.json")).orbit.vendor)) {
        assert.equal(packageFolder(name), join(rich, "vendor", name));
        listedFiles(packageFolder(name), files);
        assert.ok(!existsSync(join(root, "node_modules", name)));
      }
      const { ui } = await start(t, pi, all);
      ui.send("/metrics update");
      await ui.see("pi update " + GIT);
      await removeOne(pi, ui, GIT);
      assert.ok(existsSync(join(root, ".git")));
    },
  );

  await t.test("the standalone copy wins even when Pi loads the bundle first", async (t) => {
    const pi = await install(t, env, SOURCE + "@file:" + release.file);
    const duplicates = single.filter(({ name }) => ["pi-metrics", "translator"].includes(basename(name)));
    for (const plugin of duplicates) await pi.cli(["install", "npm:" + plugin.name + "@file:" + plugin.file]);
    const { ui, names, view } = await start(t, pi, all);
    for (const plugin of duplicates) {
      const dir = installed(pi, plugin.name);
      const [entry] = readJson(join(dir, "package.json")).pi.extensions;
      const [command] = commands[basename(plugin.name)];
      assert.equal(names[command], join(dir, entry));
    }
    assert.match(view, /Pi Metrics is installed twice/);
    assert.match(view, /Translator is installed twice/);
    ui.send("/reload");
    await ui.see(/Reloaded/i);
    assert.doesNotMatch(ui.screen, /installed twice/);
    await ui.exit();
  });
});
