import type { Account } from "../accounts/account.ts";
import { formatQuotaPercent, parseAgyUsageJson, type AgyQuotaBucket, type AgyQuotaGroup } from "../agy/quota.ts";
import { UsageError } from "../kit/command/hub.ts";
import { wrapText } from "../kit/layout/cells.ts";
import { table, type Column } from "../kit/layout/columns.ts";
import type { Look } from "../kit/layout/look.ts";
import { errorMessage } from "../kit/text.ts";
import { failureOf, runFor } from "./agy-cli.ts";
import type { CommandCall } from "./call.ts";
import { heading, report, warning, type Part } from "./report.ts";

const WINDOWS = ["5h", "weekly"];

function rankOf({ window }: AgyQuotaBucket): number {
  const at = WINDOWS.indexOf(window);
  return at < 0 ? WINDOWS.length : at;
}

/** AGY gives the Unix epoch for a limit nobody has touched yet. */
function resetLabel(resetTime: string | undefined): string {
  const [at, now] = [new Date(resetTime ?? 0), new Date()];
  if (!(at.getTime() > 0)) return "";
  const time = [at.getHours(), at.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  if (at.toDateString() === now.toDateString()) return `resets ${time}`;
  return `resets ${time} on ${at.getDate()} ${at.toLocaleString("en-US", { month: "short" })}`;
}

function noteOf({ remainingFraction, remainingAmount, disabled, resetTime }: AgyQuotaBucket): string {
  if (disabled) return "disabled";
  const amount = remainingAmount === undefined ? "" : `${remainingAmount.toLocaleString("en-US")} left`;
  const unknown = remainingFraction === undefined && !amount ? "quota info unavailable" : "";
  return [amount || unknown, resetLabel(resetTime)].filter(Boolean).join(" · ");
}

function bar({ remainingFraction: fraction, disabled }: AgyQuotaBucket, width: number): string {
  if (fraction === undefined || disabled) return "";
  const filled = Math.round(fraction * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

/** With less than this left, a bar warns. */
const LOW = 0.1;

const columnsIn = (look: Look): readonly Column<AgyQuotaBucket>[] => [
  {
    head: "",
    min: 12,
    cell: ({ window, name }) => `${window && window !== "unknown" ? `[${window}] ` : ""}${name}`,
  },
  {
    head: "",
    fill: 20,
    min: 6,
    rank: 1,
    cell: bar,
    paint: (text, { remainingFraction: fraction = 1 }) => look.fg(fraction < LOW ? "warning" : "accent", text),
  },
  {
    head: "",
    align: "right",
    cell: ({ remainingFraction: fraction, disabled }) =>
      fraction === undefined || disabled ? "" : formatQuotaPercent(fraction),
  },
  { head: "", min: 12, cell: noteOf, paint: (text) => look.fg("muted", text) },
];

interface AccountQuota {
  readonly title: string;
  readonly groups: readonly AgyQuotaGroup[];
  readonly problem?: string;
}

/** What is left of every limit, the short window first. One plan for all of them, to be compared at a glance. */
function quotaParts(accounts: readonly AccountQuota[]): Part[] {
  const buckets = accounts.flatMap(({ groups }) => groups.flatMap((group) => group.buckets));
  return accounts.flatMap(({ title, groups, problem }): Part[] => {
    if (problem) return [(width, look) => [...heading(title, width, look), ...warning(problem, width, look)]];
    return groups.map(({ name, buckets: own }, index): Part => (width, look) => {
      const plan = table(columnsIn(look), buckets, width, look);
      return [
        ...(index ? [] : heading(title, width, look)),
        ...wrapText(name, width).map((row) => look.fg("muted", row)),
        ...[...own].sort((a, b) => rankOf(a) - rankOf(b)).flatMap((bucket) => plan.rows(bucket)),
      ];
    });
  });
}

async function quotaOf(call: CommandCall, account: Account): Promise<AccountQuota> {
  const { cli, quota } = call.runtime;
  const title = [account.id, account.name].filter(Boolean).join(" · ");
  const failed = (why: string): AccountQuota => ({
    title,
    groups: [],
    problem: `agy usage failed (${account.id}): ${why}`,
  });
  const result = await runFor(account, cli, ["usage", "--json"]);
  if (result.code !== 0 || !result.stdout.trim()) return failed(failureOf(result, account));
  try {
    const found = parseAgyUsageJson(result.stdout);
    quota.publish(found, account.id, call.piSessionId);
    return { title, groups: found.groups };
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
  const all = await call.waitFor("Reading AGY's quota…", Promise.all(asked.map((account) => quotaOf(call, account))));
  const problems = all.flatMap(({ problem }) => problem ?? []);
  if (problems.length === all.length) throw new UsageError(problems.join("\n"));
  await report(call, "Antigravity quota", quotaParts(all));
}
