import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { packEntry, stage } from "../pack.mjs";
import { cleanUp } from "../testkit/cleanup.mjs";
import { readJson, tempDir, writeFiles } from "../testkit/files.mjs";
import { PiSandbox } from "../testkit/sandbox.mjs";
import { Terminal } from "../testkit/terminal.mjs";

export function nextRelease(t, source, destination) {
  const cwd = stage(source, tempDir(t));
  const manifest = readJson(join(cwd, "package.json"));
  const [major, minor, patch] = manifest.version.split(".").map(Number);
  manifest.version = [major, minor, patch + 1].join(".");
  writeFiles(cwd, { "package.json": manifest });
  const args = ["pack", "--ignore-scripts", "--json", "--pack-destination", destination];
  return packEntry(execFileSync("npm", args, { cwd, encoding: "utf8" }));
}

export async function releases(t, folder, name) {
  const tarballs = new Map();
  const versions = {};
  let latest;
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url);
    res.setHeader("Cache-Control", "no-store");
    if (tarballs.has(path)) return res.end(tarballs.get(path));
    res.setHeader("Content-Type", "application/json");
    if (path === "/" + name && latest) return res.end(JSON.stringify({ name, "dist-tags": { latest }, versions }));
    res.writeHead(404);
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanUp(t, () => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  return {
    url,
    add(entry, manifest = {}) {
      const { version, filename, integrity } = entry;
      const tarball = url + "/" + filename;
      tarballs.set("/" + filename, readFileSync(join(folder, filename)));
      versions[version] = { ...manifest, name, version, dist: { tarball, integrity } };
      latest = version;
      return tarball;
    },
  };
}

export async function installer(t, env = {}) {
  return PiSandbox.create(t, {
    env: {
      PI_OFFLINE: "",
      npm_config_fetch_retries: "0",
      npm_config_update_notifier: "false",
      npm_config_ignore_scripts: "true",
      ...env,
    },
    programs: { agy: "#!/bin/sh\nexit 1\n", python3: "#!/bin/sh\nexit 0\n" },
  });
}

// Package updates need Pi online. The network guard still allows only the local registry and model.
export function interactive(t, pi, options = {}) {
  const args = pi.arguments({ installed: true, ...options }).filter((arg) => arg !== "--offline");
  return Terminal.start(t, {
    cwd: pi.project,
    env: pi.env,
    command: [process.execPath, ...args],
    columns: 180,
    rows: 55,
  });
}
