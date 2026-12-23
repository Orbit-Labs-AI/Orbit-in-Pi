type Position = "sub" | "sup";

function alphabet(input: string, output: string): ReadonlyMap<string, string> {
  const glyphs = Array.from(output);
  if (input.length !== glyphs.length) throw new Error("Incomplete script alphabet.");
  return new Map(Array.from(input, (character, index) => [character, glyphs[index]!]));
}

const COMMON = {
  sup: alphabet("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ"),
  sub: alphabet("0123456789+-=()aeoxhklmnpst", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜ"),
};
const MATH_ONLY = {
  sup: alphabet("−′", "⁻′"),
  sub: alphabet("−ijruv", "₋ᵢⱼᵣᵤᵥ"),
};

export function scriptGlyphs(text: string, position: Position, math = false): string | undefined {
  let rendered = "";
  for (const character of text) {
    const glyph = COMMON[position].get(character) ?? (math ? MATH_ONLY[position].get(character) : undefined);
    if (!glyph) return;
    rendered += glyph;
  }
  return rendered;
}
