import type { Look } from "../kit/layout/look.ts";
import type { Appearance } from "../protocol/snapshot.ts";
import type { CacheStatus } from "../usage/cache-health.ts";

export type Color = Parameters<Look["fg"]>[0];
/** A sign or a word in its color. It has to say the same without the color. */
export type Mark = readonly [Color, string];

type Rgb = readonly [red: number, green: number, blue: number, basic: number];

const FAINT = [
  [82, 89, 102, 90],
  [161, 161, 170, 90],
] as const;
/** Text in two strengths, an accent for what runs or is selected, a tone for warnings, and a faint one for lines alone. */
const COLORS: Readonly<Record<Color, readonly [dark: Rgb, light: Rgb]>> = {
  text: [
    [235, 238, 244, 97],
    [24, 24, 27, 30],
  ],
  muted: [
    [148, 156, 170, 37],
    [94, 94, 102, 90],
  ],
  accent: [
    [106, 171, 250, 94],
    [32, 88, 208, 34],
  ],
  warning: [
    [251, 191, 36, 93],
    [150, 82, 4, 33],
  ],
  dim: FAINT,
  borderMuted: FAINT,
};
const SELECTED = [
  ["\x1b[48;2;30;41;59m", "\x1b[48;5;237m"],
  ["\x1b[48;2;226;232;240m", "\x1b[47m"],
] as const;

/** The colors of the dashboard. They follow Pi's theme, unless the user picked the others until that changes. */
export class Colors implements Look {
  readonly #truecolor: boolean;
  #host: Appearance;
  #shown: Appearance;

  constructor(host: Appearance, truecolor: boolean) {
    this.#truecolor = truecolor;
    this.#host = this.#shown = host;
  }

  get shown(): Appearance {
    return this.#shown;
  }

  /** Repeated reports of the same theme leave the user's own pick alone. */
  follow(host: Appearance): void {
    if (host !== this.#host) this.#host = this.#shown = host;
  }

  toggle(): void {
    this.#shown = this.#shown === "dark" ? "light" : "dark";
  }

  readonly fg = (color: Color, text: string): string => {
    if (!text) return "";
    const [red, green, blue, basic] = COLORS[color][this.#side];
    return `\x1b[${this.#truecolor ? `38;2;${red};${green};${blue}` : basic}m${text}\x1b[39m`;
  };

  readonly bg = (_color: "selectedBg", text: string): string =>
    `${SELECTED[this.#side][this.#truecolor ? 0 : 1]}${text}\x1b[49m`;

  readonly bold = (text: string): string => (text ? `\x1b[1m${text}\x1b[22m` : "");

  get #side(): 0 | 1 {
    return this.#shown === "dark" ? 0 : 1;
  }
}

const CACHE: Readonly<Record<CacheStatus, Mark>> = {
  cached: ["muted", "cached"],
  fresh: ["muted", "new"],
  mixed: ["muted", "in part"],
  partial: ["warning", "! in part"],
  eviction: ["warning", "! evicted"],
  idle_ttl: ["warning", "! expired"],
  model_switch: ["warning", "! switched"],
  unknown: ["muted", ""],
};

/** What became of the prompt cache, in a word. */
export const cacheMark = (status: CacheStatus): Mark => CACHE[status] ?? CACHE.unknown;
