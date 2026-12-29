import { AgyOwnSettings, type Role, type RoleModel } from "../agy/settings.ts";
import { EFFORTS, isEffort } from "../agy/types.ts";
import { UsageError } from "../kit/command/hub.ts";
import { modelOn } from "../models/choice.ts";
import { orchestratorChoices } from "../models/orchestrator.ts";
import type { CommandCall } from "./call.ts";
import { report, section, type Row } from "./report.ts";

const ROLES: readonly Role[] = ["planner", "executor"];

const labelOf = ({ model, effort }: RoleModel): string => (effort ? `${model} (${effort})` : model);

export async function orchestrator(call: CommandCall): Promise<void> {
  const [action = "status", model = "", effort = ""] = call.words.map((word) => word.toLowerCase());
  const role = ROLES.find((name) => name === action);
  if (action === "status") await showStatus(call);
  else if (role) setRole(call, role, model, effort);
  else await usePreset(call, action);
}

async function showStatus(call: CommandCall): Promise<void> {
  const { account, runtime, ctx } = call;
  const { models, presets } = orchestratorChoices(runtime.catalog.entries);
  const own = new AgyOwnSettings(account.appDataDir);
  await report(call, "AGY Orchestrator", [
    section("Now", [
      ["model in Pi", ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none"],
      ...ROLES.map((role): Row => {
        const chosen = own.role(role);
        return [role, chosen ? labelOf(chosen) : "as AGY's preset has it"];
      }),
    ]),
    section("Change it", [
      ["/agy orchestrator <preset>", [...presets.keys()].join(", ")],
      ...ROLES.map((role): Row => [`/agy orchestrator ${role} <model> [effort]`, models[role].join(", ")]),
    ]),
  ]);
}

function setRole(call: CommandCall, role: Role, model: string, effort: string): void {
  const choices = orchestratorChoices(call.runtime.catalog.entries).models[role];
  if (!choices.includes(model))
    throw new UsageError(`Usage: /agy orchestrator ${role} <${choices.join("|")}> [${EFFORTS.join("|")}]`);
  if (effort && !isEffort(effort)) throw new UsageError(`Invalid effort "${effort}". Use: ${EFFORTS.join(" | ")}`);
  const own = new AgyOwnSettings(call.account.appDataDir);
  const saved = own.setRole(role, model, isEffort(effort) ? effort : undefined);
  call.say(`Updated AGY orchestrator ${role} in settings.json -> ${saved ? labelOf(saved) : model}.`);
}

async function usePreset(call: CommandCall, name: string): Promise<void> {
  const { runtime, account, ctx } = call;
  const { presets } = orchestratorChoices(runtime.catalog.entries);
  const wanted = presets.get(name);
  if (!wanted)
    throw new UsageError(
      `Usage: /agy orchestrator [status | ${[...presets.keys()].join(" | ")} | ${ROLES.map((role) => `${role} <model> [effort]`).join(" | ")}]`,
    );
  const model = modelOn(ctx.modelRegistry.getAvailable(), [account.id, ...runtime.accounts.ids], [wanted]);
  if (model?.id !== wanted)
    throw new UsageError(`Orchestrator model ${account.id}/${wanted} is not in the current catalog.`);
  if (!(await runtime.host.pi.setModel(model)))
    throw new UsageError(`Failed to switch to ${model.provider}/${model.id}.`);
  call.say(`Switched to ${model.name} (${model.provider}/${model.id}) — runs natively under strict codemode carrier.`);
}
