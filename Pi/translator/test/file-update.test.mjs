import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertFileSnapshot,
  atomicWrite,
  canonicalPath,
  isMainModule,
  readFileSnapshot,
  withFileLock,
} from "../shared/file-update.mjs";

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "translation-file-update-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, "config.json") };
}

test("main detection accepts symlinked executables and safely ignores stdin/eval/unresolvable entries", (t) => {
  const { dir } = fixture(t);
  const self = fileURLToPath(import.meta.url),
    link = join(dir, "entry.mjs");
  symlinkSync(self, link);
  assert.equal(isMainModule(import.meta.url, self), true);
  assert.equal(isMainModule(import.meta.url, link), true);
  for (const entry of ["-", "", join(dir, "deleted.mjs"), dir])
    assert.equal(isMainModule(import.meta.url, entry), false);
  assert.equal(isMainModule(new URL("../control.mjs", import.meta.url).href, self), false);
});

test("canonical paths cover directory aliases, relative links and missing targets without replacing links", (t) => {
  const { dir, path } = fixture(t);
  mkdirSync(join(dir, "shared"));
  symlinkSync("shared", join(dir, "alias"));
  symlinkSync("alias/missing.json", path);
  const target = join(dir, "shared/missing.json");
  assert.equal(canonicalPath(path), target);
  assert.equal(canonicalPath(join(dir, "alias/nested/missing.json")), join(dir, "shared/nested/missing.json"));
  withFileLock(path, (actual, check) => {
    assert.equal(actual, target);
    atomicWrite(actual, "{}\n", { createOnly: true, beforeCommit: check });
  });
  assert.equal(readlinkSync(path), "alias/missing.json");
  assert.equal(canonicalPath(path), target);
  assert.equal(lstatSync(join(dir, "alias")).isSymbolicLink(), true);
  symlinkSync("cycle-b", join(dir, "cycle-a"));
  symlinkSync("cycle-a", join(dir, "cycle-b"));
  assert.throws(() => canonicalPath(join(dir, "cycle-a")), /ELOOP|Too many/);
});

test("canonical locks exclude aliases, release after failures and never evict old unknown locks", (t) => {
  const { dir, path } = fixture(t),
    alias = join(dir, "alias.json");
  writeFileSync(path, "{}\n");
  symlinkSync("config.json", alias);
  assert.throws(
    () =>
      withFileLock(alias, (target) => {
        assert.equal(target, path);
        assert.equal(statSync(`${path}.lock`).mode & 0o777, 0o700);
        assert.equal(statSync(`${path}.lock/owner`).mode & 0o777, 0o600);
        assert.throws(() => withFileLock(path, () => assert.fail("Entered an occupied lock"), { timeoutMs: 0 }), {
          code: "ELOCKED",
        });
        assert.throws(() => withFileLock(alias, () => assert.fail("Entered via an alias"), { timeoutMs: 0 }), {
          code: "ELOCKED",
        });
        throw new Error("injected callback failure");
      }),
    /injected callback failure/,
  );
  assert.equal(existsSync(`${path}.lock`), false);
  mkdirSync(`${path}.lock`);
  utimesSync(`${path}.lock`, new Date(0), new Date(0));
  assert.throws(
    () => withFileLock(path, () => assert.fail("Stole an unknown lock"), { timeoutMs: 0 }),
    (error) => {
      assert.equal(error.code, "ELOCKED");
      assert.ok(error.message.includes(`${path}.lock`));
      return true;
    },
  );
  assert.equal(existsSync(`${path}.lock`), true);
});

test("Pi's logical alias and the canonical target are both locked; partial acquisition is cleaned", (t) => {
  const { dir, path } = fixture(t),
    alias = join(dir, "alias.json");
  writeFileSync(path, "{}\n");
  symlinkSync("config.json", alias);
  withFileLock(
    alias,
    (_, check) => {
      check();
      assert.equal(existsSync(`${alias}.lock/owner`), true);
      assert.equal(existsSync(`${path}.lock/owner`), true);
    },
    { lockAliases: [alias, path, alias] },
  );
  assert.equal(existsSync(`${alias}.lock`), false);
  mkdirSync(`${path}.lock`); // alias sorts first and must be released when target acquisition fails
  assert.throws(
    () => withFileLock(alias, () => assert.fail("Entered occupied lock"), { lockAliases: [alias], timeoutMs: 0 }),
    { code: "ELOCKED" },
  );
  assert.equal(existsSync(`${alias}.lock`), false);
  assert.equal(existsSync(`${path}.lock`), true);
});

