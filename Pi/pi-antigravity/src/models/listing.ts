import { EFFORTS, type AgyEffort } from "../agy/types.ts";
import { resolveModelMetadata } from "./pricing.ts";
import { isClaude, isOrchestratorModel, slugify, TIER_SLUG } from "./slug.ts";
import type { ModelCatalogEntry } from "./types.ts";

type InputLimits = ModelCatalogEntry["inputLimits"];

const imageLimits = (maxRequestBytes: number, maxPerRequest: number): InputLimits => ({
  maxRequestBytes,
  images: { maxPerRequest, resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } },
});
const GEMINI_INPUT = imageLimits(104_857_600, 3600);
const CLAUDE_INPUT = imageLimits(33_554_432, 600);

/** A list without one of these is a broken one, such as a listing cut short. */
const CORE_MODEL_IDS = ["gemini-4-neon", "gemini-4-carbon", "gemini-pro-orchestrator-neon"];

/** What `agy models` listed on AGY 1.6.1, for a Pi that cannot ask. */
export const FALLBACK_MODELS_RAW = [
  "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
  "gemini-4-neon-high\tGemini Neon (High)",
  "gemini-4-neon-medium\tGemini Neon (Medium)",
  "gemini-4-neon-low\tGemini Neon (Low)",
  "gemini-4-carbon-high\tGemini Carbon (High)",
  "gemini-4-carbon-medium\tGemini Carbon (Medium)",
  "gemini-4-carbon-low\tGemini Carbon (Low)",
  "gemini-helium-xhigh\tGemini Helium (XHigh)",
  "gemini-helium-high\tGemini Helium (High)",
  "gemini-helium-medium\tGemini Helium (Medium)",
  "gemini-helium-low\tGemini Helium (Low)",
  "gemini-4-hydrogen-xhigh\tGemini Hydrogen (XHigh)",
  "gemini-4-hydrogen-high\tGemini Hydrogen (High)",
  "gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini Hydrogen (Low)",
  "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
  "gemini-pro-orchestrator\tOrchestrator (Carbon)",
  "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
  "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
  "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
  "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
  "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
  "claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
].join("\n");

export interface ListingOptions {
  readonly nowMs?: number;
  readonly storePath?: string;
}

interface Listed {
  readonly slug: string;
  readonly label: string;
}

function parseLine(line: string): Listed[] {
  const [, slug = "", label = ""] = /^(\S+)(?:\s+(.+))?$/.exec(line.trim()) ?? [];
  const isModel = /^[A-Za-z0-9][A-Za-z0-9._]*-[A-Za-z0-9._-]*$/.test(slug) && !slug.startsWith("gpt-oss-");
  return isModel ? [{ slug, label: label.trim() }] : [];
}

function entry(
  { slug, label }: Listed,
  efforts: readonly AgyEffort[] | undefined,
  options: ListingOptions,
): ModelCatalogEntry {
  const { contextWindow, maxTokens, pricing } = resolveModelMetadata(slug, {
    modelLabel: label,
    ...options,
  });
  return {
    id: slugify(slug),
    slug,
    displayName: label,
    ...(efforts ? { efforts } : {}),
    contextWindow,
    maxTokens,
    pricing,
    isOrchestrator: isOrchestratorModel(slug),
    inputLimits: isClaude(`${slug} ${label}`) ? CLAUDE_INPUT : GEMINI_INPUT,
  };
}

/** The models `agy models` lists; those that differ only in their effort become one, which Pi's thinking level steers. */
export function entriesFromRaw(raw: string, options: ListingOptions = {}): ModelCatalogEntry[] {
  const families = Map.groupBy(raw.split(/\r?\n/).flatMap(parseLine), ({ slug }) => TIER_SLUG.exec(slug)?.[1] ?? slug);
  return [...families].flatMap(([base, listed]) => {
    const tiers = new Set(listed.map(({ slug }) => TIER_SLUG.exec(slug)?.[2]));
    const efforts = EFFORTS.filter((effort) => tiers.has(effort));
    if (efforts.length < 2 || !/^(?:gemini|claude)-/.test(base))
      return listed.map(({ slug, label }) => entry({ slug, label: label || slug }, undefined, options));
    const labels = listed.map(({ label }) => label.replace(/\s*\((?:Max|XHigh|High|Medium|Low)\)\s*$/i, "").trim());
    return [entry({ slug: base, label: labels.find(Boolean) ?? base }, efforts, options)];
  });
}

export function isIncomplete(entries: readonly ModelCatalogEntry[]): boolean {
  return CORE_MODEL_IDS.some((id) => !entries.some((known) => known.id === id));
}

/** The list with what the offline one has besides, so that a broken listing hides no model. */
export function completed(entries: readonly ModelCatalogEntry[], options?: ListingOptions): ModelCatalogEntry[] {
  if (!isIncomplete(entries)) return [...entries];
  const known = new Set(entries.map(({ id }) => id));
  return [...entries, ...entriesFromRaw(FALLBACK_MODELS_RAW, options).filter(({ id }) => !known.has(id))];
}
