# External contracts and development

This reference documents the numeric-only integration contracts that Pi Metrics listens for, how `pi -p` child runs report back to their parent session, and how to run the test suite and benchmark. User-facing documentation is in the [README](../README.md).

## Capabilities handshake

When a session starts, and whenever another extension emits `orbit.pi-metrics.capabilities.request` (with no payload, `{}`, or `{ requester }`), Pi Metrics emits `orbit.pi-metrics.capabilities`:

```json
{
  "contract": "orbit.pi-metrics.capabilities.v1",
  "product": "pi-metrics",
  "version": "<package version>",
  "sessionId": "<session id>",
  "observations": [
    "orbit.pi-metrics.agent.v1",
    "orbit.pi-metrics.agent.v2",
    "orbit.pi-metrics.quota.v1"
  ],
  "usageMarker": "orbit.pi-metrics.usage.v1",
  "modes": ["main", "workflow", "ultra", "swarm", "boost", "teamwork", "orchestrator", "subagent", "codemode", "background", "translator"]
}
```

Producers should inspect this event to choose the newest supported contract rather than reading package files on disk. The plugins of this repository take the names and types from `Pi/kit/src/metrics/contract.ts`.

## Instrumenting Pi SDK children

Create a fresh bridge per child invocation inside a trusted dispatcher and add it to the child's `DefaultResourceLoader.extensionFactories`:

```ts
import { randomUUID } from "node:crypto";
import { createAgentMetricsBridge } from "<installed-pi-metrics>/src/agent-bridge.ts";
import { AGENT_EVENT } from "<installed-pi-metrics>/src/agents.ts";

const anchorId = ctx.sessionManager.getLeafId();
if (!anchorId) throw new Error("A parent session entry is required for attribution");

const childMetrics = createAgentMetricsBridge({
  source: "my-dispatcher",
  agentId: randomUUID(),
  sessionId: ctx.sessionManager.getSessionId(),
  anchorId,
  toolCallId,
  emit: (observation) => pi.events.emit(AGENT_EVENT, observation),
});
```

Use `createAgentMetricsBridgeV2` and `AGENT_EVENT_V2` (`orbit.pi-metrics.agent.v2`) for orchestration mode, parent-child relationships, token breakdowns and cost. Do not load `src/agent-bridge.ts` directly with `pi -e`. Await child abort before disposal when cancelling, stop forwarding on parent navigation, and allocate a fresh `agentId` per invocation. Use the calling reply's entry ID as `anchorId` when available. Parallel calls from that reply share an anchor.

## Numeric agent contracts (`orbit.pi-metrics.agent.v1` & `v2`)

Emit snapshots on the parent runtime's `pi.events` bus, or attach an array of snapshots to a tool update/result at `details.piMetrics` (where `toolCallId` matches that tool call ID). Only allowlisted scalar/identifier fields are accepted — unknown keys reject the entire snapshot so prompt, answer, or reasoning text can never enter metrics records.

### Version 1 fields

| Field | Contract |
| --- | --- |
| `version` | `1`. |
| `source`, `agentId`, `requestId` | Producer namespace, unique invocation ID, and unique request/attempt ID. Deduplicated across the whole session file by this triple. |
| `sessionId`, `anchorId`, `toolCallId` | Target parent session ID, an existing entry ID on the active branch, and a known parent tool ID or `null`. |
| `provider`, `model` | Concrete responder identifiers or `null`. |
| `sequence` | Nonnegative safe integer, strictly increasing per request (start at `0` when streaming). |
| `state` | `"running"`, `"complete"`, or `"interrupted"`. Terminal snapshots are immutable. |
| `timingBasis` | `"context_with_system"`, `"external_request_start"`, or `"unavailable"`. |
| `elapsedMs`, `ttftMs`, `responseMs` | Finite nonnegative ms from the same local monotonic clock, or `null`, satisfying `ttftMs <= responseMs <= elapsedMs`. `responseMs` freezes before tools execute. |
| `outputTokens`, `reasoningTokens` | Nonnegative safe integers or `null`. `outputTokens` already includes `reasoningTokens`. |
| `stopReason` | `"stop"`, `"length"`, `"toolUse"`, `"error"`, `"aborted"`, `"deferred"`, or `null` (required non-null for `complete`). |
| `hiddenReasoningTokens` (optional) | Nonnegative safe integer `<= reasoningTokens`, or `null`. Excluded from EFF TPS. |
| `reasoningStreamed` (optional) | Boolean or `null`. Legacy fallback when `hiddenReasoningTokens` is absent (`false` excludes all reasoning from EFF TPS). |

Identifiers allow 1–256 UTF-16 code units: Unicode letters and digits or `._:/@+-`, starting with a letter or digit. `toolCallId` allows 1–1,024 units, also accepts `=` and `|`, and need not start with a letter or digit.

### Version 2 additions (`orbit.pi-metrics.agent.v2`)

