/** Real Pi screenshot for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-background-task */

/** Stands for the project's own scripts. The server says once more that it is there after the tests have ended. */
const NPM = `#!/bin/sh
if [ "$1" = test ]; then
  sleep 2.4
  printf '✔ parser handles escapes (4ms)\\n✔ layout fits narrow panes (2ms)\\n42 passed, 0 failed\\n'
  exit
fi
printf '  VITE v6.1.0  ready in 240 ms\\n\\n  ➜  Local:   http://localhost:5173/\\n  ➜  watching src/ for changes…\\n'
sleep 4
printf '\\n  10:02:14  hmr update /src/parser.ts\\n'
sleep 60
`;

const ANSWERS = [
  { tool: "task_start", args: { name: "unit-tests", command: "npm test" } },
  { tool: "task_start", args: { name: "dev-server", command: "npm run dev" } },
  "Both run in the background. I go on with `src/parser.ts` meanwhile.",
  "All 42 unit tests pass, and the page is open at http://localhost:5173/.",
];

export default [
  {
    name: "screen",
    title: "pi",
    folder: "harbor",
    columns: 112,
    rows: 38,
    stillMs: 500,
    sandbox: { settings: { defaultTools: ["+task_start", "+task_wait"] }, programs: { npm: NPM } },
    respond: ({ messages }) => ANSWERS[messages.filter(({ role }) => role === "assistant").length],
    async act(ui) {
      ui.send("Run the unit tests and keep the dev server running.");
      await ui.see(/42 unit tests pass[^]*● dev-server +✓ unit-tests/);
      ui.clickOn("● dev-server  ✓");
      await ui.see("hmr update");
    },
  },
];
