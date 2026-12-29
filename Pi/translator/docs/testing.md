# Testing Translator

Run the tests from a source checkout. They exercise the actual Pi and Claude Code hosts using synthetic prompts and local model responses. No provider sign-in or paid model is needed.

## Requirements

Use Node.js 22.19 or later, npm, Pi, Claude Code with plugin support, and tmux on macOS or Linux. Run `npm ci` once at the repository root. If Pi is not in its standard managed installation, set `PI_SDK_PATH` to the installed `@earendil-works/pi-coding-agent/dist/index.js`. The screenshot command also needs Chrome.

## Run the suites

From `Pi/translator`:

```sh
npm run typecheck
npm test
npm run test:claude
```

`npm run test:all` runs both test commands. Run the type check separately. Check the skipped count: some integration tests skip if the corresponding host or tmux is unavailable. A run with skips does not establish host compatibility.

| Command | What to look for |
| --- | --- |
| `node --import=../../scripts/pi/register.mjs --test test/pi-settings.test.mjs test/pi-compose.test.mjs` | Long model IDs and settings on small screens, the packed picker and the input queue in Pi. |
| `node --test test/pi-package.test.mjs` | Pi installs the packed package from a loopback registry, translates before submission and removes the package. Direct loading of the bundle entry submits the same English prompt. |
| `node --test test/package.test.mjs test/install.test.mjs` | Tarball contents, license, version agreement, links, safe reinstallation and rollback. |
| `node --test test/docs.test.mjs` | Both guides match the command names and defaults, and release notes link to existing sections. |
| `node --test test/pi-tui.test.mjs test/claude-tui.test.mjs` | Terminal controls, prompt recall and display behavior in isolated sessions. |
| `npm run test:coverage` | Node coverage for runtime and installer modules. |

`npm test` also checks the generated Claude Code copies of shared rules. After changing those rules, run `npm run sync:shared` and then `npm run check:shared`.

## Pictures and links

Run from the repository root:

```sh
node scripts/pi/figures/draw.mjs Pi/translator --check
node scripts/pi/policy.mjs Pi/translator
```

To regenerate drawings, omit `--check`. To capture Pi with the local model, run `node scripts/pi/figures/screenshot.mjs Pi/translator`. Check both themes and languages. The screenshot should show the English prompt, Chinese original, English answer, Chinese display copy and the three switches.

The terminal and SDK tests do not verify desktop rendering or the quality of live model translations. The separate `eval:live` command sends examples to an actual model and can incur charges; it is not part of these suites.
