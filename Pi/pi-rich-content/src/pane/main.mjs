import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

// Node does not strip TypeScript below node_modules; Pi normally does that for its extensions.
const [, , socket, driver] = process.argv;
const src = new URL("../", import.meta.url).href;
const tui = new URL("./tui.mjs", import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    // Pi may be a single executable. Even the linked kit must use the viewer's own terminal library.
    if (name === "@earendil-works/pi-tui") return { url: tui, shortCircuit: true };
    return next(name, context);
  },
  load(url, context, next) {
    if (!url.startsWith(src) || !url.endsWith(".ts")) return next(url, context);
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"));
    return { format: "module", source, shortCircuit: true };
  },
});
const { run } = await import("./program.ts");
run(socket, driver);
