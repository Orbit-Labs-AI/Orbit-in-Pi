import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default function armReload(pi: ExtensionAPI) {
  pi.on("session_start", (event, ctx) => {
    if (event.reason === "reload") ctx.ui.notify("Reload complete");
  });
  pi.registerCommand("arm", {
    description: "Reload without replacing the draft",
    async handler(_args, ctx) {
      const release = ctx.ui.onTerminalInput((data) => {
        if (data !== "\x18") return;
        release();
        queueMicrotask(() => void ctx.reload());
        return { consume: true };
      });
      ctx.ui.notify("Ready to reload");
    },
  });
}
