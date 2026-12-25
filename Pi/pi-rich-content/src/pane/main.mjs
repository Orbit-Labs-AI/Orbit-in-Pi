import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Node does not strip TypeScript below node_modules; Pi normally does that for its extensions.
const [, , socket, pi, driver, keyboard] = process.argv;
const src = new URL("../", import.meta.url).href;
const parentURL = pathToFileURL(join(pi, "package.json")).href;
registerHooks({
  resolve(name, context, next) {
    return next(name, name.startsWith("@earendil-works/") ? { ...context, parentURL } : context);
  },
  load(url, context, next) {
    if (!url.startsWith(src) || !url.endsWith(".ts")) return next(url, context);
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"));
    return { format: "module", source, shortCircuit: true };
  },
});
const { run } = await import("./program.ts");
run(socket, driver, keyboard === "viewer");
