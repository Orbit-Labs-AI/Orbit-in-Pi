import Module from "node:module";

const GUARDED = Symbol.for("orbit.pi-test.clipboard-guard");

/**
 * Nothing a test starts may read or replace what the user has copied. Pi reaches the system's clipboard through a native
 * module; loaded behind this guard, it keeps a text for its process alone.
 */
export function guardClipboard() {
  if (globalThis[GUARDED]) return;
  globalThis[GUARDED] = true;
  const load = Module._extensions[".node"];
  Module._extensions[".node"] = (module, file) => {
    load(module, file);
    const helper = module.exports;
    if (typeof helper?.setText !== "function") return;
    let held = null;
    helper.setText = async (text) => {
      held = text;
    };
    helper.getText = async () => held;
    helper.getImage = async () => null;
    if (helper.getFilePaths) helper.getFilePaths = async () => [];
  };
}
