# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

- Only the version number changed to match the bundle.

## 0.1.12 — 2026-12-29

- Only the version number changed to match the bundle.

## 0.1.11 — 2026-12-29

### Accounts

- **`/model` follows sign-ins in other Pi windows.** Sign in to or out of a saved account in one window, and its models appear or go in the others when you open `/model` again, also where `auth.json` is a link. A renewed token no longer rebuilds the whole list of accounts.
- **Two windows that add an account at the same moment no longer lose a sign-in.** The second one tells you. Before, it replaced the first without a word.
- A model list that Pi rejects no longer appears for the other accounts of that provider. Image models from an older saved OpenRouter list work offline as they do in Pi itself.

### Credential guard

- **Secrets stay masked after they change.** Tool results also hide keys and tokens that Pi Models has read between two calls, even if another Pi has replaced or removed them since. Addresses of public token services stay readable.
- Keys and tokens are recognized in the spelling of URLs and JSON too, such as `1%2F%2F…`.
- If `auth.json` cannot be read, the result that is held back names the file to repair.

### Gemini Decision 1

- **An impossible answer is an error, not a result.** This covers a probability, confidence or score out of range and a choice that is missing or unknown.
- Requests at the same moment share one lookup of a key that a command supplies; two lookups at once could leave no usable key. If you remove a key and add it again, it starts without its old cooldown.

### Shared by the Orbit plugins

- **Updates.** The first new session after an update shows what changed since your last version, once, whether you used `pi update` or `pi install` with a version. `update.check` suggests `pi update` for Pi Models or its bundle, but `pi install` with the new version if the current one is pinned. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Models is installed on its own and in Orbit in Pi, uninstalling removes only the copy in use and leaves accounts, sign-ins and settings to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. An account you signed in to again meanwhile stays signed in. On a short screen you can read the question to its end before Enter agrees.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.

## 0.1.0 — 2026-12-24

### Changed

- Pi Models finds and masks credentials in tool results faster, even after many token refreshes.
- When pi.dev does not answer, `/model` now says so for your added accounts too ("Could not refresh …; showing cached models."), once per provider. Pi's own code now fetches their model lists.
- If you answer No to `pi --pi-models-uninstall`, the session goes on as usual. It used to miss sign-ins from other Pi windows and Gemini keys supplied by a command until the next `/reload`.
- The start notice names what a setting accepts when it ignored your value.

### Fixed

- Account and provider names taken from the settings cannot change terminal formatting.
- Damaged model entries in the cache are ignored. If Pi supersedes a catalog write, another waiting account can save the shared list.
- Pi Models reads Pi’s JSON files up to 16 MiB. If the first read of `auth.json` fails or the file is too large, Pi replaces affected tool results with an error. If a later read catches a partially written file, the guard can use the last valid copy.
- A new model-list refresh starts its own request when all callers of the previous one have cancelled.
- Saving a new account keeps unrecognized fields and skipped entries. The legacy Pi Metrics move verifies the destination on disk before clearing the source and leaves invalid or newer formats alone.
- Uninstall checks again before removal if another session changes your accounts, a sign-in or a provider you were asked about. Unrelated edits survive, including in a large `models.json`.
- An invalid account entry cannot replace a built-in provider or Google Decisions. Uninstall no longer claims a built-in login or a login method the account cannot use.
- Gemini Decision 1 masks echoed keys in errors, ignores attempts to override its key header, and respects cancellation during a reply. A payload replacement of `null` and the default endpoint work as before.
- A command-backed Gemini slot no longer reuses an old key after its environment changes or the slot is removed. A late lookup cannot replace a newer one.
- The credential guard now checks tool-result metadata as well as visible text, snapshots dynamic fields, and still masks a value when a map or set already contains its redaction marker. An image containing a literal stored secret is withheld.
- **An error of Gemini Decision 1 could show a stored key in full** if the key contained a line break, for example two keys pasted at once. Such a key is now passed over without being quoted, and the next key is used.
- A new Gemini key takes effect immediately when you replace a rejected key. It no longer inherits the old key’s cooldown of up to 5 minutes.
- A key stored with spaces around it is now also hidden when a tool prints it without them.
- A new account that cannot be saved, because `config.json` has a typo or its folder is read-only, works until Pi exits, and the start notice says why it was not saved.
- `pi --pi-models-uninstall` no longer signs out accounts that a standalone `model-accounts.ts` or `google-decisions.ts` still uses. If `models.json` contains comments, it stays as it is, and the question tells you what to remove from it yourself.
- Accounts that two Pi windows save at the same moment are both kept.
- A sign-in that another Pi window stores just as this one starts now appears here too. On macOS it could go unnoticed until the next one.
- An empty variable in a login's own environment now falls back to Pi's environment, as it does in Pi.

