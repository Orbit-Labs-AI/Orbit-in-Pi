import type { Account } from "../accounts/account.ts";
import { runsEarlierRelease } from "../agy/cli.ts";
import { AgyOwnSettings } from "../agy/settings.ts";
import { IDENTITY } from "../identity.ts";
import type { ProcessStatus } from "../pool/types.ts";
import type { SettingKey } from "../settings.ts";
import type { CommandCall } from "./call.ts";

const SHOWN_SETTINGS: readonly SettingKey[] = [
  "acp.profile",
  "acp.mode",
  "steer.mode",
  "tools.codemodeOnly",
  "rex.swarmPane",
  "commands.native",
];

const short = (id: string | undefined, otherwise = "unbound"): string => id?.slice(0, 8) ?? otherwise;

function processLabel({ alive, pid, sessions, capabilities = {} }: ProcessStatus, installed?: string): string {
  if (!alive) return "idle";
  const { serverVersion: version, plan, httpMcp, audioPrompt, autoReview } = capabilities;
  const moves = runsEarlierRelease(version, installed) ? `, moves to ${installed} when idle` : "";
  const about = [
    version && `agy ${version}${moves}`,
    plan,
    httpMcp && "http-mcp",
    audioPrompt && "audio/media",
    autoReview && "autoReview",
  ].filter(Boolean);
  return `alive (pid=${pid ?? "?"}, sessions=${sessions}${about.length ? `, ${about.join(" · ")}` : ""})`;
}

function accountLines({ runtime }: CommandCall, active: Account | undefined, installed?: string): string[] {
  const { all } = runtime.accounts;
  if (!all.length) return ["  accounts:       none (run /login → Antigravity (AGY) · add account)"];
  const ids = all.map(({ id }) => id).join(", ");
  return [
    `  accounts:       ${all.length} configured (${ids})${active ? ` · active: ${active.id}` : ""}`,
    ...all.map(({ id }) => {
      const { strict, orchestration } = runtime.pool.status(id);
      return `    ${id}: strict=${processLabel(strict, installed)} · orch=${processLabel(orchestration, installed)}`;
    }),
  ];
}

export async function status(call: CommandCall): Promise<void> {
  const { runtime, binding, ctx } = call;
  const { settings, accounts, cli, catalog, bridge, panes } = runtime;
  const active = accounts.active(ctx.model?.provider);
  const { binary, version } = await cli.release();
  const { block, open, pages } = panes.status;
  const openPanes = Object.entries(open).map(([key, pane]) => `${key}=${pane}`);
  const swarm = binding?.activeSwarmConvId ?? binding?.lastSwarmConvId;
  const update = settings.get("agy.update") ? " · agy update daily" : "";
  call.say(
    [
      `${IDENTITY.product} v${IDENTITY.version} (${IDENTITY.packageName}) · /agy settings for every switch`,
      ...SHOWN_SETTINGS.map((key) => `  ${`${key}:`.padEnd(19)} ${settings.shown(key)}`),
      `  agy:            ${version ?? "version unknown"} · ${binary}${update}`,
      `  models:         ${catalog.entries.length} discovered`,
      `  mcp bridge:     ${bridge.endpoint ? `127.0.0.1:${bridge.endpoint.port}` : "not started"}`,
      `  session:        ${binding?.activeProfile ?? "strict"} · strict: ${short(binding?.strictSessionId)} · orch: ${short(binding?.orchSessionId)}`,
      ...(swarm ? [`  ${binding?.activeSwarmConvId ? "active swarm:  " : "last swarm:    "} ${short(swarm)}`] : []),
      `  rex panes:      ${block ? openPanes.join(", ") || "none" : "not in Rex"}`,
      ...(pages.length ? [`  sidecars:       ${pages.join(", ")}`] : []),
      ...accountLines(call, active, version),
      `  config:         ${settings.file}`,
    ].join("\n"),
  );
  if (active) call.say(new AgyOwnSettings(active.appDataDir).permissionWarning, "warning");
  const warnings = [...settings.warnings, ...accounts.warnings];
  if (warnings.length) call.say(warnings.join("\n"), "warning");
}
