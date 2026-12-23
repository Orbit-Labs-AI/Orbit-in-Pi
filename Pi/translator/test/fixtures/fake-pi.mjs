#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const flags = process.argv.slice(2);
for (const flag of ["--no-session", "--no-extensions", "--no-tools", "--no-context-files", "--no-approve"]) {
  assert.ok(flags.includes(flag), `Missing isolation flag: ${flag}`);
}
assert.ok(flags.includes("--append-system-prompt"), "Explicitly override APPEND_SYSTEM.md discovery");
assert.equal(flags[flags.indexOf("--append-system-prompt") + 1], "");
assert.equal(process.env.TRANSLATOR_DISABLE, "1");
assert.equal(flags[flags.indexOf("--thinking") + 1], "medium", "Default translation thinking level");
const input = readFileSync(0, "utf8");
assert.ok(!flags.includes(input), "Prompt must be sent on stdin, not argv");
const text = flags.some((flag) => flag.includes("response translator"))
  ? input.replaceAll("Result ready.", "测试结果已准备好（仅供显示）。").replace("Read", "读取").replaceAll(" and ", " 和 ").replace("guide", "指南")
  : input.includes("这个输入不能") ? "Literal omitted." : input.replaceAll("请检查", "Please check");
console.log(JSON.stringify({ type: "session", id: "fixture" }));
console.log(JSON.stringify({
  type: "message_end",
  message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
}));
