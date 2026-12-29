import assert from "node:assert/strict";
import test from "node:test";
import { parseForm, problem } from "../../src/acp/forms.ts";

function fields(properties, required) {
  return parseForm({ mode: "form", message: "Answer?", requestedSchema: { type: "object", properties, required } })
    .fields;
}

test("a form accepts only valid, flat, typed defaults and unambiguous choices", () => {
  for (const field of [
    { type: "number", default: "5" },
    { type: "boolean", default: "false" },
    { type: "integer", default: 1.5 },
    { type: "number", minimum: 1, maximum: 0 },
    { type: "string", enum: ["A"], default: "B" },
    { type: "string", enum: ["A", "A"] },
    { type: "string", oneOf: [{ const: "A", title: "A" }, { title: "B" }] },
    { type: "string", oneOf: [], enum: ["A"] },
    { type: "string", minLength: -1 },
    { type: "string", pattern: ".*" },
    { type: "array", items: { type: "string", enum: ["A"] }, default: ["A", "A"] },
    { type: "array", items: { anyOf: [{ const: "A", title: "Alpha" }] }, minItems: 2 },
    { type: "array", items: { type: "object" } },
    { type: "object", properties: {} },
  ])
    assert.throws(() => fields({ field }), { code: -32602 }, JSON.stringify(field));
  assert.throws(() => fields({}, ["toString"]), { code: -32602 });
  assert.throws(() => parseForm({ mode: "form", message: "", requestedSchema: { oneOf: [{}] } }), { code: -32602 });
  assert.throws(() => fields({ a: { type: "boolean" } }, ["a", "a"]), { code: -32602 });
});

test("Unicode length, counts, number bounds and formats are checked on submitted values", () => {
  const [name, integer, number, several, uri, date, datetime, email] = fields(
    {
      name: { type: "string", minLength: 2, maxLength: 2 },
      integer: { type: "integer" },
      number: { type: "number", minimum: 0, maximum: 2 },
      several: { type: "array", items: { type: "string", enum: ["a", "b"] }, minItems: 1, maxItems: 1 },
      uri: { type: "string", format: "uri" },
      date: { type: "string", format: "date" },
      datetime: { type: "string", format: "date-time" },
      email: { type: "string", format: "email" },
    },
    ["integer"],
  );
  for (const [field, valid, invalid] of [
    [name, "😀中", ["😀", "ABC", true]],
    [integer, 0, [undefined, 1.2, 1e30, false]],
    [number, 0.5, [-1, 2.1, Number.NaN]],
    [several, ["a"], [[], ["a", "b"], ["c"], "a"]],
    [uri, "https://example.org/", ["bad uri"]],
    [date, "2024-02-29", ["2023-02-29", "2024-13-01"]],
    [datetime, "2024-02-29T13:00:00Z", ["2023-02-29T13:00:00Z", "2024-02-29"]],
    [email, "test@example.org", ["test", "user name@example.org"]],
  ]) {
    assert.equal(problem(field, valid), undefined);
    for (const value of invalid) assert.ok(problem(field, value), field.name);
  }
  assert.equal(problem(name, undefined), undefined, "an optional field may be omitted");
});
