# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

User-visible changes to Pi Metrics. Measurement schema versions are independent of package release versions.

## 0.1.13 — 2027-01-01

- Only the version number changed to match the bundle.

## 0.1.12 — 2026-12-29

- Only the version number changed to match the bundle.

## 0.1.11 — 2026-12-29

### Speed

- **Speed figures you can rely on.** Providers hold the start of a reply back and send it in one piece, which used to read as thousands of tokens per second. Metrics now leaves out the first 100 ms and gives a rate only if the reply streams for at least another half second. A failed request no longer hides the speed of the whole activity, and `TTFT` in the footer is the wait of the current request instead of the first one.
- Live speed counts a Chinese, Japanese or Korean character as one token. It used to show about a quarter of the real speed.
- Going back to a reply with `/tree` keeps its timing and that of its scripts.

### Dashboard

- **A dashboard for every window.** All six tabs work from 32 columns by 10 rows up, in Rex and over Pi, by keys, mouse and touch. What you open appears beside the list, below it or in its place, depending on the room, and a resized window keeps your place. Tabs and keys without room are behind **More**, and numbers are never cut.
- **The Inspector follows the conversation.** It starts at the latest turn and moves on with new ones until you go elsewhere or open a turn. Tool results appear in the open turn as they arrive.
- **Labels say what is counted.** An estimated context is marked `≈`, skills are no longer listed as tools, Pi's own section about the model belongs to the system prompt, and a turn of the main session is a reply. “Waiting” appears only while a request waits. Before the first request, each text shows its estimated size instead of 0. Overview also says how many requests were replies; the others kept the cache warm or wrote a summary.
- Codemode keeps counting while a script waits for a slow call. Its times used to stand still until the next call began or ended.
- Overview keeps the time spent on compactions after a reload or a resume.
- An open dashboard is sent only what changed. A script with 20 calls takes 0.1 MB instead of 2 to 6.

### Footer and reports

- **The context stays in view.** The footer keeps the percentage of the context in use at any width. Below 20 rows it folds to one line, which now has the cost too. A tap on **More** opens a report with everything that does not fit.
- `/metrics details` opens that report as text to scroll, from the top, instead of an editor that stood at its end. The summary of `/metrics` is shorter.
- An agent whose source measures no times, such as one of a Swarm, no longer fills the footer with dashes. The report and the dashboard list it as before.
- With Radius, the footer says who pays: `(sub)` for the membership, `(payg)` for pay-as-you-go. Overview names the thinking level that was sent, without a token limit that adaptive models do not have.
- Long words of the thinking indicator stay on one line.

### Cost and records

- **What your plan covers.** The footer and reports separate metered cost (`COST`) from the estimated API price of work covered by a plan (`PLAN`). The dashboard shows both parts of a mixed total. The Agents tab keeps `on plan` next to a fully covered total even at 40 columns.
- **Translations count.** Their tokens and cost are part of the session's totals, and Agents lists them as Translator. This needs Translator from this release or later. The separate section “Translator reported usage” is gone, and receipts of earlier versions are no longer read.
- New work of background runs and Swarm agents counts after you restart Pi. A report that arrives twice counts once.
- Kimi K3.2 Flash on a plan shows what it would cost at API prices. New prices of a provider apply at once instead of leaving estimates at the old ones.
- **Smaller sessions.** Metrics writes about a tenth of what it did: 12 MB instead of 145 over 289 real sessions. Existing sessions still open, with their speeds calculated by the new rule. An earlier version of Pi Metrics cannot read the new timings.

### Shared by the Orbit plugins

- **Settings at every window size.** `/metrics settings` and `/metrics help` fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used `/metrics update`, `pi update` or `pi install` with a version. `/metrics update` also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. In Orbit in Pi, `update.check` now looks for a newer bundle; it did nothing there before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Metrics is installed on its own and in Orbit in Pi, `/metrics uninstall` removes only the copy in use and leaves settings and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **After a Rex restart.** An open `/metrics pane` dashboard returns in place when you resume the same Pi session in its original pane. Pi leaves a shell you have started using alone.
- **Rex panes.** A pane opens about 60 ms sooner, and beside Pi even if you moved an earlier one to another tab. Closing panes while Rex quits no longer starts a second Rex server that takes over your sessions.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.
- **Quitting Pi.** Pi waits up to two seconds for all Orbit plugins to stop, even if `rex` no longer answers. Before, an open dashboard pane could keep it for 20 seconds and more.

## 0.1.0 — 2026-12-24

### Added

- `/metrics summary` shows the same report as `/metrics`. Tab now suggests `summary`, `accounts`, pane and footer options, and setting names.

### Changed

- Each dashboard tab starts with its key figures. Related values line up in columns below, side by side on wide screens. Words and symbols replace most abbreviations and color cues.
- `/metrics help` shows the arguments each subcommand accepts. An unknown subcommand is named in the reply. Outside the interactive terminal, `/metrics settings` lists the current values.
- For a child session, the token total now sums input, output and cache tokens. `API-eq` identifies estimates for providers Pi recognizes as subscriptions.
- `/metrics details` clarifies that child usage in top-level tool reports already counts toward native totals.

### Fixed

- Reopening a session no longer counts a subagent twice when its ID or step differs from the name or position in the saved result. Reusing a tool-call ID in a later reply no longer merges two workers.
- A continued child’s session file no longer adds earlier runs to the latest one. If a tool and a linked run report the same usage for that child, the footer flags the possible overlap instead of adding it twice.
- A `pi -p` run now accounts for large child files before it starts and before it exits, so the parent neither pays for old work nor misses the last reply.
- A resumed session shows which model answered and which thinking level the provider received.
- When call IDs repeat, Codemode restores each script and nested call with its own name, arguments, timings and cost.
- Context shows edits in the middle of a request. It distinguishes hook messages from saved messages of the same length and matches each saved copy only once.
- Context keeps the selected item when token counts reorder categories. Folding a category with Left selects that category rather than its neighbor.
- Inspector search accepts phrases with spaces. Backspace removes a whole emoji or accented letter.
- The dashboard follows Pi’s light or dark theme, with stronger contrast for text and figures. Press `t` to switch manually.
- Outside Rex, the dashboard covers the full terminal width so chat text no longer shows at the edges. It stays inside the pane even during very narrow resizes.
- Model settings, request status and message roles stay on one dashboard line even if they contain line breaks or terminal controls.
- Agents with long IDs open in the Rex pane. If Rex cannot close the pane, `/metrics pane close` reports the failure and lets you retry.
- If another Pi updates the package, an open Pi session keeps using the matching version of its dashboard.

