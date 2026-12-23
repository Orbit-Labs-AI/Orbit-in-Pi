import { resolve } from "node:path";
/** One line of JSON for each test file: how long it took, and its failures. The spec report goes to the terminal. */
export default async function* report(source) {
  const files = new Map();
  for await (const { type, data } of source) {
    if (type === "test:summary" && data.file && !data.success) {
      const entry = files.get(data.file) ?? { file: data.file, tests: [] };
      files.set(data.file, { ...entry, failed: true });
    }
    if (!["test:pass", "test:fail"].includes(type) || !data.file || data.details?.type === "suite") continue;
    const entry = files.get(data.file) ?? { file: data.file, failed: false, tests: [] };
    files.set(data.file, entry);
    if (type === "test:fail" && !data.todo && !data.skip) entry.failed = true;
    // Node emits a synthetic pass named after the file when no test ran.
    if (!data.skip && !data.todo && (data.line !== 1 || data.column !== 1 || resolve(data.name) !== data.file))
      entry.ran = true;
    if (data.nesting === 0) entry.tests.push({ name: data.name, ms: data.details?.duration_ms ?? 0 });
  }
  for (const entry of files.values()) yield `${JSON.stringify(entry)}\n`;
}
