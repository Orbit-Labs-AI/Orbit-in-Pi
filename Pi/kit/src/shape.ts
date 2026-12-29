import { isRecord, type JsonRecord } from "./json.ts";

export type Check = (value: unknown) => boolean;

type RequiredKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;

interface Fields<T> {
  readonly required: Readonly<Record<RequiredKeys<T>, Check>>;
  readonly optional?: Readonly<Record<OptionalKeys<T>, Check>>;
}

export const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);

export const oneOf = (values: readonly unknown[]): Check => {
  const known = new Set(values);
  return (value) => known.has(value);
};

export const listOf =
  (check: Check, max = Infinity): Check =>
  (value) =>
    Array.isArray(value) && value.length <= max && value.every(check);

export const matching =
  (pattern: RegExp, maxLength = Infinity) =>
  (value: unknown): value is string =>
    typeof value === "string" && value.length <= maxLength && pattern.test(value);

/** A finite number that is not negative. */
export function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** An amount that sums still hold exactly. */
export function isMeasure(value: unknown): value is number {
  return isAmount(value) && value <= Number.MAX_SAFE_INTEGER;
}

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export const isBoolean: Check = (value) => typeof value === "boolean";
export const isString: Check = (value) => typeof value === "string";

/** Whether each of these fields holds what it should, whatever else the record has. */
export const holds = (record: JsonRecord, checks: Readonly<Partial<Record<string, Check>>>): boolean =>
  Object.entries(checks).every(([key, check]) => check?.(record[key]));

/**
 * A record another program sends or stored, as a table of its fields: the compiler asks for every one of them. Senders
 * can add nothing: a record with a field nobody agreed on is refused whole, so that no text slips into a session.
 */
export class Shape<T extends object> {
  readonly #required: readonly (readonly [string, Check])[];
  readonly #optional: ReadonlyMap<string, Check>;
  readonly #known: ReadonlySet<string>;

  constructor({ required, optional }: Fields<T>) {
    this.#required = Object.entries<Check>(required);
    this.#optional = new Map(Object.entries<Check>(optional ?? {}));
    this.#known = new Set([...Object.keys(required), ...this.#optional.keys()]);
  }

  matches(value: unknown): value is T {
    return isRecord(value) && this.accepts(value) && Object.keys(value).every((key) => this.#known.has(key));
  }

  /** Whether the known fields hold what they should, whatever else the record has. */
  accepts(record: JsonRecord): record is JsonRecord & T {
    for (const [key, check] of this.#required) if (!Object.hasOwn(record, key) || !check(record[key])) return false;
    for (const [key, check] of this.#optional) if (Object.hasOwn(record, key) && !check(record[key])) return false;
    return true;
  }

  /** The known fields alone, copied: the sender may go on using its object. */
  pick(record: T): T {
    const source = record as JsonRecord;
    const keys = [...this.#known].filter((key) => Object.hasOwn(source, key));
    return Object.fromEntries(keys.map((key) => [key, source[key]])) as T;
  }

  read(value: unknown): T | undefined {
    return this.matches(value) ? this.pick(value) : undefined;
  }
}
