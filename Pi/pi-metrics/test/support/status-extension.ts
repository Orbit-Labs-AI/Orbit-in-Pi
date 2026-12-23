import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Another extension that has something to say in the footer, and one that has not. */
export default function statusExtension(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus("fixture", "Other extension active");
    ctx.ui.setStatus("lsp", "LSP: idle");
  });
}
