import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { sdkPath } from "../support/host.mjs";
import { toolDir } from "../support/pi.mjs";

const root = packedTool(toolDir);
const { createJiti } = createRequire(sdkPath)("jiti");
const jiti = createJiti(import.meta.url, { moduleCache: false });

test("the packaged text renderer draws a diagram without Chrome", async () => {
  const { render } = await import(pathToFileURL(join(root, "vendor/grok-mermaid/dist/index.mjs")));
  const { plain, warnings } = render("flowchart LR\nStart --> Finish");
  assert.deepEqual(warnings, []);
  assert.match(plain.join("\n"), /Start.*Finish/);
});

test("the installed plugin uses its shipped Mermaid script for both workers and previews", async () => {
  const manifest = readJson(join(root, "package.json"));
  assert.equal(manifest.dependencies.mermaid, undefined);
  assert.deepEqual(readdirSync(join(root, "vendor/mermaid"), { recursive: true }).sort(), [
    "LICENSE",
    "THIRD_PARTY_NOTICES",
    "dist",
    "dist/mermaid.min.js",
  ]);
  const { mermaidBundle } = await jiti.import(join(root, "src/files/packages.ts"));
  assert.equal(mermaidBundle(), join(root, "vendor/mermaid/dist/mermaid.min.js"));
  const { markdownPage } = await jiti.import(join(root, "src/documents/markdown-page.ts"));
  const page = markdownPage("```mermaid\nflowchart LR\nA-->B\n```");
  assert.ok(
    page.includes(readFileSync(mermaidBundle()).toString("base64")),
    "the exported page embeds the shipped script",
  );
});
