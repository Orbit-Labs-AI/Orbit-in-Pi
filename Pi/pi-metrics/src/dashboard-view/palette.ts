import type { CacheStatus } from "../usage/cache-health.ts";

export type ThemeMode = "dark" | "light";
type Paint = (text: string) => string;

/** Text in three strengths, an accent for what runs or is selected, and one tone for warnings. */
type Tone = "fg" | "fg2" | "muted" | "accent" | "warn";
/** A sign in its tone. It has to say the same without the color. */
export type Mark = readonly [Tone, string];

export interface Palette extends Readonly<Record<Tone, Paint>> {
  /** For lines alone: words in it are too pale to read. */
  readonly faint: Paint;
  readonly bold: Paint;
  readonly selected: Paint;
  /** The open tab, and a filter that is on. */
  readonly active: Paint;
}

type Color = readonly [red: number, green: number, blue: number, basic: number];

const COLORS: Readonly<Record<Tone | "faint", readonly [dark: Color, light: Color]>> = {
  fg: [
    [242, 244, 248, 97],
    [24, 24, 27, 30],
  ],
  fg2: [
    [203, 210, 221, 37],
    [63, 63, 70, 30],
  ],
  muted: [
    [138, 146, 160, 90],
    [102, 102, 110, 90],
  ],
  faint: [
    [82, 89, 102, 90],
    [161, 161, 170, 90],
  ],
  accent: [
    [96, 165, 250, 94],
    [35, 94, 223, 34],
  ],
  warn: [
    [251, 191, 36, 93],
    [155, 85, 4, 33],
  ],
};
const SELECTED = [
  ["\x1b[48;2;30;41;59m", "\x1b[48;5;237m"],
  ["\x1b[48;2;226;232;240m", "\x1b[47m"],
] as const;
const ACTIVE = ["\x1b[48;2;37;99;235;38;2;255;255;255m", "\x1b[44;97m"] as const;

export function createPalette(mode: ThemeMode, truecolor: boolean): Palette {
  const side = mode === "dark" ? 0 : 1;
  const depth = truecolor ? 0 : 1;
  const ground = SELECTED[side][depth];
  const tone = (name: Tone | "faint"): Paint => {
    const [red, green, blue, basic] = COLORS[name][side];
    const open = truecolor ? `\x1b[38;2;${red};${green};${blue}m` : `\x1b[${basic}m`;
    return (text) => (text ? `${open}${text}\x1b[39m` : "");
  };
  return {
    fg: tone("fg"),
    fg2: tone("fg2"),
    muted: tone("muted"),
    faint: tone("faint"),
    accent: tone("accent"),
    warn: tone("warn"),
    bold: (text) => (text ? `\x1b[1m${text}\x1b[22m` : ""),
    // A text that was cut ends with a reset, which must not end the ground of its row.
    selected: (text) => `${ground}${text.replaceAll("\x1b[0m", `\x1b[0m${ground}`)}\x1b[0m`,
    active: (text) => (text ? `${ACTIVE[depth]}${text}\x1b[0m` : ""),
  };
}

export const mark = (p: Palette, [tone, sign]: Mark): string => p[tone](sign);

const CACHE: Readonly<Record<CacheStatus, Mark>> = {
  cached: ["muted", "cached"],
  fresh: ["muted", "new"],
  mixed: ["muted", "in part"],
  partial: ["warn", "in part"],
  eviction: ["warn", "evicted"],
  idle_ttl: ["warn", "expired"],
  model_switch: ["warn", "switched"],
  unknown: ["muted", ""],
};

/** What became of the prompt cache, in a word. */
export function cacheWord(p: Palette, status: CacheStatus): string {
  const [tone, word] = CACHE[status] ?? CACHE.unknown;
  return p[tone](tone === "warn" ? `! ${word}` : word);
}

/** What went wrong with the cache; undefined when nothing did. */
export function cacheLoss(p: Palette, status: CacheStatus): string | undefined {
  const [tone, word] = CACHE[status] ?? CACHE.unknown;
  return tone === "warn" ? p.warn(`! cache ${word}`) : undefined;
}
