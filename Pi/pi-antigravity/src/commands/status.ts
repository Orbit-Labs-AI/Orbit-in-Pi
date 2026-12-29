import { runsEarlierRelease } from "../agy/cli.ts";
import { AgyOwnSettings } from "../agy/settings.ts";
import { IDENTITY } from "../identity.ts";
import type { ProcessStatus } from "../pool/types.ts";
import { conversationSize } from "../sessions/disk.ts";
import type { SettingKey } from "../settings.ts";
import type { CommandCall } from "./call.ts";
import { report, section, warning, type Part, type Row } from "./report.ts";

const SHOWN_SETTINGS: readonly SettingKey[] = [
  "acp.profile",
  "acp.mode",
  "steer.mode",
  "tools.codemodeOnly",
  "rex.swarmPane",
  "commands.native",
];

function processLabel({ alive, pid, sessions, capabilities = {} }: ProcessStatus, installed?: string): string {
  if (!alive) return "idle";
  const { serverVersion: version, plan, httpMcp, audioPrompt, autoReview } = capabilities;
  const moves = runsEarlierRelease(version, installed) ? `, moves to ${installed} when idle` : "";
  const about = [
    `pid ${pid ?? "?"}`,
    `${sessions} ${sessions === 1 ? "session" : "sessions"}`,
    version && `agy ${version}${moves}`,
    plan,
    httpMcp && "http-mcp",
    audioPrompt && "audio/media",
    autoReview && "autoReview",
  ];
  return about.filter(Boolean).join(" · ");
}

export async function status(call: CommandCall): Promise<void> {
  const { runtime, binding, ctx } = call;
  const { settings, accounts, cli, catalog, bridge, panes, pool } = runtime;
  const active = accounts.active(ctx.model?.provider);
  const [{ binary, version }, size] = await Promise.all([cli.release(), active && conversationSize(active.appDataDir)]);
  const { block, open, pages } = panes.status;
  const shown = Object.entries(open).map(([key, pane]) => `${key} ${pane}`);
  const swarm = binding?.activeSwarmConvId ?? binding?.lastSwarmConvId;
  const warnings = [
    active && new AgyOwnSettings(active.appDataDir).permissionWarning,
    ...settings.warnings,
    ...accounts.warnings,
  ].flatMap((text) => text || []);
  const session: Row[] = [
    ["profile", binding?.activeProfile ?? "strict"],
    ["strict", binding?.strictSessionId ?? "no conversation yet"],
    ["orchestration", binding?.orchSessionId ?? "no conversation yet"],
    ...(swarm ? [[binding?.activeSwarmConvId ? "active Swarm" : "last Swarm", swarm] as const] : []),
    ["Rex panes", block ? shown.join(", ") || "none" : "not in Rex"],
    ...(pages.length ? [["pages", pages.join(", ")] as const] : []),
  ];
  const agy: Row[] = [
    ["agy", `${version ?? "version unknown"} · ${binary}${settings.get("agy.update") ? " · agy update daily" : ""}`],
    ["models", `${catalog.entries.length} discovered`],
    ["bridge", bridge.endpoint ? `127.0.0.1:${bridge.endpoint.port}` : "not started"],
    ...(active
      ? [["conversations", `${size} in ${active.id} databases · preview with /agy conversations clean`] as const]
      : []),
    ["settings", settings.file],
  ];
  await report(call, `${IDENTITY.product} ${IDENTITY.version}`, [
    ...warnings.map(
      (text): Part =>
        (width, look) =>
          warning(text, width, look),
    ),
    section("Program", agy),
    section("This session", session),
    ...accounts.all.map(({ id, name }) => {
      const { strict, orchestration } = pool.status(id);
      return section([id, name, id === active?.id && "active"].filter(Boolean).join(" · "), [
        ["strict", processLabel(strict, version)],
        ["orchestration", processLabel(orchestration, version)],
      ]);
    }),
    ...(accounts.all.length ? [] : ["No account yet: /login → Antigravity (AGY) · add account"]),
    section(
      "Settings, of which /agy settings has all",
      SHOWN_SETTINGS.map((key) => [key, settings.shown(key)]),
    ),
  ]);
}
