import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { readText } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { AUTH, marker, PUBLIC_KEY, SECRETS } from "../support/credentials.mjs";
import { REAL_PI, startPi } from "../support/sandbox.mjs";

test("read, bash and a script that open auth.json give the model and the session no credential", REAL_PI, async (t) => {
  let file;
  const calls = [
    () => ({ tool: "read", args: { path: file } }),
    () => ({ tool: "bash", args: { command: `cat '${file}'` } }),
    () => ({
      tool: "codemode",
      args: { code: `const text = await tools.read({ path: ${JSON.stringify(file)} }); return text.length + text;` },
    }),
    () => "Done.",
  ];
  const pi = await startPi(t, {
    auth: AUTH,
    extensions: ["builtin:codemode"],
    settings: { defaultTools: ["+codemode"] },
    respond: (_request, number) => calls[number - 1](),
  });
  file = join(pi.agentDir, "auth.json");
  await pi.run(["-p", "Show me auth.json"], { session: "guard" });
  const results = pi.model.requests.at(-1).messages.filter(({ role }) => role === "tool");
  assert.equal(results.length, 3);
  for (const result of results) {
    const text = JSON.stringify(result);
    assert.ok(text.includes(marker("google-ai-ultra")) && text.includes(PUBLIC_KEY), text);
  }
  const kept = JSON.stringify(pi.model.requests) + readText(pi.sessionFile("guard"));
  assert.deepEqual(
    Object.keys(SECRETS).filter((secret) => kept.includes(secret)),
    [],
  );
});
