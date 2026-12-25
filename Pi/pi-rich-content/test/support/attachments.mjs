import { Attachments } from "../../src/attachments/attachments.ts";
import { WorkingCopies } from "../../src/attachments/working-copies.ts";
import { sdk, sdkFile } from "./host.mjs";
import { sessionScope } from "./scope.mjs";
const { KeybindingsManager } = await import(sdkFile("core/keybindings.js").href);

export function promptEditor() {
  return new sdk.CustomEditor(
    { terminal: { rows: 40 }, requestRender() {} },
    { borderColor: (text) => text, selectList: {} },
    new KeybindingsManager(),
  );
}

export function attach(
  cwd,
  editor,
  { context, ui, settings, open = () => {}, show = () => {}, note, free, compressionWaitMs, api } = {},
) {
  const scope = sessionScope(cwd, {
    api,
    context: { model: { input: ["text", "image"] }, ...context },
    ui: { getEditorText: () => editor.getText(), ...ui },
    settings: { "attachments.compress": "off", ...settings },
  });
  const attachments = new Attachments(scope, {
    open,
    show,
    note,
    free,
    copies: new WorkingCopies(scope.ctx, cwd),
    compressionWaitMs,
  });
  return { attachments, scope, ctx: scope.ctx };
}