## 0.0.14 — 2026-12-22

### Security

- **The credential guard now checks keys stored in a login’s own environment.** It checks the values used in a key template as well as the complete key when all parts are stored locally. Keys seen before a sign-out or rotation stay protected across `/reload` until Pi exits.
- Keys and other secrets of 16 characters or more are still masked anywhere in tool results. Shorter values are masked only when they stand alone, have at least 8 characters and contain both letters and digits. Other short values are treated as placeholders, so `ollama list` stays readable even if you use `ollama` as a local server key.
- **Gemini Decision 1 refuses redirects.** A gateway could forward the API key, question and images to a different site. Set the final endpoint directly if your gateway redirects requests.
- An added Amazon Bedrock account could use the built-in account’s bearer token instead of its saved AWS profile. Added accounts now require their own bearer token. Use `/login` to supply one, or keep using profiles on the built-in provider.

### Fixed

- **A second OpenAI subscription now keeps its OpenAI login after sign-in and reload.** It used to switch to Codex. New OpenAI subscriptions use IDs such as `openai-chatgpt-sub-2`; existing Codex accounts keep `openai-sub-2` and similar IDs.
- Uninstall could undo a package change or model selection made in another Pi session while you were confirming. It now keeps those edits and asks you to retry if the registration itself changed.
- Added OpenRouter accounts used to show the general catalog. Each now gets the chat models, limits and prices available to its key, with a separate list for offline use.
- When a command supplied the only Gemini key through `google-decisions`, codemode could call Gemini Decision 1 but could not find it in the list. It now appears before the first request, even when you add the command after startup.

## 0.0.13 — 2026-12-22

### Changed

- The credential guard now scans each tool result once instead of once per token. This speeds up checks in long sessions without changing what gets masked.

## 0.0.12 — 2026-12-18

### Fixed

- The credential guard distinguishes references from literal dollars and checks JSON escapes, object keys, collections and byte buffers. It handles circular references and a UTF-8 BOM.
- Decision keys resolved by Pi refresh after command-slot changes. A next-account entry skips occupied slots, even those of another sign-in type.
- Image, classification and deferred requests keep the correct account identity. Uninstall can move the session to a remaining model, and a late startup notice cannot interrupt a session switch.

### Notes

