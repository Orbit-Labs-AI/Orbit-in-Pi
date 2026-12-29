# Contributing to Orbit in Pi

The bundle and all seven plugins share a release number. Each plugin is an independent package with its own documentation and tests. The plugins for Pi share one core and one test harness. This page says how a tool is built, tested and documented.

The rules here are checked by `node scripts/pi/policy.mjs <tool>` wherever a program can check them. Where this page and that check disagree, the check is right and this page needs a correction.

## Reporting a problem

Open an issue that says what you expected, what happened and how to repeat it, with your operating system and the versions of Node.js and of the agent (`pi --version`). Leave out credentials, private prompts and personal settings.

## How a plugin is built

```text
Pi/pi-<name>/
├── index.ts             # the entry Pi loads; it re-exports src/extension.ts
├── architecture.json    # the modules, layer by layer
├── src/
│   ├── extension.ts     # wires Pi's events to the features and holds no logic of its own
│   ├── identity.ts      # IDENTITY = definePackage(…); name and version come from package.json
│   ├── settings.ts      # the settings, declared once
│   ├── commands.ts      # the subcommands, declared once
│   ├── <feature>/       # what changes together lies together
│   └── kit → ../../kit/src
└── test/{unit,integration,e2e,package,support}/
```

- **One core.** `Pi/kit` holds what every plugin needs: settings, the command hub, installing, updating and removing, Rex panes, plain text for the terminal, lists, readers and bars that fit every size of the screen, the row below the input field, and what plugins tell one another (what one adds to a prompt, and reports to Pi Metrics). A plugin links it as `src/kit`; packing replaces the link with the modules in use. Something two plugins need moves there, with its tests. Nothing is copied from one plugin to another.
- **Declare once.** A setting is one entry in `settings.ts`: its type, default, limits and words. The stored file, the panel, `set`, completion and help follow from it. The same holds for a subcommand in `commands.ts`. When a click, a shortcut and a command do the same thing, they call the same function.
- **Runtime files.** Keep module paths literal, including dynamic imports. The packer follows imports, re-exports, `require` and worker URLs relative to `import.meta.url`. Use positive `files` patterns such as `assets/*.svg` and declare every runtime dependency Pi does not provide.
- **Packed extensions.** Work on the source: `pi -e Pi/pi-metrics` needs no build. In a tarball, the same entry takes Pi's own modules and loads split JavaScript from `dist/`. Only a worker, pane, command or separately used file needs its source in the package. List roots the packer cannot infer, including scripts also read as text, under `orbit.entries`. Use `import.meta.url` for paths relative to a module.
- **Smaller packages.** `orbit.vendor` lists the browser files to ship from each development dependency. `orbit.bundle` lists the assets and licenses of a runtime dependency whose JavaScript entry points esbuild will bundle at pack time. Both accept positive file patterns. List a package in only one of the two maps. Use literal ESM imports and `import.meta.resolve`: the packer resolves the package's `exports` or `main`, keeps each entry beside its assets and copies listed assets unchanged. Only the staged npm copy points to these files under `vendor/`. Bundle JavaScript dependencies with their licenses and notices so a reload can replace them. List transitive inputs under `orbit.bundle` too: the packer accepts only the installation whose license it ships. Use default imports for CommonJS engines. Keep platform binaries as npm dependencies.
- **Fixed paths.** When another repository consumes a file at a fixed path outside the code folders, list that exact path in `orbit.contracts` (for example `["shared/notification.js"]`), not its whole folder.
- **Layers.** `architecture.json` lists the modules from the top layer down. A module imports itself and what lies below it; one beside it only where `uses` names it. Remove an entry from `uses` when the last such import goes. There are no import cycles.
- **Small parts.** A source file has at most 500 lines. An object owns one resource (a process, a window, a file) and ends it in `dispose()`.
- **Types carry the rules.** `strict` and `noUncheckedIndexedAccess` are on. Data from outside (a file, a process, Pi's private members) is `unknown` until it is checked. Use only syntax that Node can strip: no `enum`, no parameter properties.
- **Comments say why.** At most 7 comment lines for 100 lines of code: a reason, a limit of another program, a danger. What the code does is said by its names. The history of a line belongs in Git.
- **No dead code.** An export that nobody imports, a setting nobody reads and a fallback for a version nobody can install any more are removed.

### What a plugin may not cost the user

- **The prompt cache.** A plugin never changes what a provider has already seen: no rewritten messages, no prompt section or tool that differs from one prompt to the next. It handles neither `turn_end` nor `agent_before_settle` nor `context`; while any extension does, Pi stops keeping the cache warm ([earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956)).
- **Their files.** Settings are written atomically, from the file as it is now, and never over a file that does not parse.
- **Their terminal.** Text that a page, a file or a model chose goes through `plainLine` or `plainText` before it is drawn.
- **Their overview.** A view works from 32 columns by 10 rows up, by keys, mouse and touch, and whatever it shortens or leaves out can be opened in full. The parts are in `Pi/kit/src/layout`: `showPanel` puts a `List` or a `Reader` over Pi, `table` and `fields` align values by their cells, `pack` decides what a bar shows and what goes behind “More”. They measure the screen at every drawing, so a view has no widths or heights of its own.
- **Start time.** What a session may not need is imported when it is needed. Print, JSON and RPC runs load no interface code.
- **Their way out.** When Pi quits, it asks one extension after another to stop and waits for each without a limit. `pluginEntry` gives all of ours two seconds together, whatever hangs in them. What takes longer is cut off, so everything a plugin starts has to end by itself, as after a crash.
- **Leftovers.** Every process, pane and temporary folder ends with the session, also after a crash of Pi, and `uninstall` removes the rest.

<a id="shared-harness-for-pi-and-mcp-tools"></a>

## Tests

Run `npm ci` at the repository root for the parser and checks. The harness finds Pi (`PI_SDK_PATH`, then Pi's own installation, then `pi` on `PATH`) and gives every test file a throw-away agent folder. Terminal tests also need `tmux`, and those that draw pages need Chrome.

Node tests and both PiSandbox launch paths preload a guard for Node TCP connections. Loopback and Unix sockets stay available to local fixtures. This is not a system firewall: it cannot fence non-Node subprocesses, native networking or a child that replaces its environment. Stub external programs and use only local services. The same preload keeps the system's clipboard out of reach: a text copied in a test stays in its process.

| Command, in a tool's folder | Runs |
| --- | --- |
| `npm test` | The `unit` and `integration` lanes |
| `npm test -- viewer settings` | Every test file whose path holds one of these words, in all lanes |
| `npm test -- --changed` | What your changes since `origin/main` reach, found through the imports; `--base <ref>` compares with another commit |
| `npm test -- --failed` | The files that failed the last time |
| `npm test -- --lane e2e` | One lane: `unit`, `integration`, `e2e`, `package` or `all` |
| `npm test -- --grep "a click"` | Tests whose name matches |
| `npm test -- --list …` | The selection, without running it |

The options combine: `npm test -- viewer --changed --lane integration`. `node scripts/pi/test.mjs --tool all --changed` does it for every tool.

From the repository root, `npm run test:together` runs the packed bundle with all seven plugins in one terminal, with a local model, a local MCP server and FakeRex. It needs the plugins’ dependencies, Pi, tmux and Chrome. This separate lane also covers reloads, session switches, uninstall and failing extensions.

| Lane | Holds |
| --- | --- |
| `test/unit/` | Logic with many cases, without Pi and in milliseconds |
| `test/integration/` | A feature with the real Pi SDK, terminal interface, a worker or a server on this machine |
| `test/e2e/` | What a user does, in the real `pi` program: the plugin packed and installed as npm does it, a terminal, a model on this machine |
| `test/package/` | The tarball, and the documentation against the code |

- **Test what the user gets.** Start with an end-to-end test that goes through a feature the way a person does. Add integration tests for what is hard to reach from outside, and unit tests where there are many cases. A test that only repeats a constant or checks that a function exists proves nothing: remove it.
- **A bug leaves a test.** Its name says what holds now ("a pane the user closed is forgotten"), not the number of a ticket.
- **A test never waits blindly** and never skips because a program is missing. It waits for what should appear, and fails when it does not.

`scripts/pi/testkit/` has the parts, so that no test builds its own:

| Module | Gives |
| --- | --- |
| `sandbox.mjs` | `PiSandbox`: the real `pi` with its own home, agent folder and project; `terminal()`, `run()` and `cli()` start it |
| `terminal.mjs` | `Terminal`: type, press, click, `see()` what appears, leave |
| `model.mjs` | `LoopbackModel`: a model on this machine that says what the test tells it, tool calls included |
| `rex.mjs` | `FakeRex`: a Rex session that keeps its layout, to read as `pi \| (metrics / tasks)` |
| `screen.mjs` | `Screen`: Pi's fullscreen screen in the process of the test, at any size: `press`, `clickOn`, `wheel`, `resize`, and what is on it as `rows` |
| `packed.mjs` | `packedTool()`: the tool as npm installs it |
| `extension-api.mjs` | `recordingPi()` and `recordingContext()` for integration tests |
| `files.mjs`, `wait.mjs` | Temporary folders, fixtures, variables, `until()` |

## Other checks

Run `npm ci` once in the repository's root for the tools these use.

| Command | Checks |
| --- | --- |
| `npm run typecheck`, in a tool's folder | Types against the installed Pi |
| `node scripts/pi/policy.mjs <tool>` | The rules of this page: names, layers, size, comments, dead exports, tests, documentation |
| `npm run format` | Writes the common format; `format:check` only looks |
| `npm run lint` | Suspicious code |
| `node scripts/pi/figures/draw.mjs --all --check` | Drawn SVG figures match `docs/figures.mjs` with no widows or overflow |
| `node scripts/pi/figures/screenshot.mjs Pi/<tool> [scene]` | Re-shoots real light/dark Pi screenshots from `docs/screens.mjs`, or with `--theme=dark` only one of the two. `.` instead of a tool takes the bundle with all seven plugins. `CHROME` names the browser outside macOS |
| `npm run test:harness` | The harness and figure system themselves |

## Documentation

- **The code is the source.** `test/package/docs.test.mjs` compares both READMEs with the settings and subcommands the code declares. Drawings come from `docs/figures.mjs` and screenshots from `docs/screens.mjs`, which runs the real Pi; `draw.mjs --check` fails when a drawing is not what its source draws now. Leave out what a reader finds faster in the code, and versions, counts and dates that go stale.
- **Pictures are one family.** `scripts/pi/figures/theme.mjs` has the colors, with one hue for each plugin, `grid.mjs` the columns and `components.mjs` the parts. The title states the finding, and the picture shows real content: a prompt, a command, amounts that add up, lengths on one scale. Put things on shared edges, and level with what an arrow points to. Orbit's mark is added to every drawing and screenshot; leave out the logos of others. Where a figure has `preview: true`, drawing it also writes `assets/preview.png` for Pi's gallery.
- **Defaults.** Put the key in the first column and its default in the column headed `Default`, `默认值` or `默认`. For shortcuts show macOS and other platforms, in that order, e.g. `⌃⇧V · Ctrl+Alt+V`. A reload requirement does not exempt a setting.
- **Two languages.** Every tool has `README.md` (English) and `README.zh-CN.md` (Simplified Chinese) with the same sections, linked near the top and changed together. So have the changelogs. Everything else is in English: names, comments, messages, technical documents, commit messages.
- **A README answers in this order:** what it does for the reader, with a picture; how to install it; how each feature is used; commands and settings; how it works, with a diagram; files, network and privacy; limits; how to remove it. Text says what a person can do, not how much work went into it.
- **The changelog is for users.** Every change they notice gets a line under `## Unreleased`, in both files. A note says what holds now and then, where it helps, what was wrong before; a fault that no release had gets none. Where there are many notes, group them by subject under `### ` headings, the most important first. A change in the kit stands in the log of every plugin it reaches, with that plugin's own command and under the same bold title each time, below `### Shared by the Orbit plugins` at the end. The bundle's log says it once, under that title too. For long release notes the update question shows the first note of each plugin (or topic in a single package), with **All notes** for the rest. Put the most important change first and give it a short bold title. Pi shows every `## x.y.z` section with a higher number than the version it showed last, so these numbers only go down the page. Leave archived releases as dated `### x.y.z` entries under a heading without a number. Those numbers are still taken. A release skips them without adding intermediate sections.

## Adding a tool

1. Create `Pi/pi-<name>/`, link the kit (`ln -s ../../kit/src src/kit`) and start from the smallest existing plugin.
2. Add it to both root READMEs.
3. Make `policy.mjs` pass before the first release.

## Before you submit

One change, one subject. Run the tests your change reaches, the type check, the format and `policy.mjs`, and say what ran and what did not. Look through the diff for secrets, personal settings and generated files. Refer to people by their GitHub account.

## License

Contributions are provided under the repository's [MIT license](LICENSE).
