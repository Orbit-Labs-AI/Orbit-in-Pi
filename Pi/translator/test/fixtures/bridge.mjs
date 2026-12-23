import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "../../claude-code/bridge.mjs";

export function setup(t, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), "translation-native-worker-"));
  const values = { TRANSLATOR_CONFIG: join(dir, "config.json"), TRANSLATOR_DISABLE: "0", TRANSLATOR_NO_PERSIST: "0", TRANSLATOR_PI: "/no-pi-installed" };
  const old = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  writeFileSync(values.TRANSLATOR_CONFIG, JSON.stringify(config));
  t.after(() => { for (const [key, value] of Object.entries(old)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } rmSync(dir, { recursive: true, force: true }); });
  return { dir, journal: join(dir, "claude-sessions/session-a.jsonl"), cache: join(dir, "history/input.jsonl") };
}
export const input = { operation: "input", sessionId: "session-a", model: "claude-opus-5-5", text: "请检查 `tyop/中文.ts`，不要修改。", modes: { appendLanguageInstruction: true } };
export const translated = (p) => p.request.prompt.replace("请检查", "Please check").replace("，不要修改。", "; do not modify.");
// The end sentinel of the first request a prepared step asks for.
export const marker = (p) => p.continuation.endMarkers[p.continuation.pending[0]];
export const finish = (p, text = translated(p), response = {}) => runBridge({ operation: "finish", sessionId: "session-a", continuation: JSON.parse(JSON.stringify(p.continuation)), response: { isAnswered: true, text: text + "\n" + marker(p), ...response } });
