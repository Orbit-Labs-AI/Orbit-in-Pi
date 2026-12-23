/** A model slug that ends with an effort, such as `gemini-4-neon-high`. */
export const TIER_SLUG = /^(.+)-(max|xhigh|high|medium|low)$/;

/** An Orchestrator plans with one model and executes with another; it has no effort of its own. */
export function isOrchestratorModel(slug: string): boolean {
  return /^gemini-pro-orchestrator(?:-[a-z0-9._-]+)?$/i.test(slug.trim());
}

/** Claude has limits of its own; `name` is a slug, a label or both. */
export const isClaude = (name: string): boolean => /claude/i.test(name);

export function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
