/** The two places of Pi's prompt that Google's backend answers with 429 RESOURCE_EXHAUSTED, whatever the quota is. */
const HARNESS_SENTENCE = /\binside\s+pi,\s+a\s+coding\s+agent\s+harness\b/gi;
const HARNESS_REWORDED = "inside the pi coding agent harness";
const DOCS_INDEX_LINE = "- When asked about: extensions (docs/";

/** Pi's prompt, or a tool's description that quotes it, as Google takes it: one phrase reworded and one line left out. */
export function scrubPiSystemPrompt(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith(DOCS_INDEX_LINE))
    .join("\n")
    .replace(HARNESS_SENTENCE, HARNESS_REWORDED);
}
