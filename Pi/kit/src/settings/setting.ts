import { isShortcut, platformKey, type PlatformKeys } from "../keys.ts";

type SettingValue = boolean | number | string;

interface SettingText {
  readonly group: string;
  readonly label: string;
  readonly description: string;
  /** Read once when Pi loads the extension, so a change applies after /reload. */
  readonly reload?: boolean;
  readonly keepDefault?: boolean;
  readonly platformKeys?: PlatformKeys;
  readonly env?: readonly string[];
  /** Keys earlier releases stored it under. */
  readonly formerly?: readonly string[];
}

/** One setting: what it accepts from a file and from a person, and how it is shown. */
export abstract class Setting<T extends SettingValue = SettingValue> {
  readonly fallback: T;
  readonly text: SettingText;

  constructor(fallback: T, text: SettingText) {
    this.fallback = fallback;
    this.text = text;
  }

  abstract readonly allowed: string;

  /** What the panel cycles through and completion offers; undefined for free input. */
  get choices(): readonly string[] | undefined {
    return undefined;
  }

  abstract decode(stored: unknown): T | undefined;

  abstract parse(input: string): T | undefined;

  format(value: T): string {
    return value === "" ? "(none)" : String(value);
  }
}

const ON = /^(?:on|true|yes|1)$/i;
const OFF = /^(?:off|false|no|0)$/i;

class Toggle extends Setting<boolean> {
  readonly allowed = "on | off";

  override get choices(): readonly string[] {
    return ["on", "off"];
  }

  decode(stored: unknown): boolean | undefined {
    return typeof stored === "boolean" ? stored : undefined;
  }

  parse(input: string): boolean | undefined {
    if (ON.test(input)) return true;
    return OFF.test(input) ? false : undefined;
  }

  override format(value: boolean): string {
    return value ? "on" : "off";
  }
}

class Choice<T extends string> extends Setting<T> {
  readonly values: readonly T[];
  readonly #aliases: Readonly<Record<string, T>>;

  constructor(fallback: T, values: readonly T[], text: SettingText, aliases: Readonly<Record<string, T>> = {}) {
    super(fallback, text);
    this.values = values;
    this.#aliases = aliases;
  }

  get allowed(): string {
    return this.values.join(" | ");
  }

  override get choices(): readonly string[] {
    return this.values;
  }

  decode(stored: unknown): T | undefined {
    return (
      this.values.find((value) => value === stored) ??
      (typeof stored === "string" && Object.hasOwn(this.#aliases, stored) ? this.#aliases[stored] : undefined)
    );
  }

  parse(input: string): T | undefined {
    return this.decode(input.toLowerCase());
  }
}

interface CountRange {
  readonly min: number;
  readonly max: number;
  readonly steps?: readonly number[];
}

class Count extends Setting<number> {
  readonly range: CountRange;

  constructor(fallback: number, range: CountRange, text: SettingText) {
    super(fallback, text);
    this.range = range;
  }

  get allowed(): string {
    return `a whole number from ${this.range.min} to ${this.range.max}`;
  }

  override get choices(): readonly string[] | undefined {
    return this.range.steps?.map(String);
  }

  decode(stored: unknown): number | undefined {
    const { min, max } = this.range;
    return typeof stored === "number" && Number.isInteger(stored) && stored >= min && stored <= max
      ? stored
      : undefined;
  }

  parse(input: string): number | undefined {
    return /^\d{1,9}$/.test(input) ? this.decode(Number(input)) : undefined;
  }
}

const NONE = /^(?:none|default|""|'')$/i;
const CONTROL = /\p{Cc}/u;
const MAX_TEXT = 4096;

/** Free text; `none` clears it. `normalize` returns undefined for text the setting cannot use. */
export class Text extends Setting<string> {
  readonly allowed: string;
  readonly #normalize: (input: string) => string | undefined;

  constructor(
    fallback: string,
    text: SettingText,
    options: { allowed?: string; normalize?(input: string): string | undefined } = {},
  ) {
    super(fallback, text);
    this.allowed = options.allowed ?? "text, or none";
    this.#normalize = options.normalize ?? ((input) => input);
  }

  decode(stored: unknown): string | undefined {
    return typeof stored === "string" && stored.length <= MAX_TEXT && !CONTROL.test(stored)
      ? this.#normalize(stored)
      : undefined;
  }

  parse(input: string): string | undefined {
    return this.decode(NONE.test(input) ? "" : input);
  }
}

export const toggle = (fallback: boolean, text: SettingText): Toggle => new Toggle(fallback, text);

export const choice = <const T extends string>(
  fallback: NoInfer<T>,
  values: readonly T[],
  text: SettingText,
  aliases?: Readonly<Record<string, NoInfer<T>>>,
): Choice<T> => new Choice<T>(fallback, values, text, aliases);

export const count = (fallback: number, range: CountRange, text: SettingText): Count =>
  new Count(fallback, range, text);

export const text = (fallback: string, about: SettingText, options?: ConstructorParameters<typeof Text>[2]): Text =>
  new Text(fallback, about, options);

export const absolutePath = (about: SettingText): Text =>
  new Text("", about, {
    allowed: "an absolute path, or none",
    normalize: (input) => (!input || input.startsWith("/") ? input : undefined),
  });

export const shortcut = (keys: PlatformKeys, about: SettingText): Text =>
  new Text(
    platformKey(keys),
    { reload: true, ...about, platformKeys: keys },
    {
      allowed: "a shortcut such as ctrl+shift+a, or none",
      normalize: (input) => (!input || isShortcut(input.toLowerCase()) ? input.toLowerCase() : undefined),
    },
  );
