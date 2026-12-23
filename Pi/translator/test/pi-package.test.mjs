import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { npmPack } from "../../../scripts/pi/pack.mjs";
import { textOf } from "../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../scripts/pi/testkit/sandbox.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json")));

async function registry(t, directory) {
  const { filename } = npmPack(root, { destination: directory });
  const bytes = readFileSync(join(directory, filename));
  const server = createServer((req, res) => {
    if (req.url === "/" + filename) return res.end(bytes);
    const { name, version } = pkg;
    const dist = { tarball: `${url}/${filename}` };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({ name, "dist-tags": { latest: version }, versions: { [version]: { name, version, dist } } }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  return url;
}

for (const install of [true, false]) {
  const source = install ? `npm:${pkg.name}` : "./Pi/translator/pi/index.ts";
  test(`real Pi translates before submission with ${source}`, async (t) => {
    const pi = await PiSandbox.create(t, {
      extensions: install ? [] : [fileURLToPath(new URL(`../../../${source}`, import.meta.url))],
      respond: ({ messages }) => (textOf(messages.at(-1)) === "请检查" ? "Please check" : "Done."),
    });
    if (!install) pi.env.TRANSLATOR_CONFIG = join(pi.home, "config.json");
    if (install) {
      pi.env.npm_config_registry = await registry(t, pi.root);
      await pi.cli(["install", source]);
      assert.ok(pi.settings.packages.includes(source));
    }
    const { stdout } = await pi.run(["--no-session", "-p", "请检查"], { installed: install });
    assert.equal(stdout.trim(), "Done.");
    assert.deepEqual(
      pi.model.requests.map(({ messages }) => textOf(messages.at(-1))),
      ["请检查", "Please check"],
    );
    if (install) {
      await pi.cli(["remove", source]);
      assert.ok(!pi.settings.packages?.includes(source));
    }
  });
}
