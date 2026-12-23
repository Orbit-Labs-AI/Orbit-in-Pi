import { isRecord, type JsonRecord } from "./kit/json.ts";

// What comes from AGY, a file or Pi's private members is `unknown`; these narrow it, and give undefined for anything else.

export function plainObject(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

export function asRecord(value: unknown): JsonRecord {
  return plainObject(value) ?? {};
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function firstString(...values: readonly unknown[]): string | undefined {
  return values.find((value) => typeof value === "string" && value.length > 0) as string | undefined;
}

export function firstField(record: JsonRecord | undefined, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = trimmedString(record?.[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asNonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function booleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function stringFields<K extends string>(record: JsonRecord, keys: readonly K[]): Partial<Record<K, string>> {
  const fields: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

export function namedRecords(raw: readonly unknown[]): (JsonRecord & { name: string })[] {
  return raw.flatMap((item) => {
    const name = trimmedString(plainObject(item)?.name);
    return name ? [{ ...asRecord(item), name }] : [];
  });
}

/** `{ [key]: value }`, or nothing without a value, so that a field AGY left out stays out. */
export function field<K extends string, V>(
  key: K,
  value: V | undefined | null | false | "" | 0,
): Partial<Record<K, V>> {
  return value ? ({ [key]: value } as Partial<Record<K, V>>) : {};
}

export function entryFor<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const known = map.get(key);
  if (known !== undefined) return known;
  const created = create();
  map.set(key, created);
  return created;
}
