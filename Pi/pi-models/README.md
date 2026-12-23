# Pi Models

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-models?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-models)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-models)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Use several subscriptions and API keys per provider right inside Pi's `/login` and `/model`, run `Gemini Decision 1` over a rotating pool of Gemini keys, and keep stored credentials out of tool results automatically.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi showing multiple signed-in accounts per provider and the automatically offered next account slot in /login" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-models
```

## Install

Run `/reload` (or restart Pi) after installing. The first interactive start records the installed version in `~/.pi/agent/pi-models/state.json`.

- **Requirements:** Node.js 22.19+ and your provider subscriptions or API keys. For `Gemini Decision 1`, add at least one Gemini API key from [Google AI Studio](https://aistudio.google.com/).
- **Update:** install the newer version (`pi install npm:@orbit-labs-ai/pi-models@<version>`) and run `/reload`; your accounts and settings stay where they are. Set `update.check` to `true` to check npm once a day at startup. Installed as part of Orbit in Pi, an update replaces the whole bundle, and an uninstall switches off only this plugin.
- **Moving from Pi Metrics or standalone extensions:** if you previously stored account channels in `~/.pi/agent/pi-metrics/config.json`, Pi Models moves them on first start while keeping their IDs. If `~/.pi/agent/extensions/model-accounts.ts` or `google-decisions.ts` still exists, Pi Models steps aside until you remove those files and `/reload`.

## Features

### Multiple accounts per provider

Sign in to a provider in `/login` as usual, and its next account waits in the same list — for example `Anthropic · account 2`, `Google AI Ultra plan · account 2`, or `DeepSeek · API key 2`. Sign in there and `account 3` appears immediately, without a custom command or `/reload`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.en.dark.svg">
  <img alt="Two lists side by side: /login offers Anthropic · account 3 as the next free slot, and after signing in there claude-opus · account 3 stands in /model" src="./assets/accounts.en.light.svg" width="840">
</picture>

- **Pick accounts by name in `/model`:** every extra account labels its models and ranks in order behind earlier accounts. Use `/scoped-models` to choose which models enter your `Ctrl+P` cycle.
- **Rename or remove an account:** edit its `account` label in `~/.pi/agent/pi-models/config.json` and run `/reload`. To remove an account permanently, run `/logout` on it first, then remove its entry from `config.json` and `/reload`.
- **Works across built-in providers:** supports every built-in provider with OAuth or API-key login except Radius. Second OpenAI ChatGPT subscriptions use IDs like `openai-chatgpt-sub-2` (Codex keeps `openai-sub-2`); added Amazon Bedrock accounts require their own bearer token via `/login`.

### Gemini Decision 1 key pool

`google-decisions/gemini-decision-1` registers as a native Pi classifier model for `models.classify()` in codemode scripts and extensions. It answers yes/no, choice, and score questions over JSON state and images, rotating round-robin across your Gemini API keys with automatic cooldowns.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/decisions-pool.en.dark.svg">
  <img alt="Three Gemini keys take turns on a time line. When the first one answers 429, the same request goes to the second key at once, and the first one rests for 60 seconds while the other two go on." src="./assets/decisions-pool.en.light.svg" width="840">
</picture>

- **Feed keys with zero config:** the pool reads API keys from every `auth.json` slot matching `decisions.slots` (default `google, google-api-*`) plus `google-decisions`, falling back to `GEMINI_API_KEY`. Adding a new key via `/login` joins the pool right away. If you supply a key through `!command`, Pi may run that command at session start, before any classification request.
- **Retry with another key:** after a retryable error, the pool tries the next key. During cooldown, other keys get priority, but the affected key can still be tried. Cooldown lasts 60 s for `429` (longer if `Retry-After` says so, up to 10 min), 5 min for `401`, `403` or a rejected key, and 15 s for `5xx` or a timeout. A `400` safety block stops the request immediately.
- **Call from codemode:**

```js
const model = await models.getModelOfType("classifier", "google-decisions", "gemini-decision-1");
const result = await models.classify(model, {
  state: { message: "The build passed and all tests are green." },
  questions: {
    success: { type: "bool", instructions: "Does the message report success?", criteria: { true: "Success", false: "Failure" } },
    kind: { type: "choice", instructions: "What kind of message is it?", criteria: { ci: "Build status", chat: "Chat", other: "Other" } },
  },
});
return result.answers;
```

### Credential guard

Before Pi writes any tool result to the session or sends it to the model, Pi Models masks recognized secrets from `~/.pi/agent/auth.json` as `[redacted: <slot> credential]`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/credential-guard.en.dark.svg">
  <img alt="The same tool output twice: before the guard with a key in it, after it with [redacted: google credential] in its place. Only the second one goes into the session file and to the model." src="./assets/credential-guard.en.light.svg" width="840">
</picture>

- **Protected everywhere, always on:** covers Pi's built-in tools (`read`, `bash`, …), extension tools, MCP tools, and every nested call inside a codemode script, with no toggle to disable it accidentally.
- **Leaves normal words readable:** secrets of 16+ characters are masked anywhere; 8–15 character values with both letters and digits are masked as standalone tokens; short placeholder strings like `ollama` or `none` stay readable.
- **Tracks refreshes and rotations:** watches `auth.json` live and remembers secrets seen earlier across `/reload` until Pi exits.

## Commands and settings

### Pi commands

Pi Models adds no slash command of its own — Pi's built-in commands handle everything:

| Command | Action |
| --- | --- |
| `/login` | Sign in to a provider or add its next account slot. |
| `/logout` | Sign out of an account (removes the extra unconfigured slot). |
| `/model` | Pick a model; extra accounts appear labeled by name. |
| `/scoped-models` | Choose and order the models in your `Ctrl+P` cycle. |

### Settings

Edit `~/.pi/agent/pi-models/config.json` (grouped by prefix, e.g. `{"decisions": {"timeoutSec": 60}}`) and run `/reload`. Invalid values fall back to defaults with a startup warning; an unparseable file is never overwritten.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `accounts.enabled` | `true`, `false` | `true` | Register extra accounts and next-account `/login` slots. |
| `decisions.enabled` | `true`, `false` | `true` | Register `google-decisions/gemini-decision-1`. |
| `decisions.slots` | comma-separated slot patterns (`*` wildcard) | `google, google-api-*` | `auth.json` slots whose API keys join the Gemini Decision 1 pool. |
| `decisions.timeoutSec` | `5–300` | `30` | Per-key request timeout in seconds before trying the next key. |
| `update.check` | `true`, `false` | `false` | Check npm once a day at startup for a newer release. |

## How it works

Each extra account registers as its own provider backed by the built-in provider's own request code and sign-in flow, with a separate slot in `~/.pi/agent/auth.json`. Pi Models watches `auth.json` while a session runs so logins, token refreshes, and new API keys take effect immediately for both accounts and the Gemini Decision 1 pool. Every `tool_result` passes through the credential guard once before Pi persists or forwards it.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-models/config.json` | Settings, account definitions, and `/login` labels | Until uninstall |
| `~/.pi/agent/pi-models/state.json` | Installed version and update-check timestamp | Until uninstall |
| `~/.pi/agent/auth.json` | Pi's logins (read-only by Pi Models to detect accounts, read Gemini keys, and redact secrets) | Managed by Pi |
| `~/.pi/agent/pi-metrics/config.json` | Legacy account channels moved on first start (nothing else touched) | Managed by Pi Metrics |