## 0.0.32 — 2026-12-22

### Fixed

- **GRAND no longer loses a child’s cost when Pi warms the cache.** If a nested or parallel tool reports usage that might already be in the native total, Metrics flags the overlap and shows the child separately instead of adding it twice.
- **Subscription estimates are now marked `API-eq` even when Pi already supplied a catalog price.** The footer, dashboard, details and print summary identify the estimated share of mixed totals. Provider-reported prices, including zero, still take precedence. Claude subscription access through Pi draws on paid extra usage.
- **Reopening an OpenAI or Codex session restores nested child usage that used to disappear.** The same tool IDs now work for live child reports and SDK bridges. When a later turn reuses an ID, each child counts separately and the Inspector shows only that turn’s results.
- **Continuing a child session no longer brings its old bill into GRAND.** SDK bridges count each invocation’s own requests. Two shell runs of the same session no longer overwrite one another, and clearing old local records no longer reduces a saved total.
- Cache savings now compare the same branch’s prompt costs with and without caching. A cold write can mean a net loss: writing 100,000 tokens for one hour and reading them once at Claude Sonnet rates can cost $0.63 rather than $0.60. Metrics shows the $0.03 loss.
- Forking before a prompt keeps the previous answer’s timing instead of showing an interrupted activity. This also applies to old forks with an empty start marker.
- The trajectory restores timings for all recorded steps, not just the last eight. Cache misses, model changes and failures mark the step they belong to; missing timings no longer look like zeroes.
- An open Rex pane now picks up final timings after a tool starts, along with changes to the response model, price source and pricing tier. Folding an agent hides its entire subtree.
- The context view no longer calls an unchanged prefix cached without a reported cache read. Compaction and context edits replace stale content immediately.
- Quota details show how much the account’s remaining quota fell between readings, not how much this session used. The footer no longer substitutes another model’s limit.
- Child EFF TPS now accounts for the share of reasoning before the first observed token. A one-millisecond shift around halfway no longer switches between counting all reasoning and none.
- Codemode keeps parallel calls aligned after a restart and separates model usage from nested tool usage. For older runs, missing offsets are marked unknown and combined usage is labeled as including tools.
- Updating or uninstalling could undo package changes that another Pi session made while a question was open or npm was running. Those changes are now kept. If the registration of Pi Metrics itself changed meanwhile, the command asks you to run it again.

### Changed

- Recording a normal request no longer makes Pi walk the entire session twice. Metrics uses the last reported context count and estimates only newly added messages until the next reply.
- The sample setting now reflects the size of rate and character-count data: roughly 25–35 KB per minute of continuous streaming, not 1 KB. Sampling stays off by default.

## 0.0.31 — 2026-12-22

### Added

- **You can see that a model is thinking.** Pi's working indicator then shows a pulsing glyph and a word that changes every five seconds, such as `✻ Connecting the dots…`, instead of `⠋ Working`. It works for every model, also for those that send nothing while they think. After 10 and after 45 seconds the words are ones for longer thinking. `/metrics set thinking.words <word, word, …>` uses your own words, and `/metrics set thinking.indicator off` keeps Pi's indicator. No request changes.

### Fixed

- **EFF TPS no longer overstates the speed of models that send a summary after thinking**, including Claude Opus 5.6 and Sonnet 5.6. For all models, Pi Metrics estimates how much reasoning finished before the first visible token from the share of thinking time that had elapsed, then excludes it from the streaming rate. This also applies to agents using the bundled SDK bridge. Earlier records keep their rates.

## 0.0.30 — 2026-12-22

### Fixed

- Dashboard rows with `⚡` were one column too wide for each: every Inspector row of a turn with injected context, and the marker axis under the Trajectory chart. The dashboard now measures pictographs as Pi does.
- Aborted and failed steps are marked `!` on the Trajectory axis, so markers stay under their bars.

## 0.0.29 — 2026-12-22

### Highlights

- **A `pi -p` run charges its parent only for new work.** Continuing or forking a session no longer adds its entire history to the footer. Multiple runs of the same session add up, and agents started through an extension’s subagent tool count only once.
- Sessions with unpriced models such as local llama.cpp models open faster. Pi Metrics no longer searches the entire model registry for every reply.

### Fixed

- A `pi -p` run shows with its cost so far within 3 s, also while the command that started it still runs. It used to appear when that command ended.
- A fork keeps the `pi -p` runs of the history it copied in its cost, as it does the copied replies.
- The agent tree omits background tasks saved as agents by 0.0.24 and earlier, along with runs that ended without making a request.
- Estimated costs of child agents count as `API-eq`, like the session's own.

## 0.0.28 — 2026-12-22

### Fixed

- **Pi keeps the prompt cache warm again while you are idle.** Pi Metrics recorded each turn from Pi's `turn_end` event. While any extension handles that event, Pi stops refreshing the prompt cache between runs as soon as the conversation holds a compaction or an extension's message, without saying so ([earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956)). The next prompt after five idle minutes then paid for the whole context again. Turns are now read from the session once Pi has stored them, and `createAgentMetricsBridge` does the same in child sessions. Records keep their content.

## 0.0.27 — 2026-12-18

### Fixed

- The footer and reports keep the API-equivalent share of mixed costs. Fallback pricing understands Pi's provider, model and price records.
- The dashboard receives live context counts and uses the selected model's compaction reserve. Quota shows three decimals and preserves cumulative use across refills.
- Startup observations survive reversed extension order. Local child runs stop showing as active after a crash, and closed Rex panes leave the shared layout.

## 0.0.26 — 2026-12-17

### Highlights

- **CTX shows what the provider counted.** After a prompt was sent, CTX rose by Pi's characters/4 estimate of everything the provider had not counted yet and fell back once the reply came. It now shows the context the provider reported: the last reply's usage and, while a request streams, the count the provider reports for it (Anthropic and Google with the response, Antigravity with `usage_update`). Pi's estimate of what is not counted yet follows as `+≈N`, and a CTX no reply has counted yet is marked `≈`.
- **`pi -p` runs count.** A `pi -p` that an agent starts through Pi's bash tool reports the usage its providers reported to the session that started it: it shows as a subagent (`pi -p · <model>`), its spend joins the children total (`COST $x (+$y)`), and it still counts after a restart.
- **Account quota.** The footer shows the quota left for the current model, for example `QUOTA 5h 75.000% · wk 50.000%`. `/metrics` and `/metrics details` list each account’s quota windows, reset times and changes between readings. Pi Antigravity 0.0.16 and later provide the readings.
- **Release notes after every update.** Pi shows Pi Metrics' release notes at the first start after an update, like its own "What's New", also when the update pinned a new version; `/metrics update` lists what changed since the installed release before it asks.

