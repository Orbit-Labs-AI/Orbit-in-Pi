#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { isMain, print, runMain, toolArgument } from "./cli.mjs";
import { BUNDLE, bundle } from "./rules/bundle.mjs";
import { runtime, listedFiles, packageRoot } from "./runtime.mjs";

const KIT = join("src", "kit");

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, filter: (path) => !lstatSync(path).isSymbolicLink() });
}

/**
 * Files of development dependencies the package ships itself, as `orbit.vendor` lists them: a browser build of a few
 * megabytes instead of a dependency tree of a hundred.
 */
export function stageVendor(toolDir, target, vendor = {}) {
  for (const [name, files] of Object.entries(vendor)) {
    const root = packageRoot(toolDir, name);
    for (const file of files) copy(join(root, file), join(target, "vendor", name, file));
  }
}

/** npm shows a README outside the repository, where a relative picture leads nowhere. */
export function withPublicPictures(markdown, { name, version }) {
  const base = `https://cdn.jsdelivr.net/npm/${name}@${version}`;
  return markdown
    .replace(/(\]\()\.\/(assets\/[^)\s]+)/g, (_match, open, path) => `${open}${base}/${path}`)
    .replace(/((?:src|srcset)=")\.\/(assets\/[^"\s]+)/g, (_match, open, path) => `${open}${base}/${path}`);
}

/** A guide links documents of the repository that its package does not carry; from npm they are read on GitHub. */
export function withPublicLinks(markdown, { repository }, carried) {
  const base = new URL(
    `${repository.url.replace(/^git\+|\.git$/g, "")}/blob/main/${repository.directory ? `${repository.directory}/` : ""}`,
  );
  return markdown.replace(
    /(\]\()((?!#|[a-z][a-z\d+.-]*:|\/)[^)\s#]+)(#[^)\s]*)?(?=\))/gi,
    (whole, open, path, anchor = "") => (carried(path) ? whole : `${open}${new URL(path, base)}${anchor}`),
  );
}

/** Lays out what npm publishes: the listed files, the kit modules in use and the vendored files. */
export function stage(toolDir, target, required = new Set()) {
  toolDir = realpathSync(toolDir);
  const manifest = JSON.parse(readFileSync(join(toolDir, "package.json"), "utf8"));
  const listed = listedFiles(toolDir, manifest.files);
  for (const entry of listed) copy(join(toolDir, entry), join(target, entry));
  const { private: _private, scripts: _scripts, devDependencies: _dev, orbit: _orbit, ...published } = manifest;
  if (manifest.name === BUNDLE) {
    const { folders, problems } = bundle(toolDir, manifest);
    if (problems.length) throw new Error(problems.map(({ message }) => message).join("\n"));
    for (const folder of folders) {
      const nested = new Set(["package.json"]);
      stage(join(toolDir, folder), join(target, folder), nested);
      for (const file of nested) required.add(`${folder}/${file}`);
    }
    published.files = [...published.files, ...folders];
  } else {
    stageVendor(toolDir, target, manifest.orbit?.vendor);
    if (manifest.orbit?.vendor) published.files = [...new Set([...published.files, "vendor"])];
    for (const [source, file] of runtime(toolDir, manifest, { listed })) {
      if (file.startsWith(KIT + sep)) copy(source, join(target, file));
      if (!existsSync(join(target, file))) throw new Error(`Missing runtime file from files: ${file}`);
      required.add(file.split(sep).join("/"));
    }
  }
  writeFileSync(join(target, "package.json"), `${JSON.stringify(published, null, 2)}\n`);
  for (const name of listed.filter((entry) => /^README[^/]*\.md$/.test(entry))) {
    const markdown = readFileSync(join(target, name), "utf8");
    // npm shows these pictures from the package itself.
    for (const [path] of markdown.matchAll(/(?<=[("]\.\/)assets\/[^)"\s]+/g))
      if (!existsSync(join(target, path)))
        throw new Error(`${name} shows ${path}, which "files" in package.json leaves out.`);
    const linked = manifest.repository
      ? withPublicLinks(markdown, manifest, (path) => existsSync(join(target, path)))
      : markdown;
    writeFileSync(join(target, name), withPublicPictures(linked, manifest));
  }
  return target;
}

/** npm 11 prints an array, npm 12 an object keyed by package name. */
export function packEntry(output) {
  const parsed = JSON.parse(output);
  const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed ?? {})[0];
  if (!entry || !Array.isArray(entry.files)) throw new Error("npm pack --json printed no package entry.");
  return entry;
}

/** Packs a tool as it is published and returns npm's entry; without a destination only the files are listed. */
export function npmPack(toolDir, { destination } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `pack-${basename(toolDir)}-`));
  try {
    const required = new Set();
    stage(toolDir, dir, required);
    const args = [
      "pack",
      "--json",
      "--ignore-scripts",
      ...(destination ? ["--pack-destination", destination] : ["--dry-run"]),
    ];
    const entry = packEntry(
      execFileSync("npm", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    );
    const packed = new Set(entry.files.map(({ path }) => path));
    for (const file of required) if (!packed.has(file)) throw new Error(`npm excluded runtime file: ${file}`);
    return entry;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  await runMain((argv) => {
    const toolDir = toolArgument(argv);
    const entry = npmPack(toolDir, { destination: process.cwd() });
    print(
      `${entry.filename}: ${entry.files.length} files, ${(entry.unpackedSize / 1024 / 1024).toFixed(1)} MB unpacked`,
    );
    return 0;
  });
}
