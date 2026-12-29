import { clean } from "../format.ts";
import { cellWidth, clip, wrapText } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plainText } from "../kit/text.ts";
import type { DashboardDelta } from "../protocol/delta.ts";
import type { InspectorSection, TurnInspection } from "../protocol/inspection.ts";
import type { TurnSummary } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import type { Surroundings } from "./contract.ts";
import { flow, type Remark } from "./figures.ts";
import { fmtClock, fmtMs, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { Detail } from "./history.ts";
import type { Block } from "./list-tab.ts";

const KINDS: Readonly<Record<InspectorSection["kind"], string>> = {
  system: "System",
  harness: "Harness",
  ephemeral: "Hook",
  user: "User",
  thinking: "Thinking",
  assistant: "Assistant",
  tool_call: "Tool call",
  tool_result: "Tool result",
  summary: "Summary",
};
const FOLDABLE: ReadonlySet<InspectorSection["kind"]> = new Set<InspectorSection["kind"]>([
  "thinking",
  "tool_call",
  "tool_result",
]);

const ROLES = new Map([
  ["user", "User"],
  ["assistant", "Assistant"],
  ["toolResult", "Tool"],
]);

type Turn = Pick<TurnSummary, "role"> & Partial<TurnSummary>;

export function roleOf(turn: Turn): string {
  if (turn.isEphemeral) return "Hook";
  if (turn.isHarnessInjected || turn.role === "custom") return "Harness";
  return ROLES.get(turn.role) ?? "Summary";
}

export const turnTokens = ({ tokens: t }: Pick<TurnSummary, "tokens">): number =>
  t.input + t.output + t.cacheRead + t.cacheWrite;

function turnFacts(turn: TurnInspection | TurnSummary): Remark[] {
  const { tokens, ttftMs, effTps, costUsd, equivalentCost } = turn;
  const total = turnTokens(turn);
  const added = "harnessInjectionCount" in turn ? turn.harnessInjectionCount : 0;
  return [
    fmtClock(turn.timestampMs),
    turn.model && clean(turn.model),
    costUsd > 0 && ["text", `${fmtUsd(costUsd)}${equivalentNote({ cost: costUsd, equivalentCost })}`],
    effTps !== null && ["text", fmtRate(effTps)],
    ttftMs !== null && `TTFT ${fmtMs(ttftMs)}`,
    total > 0 && `${fmtTok(total)} tokens: ${fmtTok(tokens.input)} in, ${fmtTok(tokens.output)} out`,
    tokens.reasoning > 0 && `${fmtTok(tokens.reasoning)} thinking`,
    tokens.cacheRead > 0 && `${fmtTok(tokens.cacheRead)} cached`,
    tokens.cacheWrite > 0 && `${fmtTok(tokens.cacheWrite)} written`,
    total === 0 && added > 0 && `${added} added by extensions and Pi`,
  ];
}

// A long model name must not take the first page from the reply.
const small = (turn: TurnInspection | TurnSummary, width: number): boolean =>
  width < 48 || (turn.model?.length ?? 0) > width;

interface Laid {
  readonly state: string;
  readonly blocks: readonly Block[];
}

/** Everything a turn holds, section by section. Long ones are folded until somebody wants them. */
export class TurnReader {
  readonly #detail: Detail<{ kind: "turn"; entryId: string }>;
  /** Sections that are not as they come: folded, or unfolded. */
  readonly #turned = new Set<string>();
  readonly #laid = new WeakMap<TurnInspection, Laid>();
  #wraps = true;
  #entry: string | undefined;
  #version = "";

  constructor(around: Surroundings) {
    this.#detail = new Detail(around);
  }

  receive(delta: DashboardDelta): void {
    if (delta.type === "snapshot") this.#detail.forget();
    else if (
      delta.type === "patch" &&
      this.#entry &&
      (delta.resultsFor?.includes(this.#entry) || delta.timings?.some((change) => change.entryId === this.#entry))
    )
      this.#version = String(delta.version);
  }

  /** `turn` is what is known of it already, before its text is there. */
  read(entryId: string, turn?: TurnSummary): Reading {
    this.#entry = entryId;
    const answer = this.#detail.of({ kind: "turn", entryId }, this.#version);
    const known = turn ?? answer;
    const actions = answer?.sections.length ? this.#actions(answer) : [];
    const named = known ? `Turn ${known.turnIndex} · ${roleOf(known)}` : "Turn";
    return {
      title: named,
      head: known
        ? [
            (width, look) =>
              flow(
                answer?.sections.length && small(known, width)
                  ? [fmtClock(known.timestampMs), known.costUsd > 0 && fmtUsd(known.costUsd)]
                  : turnFacts(known),
                width,
                look,
              ),
          ]
        : [],
      body: this.#body(answer),
      actions,
    };
  }

  #actions(turn: TurnInspection): Action[] {
    const foldable = turn.sections.flatMap(({ kind }, at) => (FOLDABLE.has(kind) ? [at] : []));
    const isFolded = foldable.some((at) => this.#isFolded(turn, at));
    const toggle = (): void => {
      for (const at of foldable) if (this.#isFolded(turn, at) === isFolded) this.#turn(turn, at);
    };
    return [
      ...(foldable.length ? [{ key: "x", label: isFolded ? "unfold" : "fold", rank: 1, run: toggle }] : []),
      {
        key: "w",
        label: this.#wraps ? "cut long lines" : "wrap lines",
        rank: 3,
        run: () => void (this.#wraps = !this.#wraps),
      },
    ];
  }

  #isFolded({ entryId, sections }: TurnInspection, at: number): boolean {
    return this.#turned.has(`${entryId}:${at}`) !== (sections[at]?.collapsedByDefault ?? false);
  }

  #turn({ entryId }: TurnInspection, at: number): void {
    const id = `${entryId}:${at}`;
    if (!this.#turned.delete(id)) this.#turned.add(id);
  }

  #body(turn: TurnInspection | null | undefined): Reading["body"] {
    if (turn === undefined) return "Reading…";
    if (!turn) return "It is not in this branch of the session any more.";
    if (!turn.sections.length) return "It holds no text.";
    const folded = turn.sections.map((_, at) => this.#isFolded(turn, at));
    const state = `${this.#wraps} ${folded.join()}`;
    const known = this.#laid.get(turn);
    if (known?.state === state) return known.blocks;
    const blocks = turn.sections.flatMap((section, at): Block[] => [
      this.#heading(turn, at),
      ...(folded[at] ? [] : this.#text(section)),
      "",
    ]);
    blocks.push((width, look) => (small(turn, width) ? flow(turnFacts(turn), width, look) : []));
    this.#laid.set(turn, { state, blocks });
    return blocks;
  }

  /** What a section is and how long; its kind only where the title does not say it. */
  #heading(turn: TurnInspection, at: number): Block {
    const section = turn.sections[at]!;
    const title = clean(section.title);
    const says = (word: string): boolean => title.toLowerCase().includes(word.toLowerCase());
    const badge = section.badge ? clean(section.badge) : "";
    const kind = KINDS[section.kind];
    const remarks = [
      !says(kind) && kind,
      badge && !says(badge) && badge.toLowerCase() !== kind.toLowerCase() && badge,
      section.tokens !== null && `${fmtTok(section.tokens)} tokens`,
      `${section.rawChars.toLocaleString("en-US")} characters`,
    ];
    const toggle = (): void => this.#turn(turn, at);
    return (width, look) => {
      const sign = look.fg("accent", this.#isFolded(turn, at) ? "▸" : "▾");
      const names = wrapText(title, width - 2).map(
        (part, index) => `${index ? " " : sign} ${look.fg("text", look.bold(part))}`,
      );
      const name = names[0] ?? sign;
      const beside = flow(remarks, width - cellWidth(name) - 2, look);
      const rows =
        names.length === 1 && beside.length === 1
          ? [`${name}  ${beside[0]}`]
          : [...names, ...indent(remarks, width, look)];
      return rows.map((row) => new Line(row, toggle));
    };
  }

  #text({ content }: InspectorSection): Block[] {
    if (this.#wraps) return [content || "(empty)"];
    const cut =
      (line: string): Block =>
      (width, look) => [look.fg("text", clip(line, width))];
    return plainText(content).replaceAll("\t", "   ").split("\n").map(cut);
  }
}

const indent = (remarks: readonly Remark[], width: number, look: Look): string[] =>
  flow(remarks, width - 2, look).map((row) => `  ${row}`);
