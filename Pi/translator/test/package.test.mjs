import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { defaultConfigPath } from "../shared/core.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// A copy of the installer and the files it requires, placed where npm would put it.
function installedCopy(t, ...parts) {
  const dir = mkdtempSync(join(tmpdir(), "translate package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home"),
    bin = join(dir, "bin"),
    sourceRoot = join(dir, ...parts);
  for (const path of [
    home,
    bin,
    ...["scripts", "shared", "pi", "claude-code/.claude-plugin", "claude-code/hooks"].map((p) => join(sourceRoot, p)),
  ])
    mkdirSync(path, { recursive: true });
  for (const file of [
    "scripts/install.mjs",
    "shared/core.mjs",
    "shared/features.mjs",
    "shared/literals.mjs",
    "shared/recall.mjs",
    "shared/file-update.mjs",
    "claude-code/hooks/features.js",
    "claude-code/hooks/literals.js",
    "claude-code/hooks/recall.js",
    "config.example.json",
    "control.mjs",
  ])
    copyFileSync(join(root, file), join(sourceRoot, file));
  for (const file of [
    "pi/index.ts",
    "claude-code/bridge.mjs",
    "claude-code/records.mjs",
    "claude-code/SKILL.md",
    "claude-code/.claude-plugin/plugin.json",
  ])
    writeFileSync(join(sourceRoot, file), "{}");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nprintf '%s\\n' '2.1.334'\n", { mode: 0o755 });
  const cli = (args) =>
    spawnSync(process.execPath, [join(sourceRoot, "scripts/install.mjs"), ...args], {
      env: { HOME: home, PATH: bin },
      encoding: "utf8",
      timeout: 10000,
    });
  return { dir, home, sourceRoot, cli };
}

test("a clone keeps runtime data beside the source; an npm copy keeps it outside the package", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "translate package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home"),
    stable = join(home, ".agents", "translator", "config.json");
  const npmCopy = join(dir, "lib", "node_modules", "@orbit-labs-ai", "translator");
  mkdirSync(npmCopy, { recursive: true });
  symlinkSync(npmCopy, join(dir, "linked"), "dir");
  assert.equal(defaultConfigPath(root, home), join(root, "config.json"));
  assert.equal(defaultConfigPath(npmCopy, home), stable, "npm replaces the package directory on update");
  assert.equal(
    defaultConfigPath(join(dir, "linked"), home),
    stable,
    "A link into node_modules is judged by its target",
  );
});

test("installing from an npm copy writes the config to the stable data directory", (t) => {
  const f = installedCopy(t, "lib", "node_modules", "@orbit-labs-ai", "translator");
  const result = f.cli(["--agent", "claude"]);
  assert.equal(result.status, 0, result.stderr);
  const config = join(f.home, ".agents", "translator", "config.json");
  assert.equal(readFileSync(config, "utf8"), readFileSync(join(root, "config.example.json"), "utf8"));
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.equal(existsSync(join(f.sourceRoot, "config.json")), false, "Nothing personal is written into the package");
  assert.equal(readlinkSync(join(f.home, ".agents", "hooks", "translator")), realpathSync(f.sourceRoot));
  assert.match(f.cli(["--help"]).stdout, /translator install/);
});

test("a reinstall from 0.7.5 to 0.1.0 keeps both registrations, preferences and reusable translations", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "translator-reinstall-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source"),
    home = join(dir, "home"),
    prefix = join(dir, "prefix");
  mkdirSync(home);
  mkdirSync(source);
  for (const name of ["pi", "shared", "claude-code", "scripts", "control.mjs", "config.example.json"]) {
    cpSync(join(root, name), join(source, name), { recursive: true });
  }
  const plugin = ".claude-plugin/plugin.json";
  const mod = JSON.parse(readFileSync(join(root, "claude-code", plugin)));
  const env = { HOME: home, PATH: dir };
  for (const [binary, version] of [
    ["pi", "1.7.0"],
    ["claude", "2.1.334"],
  ]) {
    writeFileSync(join(dir, binary), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  }
  const command = join(prefix, "bin/translator");
  const skill = join(home, ".claude/skills/translator");
  const reinstall = (version) => {
    writeFileSync(join(source, "package.json"), JSON.stringify({ ...pkg, version }));
    writeFileSync(join(source, "claude-code", plugin), JSON.stringify({ ...mod, version }));
    const npm = (...args) =>
      execFileSync("npm", [...args, "--ignore-scripts", "--offline", "--no-audit", "--no-fund"], {
        cwd: source,
        env: { ...env, PATH: process.env.PATH },
        encoding: "utf8",
      });
    const tarball = npm("pack", "--silent").trim();
    npm("install", "--global", "--prefix", prefix, join(source, tarball));
    execFileSync(process.execPath, [command, "install", "--agent", "both"], { env });
    assert.equal(JSON.parse(readFileSync(join(skill, plugin))).version, version);
    assert.equal(JSON.parse(readFileSync(join(realpathSync(skill), "../package.json"))).version, version);
  };
  const bridge = (request) =>
    JSON.parse(
      execFileSync(process.execPath, [join(skill, "bridge.mjs")], {
        env,
        input: JSON.stringify(request),
        encoding: "utf8",
      }),
    );
  reinstall("0.7.5");
  const settings = join(home, ".pi/agent/settings.json");
  const registration = readFileSync(settings, "utf8");
  assert.ok(existsSync(JSON.parse(registration).extensions[0]));
  execFileSync(process.execPath, [command, "--host", "claude", "output", "on"], { env });
  const prompt = { operation: "input", sessionId: "example", text: "请检查", model: "sonnet" };
  const { continuation } = bridge(prompt);
  const result = bridge({
    operation: "finish",
    sessionId: prompt.sessionId,
    continuation,
    response: { isAnswered: true, text: "Please check\n" + continuation.endMarkers[0] },
  });
  assert.equal(result.data.reused, false);
  reinstall("0.1.0");
  assert.equal(readFileSync(settings, "utf8"), registration);
  assert.ok(existsSync(JSON.parse(registration).extensions[0]));
  assert.equal(bridge({ operation: "config" }).config.outputEnabled, true);
  const replay = bridge({ ...prompt, sessionId: "next" });
  assert.equal(replay.text, "Please check");
  assert.equal(replay.data.reused, true);
  assert.ok(readFileSync(result.data.traceFile, "utf8").includes(result.data.requestId));
});