- **Network:** Pi Models sends requests to the providers you sign in to, `pi.dev` for cached model catalogs (no credentials sent; OpenRouter accounts also query OpenRouter's `/models/user` for per-key model limits), `generativelanguage.googleapis.com` (or a trusted `baseUrl` in `models.json`, redirects refused) for Gemini Decision 1, and npm when `update.check` is `true`. Commands you configure to supply Gemini keys may also use the network.

## Limits

- **Subscriptions stay per machine:** OAuth refresh tokens invalidate if copied across machines; sign in on each machine (API keys can be copied).
- **Live streaming progress:** the credential guard runs on finalized tool results before Pi stores or sends them; live streaming `bash` progress drawn to the TUI or RPC clients appears before the guard runs (Pi never stores or sends that stream to the model). Encoded secrets (e.g. base64) or keys kept outside `auth.json` are not matched.
- **Unreadable credentials:** if the first read of `auth.json` fails or the file exceeds 16 MiB, Pi replaces each affected tool result with an error instead of queuing it. If a later read catches a partially written file, the guard can use the last valid copy. Images containing a stored credential in plain bytes are withheld.
- **Process-local cooldowns:** Gemini Decision 1 tracks cooldowns separately in each Pi process. The Decisions API is in `v1beta`.
- **Unfiltered `/model` order:** Pi's unfiltered `all` view sorts providers alphabetically by ID; use search or `/scoped-models` to order accounts.

## Uninstall

Start Pi with `pi --pi-models-uninstall` (Pi Models has no slash command). After your confirmation, it unregisters the package, removes account model references from `settings.json` and `models.json`, signs out added accounts, and deletes `~/.pi/agent/pi-models/`. Restart Pi afterwards.

To remove manually while Pi is closed: run `pi remove npm:@orbit-labs-ai/pi-models`, remove added account providers from `~/.pi/agent/models.json`, sign them out with `pi auth logout <id>`, clean references in `~/.pi/agent/settings.json`, and delete `~/.pi/agent/pi-models/`.

Licensed under the [MIT](LICENSE) license.
