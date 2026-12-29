// A deterministic "perfect translator" for the hard-prompt corpus: it finds the
// case a masked text came from and answers with that case's reference translation
// under the same placeholders. References must retain every literal byte.
import { protectLiterals } from "../../shared/core.mjs";

const TOKEN = /__PT_[a-f0-9]{8}_\d+__/gu;

export function referenceTranslator(cases, target) {
  const table = cases.map((item) => ({ item, literals: protectLiterals(item.source, { output: target === "chinese", lines: target === "english" }).state.literals.map((part) => part.value) }));
  return (masked) => {
    for (const { item, literals } of table) {
      // A placeholder's random prefix never occurs in the source; token-like text
      // the user typed (an injection attempt) is ordinary prose.
      const tokens = (masked.match(TOKEN) || []).filter((token) => !item.source.includes(token));
      if (tokens.length !== literals.length) continue;
      let restored = masked;
      tokens.forEach((token, index) => { restored = restored.replace(token, () => literals[index]); });
      if (restored !== item.source) continue;
      const remaining = new Map();
      literals.forEach((value, index) => {
        if (!remaining.has(value)) remaining.set(value, []);
        remaining.get(value).push(tokens[index]);
      });
      if (!remaining.size) return item[target];
      // Match the longest literal first, before inserting any markers: a short
      // filename may also occur inside a longer protected path, and repeated
      // literals each need their own token. Do not rescan the translated prose.
      const pattern = [...remaining.keys()].sort((a, b) => b.length - a.length)
        .map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|");
      const translated = item[target].replace(new RegExp(pattern, "gu"), (value) => {
        const token = remaining.get(value).shift();
        if (!token) throw new Error(`Reference duplicates a protected literal in ${item.id}: ${value}`);
        return token;
      });
      for (const [value, unused] of remaining) {
        if (unused.length) throw new Error(`Reference changes or omits a protected literal in ${item.id}: ${value}`);
      }
      return translated;
    }
    throw new Error(`Not a corpus source: ${masked.slice(0, 80)}`);
  };
}