- The [credential guard](README.md#credential-guard)'s limitations now say that a running tool's live progress, such as `bash` output while it streams, is shown in the TUI and sent to JSON and RPC clients before the guard runs; Pi neither stores it nor sends it to the model.

## 0.0.11 — 2026-12-17

### Added

- **Stored credentials stay out of tool results.** Pi Models now replaces each secret stored in `~/.pi/agent/auth.json` (OAuth tokens, API keys, secret environment values and private key parts such as a Google AI Ultra sign-in's DPoP key) with `[redacted: <slot> credential]` in every tool result, before Pi records it in the session file or sends it to the model. A tool or codemode script that prints `auth.json` no longer puts a credential into the session or the model's context. It is always on; see [Credential guard](README.md#credential-guard) for what it covers.

## 0.0.10 — 2026-12-17

### Changed

- **Release notes after every update.** Pi shows Pi Models's release notes at the first start after an update, like its own "What's New". Updates pin a version (`npm:…@<version>`), and Pi took every newly pinned version for a new install and recorded it without showing anything. an update made with `pi install npm:…@<version>` shows the notes it skipped once, at the next start in a new session.

## 0.0.9 — 2026-12-17

### Fixed

- API-key accounts sign in and resolve through their provider's own auth: Cloudflare AI Gateway's account and gateway IDs and its gateway header, Workers AI's account ID, and the keyless Vertex and Bedrock methods now work for added accounts. Only the account's own stored credential counts, never the built-in provider's environment variables.
- An account's requests reach its provider's code under that provider's id, so provider-specific handling (Copilot's headers, OpenAI's tool-call ids, xAI's reasoning, OpenRouter's caching) works for every account, and the reply still counts for the account.
- Stored keys resolve as Pi resolves them (a `$VAR` or `!command` is never sent as a literal key), and a half-written `auth.json` no longer drops accounts.
- Changes to `config.json` made by you or by another Pi process are kept; timers stop with the session.
- When Google rejects a Gemini key with HTTP 400 `API_KEY_INVALID`, the pool tries the next key and gives other keys priority during cooldown.
- `/reload` withdraws the providers of accounts removed from `config.json`, and of accounts or decisions turned off, instead of keeping them until Pi exits.
- After a gap in account numbers, the next account's `/login` entry is named by its number instead of repeating an existing account's name.
- With the built-in provider signed in, an account channel ranks after it in `/model` instead of tying with it.
- An Anthropic account signed in with a Claude subscription (`anthropic-sub-1` and the like) now shows Pi's warning that third-party harness usage draws from paid extra usage, billed per token, instead of your plan limits. Pi shows it only for its own `anthropic` provider, so these accounts never did; `warnings.anthropicExtraUsage` in `/settings` turns it off for both.
- The `auth.json` watcher starts with the session, so runs that never start one, such as `pi --list-models`, no longer leave it open.
- The update check reads npm 12's answer and uses Pi's `npmCommand` setting.
- The [uninstall instructions](README.md#uninstall) now explain how to remove added providers from `models.json`. Leaving them there can cause `pi auth check` to fail after uninstall.
- A `config.json` that does not parse, or holds no settings object, is never overwritten: new accounts wait in memory until it is fixed, and the session keeps its settings.
- OpenAI and Azure accounts replay only their own replies' encrypted reasoning; the built-in account's and other accounts' replies are treated as foreign, as OpenAI requires across organizations.
- An account added later in a session counts as the same provider for earlier accounts at once, and a failing `auth.json` watcher no longer stops account refreshes.
- The Decisions key pool resolves stored keys exactly as Pi does (`$!` and `$$` anywhere, the credential's own `env`, empty variables as unset).
- An account sign-in whose credential only works through the environment (Bedrock's credential chain) is refused with a clear message instead of being saved unusable.
- The Anthropic extra-usage warning appears in the TUI only, as Pi's own does.
- `pi --pi-models-uninstall` removes Pi Models completely from the interactive TUI: its registration, settings, the accounts' models in `enabledModels`, `compaction.modelOverrides` and `modelThinkingLevels`, their `models.json` providers and the sign-ins it added.
- Decisions key slots stored as a command (`!op read …`) are used: Pi resolves them, as for its own requests.
- An Anthropic API-key account holding a subscription token (`sk-ant-oat…`) gets the extra-usage warning too, as Pi's own provider does.
- Each session keeps its own `auth.json` watcher: two SDK sessions in one process no longer close each other's.
- An account nobody has signed in to yet no longer moves the next accounts' models down in the model list.

## 0.0.8 — 2026-12-17

### Changed

- **Accounts are added and signed in through Pi's own `/login`.** Once you are signed in to a provider, and to all of its accounts of that kind, `/login` lists its next account under the provider's name, such as `Google AI Ultra plan · account 2` or `DeepSeek · API key 2`. Signing in there saves the account and the entry after it appears at once; `/logout` takes the extra entry back. Accounts are named under their provider in `/login` (`Anthropic · Claude account 1`), and built-in providers keep their own names instead of "(built-in, unused)".
- **`/models` is gone.** Pick models with `/model`, arrange the scoped models with `/scoped-models`, and edit the settings in `~/.pi/agent/pi-models/config.json`. Update with `pi install npm:@orbit-labs-ai/pi-models@<version>`; uninstall with `pi remove npm:@orbit-labs-ai/pi-models`. Model presets are no longer offered; entries already in `models.json` stay.
- `auth.json` slots named like an account (`<company>-<sub|api>-<n>`) that hold a sign-in become accounts on the next start, so API-key accounts copied from another machine just work.
- Gemini Decision 1 pools the key of Pi's `google` provider together with `google-api-*` by default (`decisions.slots` is `google, google-api-*`), so every Gemini API key signed in through `/login` joins the pool.
- A standalone `~/.pi/agent/extensions/model-accounts.ts` still registers its channels itself; Pi Models copies them, so deleting the file and running `/reload` moves them.

## 0.0.7 — 2026-12-16

### Added

- **Multiple Google AI Ultra accounts.** `/models accounts add google sub [number] [name]` (and `google-ai-ultra sub`, or interactive `/models accounts add` → `Google · AI Ultra subscription`) mirrors Pi's built-in `google-ai-ultra` provider into `google-sub-1`, `google-sub-2` …, each with its own `auth.json` OAuth + DPoP credential slot, signed in via `/login google-sub-1`, `/login google-sub-2` …, and ranked ahead of `google-api-*` keys.

## 0.0.6 — 2026-12-13

### Fixed

- With `update.check` on, a `/reload`, `/new`, `/resume` or `/fork` while the startup update check waited for npm (up to 20 seconds) made the update notice fail on the old session's context, and Pi's TUI exited with "uncaughtException". The notice is now dropped when its session is gone.
- In a Pi embedded through the SDK without Pi's theme, an RPC host for example, `/models settings` failed with "Theme not initialized" and showed nothing: it read the settings-list theme before it checked for the TUI. Outside the TUI it now lists the settings without the theme.
- Backing out of the dialogs of `/models accounts add` showed its usage warning as if the command had been mistyped; it now ends quietly.

### Changed

- `/models accounts edit` and `/models accounts add` without arguments also work in RPC clients, which answer Pi's editor, select and input dialogs; they used to need the TUI.

## 0.0.5 — 2026-12-11

### Fixed

- `/models uninstall` in a trusted project whose `.pi/settings.json` has its own scoped models no longer replaces your global `enabledModels` with the project's list: it removes the account channels' models from the global list only and says how many of them the project still lists.
- `/models order` in a trusted project whose `.pi/settings.json` has its own scoped models sorted that list and wrote it over your global `enabledModels`. It now sorts the global list and mentions the project's own list.
- When Pi cancelled the pi.dev catalog refresh of one account channel, the request it shared with the other channels of the same provider was cancelled too, and those channels kept their old model list until the next refresh four hours later. The request now ends only when no channel waits for it.
- `/models add` and `/models remove` read `models.json` before asking for confirmation and wrote that copy afterwards, so an edit made meanwhile, by another Pi or in an editor, was lost. They now leave the file alone when it changed and ask you to run the command again.
- Without any Gemini API key, Gemini Decision 1's error message pointed to Pi Metrics' account channels; it now names `/models accounts add google api`.

### Changed

- Adding, removing or editing an account is faster because Pi Models registers only the providers that changed. A new account appears at the end of `/login` until the next `/reload`.

## 0.0.4 — 2026-12-11

This version fixes the npm download error for 0.0.3. The plugin behaves the same.

## 0.0.3 — 2026-12-11

Cuts Pi startup latency by lazily loading command, preset, lifecycle, and classifier transport modules on demand.

### Changed

- Load `/models` commands, presets, package lifecycle, and Gemini Decision 1 request transport lazily on demand instead of at extension startup, reducing cold startup latency.

## 0.0.2 — 2026-12-11

Several subscriptions and API keys per provider move into Pi Models, listed in a sensible order, so a machine gets them by installing Pi Models alone.

### Added

- **Accounts.** `/models accounts add <company> <sub|api> [number] [name]` adds an account channel: its own provider (`anthropic-sub-2`, `google-api-3` …) and `auth.json` slot that serves a built-in provider's models through that provider's own requests and sign-in. It registers at once; sign in with `/login <id>`. `/models accounts` lists every channel with its login state and place, `remove` and `edit` change them, and `labels` rename built-in providers in `/login`.
- **A sensible order.** Channels register and list per company, subscriptions before API keys, by number. Models of an account show the account's name in `/model`, and later accounts rank lower, so `/model` searches and a fuzzy `--model` list a model's accounts in that order.
- **`/models order`** sorts the scoped models (`enabledModels`): each model's accounts together, subscriptions first, then other providers, then API keys. It shows the new order and changes only the order in `settings.json`.
- The `accounts.enabled` setting.

### Changed

- On its first start, Pi Models takes over the account channels of Pi Metrics 0.0.19 and earlier: they move, with their `/login` names, from `~/.pi/agent/pi-metrics/config.json` into Pi Models' settings, so only one package registers them. Provider ids and logins stay the same.
- `/models import` also takes over a standalone `~/.pi/agent/extensions/model-accounts.ts`.
- `/models uninstall` also unregisters the account channels and removes their models from `enabledModels`; logins stay in `auth.json`.

### Notes

- Pi's unfiltered `all` view of `/model` sorts providers by id, so there `anthropic-api-1` still comes before `anthropic-sub-1`; search, the scoped view and `Ctrl+P` follow the order above.

## 0.0.1 — 2026-12-11

First release: the standalone `google-decisions` extension and hand-written `models.json` entries become one Pi package.

### Added

- **Gemini Decision 1 as a Pi decision model.** `google-decisions/gemini-decision-1` answers yes/no, choice and score questions for codemode's `models.classify()` and `ctx.modelRegistry.classify()` through Google's Decisions API (`POST /v1beta/decisions`), with image input and token usage priced at $0.10 per million input tokens.
- **One pool for your Gemini keys.** Requests rotate through the API keys of the `auth.json` slots that `decisions.slots` matches (default `google-api-*`, the Pi Metrics account channels) and the provider's own `/login` slot, then fall back to the `google` slot and `GEMINI_API_KEY`. After a rate limit, key rejection or connection failure, the pool tries the next key and gives other keys priority; errors another key cannot fix stop at once.
- **Model presets.** `/models add claude-mythos-5-2 <provider>` writes a checked Claude Mythos 5.2 entry (1M context, 128K output, $8 / $40 per million tokens, refusal fallback to Claude Opus 5) to `models.json` for an Anthropic provider such as `anthropic-sub-1`; `/models remove` takes it out and `/models show` prints it. Edits are atomic, keep the file mode and links, refuse files with comments and are undone when Pi rejects the result.
- **`/models`**: status, presets, a settings panel (`decisions.enabled`, `decisions.slots`, `decisions.timeoutSec`, `update.check`), `/models import` to take over from `~/.pi/agent/extensions/google-decisions.ts`, `/models update` and `/models uninstall`.

### Notes

- Moving from the standalone extension: install the package and run `/models import`. Provider and model ids stay the same, so scripts keep working; until then Pi Models leaves the provider to the file and says so at start.
- Entries already in `models.json` that match a preset are recognized as added; nothing has to be imported.
