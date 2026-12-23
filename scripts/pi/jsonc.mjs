const STRING_OR_COMMENT = /("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const STRING_OR_TRAILING_COMMA = /("(?:[^"\\\n]|\\.)*")|,(\s*[}\]])/g;

/** JSON with comments and trailing commas, as tsconfig.json and knip.jsonc allow. */
export function parseJsonc(text, label = "JSON") {
  const plain = text
    .replace(STRING_OR_COMMENT, (_match, string) => string ?? "")
    .replace(STRING_OR_TRAILING_COMMA, (_match, string, close) => string ?? close);
  try {
    return JSON.parse(plain);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