Adds `mode`, `parentAgentId`, `childSessionId`, `childSessionFile`, `inputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `cacheWrite1hTokens`, `imageOutputTokens`, `costUsd`, `contextTokens`, `contextWindow`, and optional `costFromProvider: true` (preserving provider-reported prices including `0`). Set `extendedUsage: true` on JSON bridges when targeting receivers that accept extended fields.

Background and Swarm workers can report new requests under the same agent ID after a restart. The session, branch anchor, request identity and sequence checks still apply. An agent report needs at least two seconds between its first token and completion to contribute to speed.

### Usage marker (`orbit.pi-metrics.usage.v1`)

An assistant message may carry `orbitUsage: { contract: "orbit.pi-metrics.usage.v1", kind: "exact" | "synthetic", parts? }`. Synthetic placeholder usage is never billed or counted. When an exact reply combines multiple models (such as planner and executor steps), `parts: [{ provider, model, role?, input, output, cacheRead, cacheWrite, reasoning?, costUsd? }]` breaks out per-model pricing whenever the parts sum exactly to the reply's usage.

When reporting an invocation's spend via `pi.appendUsage()`, set `note` to `toolCallId:<exact ID>` so Metrics links the usage to its child rather than flagging a possible overlap (`?`) in GRAND.

## Account quota contract (`orbit.pi-metrics.quota.v1`)

Emit `pi.events.emit("orbit.pi-metrics.quota.v1", report)` with `{ version: 1, source, sessionId, provider, observedAt, groups }`. Each group holds `{ name, models?, buckets }` and each bucket holds `{ id, window, remainingFraction, resetAt }` (`remainingFraction` in `[0, 1]` or `null`, `resetAt` ISO timestamp or `null`). Metrics keeps the latest reading per provider, tracks cumulative drops between readings (treating increases as refills), and persists changes as `orbit.pi-metrics.quota.v1`.

## Shell-started `pi -p` child runs

Pi passes `PI_SESSION_ID` and `PI_SESSION_FILE` into shell commands (and Pi Background Task forwards them). A `pi -p` run started inside a Pi session writes one numeric record per run under `~/.pi/agent/pi-metrics/children/<sha256-prefix-of-parent-session-id>/`, updated at most once per second during streaming and on completion/shutdown.

- Continuing or forking an existing session counts only the spend of that invocation, never its prior history.
- The parent checks on tool completion and activity settle, and every 3 seconds during tool activity or while runs are active (up to 1,024 records per parent). A run appears in Agents as `pi -p · <model>`. If a tool reports matching usage for the same child, the footer flags a possible overlap rather than adding it twice.
- The parent saves finished runs as `orbit.pi-metrics.linked.v1`. A later shell-started child removes report folders untouched for two weeks.

## Session timing entries

- `orbit.pi-metrics.v3` holds `{ reply, run, ttftMs, streamMs, decoded, scripts?, requestId? }` once Pi stores a turn. `reply` is the assistant entry ID. The reply supplies the provider, model, stop reason and usage. Times are whole milliseconds or `null` when unknown. `decoded` is the pair of estimated tokens and milliseconds in the measured interval, or `null` for an unrated reply. Sum each part separately before dividing. An entry counts with its reply: going back to that reply in the session tree leaves the entry on another branch, but not its figures. The optional `requestId` joins sample chunks in `orbit.pi-metrics.trace.v2`.
- A script holds `{ id, wallMs, starts, peak?, usage?, costUsd? }`. Match the tool call ID within that reply. In the result's call order, each start is a millisecond offset, `null` when unseen, or `[start, end, cost, tokens]` when Pi's result lacks those figures. The peak defaults to one. The optional usage and cost cover the script's model calls alone: Pi adds nested tool usage to the result later.
- `orbit.pi-metrics.activity.v3` holds `{ run, ttftMs, toolMs, aborted }`. This first-token wait starts with the activity. Tool time counts overlapping calls once. A shutdown before settlement leaves `aborted` null. A missing summary also means interruption: the requests already recorded still count.
- `orbit.pi-metrics.trace.v2` carries HTTP errors, the milliseconds a compaction took (`{ kind: "compaction", ms }`) and optional samples.
- Sessions of earlier versions also hold start markers, request checkpoints, script traces and copies of subagent results. Metrics reads these and never writes them.

## Development and tests

From the repository root:

```sh
npm --prefix Pi/pi-metrics test                   # unit and integration lanes
npm --prefix Pi/pi-metrics test -- --lane e2e      # real pi CLI in tmux (macOS / Linux)
npm --prefix Pi/pi-metrics test -- --lane package  # tarball allowlist, packed load, and policy rules
npm --prefix Pi/pi-metrics test -- --changed       # tests affected since origin/main
npm --prefix Pi/pi-metrics test -- --lane all      # all lanes
npm --prefix Pi/pi-metrics run typecheck
npm --prefix Pi/pi-metrics run bench              # isolated benchmark against origin/main
```

Tests run offline in a temporary agent directory via `scripts/pi/` without paid model calls. Set `PI_SDK_PATH` and `PI_TSC_PATH` to override host SDK/compiler discovery.