### Notes

- New session entries, identifiers and numbers only: `orbit.pi-metrics.linked.v1` (a finished `pi -p` run), `orbit.pi-metrics.quota.v1` (a quota report) and `orbit.lifecycle.changelog.v1` (release notes Pi skipped, shown once, never part of the model's context). `pi -p` runs keep their records in `~/.pi/agent/pi-metrics/children/`; folders nobody wrote to for two weeks are removed.
- The capabilities announcement lists `orbit.pi-metrics.quota.v1`.

## 0.0.25 — 2026-12-17

### Changed

- `/metrics uninstall` stops the package's processes first, then unregisters it and stops when Pi could not record that; it also detaches the footer and its listeners when no reload follows (a package loaded with `-e`). It waits until Pi is idle and changes nothing when `settings.json` is read-only.
- **One strip of panes beside Pi in Rex.** The dashboard pane joins the strip that Pi Background Task's and Pi Antigravity's panes form instead of splitting Pi's pane again, and the three packages change the layout one at a time. `/metrics pane ratio` resizes the split between Pi and that strip, which failed once another pane shared its side.

### Fixed

- The footer never renders a row wider than the terminal: at some widths Pi stopped with "Rendered line exceeds terminal width" and wrote a crash log holding the screen.
- Pi no longer crashes when the startup announcement, the update check or a dashboard resync finishes after `/new`, `/resume`, `/fork` or `/reload`.
- Outside Rex, the open dashboard overlay no longer blocks `/metrics pane close`, uninstall or child-session polling; a disposed dashboard never opens a pane; Pi waits for Rex to close the pane when it exits.
- The dashboard understands keys as Pi sends them with the Kitty keyboard protocol (Escape, Enter, Tab, Ctrl+C), takes clicks and the wheel in fullscreen mode, and keeps escape sequences whole in the Rex pane, where a keypad key used to quit it.
- Costs: text-only output on image-capable models is no longer billed at image rates; replies that declare usage parts (Antigravity) are priced by each part's upstream rates everywhere, including the persisted records and child sessions; a child counted from tool details is not counted again through its session file; multi-account `google-sub-<n>` and `kimi` channels keep API-equivalent pricing.
- The inspector shows the system prompt and tool categories again, and only the current session.
- `/metrics UPDATE` (any letter case) updates instead of uninstalling; setting changes re-read `config.json` and never bring back account channels Pi Models moved.
- The child-session tailer reads only Pi session files, in bounded steps.
- Background task lists (Pi Background Task's `task_status`) no longer appear as phantom agents.
- The dashboard follows `/model` and the idle state at once.
- One failed save at shutdown no longer skips the other checkpoints.
- The dashboard socket checks its frames, limits its clients and survives a replaced session.
- `/metrics accounts` points to Pi's `/login`: Pi Models 0.0.8 has no `/models` command.
- The update check reads npm 12's answer, uses Pi's `npmCommand` setting and runs at most once a day, also when it fails.
- A cost the provider reported itself, $0 included, is kept instead of being replaced by a catalog estimate.
- An activity ends also when its settled entry cannot be saved, so the next prompt is no longer merged into it.
- The update check no longer writes its record back after `/metrics uninstall` removed the data folder, and keeps the record's other fields as they are.
- After `/metrics uninstall` of a package loaded with `-e`, Pi Metrics records nothing more, puts no footer back in a new session and ignores its shortcuts.
- A `config.json` that cannot be parsed is reported and left as it is: a settings change no longer replaces it with defaults.
- A provider-reported $0 stays $0 in the live totals and in totals restored from the session too, and agents report no usage for a placeholder turn.
- In the Rex pane, the details of a Codemode run that made no tool call load again instead of staying "loading".
- Tools that are not agent tools (a file list, a product search) no longer show phantom agents or add child spend; an item counts when it reports a usage object or a session.
- After `/metrics uninstall` of a package loaded with `-e`, `/metrics` only says so; `/metrics uninstall` warns when `config.json` cannot be read, since it is deleted with any account channels it holds.
- The Main Session node shows the live TTFT and speed while a reply streams.
- Home and End (`g` and `G`) select the first and last item in the Inspector, Codemode, Agents and Context tabs also when every item is in the live window.
- The child-session tailer follows only this session's children: files outside this session's folder, and sessions that name another parent, are not read.
- A child reported with `pi.appendUsage()` while its tool ran and again in the tool's details counts once.
- Pi Models' Kimi accounts are priced at Kimi Coding's rates, also after the accounts were removed; a $0 reply of a free or local provider stays $0 even when it declares parts; a child session's hook-made summaries are priced with their own model.
- After `/tree`, a child invocation still running on the earlier branch cannot attach its late completion to the new one.
- The dashboard: a delayed live tick no longer overwrites a settled state, a pane that stops reading is disconnected, a pane whose client never connects is closed after 15 seconds, an inspection too large to send arrives empty, and a request without an answer stops loading after 15 seconds.
- The dashboard shortcut closes the overlay it opened.
- Up to 1024 child sessions are followed (was 256).
- The README no longer lists `/metrics ui`, `/metrics open` and `/metrics close`, which never reached the pane; use `/metrics pane`.
- `/metrics update` uses Pi's `npmCommand` setting.
- Cost priced at API-equivalent rates (subscription and Antigravity turns) is marked `API-eq` in the footer and the reports: it is an estimate, not a charge.
- The By Model rows add up to the session total: usage outside replies (cache warm-ups, a tool's own model calls, compactions) gets the row of its model, or one for usage that names none. A compaction under a subscription model, and a child agent's request in the drawer, show their priced cost instead of $0.
- The cache savings no longer count the cache-write premium as saved, image-only models keep their price, and a model registered after a lookup missed is priced.
- Compaction wall time shows in the Overview's split; a one-block context injection is no longer taken for a persisted message of the same role; a child whose `sessionFile` is null keeps its `sessionPath`.
- CJK text and emoji split across socket reads reach the Rex pane whole.
- The README names the keys the dashboard has (`+`/`-` zoom, `Esc` closes a detail, `q` the dashboard), the current throughput basis and the `orbit.pi-metrics.child.v1` entry, and no longer names a version that went stale.

## 0.0.24 — 2026-12-13

### Changed

- Documentation update only. No settings or session changes are needed.

## 0.0.23 — 2026-12-13

### Added

- A reply that combined several models, such as an Antigravity orchestrator turn with planner and executor steps, can split its exact usage into `orbitUsage.parts`. Each part is priced with its own model and fills its own per-model row, while the reply counts once in the totals; parts that do not add up to the reply's usage are ignored.
- Every turn, step and event of a long session can now be read in the dashboard. Moving past the oldest one shown (↑ past the first turn in the Inspector, ← past the first step or ↓ past the oldest event in the Trajectory tab) loads the previous page of up to 1,000 from Pi Metrics, Home jumps to the very first and End returns to the live view; the pane keeps at most the live window and one older page per list. The trajectory chart scrolls to the selected step.
- Codemode runs older than the latest 64 can be read in the Codemode tab: [ past the first run shown, or Home, rebuilds the previous 64 from their tool results in the session, with their nested calls and model calls, and End returns to the live runs. Run numbers count from the first run of the session.

### Changed

- The agent tree and the unattributed child totals now update in place as child observations arrive. Each child step costs the same work at any session size, instead of rebuilding the tree from every observation; the tree is rebuilt only when an agent appears, moves under another parent or another source starts feeding it. The footer's active-agent count and latest agent no longer scan the observations either.

### Fixed

- Trajectory events older than the latest 500 were dropped from memory; every event is kept now and can be paged in.

## 0.0.22 — 2026-12-12

### Added

- System messages on the branch appear in the Inspector as harness turns: the turn list says which sections and tools they change, and the reader shows each section they set or remove and the tools they add or remove.
- Pi Metrics announces the observation contracts it accepts on `orbit.pi-metrics.capabilities` when a session starts and whenever an extension asks on `orbit.pi-metrics.capabilities.request`, so producers such as Pi Antigravity no longer have to read Pi Metrics' installed source to choose a contract.
- `--metrics-summary` and the `summary.print` setting end a print (`-p`) or JSON run with a two-line summary on stderr: requests, mean TTFT, effective TPS, tokens, cost (with child agents) and cache hit rate. Stdout keeps only the run's own output.
- The dashboard's model panel shows the input the model accepts (text, image), the thinking levels Pi offers for it and its request limits (request size, images per message and per request).
- The Inspector keeps, for each of the latest 200 responses, the harness context injected into its request without being saved (up to 8 sections of 4,000 characters), so earlier turns show what their request carried; before, only the latest turn did.

### Changed

- An assistant message can declare its usage as `exact` or `synthetic` with `orbitUsage: { contract: "orbit.pi-metrics.usage.v1", kind }`; synthetic usage is never billed. The former shape check for Antigravity placeholders now applies only to unmarked messages written before the marker existed.
- Pi Metrics writes far less to the session: one record per request and an activity summary when an activity starts and when it settles. It no longer writes `request_start`, `first_observation`, `tool_start`, `tool_end` or a provisional checkpoint per response (a checkpoint is written only when Pi shuts down between a response and its turn end); running revisions of other agents' observations stay in memory and only final ones are saved, except those still running at shutdown. Rate samples are saved only with the new `recording.samples` setting. Sessions written by earlier versions restore exactly as before. A response cut off by a crash now restores as interrupted with unknown timing.

### Fixed

- The footer's COST now adds the cost of child agents that Pi's native totals do not include (Swarm workers, subagent results without native usage), as `$native (+$child)`. The footer supported this but never received the child cost.
- A tool result's usage is no longer priced with the session's model. When a codemode script or another tool reported usage without a cost (for example `models.classify` on a free classifier) in a session on a subscription or Antigravity model, its tokens were billed at that model's API rates; they now keep the cost the tool reported unless the tool names its own provider and model.
- Child agents that report tokens without a cost (subagent results, orchestration details, v2 observations, stored delegations) are priced at API-equivalent rates when they name a subscription or Antigravity model, the same way native usage is priced, so GRAND totals no longer show $0 for them.
- Subagents and orchestration tools called from inside codemode (every tool in codemode-only sessions) are now finalized and counted once at their final usage. Their live entries used to stay `running` forever with the first partial cost, and they disappeared after a restore because Pi keeps no nested results; their children are now saved as one `orbit.pi-metrics.child.v1` entry.
- The context breakdown follows the system messages Pi 1.9 records during a conversation: sections they replace or remove, sections they add (for example `rex_terminal` or a skill list loaded later) and the tools they add or remove. Before, only the first system message counted, so removed sections stayed in the breakdown and later sections and tools were missing.
- Uninstalling no longer touches `enabledModels` (Pi Metrics registers no providers any more), and the shared package lifecycle only ever rewrites the global `enabledModels`, never a project's list.
- Codemode kept the full arguments of every nested call (a whole file being written, for example) and the full script of its last 64 runs in memory. It now keeps up to 4 KB of each call's arguments and 16 KB of a script, start and end, and notes how much it left out.
- Live Codemode updates now send only active runs instead of resending the last 64 runs and all their calls. The dashboard merges updates by call ID.
- The dashboard applied every update by copying all turns and trajectory points, so a long session slowed the Rex pane and the overlay down quadratically. Updates now append in place, and the dashboard keeps the latest 1,000 turns, steps and events (its totals still cover the whole session). The Inspector selection and the trajectory cursor stay on their item when older ones leave.
- A Rex pane that fell behind received a full snapshot every time its buffer drained, and a snapshot larger than 256 KiB put it behind again at once, so a long session could keep resending snapshots. The pane now gets one snapshot once it has caught up, at most once a second, and updates keep flowing while that snapshot drains.
- Every tool turn with an orchestration result (workflow, swarm, subagent and the like) was taken into the agent tree twice, once from the session and again at the end of the turn, so the tree was rebuilt and sent twice; checking parent links also walked each agent's whole ancestry. Each result now counts once, and the check visits each agent once.
- Closing or toggling the dashboard while its Rex pane was still opening could leave the new pane and its server running while Pi Metrics considered it closed. Opening, closing and toggling now run one at a time, in the order they were asked for.
- When Pi runs as a Bun single-file binary, the Rex pane was started with Pi's own executable, which cannot run the TypeScript dashboard client. The pane now runs on the first `node` on PATH in that case, and the dashboard opens as an overlay when there is none.
- A compaction or branch summary written by an extension, whose model Pi Metrics cannot know, was priced with the session's model when it reported tokens without a cost. Pi's own summaries are still priced with the selected model, since Pi summarizes with it; an extension's summary is priced only when its details name the provider and model.

### Removed

- Account channels and `/metrics accounts list|edit|import` (with the `accounts.enabled` setting) moved to Pi Models, which registers the channels and lists them with `/models accounts`. `/metrics accounts` now points there. Channels left in `~/.pi/agent/pi-metrics/config.json` are kept for Pi Models to move on its first start, and Pi Metrics mentions them at start until then.
- `createSocketMetricsEmitter` and `PI_METRICS_BRIDGE_SOCK`: nothing in Pi Metrics listened on that socket, so cross-process children could not reach the parent through it. Child sessions still report through tool details and the child-session tailer, and in-process SDK children through `createAgentMetricsBridge` and `createAgentMetricsBridgeV2`.

## 0.0.21 — 2026-12-11

Fixes `/metrics pane <subcommand>` routing and session-switch reuse in `LazyRexBridge`.

### Fixed

- **`/metrics pane <subcommand>` and dashboard shortcut**: fixed the command-matching regex in `LazyRexBridge.handleCommand()` (`/^pane(?:\s|$)/`), which prevented `/metrics pane open|close|toggle|side|ratio` and the dashboard shortcut from dispatching in 0.0.20.
- **Pane reuse after `/new` or `/resume`**: replaced the sticky disposal flag in `LazyRexBridge` with a generation counter so `session_shutdown` followed by a new `session_start` cleanly recreates the bridge on demand.

## 0.0.20 — 2026-12-11

Speeds up Pi startup by lazily loading the Rex dashboard/bridge, management commands, package lifecycle, and legacy account channels on demand.

### Changed

- Load Rex dashboard/bridge modules, `/metrics` management commands, package lifecycle, and legacy account registration lazily on demand instead of at extension startup, cutting cold startup latency.

## 0.0.19 — 2026-12-10

Adds API-equivalent billing for Pi 1.9.0's official Google AI Ultra subscription and fixes `<codemode>` context attribution and `promptCache` TTL units.

### Added

- **Google AI Ultra official subscription billing (`google-ai-ultra` / `google-interactions`)**: Pi 1.9.0's official Google AI Ultra subscription models report zero provider cost; Pi Metrics now recognizes `google-ai-ultra` (and any zero-priced registered OAuth subscription provider) as subscription usage (`(sub)` / `SUB`), computes exact API-equivalent USD costs, per-model rows, and cache savings/waste against Pi's canonical `google` catalog rates — while continuing to never reprice intentionally free local models (`llama.cpp`, `ollama`, `:free`).

### Changed

- Account channels (`accounts.ts`) honor Pi's `RefreshModelsContext.stored` alongside `models-store.json`, preserve upstream `thinkingLevelMap`, `label`, and `rank` verbatim, and give a clear pointer to Pi's native `/login google-ai-ultra` if `base: "google-ai-ultra"` is entered in `accounts.channels`.
- Standardized Pi package catalog metadata (`homepage`, `bugs`, `repository.url`, `keywords`, and a summary length within the npm/catalog truncation limit in `package.json`) and added package badges to both READMEs.

### Fixed

- **Pi 1.9.0 `<codemode>` system prompt section classification**: Context breakdown now files Pi 1.9.0's `codemode` (and `mcp_servers`) system prompt sections under `Tool & Codemode Definitions` (`tool_defs`) instead of misclassifying them as `Harness-Injected Context`.
- **`promptCache` seconds-vs-milliseconds conversion**: Pi's `model.promptCache.short` and `long` values are in seconds (e.g. `300` / `3600`), not milliseconds; `promptCacheTtls()` and `activeCacheTtlMs()` now multiply seconds by `1000` (preserving legacy `shortTtlMs`/`longTtlMs` in ms), fixing both the Dashboard `CacheTTL` display (`5m/1h` instead of `300ms/3.6s`) and false `idle_ttl` cache-miss classifications on turns separated by more than 0.3 seconds.

### Upgrading from 0.0.18

- Run `pi update npm:@orbit-labs-ai/pi-metrics` or `/metrics update`, then `/reload`.

## 0.0.18 — 2026-12-08

The dashboard pane opens when Pi Metrics is installed from npm.

### Fixed

- Inside Rex, `/metrics pane` and the dashboard shortcut opened a pane with a Node error instead of the dashboard whenever Pi Metrics came from npm: Node does not strip TypeScript types for files under `node_modules`, and the pane client ran from there. The client's four modules are now copied into the dashboard's private temporary directory, which closing the dashboard removes, and run from there. A source checkout still runs in place.

### Upgrading from 0.0.17

- Run `pi update npm:@orbit-labs-ai/pi-metrics`, then `/reload`.

## 0.0.17 — 2026-12-08

EFF TPS counts only output decoded inside the streaming window, so short answers after hidden reasoning no longer show impossible rates.

### Added

- Agent observations (contracts v1 and v2) accept an optional `reasoningStreamed` field: `false` tells Pi Metrics the reported reasoning was decoded before the first token, so the agent's EFF TPS leaves it out. The bundled SDK bridges report it. Send it only to Pi Metrics 0.0.17 or later; earlier versions reject observations with fields they do not know.

### Changed

- `/metrics` states that EFF TPS divides decoded output by the streaming window.

### Fixed

- **EFF TPS excludes reasoning the provider never streamed.** Time spent reasoning before the first visible token belongs to TTFT. If the only output was hidden reasoning, no rate is shown (`hidden-output-only`). Pi Metrics recomputes rates for runs saved by 0.0.16 and earlier when you reopen a session.
- A single chunk arriving less than 25 ms before the request completes no longer produces a rate from that near-zero window, whatever the chunk kind (before, only a single tool-call chunk was caught). The provider's own stream timing is used when it covers at least 25 ms; otherwise the request has no rate.
- When the dashboard socket failed to listen, the dashboard server stayed subscribed to session updates.
- `npm run bench` can again compare versions with different module lists and reports median timings for short tasks.

### Upgrading from 0.0.16

- Run `pi update npm:@orbit-labs-ai/pi-metrics`, then `/reload`. Stored records need no migration.

## 0.0.16 — 2026-12-07

`/metrics uninstall` takes the account channels out of Pi at once.

### Fixed

- Pi keeps a provider registered until it restarts, so after `/metrics uninstall` the account channels stayed in `/model` and `/login`, and the built-in providers they mirror kept their "(built-in, unused)" names. Uninstall now unregisters every provider Pi Metrics registered: channels, renamed built-ins and labels.
- The uninstall confirmation names the removed models as `<channel>/*` for every channel (it showed `/*` after the last one only).
- The guide states that turning the channels off, or removing one with `/metrics accounts edit`, takes full effect after Pi restarts.

## 0.0.15 — 2026-12-07

### Added

- **One settings model for every switch (`settings.ts`, `commands.ts`)**: `/metrics settings` opens Pi's settings list, `/metrics set <key> <value>` changes a value and `/metrics reset <key>|all` restores defaults. Keys follow one `<group>.<name>` scheme — `footer.enabled`, `footer.collapsed`, `pane.side`, `pane.ratio`, `keys.footer`, `keys.dashboard`, `accounts.enabled`, `update.check` — and only changed values are stored, in `~/.pi/agent/pi-metrics/config.json`. Changes apply to the running session at once (shortcuts and channels after `/reload`), and `/metrics pane side|ratio` choices are remembered.
- **Account channels (`accounts.ts`)**, merged from the former `~/.pi/agent/extensions/model-accounts.ts`: `<company>-<sub|api>-<n>` provider ids mirror a built-in provider with a single sign-in method, so several accounts of one provider, or a subscription and an API key, work side by side. `/metrics accounts` lists them, `edit` changes them as JSON and `import` moves the old extension's channels into the settings and deletes the file. `sub` channels bill as subscription usage.
- **Package lifecycle (`package-lifecycle.ts`)**: `/metrics update` updates in place through Pi's package manager and reloads; `update.check` looks for a release once a day. `/metrics uninstall` removes the registration, `~/.pi/agent/pi-metrics/` and the channels' models in `enabledModels`, then reloads. The installed version is recorded in `state.json`.
- `/metrics help`, and completion of subcommands, setting keys and values (a complete word is no longer offered again, so Enter runs it).

### Changed

- **Platform-aware shortcuts (`keys.ts`)**: macOS defaults to ⌃⇧M (footer) and ⌃⇧B (dashboard), because Option types characters in macOS terminals and Pi keeps Ctrl+Shift+D for its debug log; Linux and Windows keep Alt+M and Alt+Shift+M. Every hint uses the platform's notation, and both shortcuts can be changed or turned off.
- Pi Metrics recognizes sessions from Pi Antigravity 0.0.3 and earlier versions alike.

### Fixed

- If a provider delivers a buffered tool call in a single `toolcall_delta` less than 25 ms before the reply ends, Pi Metrics uses `message.providerTiming` for stream duration and, if it falls within the response, TTFT. Without a reliable duration the rate is unavailable (`unknown-stream-duration`) rather than inflated.
- Pi Metrics recognizes older Antigravity providers and the `gemini-flash-worker-agy` executor alias. Billed `toolUse` turns are no longer mistaken for synthetic tool usage.

### Upgrading from 0.0.14

- Run `pi update npm:@orbit-labs-ai/pi-metrics`, then `/reload`.
- If you used `~/.pi/agent/extensions/model-accounts.ts`, run `/metrics accounts import`. Until then Pi Metrics registers no channels of its own, so no provider is registered twice.
- On macOS the footer and dashboard shortcuts are now ⌃⇧M and ⌃⇧B; `/metrics set keys.footer <shortcut>` and `keys.dashboard` choose others.

## 0.0.14 — 2026-12-06

### Added

- **Live Rex side-pane & 6-tab interactive dashboard (`dashboard-protocol.ts`, `dashboard-render.ts`, `rex-pane.ts`, `rex-bridge.ts`)**: open via `/metrics pane` (aliases `/metrics ui`, `/metrics open`, `/metrics close`, and shortcut `Alt+Shift+M`), supporting `open|close|toggle|focus|ratio <20-70>|side <right|left|below>`. Runs a zero-dependency Node TUI client over an owner-only (`0700`/`0600`) Unix domain socket with alt-screen synchronized output (`?2026h`), SGR mouse & keyboard navigation, dark/light theme toggle (`t`), zero-orphan teardown, and a non-Rex interactive TUI overlay fallback. Strictly blocked in print (`-p`), JSON, RPC, ACP (`pi-acp`), and subagent child processes (`PI_SUBAGENT_*`), with zero idle overhead when closed.
- **Six live dashboard & inspection tabs**:
  - **Overview (`1`)**: active model parameters (`provider`, `model`, `responseModel`, context window, max tokens, thinking level/budget, `(sub)` subscription badge, pricing rates and tier), Grand vs. Native + Unattributed Child + separate Translator billing, cache savings/waste/health diagnostics, TTFT/TPOT/EFF/OBS TPS, wall-time split, context meter, per-model breakdown, and HTTP retries.
  - **Agents (`2`)**: unified multi-agent rollup across all seven orchestration modes (**Workflow**, **Ultra**, **Swarm**, **Boost**, **Teamwork**, **Orchestrator**, **Subagent**) plus **Main**, **Codemode**, and **Translator**, with an aligned mode summary matrix, acyclic parent/child hierarchy tree, nullable `exitCode`, and lazy per-agent request inspection.
  - **Context (`3`)**: multi-category segmented context occupancy bar with auto-compaction threshold and cached-prefix boundary, ranked breakdown across 10 categories (System Prompt, Project Rules/Instructions, Skills, Tools/Codemode, Harness Injections, User/Assistant/Thinking/Tool Messages, Compaction Summary), deferred/unloaded resources, and `Enter` jump directly into the Inspector.
  - **Inspector (`4`)**: split master-detail / drill-down reader with 8 filters and `/` live search to lazily inspect the full text of every conversation turn, Pi `SystemMessage.sections`, harness-injected `custom` / `rex_terminal` blocks, ephemeral `context`-hook injections, and foldable thinking/tool blocks—without persisting prompt or message text into metrics session entries.
  - **Trajectory (`5`)**: live agent tree strip, stacked CacheRead/Fresh/CacheWrite turn chart with compaction/retry/model-switch/error/cache-warm markers and cursor tooltip, Cost/TTFT/TPS sparklines, and live chronological event log.
  - **Codemode (`6`)**: live and peak concurrency, parallelism speedup (`work/wall`), execution switcher (`[`/`]`), zoomable (`1×`/`2×`/`4×`) overlapping Gantt waterfall for concurrent async `tools.*` calls and nested `modelCall` invocations (`models.classify`, `models.generateImages`, etc.), combined model usage/cost, and span inspector.
- **Multi-agent v2 billing & async child tailing (`agents.ts`, `agent-bridge.ts`, `translator.ts`)**: added additive numeric-only `orbit.pi-metrics.agent.v2` (`AGENT_EVENT_V2`) and `createAgentMetricsBridgeV2` (full input/output/reasoning/imageOutput/cacheRead/cacheWrite/cacheWrite1h/costUsd/context/mode/hierarchy), strictly opt-in `createSocketMetricsEmitter` (`PI_METRICS_BRIDGE_SOCK`), generalized `extractOrchestrationRecords` across all 7 orchestration modes, opt-in async byte-offset `ChildSessionTailer`, `MultiAgentRollup` (exact unattributed child accounting with zero double-counting), and incremental `TranslatorLedger`.
- `npm run bench` compares the working tree with a Git ref you choose via `BENCH_BASE_REF` and checks that the results agree.

### Changed

- Pi Metrics processes new entries instead of rescanning the whole session on every turn. It reuses model prices and footer layouts, and saves one `codemode_summary` per run.
- The npm package includes the dashboard and its Rex pane without adding runtime dependencies.

### Fixed

- **Pi 1.5–1.8 usage, billing & branch accuracy**: `snapshotUsage` preserves Pi 1.8 `imageOutput <= output` (while keeping `cost.totalFromProvider` excluded from persisted v2 records and classifying provider-billed vs. catalog-estimated cost); `parseTranslatorReceipt` accepts optional Pi 1.5+ `cost.totalFromProvider: boolean` and Pi 1.8 `imageOutput <= output` instead of rejecting valid receipts; `sessionTotals` resolves `(provider, model)` along `entry.parentId` across sibling branches and prices zero-cost `toolResult` entries; `getCostCatalog` covers `classifier`/`image` models, `compat.allowedFallbackModels`, and multi-account channels.
- **Subagent & multi-agent accounting edge cases**: `subagentUsage` accepts `exitCode: number | null` (aborted/signaled Pi 1.8 children) and both scalar and `{ total }` object `usage.cost`; `matchToolResultEntryIds` handles Pi 1.8 `flatMap` index shifts when aligning `toolResults` to entry IDs; `MultiAgentRollup` counts unattributed stock `subagent` and parallel sibling workers without double-counting native `toolResult.usage` or `pi.appendUsage` entries.
- **Cache health diagnostics & subscription display**: `CacheHealthTracker` matches Pi 1.8's 1,024-token noise floor, handles compaction/`cache_warm` resets, tracks cache savings/waste/evictions/TTL expiry/model switches, and labels subscription-billed models with `(sub)`.

### Notes

- Parent measurement schema **2**, agent contract **1** (`orbit.pi-metrics.agent.v1`), delegation contract **1** (`orbit.pi-metrics.delegation.v1`), and Translator receipt contract **1** (`orbit.translator.usage.v1`) remain backward compatible. `orbit.pi-metrics.agent.v2` is strictly additive and opt-in. Existing sessions read without migration.

## 0.0.13 — 2026-12-03

### Changed

- Translator receipts and agent reports now use the same validation rules for numbers and objects. Measurement schemas and settings are unchanged.

### Notes

- Upgrading from 0.0.12 is optional.

## 0.0.12 — 2026-12-02

### Added

- `npm run link-host-types` links the installed Pi SDK and the type packages it ships into `node_modules/`, and a `tsconfig.json` with the type check's options lets an editor or language server check the sources against the real host declarations. Neither ships in the npm package.

### Changed

- Updated the language links and tables in both guides. Measurement schemas and settings are unchanged.

### Notes

- Upgrading from 0.0.11 is optional.

## 0.0.11 — 2026-12-02

### Changed

- Resolve catalog pricing for zero-priced Antigravity/agy bridge models (both ACP and `-p`/stream-json engines) from Pi's model registry using canonical provider preference, model alias and effort-suffix normalization, without pricing intentionally free local models.
- Synthetic tool usage is excluded from charges, session totals and cache hit rates. While a `toolUse` turn waits without reporting usage, the footer and `/metrics` keep the active branch’s last reported hit rate.
- Costs in the summary use consistent formatting.

## 0.0.10 — 2026-11-27

### Changed

- `/metrics` groups observed HTTP 4xx/5xx attempts by status on the active branch using Pi 1.6.1’s `after_provider_response` event. A retry is not a failed turn. Only the status code is saved, never headers or bodies; latency and usage accounting are unchanged. Coverage depends on the transport.

## 0.0.9 — 2026-11-10

### Changed

- Document how metric records relate to Pi 1.5 usage. Pi 1.5 adds the optional boolean `cost.totalFromProvider`: it is true when `cost.total` is the provider's billed cost, and false or absent when `cost.total` is a catalog estimate. Records keep allowlisted numeric usage only and do not copy this flag; read it from the assistant entry that `messageEntryId` names.

### Notes

- Runtime code, measurement schemas and settings are unchanged; upgrading from 0.0.8 is optional.

## 0.0.8 — 2026-10-29

### Changed

- The package's `LICENSE` and the README credit name Orbit Labs as the copyright holder instead of "Orbit Labs contributors", matching the repository license. The MIT terms are unchanged.

### Notes

- Runtime code, measurement schemas and settings are unchanged; upgrading from 0.0.7 is optional.

## 0.0.7 — 2026-10-28

Translator receipt subtotals are shown separately from native session usage.

### Fixed

- Native totals update as Pi records usage, including child usage from top-level tool reports. Subagent details break down that usage without counting it twice. The details distinguish whole-session usage from current activity performance and the current branch’s context and cache hit rate.

### Added

- Show a separate **Translator reported usage** section in `/metrics` and `/metrics details`, reading numeric `orbit.translator.usage.v1` per-attempt receipts across the whole session. Show reported subtotals and provider/model/direction/status breakdowns; leave native footer totals, prompt handling and performance calculations unchanged. Do not show a combined bill: child translation receipts may never reach the parent.
- Validate receipt fields and numeric usage, deduplicate request IDs across branches/resume, exclude conflicting IDs, report ignored data, and never sum legacy Translator outcome aggregates. Missing receipts are unavailable (reporting starts after a compatible Translator upgrade); `usage: null` is unreported, not free. Numeric zero costs are not proof of free requests.

### Changed

- The npm package includes the runtime modules, manifest, bilingual guides and changelogs, and MIT license. It relies on Pi’s own packages and adds no external dependencies.
- Both guides explain how to install a pinned npm version, load it for one run, upgrade a local 0.0.6 copy and uninstall. Existing sessions and schemas are unchanged. Receipts require a compatible version of Translator.

## 0.0.6 — 2026-10-22

The footer and `/metrics` can now show TTFT/TPS for explicitly instrumented child or other agents separately from the parent session, and the collapsed one-line footer leads with the parent TTFT/TPS.

### Added

- Separate, branch-local request TTFT/EFF TPS for explicitly instrumented child/other agents. Add a numeric-only `orbit.pi-metrics.agent.v1` bus/tool-details contract and `createAgentMetricsBridge` for child Pi SDK sessions, with local monotonic clocks, final usage, attribution, validation, persistent deduplication, interruption handling and explicit coverage. No child spawning, provider wrapping, extra model calls or automatic IPC injection.
- Import final usage-only reports from the shipped Pi 1.3.0 `subagent` single/parallel/chain details shape. That tool does not expose request/delta clocks: TTFT/TPS remain unavailable without instrumentation, never inferred from tool wall time. Agent records and details usage never inflate parent performance or Pi-native token/cost totals.
- Show separate agent performance/status as space allows; `/metrics` and details retain all agent identities, model/timing/usage fields, coverage and rejected-event counts.

### Changed

- Make the collapsed one-line footer prioritize parent TTFT/TPS with the same retained/pending/provisional qualifiers as the expanded view. Context warnings, active statuses and attributed agent performance take precedence over optional model/path metadata; details retain hidden values. The expanded row limit, parent request/activity semantics and parent measurement schema 2 remain unchanged.

## 0.0.5 — 2026-10-18

### Changed

- Keep the existing footer symbols while improving spacing and type hierarchy: the working directory is bold and accent-colored, values are bold, and secondary labels stay quieter. Expanded mode is capped at three rows, with active statuses sharing the last row; long paths retain their directory tail and overflow groups show a count rather than adding rows.
- Add a one-row collapsed view, a fullscreen mouse button, `Alt+M`, and `/metrics footer collapse|expand|toggle`. High-context warnings remain visible independently of long model names. Layout changes never stop recording or reclaim another extension's footer.
- Hide only exact known idle states (`LSP: idle` and zero background tasks) by default. Prioritize warning/error status text, preserving unfamiliar statuses and the original extensions' state.
- Add `/metrics details` to inspect/copy all metrics and statuses, including overflow and hidden idle states. Native editor edits are discarded, even on submit; no model request or session entry is created. No font installation, terminal-settings change, measurement/schema change or persistent layout preference is introduced.

## 0.0.4 — 2026-10-14

### Changed

- Simplified the extension's internals without changing what it measures or saves: requests and activities use the same first-arrival tracking code, sums and means use shared helpers, the branch reader finds activity summaries through one small helper and reads the branch's records once when restoring a session or answering `/metrics`, and the footer renders its header, performance and usage rows separately. Saved session entries keep their schema and fields, existing sessions read as before, and the footer and `/metrics` output are unchanged.

### Notes

- Routine patch release. No configuration or session change is needed. To use it, copy the release into a fresh directory and switch the package registration, as the README's **Updates** paragraph describes.

## 0.0.3 — 2026-10-10

### Fixed

- Keep the last valid EFF TPS estimate visible across tool calls, new content, continuation requests and new activities until a new estimate replaces it. A retained value is labeled `last`; pending/incomplete recorded coverage and `/metrics` calculations remain unchanged.
- Restore retained estimates from finalized records on the active branch without treating provisional response checkpoints as final measurements or carrying values into a new session.
- Hide OBS TPS while no positive live estimate exists, including initial waits and silent windows that decay to zero. Resume its real-time display when the rolling rate becomes positive; keep zero/silent samples in session storage.

## 0.0.2 — 2026-10-10

### Fixed

- EFF TPS now estimates decode speed using reported output divided by the time from the first observed token to response completion. Every request's initial wait (TTFT) is excluded, including across tool rounds; OBS TPS remains the separate, real-time rolling estimate.
- Requests without a known positive stream duration show an unavailable EFF TPS instead of falling back to full request time. Reported reasoning is still included once; hidden reasoning and buffering can skew this client-observed estimate.
- Historical request/activity rates are recomputed from stored stream durations where available, without rewriting session history. New records identify the stream-time throughput basis and retain full request durations separately.
- Interrupted activities no longer retain a provisional EFF TPS when Pi shuts down during tool execution. Resumed incomplete activities show an unavailable rate, including previously saved interrupted summaries.

## 0.0.1 — 2026-10-10

### Added

- Theme-aware Pi 1.1.0+ footer with activity TTFT, effective request throughput, a separately labeled approximate observed-stream rate, context/cache information, and Pi-native whole-session usage/cost. Other extensions' status text is preserved; headless sessions record without a footer.
- `/metrics` active-branch summaries and coverage counts, `/metrics footer on|off`, and `--metrics-no-footer`. No extra model calls or prompt transformations.
- Schema 2 request, activity and trace entries in the Pi session, including per-request latency, reasoning accounting, tool timings, timing definitions, capture status, provisional checkpoints and durable assistant IDs.
- Lossless retention of all produced numeric samples in 128-sample batches, including silent waiting periods. First-observation and response-end checkpoints save timing before tools finish. Tool IDs are scoped to requests; parallel/nested tool wall time uses interval unions.
- Bilingual guides for loading, stable-copy installation/updates outside Git, definitions, privacy, failures and removal without deleting session history.

### Changed

- The headline TTFT is now the first observed content of an activity, fixed through tool rounds and automatic continuation loops until `agent_settled`. Individual request TTFT remains recorded separately.
- Completed throughput now divides normalized output by **full request elapsed time**, including the silent pre-delta period. Reported reasoning is already part of output and is never added twice. The old first-visible-delta denominator could exaggerate reasoning-inclusive speed.
- The footer distinguishes `EFF TPS` from `OBS TPS ≈`. Pending or incomplete activity coverage does not display a supposedly final rate. `/metrics` gives explicit covered/recorded request counts.
- Reasoning hidden by the UI still counts; reasoning hidden by the provider contributes through normalized final usage and full request time. Unobservable hidden-token counts/durations remain null. A zero/absent normalized reasoning breakdown does not prove no thinking.
- Removed sample downsampling and the 1,200-sample history cap. Session files and in-memory history grow with full retention; crashes can still lose an unflushed batch or final record. Storage failures are reported and marked incomplete.
- Existing schema 1 entries remain unchanged. Readers recompute eligible request rates from stored full durations; they do not invent legacy activity grouping or recover discarded samples.

### Fixed

- Host dependency lookup supports nested npm layouts and pnpm-style SDK/dependency symlinks, including a symlinked SDK entry.
- Handle late settlement notifications after direct SDK disposal without using an invalid context. Retain partial/interrupted checkpoints rather than presenting them as completed activities.
- Preserve partial measurements on a superseded request and reset sample counters after setup failures.
- Clip the approximate arrival-rate window at request start rather than first arrival, avoiding startup inflation from counting the first chunk over only the time after it arrived.

### Limitations

- These are client-observed metrics, not server first-token/decode timing. Provider-reported usage can be incomplete; hidden internal reasoning cannot be reconstructed. Native whole-session accounting includes auxiliary work, but conversational throughput does not.
