import { appendFileSync } from "node:fs";
import { InteractiveMode, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Editor, Image, TuiAltScreen } from "@earendil-works/pi-tui";

// An extra run with the actual Pi API. Observe registration *before* Pi can discard a duplicate name.
export default async function observe(pi) {
  const record = (owner, kind, name) => appendFileSync("claims.jsonl", JSON.stringify({ owner, kind, name }) + "\n");
  const hooks = () => [
    Editor.prototype.handlePaste,
    Editor.prototype.setText,
    Editor.prototype.addToHistory,
    InteractiveMode.prototype.renderSessionEntries,
    Image.prototype.handleMouse,
    UserMessageComponent.prototype.rebuild,
    TuiAltScreen.prototype.handleSelectionMouseEvent,
  ];
  const initial = hooks();
  for (const [owner, entry] of Object.entries(JSON.parse(process.env.ORBIT_TEST_ENTRIES))) {
    const extension = (await import(entry)).default;
    const wrap = (ctx) =>
      new Proxy(ctx, {
        get(target, key) {
          if (key !== "ui") return Reflect.get(target, key);
          return new Proxy(target.ui, {
            get(ui, method) {
              const call = Reflect.get(ui, method);
              if (!["setWidget", "setStatus", "setFooter", "setEditorComponent"].includes(method)) return call;
              return (...args) => {
                if (args[0] !== undefined)
                  record(
                    owner,
                    method,
                    method === "setFooter" || method === "setEditorComponent" ? "singleton" : args[0],
                  );
                return call.apply(ui, args);
              };
            },
          });
        },
      });
    await extension(
      new Proxy(pi, {
        get(target, key) {
          const original = Reflect.get(target, key);
          if (key === "on") return (event, handle) => target.on(event, (value, ctx) => handle(value, ctx && wrap(ctx)));
          if (typeof key !== "string" || !key.startsWith("register") || key === "registerMarkdownTransformer")
            return original;
          return (...args) => {
            record(owner, key, typeof args[0] === "string" ? args[0] : args[0]?.name);
            return original.apply(target, args);
          };
        },
      }),
    );
  }
  pi.on("session_start", (event) => {
    record(
      "probe",
      "installed",
      hooks().every((method, index) => method !== initial[index]),
    );
    record("probe", "started", event.reason);
  });
  pi.on("session_shutdown", () =>
    record(
      "probe",
      "released",
      hooks().every((method, index) => method === initial[index]),
    ),
  );
}
