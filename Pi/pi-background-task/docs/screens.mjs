import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Real Pi screenshot for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-background-task */

export default [
  {
    name: "screen",
    title: "pi · /bg",
    folder: "harbor",
    columns: 134,
    rows: 37,
    stillMs: 500,
    sandbox: {
      settings: { defaultTools: ["+task_start", "+task_wait"] },
    },
    prepare(cwd) {
      mkdirSync(join(cwd, "scripts"), { recursive: true });
      writeFileSync(
        join(cwd, "scripts", "test.sh"),
        "printf '✔ parser handles escapes (4ms)\n✔ layout fits narrow panes (2ms)\n✔ 42 passed, 0 failed\n'\n",
      );
      writeFileSync(
        join(cwd, "scripts", "dev.sh"),
        "printf '  VITE v6.1.0  ready in 240 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  watching src/ for changes…\n'\nsleep 60\n",
      );
    },
    respond({ messages }) {
      const calls = messages.filter((m) => m.role === "assistant").length;
      if (calls === 0) {
        return { tool: "task_start", args: { name: "unit-tests", command: "sh scripts/test.sh" } };
      }
      if (calls === 1) {
        return { tool: "task_start", args: { name: "dev-server", command: "sh scripts/dev.sh" } };
      }
      return "Started `unit-tests` and `dev-server` (http://localhost:5173/).";
    },
    async act(ui) {
      ui.send("Run the unit tests and keep the dev server running.");
      await ui.see("http://localhost:5173/");
      ui.send("/bg");
      await ui.see("Background Tasks");
      await ui.see("dev-server");
      ui.key("Enter");
      await ui.see("watching src/ for changes");
    },
  },
];
