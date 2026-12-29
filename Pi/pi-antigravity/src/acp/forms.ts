import type { JsonRecord } from "../kit/json.ts";
import { asNonNegInt, finiteNumber, plainObject } from "../values.ts";
import { JsonRpcResponseError } from "./jsonrpc.ts";

export type FormValue = string | number | boolean | string[];
export type FormAnswer = { action: "accept"; content: Record<string, FormValue> } | { action: "decline" | "cancel" };

export interface FormOption {
  value: string;
  title: string;
  description: string;
}

export interface FormField {
  name: string;
  title: string;
  description: string;
  type: "string" | "number" | "integer" | "boolean" | "array";
  required: boolean;
  initial?: FormValue;
  options?: FormOption[];
  format?: string;
  min?: number;
  max?: number;
}

export interface Form {
  message: string;
  fields: FormField[];
}

export function invalidForm(): never {
  throw new JsonRpcResponseError({ code: -32602, message: "Invalid or unsupported ACP form" });
}

function text(value: unknown): string {
  return typeof value === "string" ? value : invalidForm();
}

function unique(values: unknown): string[] {
  if (!Array.isArray(values) || !values.every((item) => typeof item === "string")) invalidForm();
  if (new Set(values).size !== values.length) invalidForm();
  return values;
}

function checkKeys(raw: JsonRecord, allowed: readonly string[]): void {
  for (const key of Object.keys(raw)) if (key !== "_meta" && !allowed.includes(key) && raw[key] != null) invalidForm();
}

function optionsOf(raw: JsonRecord, multiple: boolean): FormOption[] {
  const items = multiple ? (plainObject(raw.items) ?? invalidForm()) : raw;
  const titled = multiple ? items.anyOf : items.oneOf;
  if (multiple) {
    checkKeys(items, ["type", "anyOf", "enum"]);
    if (items.type !== undefined && items.type !== "string") invalidForm();
  }
  if (items.enum != null) {
    if (titled != null || (multiple && items.type !== "string")) invalidForm();
    const values = unique(items.enum);
    if (!values.length) invalidForm();
    return values.map((value) => ({ value, title: value, description: "" }));
  }
  if (!Array.isArray(titled) || !titled.length) invalidForm();
  const choices = titled.map((entry) => {
    const option = plainObject(entry) ?? invalidForm();
    checkKeys(option, ["const", "title", "description"]);
    return { value: text(option.const), title: text(option.title), description: text(option.description ?? "") };
  });
  unique(choices.map(({ value }) => value));
  return choices;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(value);
}

const formats = new Map<string, (value: string) => boolean>([
  ["email", (value) => /^[^\s@]+@[^\s@]+$/.test(value)],
  ["uri", (value) => URL.canParse(value)],
  ["date", validDate],
  [
    "date-time",
    (value) =>
      validDate(value.slice(0, 10)) &&
      /^.{10}T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) &&
      Number.isFinite(Date.parse(value)),
  ],
]);

function isValue(value: unknown): value is FormValue {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    finiteNumber(value) !== undefined ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

export function problem(field: FormField, value: FormValue | undefined): string | undefined {
  if (value === undefined) return field.required ? "Required" : undefined;
  const { type, min, max, options, format } = field;
  let size: number;
  let unit = "";
  if (type === "boolean") return typeof value === "boolean" ? undefined : "Choose Yes or No";
  if (type === "array") {
    if (!Array.isArray(value) || new Set(value).size !== value.length) return "Select distinct options";
    const offered = new Set(options?.map((option) => option.value));
    if (!value.every((item) => offered.has(item))) return "Choose only listed options";
    size = value.length;
    unit = " options";
  } else if (type === "string") {
    if (typeof value !== "string") return "Enter text";
    if (options && !options.some((option) => option.value === value)) return "Choose a listed option";
    if (format && !formats.get(format)?.(value)) return `Enter a valid ${format}`;
    if (min === undefined && max === undefined) return undefined;
    size = Array.from(value).length;
    unit = " characters";
  } else {
    if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number";
    if (type === "integer" && !Number.isSafeInteger(value)) return "Enter a whole number";
    size = value;
  }
  if (min !== undefined && size < min) return `At least ${min}${unit}`;
  if (max !== undefined && size > max) return `At most ${max}${unit}`;
  return undefined;
}

function parseField(name: string, value: unknown, required: boolean): FormField {
  const raw = plainObject(value) ?? invalidForm();
  const { type } = raw;
  if (type !== "string" && type !== "boolean" && type !== "number" && type !== "integer" && type !== "array")
    invalidForm();
  const field: FormField = {
    name,
    type,
    title: text(raw.title ?? name),
    description: text(raw.description ?? ""),
    required,
  };
  const allowed = ["type", "title", "description", "default"];
  const bounds = (lo: string, hi: string, read: (value: unknown) => number | undefined) => {
    allowed.push(lo, hi);
    if (raw[lo] != null) field.min = read(raw[lo]) ?? invalidForm();
    if (raw[hi] != null) field.max = read(raw[hi]) ?? invalidForm();
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) invalidForm();
  };
  if (type === "string") {
    bounds("minLength", "maxLength", asNonNegInt);
    allowed.push("format", "oneOf", "enum");
    if (raw.format != null) {
      field.format = text(raw.format);
      if (!formats.has(field.format)) invalidForm();
    }
    if (raw.enum != null || raw.oneOf != null) field.options = optionsOf(raw, false);
  } else if (type === "array") {
    bounds("minItems", "maxItems", asNonNegInt);
    allowed.push("items");
    field.options = optionsOf(raw, true);
    if ((field.min ?? 0) > field.options.length) invalidForm();
  } else if (type !== "boolean") bounds("minimum", "maximum", finiteNumber);
  // Do not run agent-supplied regexes or silently accept constraints Pi cannot enforce.
  checkKeys(raw, allowed);
  if (raw.default != null) {
    if (!isValue(raw.default) || problem(field, raw.default)) invalidForm();
    field.initial = raw.default;
  }
  return field;
}

export function parseForm(raw: JsonRecord): Form {
  if (raw.mode !== "form" || raw.requestId != null || raw.url != null || raw.elicitationId != null) invalidForm();
  const schema = plainObject(raw.requestedSchema) ?? invalidForm();
  checkKeys(schema, ["$schema", "title", "description", "type", "properties", "required", "additionalProperties"]);
  if (schema.type !== undefined && schema.type !== "object") invalidForm();
  if (schema.additionalProperties != null && typeof schema.additionalProperties !== "boolean") invalidForm();
  const properties = schema.properties === undefined ? {} : (plainObject(schema.properties) ?? invalidForm());
  const required = new Set(unique(schema.required ?? []));
  for (const name of required) if (!Object.hasOwn(properties, name)) invalidForm();
  const fields = Object.entries(properties).map(([name, value]) => parseField(name, value, required.has(name)));
  const message = [text(raw.message), text(schema.title ?? ""), text(schema.description ?? "")]
    .filter(Boolean)
    .join("\n");
  return { message, fields };
}