test("the installer refuses to link into the temporary npx cache", (t) => {
  const f = installedCopy(t, ".npm", "_npx", "0123abcd", "node_modules", "@orbit-labs-ai", "translator");
  const result = f.cli(["--agent", "claude"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm install -g @orbit-labs-ai\/translator/);
  assert.equal(existsSync(join(f.home, ".agents")), false, "Nothing was installed");
});

test("the npm package ships the runtime and documentation, never tests or personal data", () => {
  const report = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }),
  );
  // npm 11 and earlier print an array of packages; npm 12 prints an object keyed by package name.
  const [packed] = Array.isArray(report) ? report : Object.values(report);
  const paths = packed.files.map((file) => file.path);
  for (const required of [
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
    "CHANGELOG.md",
    "CHANGELOG.zh-CN.md",
    "package.json",
    "install.sh",
    "scripts/install.mjs",
    "cli.mjs",
    "control.mjs",
    "import-history.mjs",
    "config.example.json",
    "shared/core.mjs",
    "shared/features.mjs",
    "shared/history.mjs",
    "shared/literals.mjs",
    "shared/recall.mjs",
    "shared/file-update.mjs",
    "pi/index.ts",
    "pi/settings.mjs",
    "pi/widget.mjs",
    "pi/subagents.mjs",
    "pi/handoff.mjs",
    "pi/usage.mjs",
    "claude-code/bridge.mjs",
    "claude-code/records.mjs",
    "claude-code/SKILL.md",
    "claude-code/hooks/hooks.json",
    "claude-code/hooks/register.js",
    "claude-code/hooks/features.js",
    "claude-code/hooks/literals.js",
    "claude-code/hooks/recall.js",
    "claude-code/hooks/settings.js",
    "claude-code/hooks/session.js",
    "claude-code/hooks/rows.js",
    "claude-code/hooks/answers.js",
    "claude-code/hooks/state.js",
    "claude-code/.claude-plugin/plugin.json",
    "claude-code/types/index.d.ts",
    "docs/architecture.md",
    "docs/installation.md",
  ]) {
    assert.ok(paths.includes(required), `The package must include ${required}`);
  }
  assert.deepEqual(
    paths.filter((path) =>
      /^(config\.json|history\/|claude-sessions\/|test\/|scripts\/sync-shared\.mjs|docs\/.*\.mjs|docs\/testing\.md|claude-code\/tests\/|claude-code\/\.claude-plugin\/types\/)/.test(
        path,
      ),
    ),
    [],
  );
  assert.equal(packed.version, pkg.version, "The packed release version matches the source manifest");
  assert.equal(pkg.license, "MIT");
  assert.equal(
    readFileSync(join(root, "LICENSE"), "utf8"),
    readFileSync(new URL("../../../LICENSE", import.meta.url), "utf8"),
    "The package ships the complete repository license",
  );
  assert.equal(pkg.bin["translator"], "control.mjs");
  assert.match(readFileSync(join(root, pkg.bin["translator"]), "utf8"), /^#!\/usr\/bin\/env node\n/);
  const plugin = JSON.parse(readFileSync(join(root, "claude-code/.claude-plugin/plugin.json"), "utf8"));
  assert.equal(plugin.version, pkg.version, "The mod and the package share one version");
  assert.equal(plugin.author.name, pkg.author);
  assert.equal(plugin.homepage, pkg.homepage.replace("#readme", "/claude-code"));
  assert.equal(pkg.repository.directory, "Pi/translator");
  const image = new URL(pkg.pi.image);
  assert.equal(image.pathname, `/npm/${pkg.name}/assets/screen.dark.png`);
  assert.ok(paths.includes("assets/screen.dark.png"));
  for (const readme of ["README.md", "README.zh-CN.md"]) {
    const pictures = [...readFileSync(join(root, readme), "utf8").matchAll(/(?:src|srcset)="\.\/(assets\/[^"]+)"/g)];
    assert.ok(pictures.length > 0);
    for (const [, name] of pictures) assert.ok(paths.includes(name), `${readme} needs ${name}`);
  }
});