test("a replaced lock is not removed by its previous owner", (t) => {
  const { path } = fixture(t);
  assert.throws(
    () =>
      withFileLock(path, (_, check) => {
        renameSync(`${path}.lock`, `${path}.old-lock`);
        mkdirSync(`${path}.lock`);
        writeFileSync(`${path}.lock/owner`, "someone else's lock");
        assert.throws(check, /ownership changed/);
      }),
    /ownership changed/,
  );
  assert.equal(readFileSync(`${path}.lock/owner`, "utf8"), "someone else's lock");
});

test("retargeting a config symlink under lock is rejected", (t) => {
  const { dir, path } = fixture(t),
    alias = join(dir, "alias.json");
  writeFileSync(path, "{}\n");
  symlinkSync("config.json", alias);
  withFileLock(alias, (_, check) => {
    rmSync(alias);
    symlinkSync("other.json", alias);
    assert.throws(check, /target changed/);
  });
  assert.equal(existsSync(`${path}.lock`), false);
});

test("atomic writes preserve mode despite umask, create no-replace, and clean up on precommit failures", (t) => {
  const { dir, path } = fixture(t);
  const old = process.umask(0o077);
  try {
    atomicWrite(path, "original\n", { mode: 0o640, createOnly: true });
  } finally {
    process.umask(old);
  }
  assert.equal(statSync(path).mode & 0o777, 0o640);
  assert.throws(() => atomicWrite(path, "replacement", { createOnly: true }), { code: "EEXIST" });
  assert.throws(
    () =>
      atomicWrite(path, "replacement", {
        beforeCommit: () => {
          throw new Error("injected failure");
        },
      }),
    /injected failure/,
  );
  assert.equal(readFileSync(path, "utf8"), "original\n");
  assert.deepEqual(readdirSync(dir), ["config.json"]);
});

for (const change of ["contents", "mode", "inode", "remove", "symlink"]) {
  test(`late snapshot comparison rejects a noncooperating ${change} change and keeps its result`, (t) => {
    const { dir, path } = fixture(t);
    writeFileSync(path, "original\n", { mode: 0o640 });
    const before = readFileSnapshot(path);
    assertFileSnapshot(path, before);
    assert.throws(
      () =>
        atomicWrite(path, "installer replacement", {
          beforeCommit: () => {
            if (change === "contents") writeFileSync(path, "external change\n");
            else if (change === "mode") chmodSync(path, 0o600);
            else if (change === "inode") {
              writeFileSync(join(dir, "other"), before.bytes);
              renameSync(join(dir, "other"), path);
            } else {
              rmSync(path);
              if (change === "symlink") symlinkSync("missing.json", path);
            }
            assertFileSnapshot(path, before);
          },
        }),
      /Path changed/,
    );
    assert.equal(
      readdirSync(dir).some((entry) => entry.endsWith(".tmp")),
      false,
    );
    if (change === "contents") assert.equal(readFileSync(path, "utf8"), "external change\n");
    if (change === "mode") assert.equal(statSync(path).mode & 0o777, 0o600);
    if (change === "inode") assert.equal(readFileSync(path, "utf8"), before.bytes);
    if (change === "remove") assert.equal(existsSync(path), false);
    if (change === "symlink") assert.equal(readlinkSync(path), "missing.json");
  });
}

test("a concurrent create wins atomically even after the last comparison", (t) => {
  const { dir, path } = fixture(t);
  assert.equal(readFileSnapshot(path), null);
  assert.throws(
    () =>
      atomicWrite(path, "new config", {
        createOnly: true,
        beforeCommit: () => {
          assertFileSnapshot(path, null);
          writeFileSync(path, "external config");
        },
      }),
    { code: "EEXIST" },
  );
  assert.equal(readFileSync(path, "utf8"), "external config");
  assert.deepEqual(readdirSync(dir), ["config.json"]);
});
