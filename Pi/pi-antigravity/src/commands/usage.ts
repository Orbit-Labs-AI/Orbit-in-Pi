import type { Account } from "../accounts/account.ts";
import { formatQuotaPercent, parseAgyUsageJson, type AgyQuotaBucket, type AgyQuotaReport } from "../agy/quota.ts";
import { UsageError } from "../kit/command/hub.ts";
import { errorMessage } from "../kit/text.ts";
import { failureOf, runFor } from "./agy-cli.ts";
import type { CommandCall } from "./call.ts";
import { column } from "./columns.ts";

const BAR = 20;
const WINDOWS = ["5h", "weekly"];

function labelOf({ window, name }: AgyQuotaBucket): string {
  return `${window && window !== "unknown" ? `[${window}] ` : ""}${name}:`;
}

function percentOf({ remainingFraction: fraction, disabled }: AgyQuotaBucket): string {
  return fraction === undefined || disabled ? "" : formatQuotaPercent(fraction);
}

function remaining({ remainingFraction: fraction, remainingAmount: amount }: AgyQuotaBucket, percent: string): string {
  const left = amount === undefined ? undefined : `${amount.toLocaleString("en-US")} left`;
  if (fraction === undefined) return left ?? "quota info unavailable";
  const filled = Math.round(fraction * BAR);
  const bar = `${"█".repeat(filled)}${"░".repeat(BAR - filled)} ${percent}`;
  return left ? `${bar} (${left})` : bar;
}

/** AGY gives the Unix epoch for a limit nobody has touched yet. */
function resetLabel(resetTime: string | undefined, now: Date): string {
  const at = new Date(resetTime ?? 0);
  if (!(at.getTime() > 0)) return "";
  const time = [at.getHours(), at.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  if (at.toDateString() === now.toDateString()) return `resets ${time}`;
  return `resets ${time} on ${at.getDate()} ${at.toLocaleString("en-US", { month: "short" })}`;
}

function rankOf({ window }: AgyQuotaBucket): number {
  const at = WINDOWS.indexOf(window);
  return at < 0 ? WINDOWS.length : at;
}

/** What is left of every limit, the short window first. The bars and the percentages line up, to be compared at a glance. */
function quotaReport({ groups }: AgyQuotaReport, title: string): string {
  const now = new Date();
  const buckets = groups.flatMap((group) => [...group.buckets].sort((a, b) => rankOf(a) - rankOf(b)));
  const [labels, percents] = [column(buckets.map(labelOf)), column(buckets.map(percentOf), "right")];
  const lines = buckets.map((bucket, index) => {
    const { disabled, resetTime } = bucket;
    const left = [remaining(bucket, percents[index] ?? ""), resetLabel(resetTime, now)].filter(Boolean).join(" · ");
    return `  ${labels[index]} ${disabled ? "disabled" : left}`;
  });
  const sections = groups.flatMap(({ name, buckets: own }) => ["", name, ...lines.splice(0, own.length)]);
  return [`Antigravity Quota — ${title} (zero tokens)`, ...sections].join("\n");
}

async function usageOf(call: CommandCall, account: Account): Promise<{ ok: boolean; text: string }> {
  const { cli, quota } = call.runtime;
  const result = await runFor(account, cli, ["usage", "--json"]);
  const failed = (why: string): { ok: false; text: string } => ({
    ok: false,
    text: `agy usage failed (${account.id}): ${why}`,
  });
  if (result.code !== 0 || !result.stdout.trim()) return failed(failureOf(result, account));
  try {
    const report = parseAgyUsageJson(result.stdout);
    quota.publish(report, account.id, call.piSessionId);
    return { ok: true, text: quotaReport(report, [account.id, account.name].filter(Boolean).join(" · ")) };
  } catch (error) {
    return failed(errorMessage(error));
  }
}

export async function usage(call: CommandCall): Promise<void> {
  const { accounts } = call.runtime;
  const [wanted = ""] = call.words;
  const named = accounts.find(wanted);
  if (wanted && wanted !== "all" && !named)
    throw new UsageError(`Unknown account "${wanted}". Use: /agy usage [all | ${accounts.ids.join(" | ")}]`);
  const asked = wanted === "all" ? accounts.all : [named ?? call.account];
  const shown = await Promise.all(asked.map((account) => usageOf(call, account)));
  call.say(shown.map(({ text }) => text).join("\n\n"), shown.some(({ ok }) => ok) ? "info" : "warning");
}
