import assert from "node:assert/strict";
import { rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { CredentialGuard } from "../../src/guard/guard.ts";
import { AuthFile } from "../../src/host/auth-file.ts";
import { ACCESS, API_KEY, AUTH, marker, OPEN, PRIVATE_KEY, REFRESH, SECRETS } from "../support/credentials.mjs";

const text = (value) => ({ type: "text", text: value });
const key = (value, env) => ({ type: "api_key", key: value, ...(env && { env }) });
const ULTRA = marker("google-ai-ultra");

/** A guard over an auth.json, or over none, and `hide`: what is left of a text a tool printed. */
function setup(t, auth = AUTH) {
  const agentDir = writeFiles(tempDir(t), auth === null ? {} : { "auth.json": auth });
  const guard = new CredentialGuard(new AuthFile(agentDir));
  const hide = (value) => guard.check({ content: [text(value)] })?.content[0].text ?? value;
  return { file: join(agentDir, "auth.json"), agentDir, guard, hide };
}

test("tokens, API keys, secret variables and private keys are hidden wherever they appear, and nothing else is", (t) => {
  const { hide } = setup(t);
  for (const [secret, slot] of Object.entries(SECRETS)) {
    assert.equal(hide(secret), marker(slot));
    assert.equal(hide(`x${secret}y ${secret}`), `x${marker(slot)}y ${marker(slot)}`);
  }
  for (const value of [...OPEN, "nothing to see", ""]) assert.equal(hide(value), value);
  const printed = hide(JSON.stringify(AUTH, null, 2));
  for (const secret of Object.keys(SECRETS)) assert.equal(printed.includes(secret), false, secret);
  for (const value of OPEN) assert.ok(printed.includes(value), value);
});

test("a key that names a variable or a command is no secret; its local parts and the filled-in key are", (t) => {
  const { hide } = setup(t, {
    reference: key("$SYNTHETIC_OPENAI_KEY_VARIABLE"),
    braced: key("${SYNTHETIC_LONG_ENV_NAME}"),
    command: key("!op read op://vault/synthetic-item"),
    local: key("p$$-${ONE}-$TWO$!", { ONE: "part1234", TWO: "part7890", AWS_PROFILE: "work", TOKEN_ENABLED: "true" }),
    mixed: key("$EXTERNAL-${PART}", { PART: "part4321" }),
    literal: key("$$-${not-$VAR2}"),
    escaped: key("synthetic-literal-$$value$!"),
    aws: { type: "api_key", env: { AWS_SECRET_ACCESS_KEY: "test1234", AWS_REGION: "us-east-1" } },
    padded: { type: "api_key", env: { AWS_SECRET_ACCESS_KEY: " synthetic-secret-with-spaces\n" } },
    token: { type: "oauth", refresh: "!synthetic-oauth-$part" },
    spaced: key(" synthetic-key-typed-with-spaces\n"),
  });
  const open =
    "$SYNTHETIC_OPENAI_KEY_VARIABLE ${SYNTHETIC_LONG_ENV_NAME} !op read op://vault/synthetic-item true work us-east-1";
  assert.equal(hide(open), open);
  for (const [value, slot] of [
    ["p$-part1234-part7890!", "local"],
    ["part1234", "local"],
    ["part7890", "local"],
    ["part4321", "mixed"],
    ["$-${not-$VAR2}", "literal"],
    ["synthetic-literal-$$value$!", "escaped"],
    ["synthetic-literal-$value!", "escaped"],
    ["test1234", "aws"],
    ["synthetic-secret-with-spaces", "padded"],
    ["!synthetic-oauth-$part", "token"],
    ["synthetic-key-typed-with-spaces", "spaced"],
  ])
    assert.equal(hide(`see ${value}.`), `see ${marker(slot)}.`);
});

test("public token endpoints stay readable but token fields and URLs with credentials are still private", (t) => {
  const endpoint = "https://example.invalid/oauth";
  const privateValues = [
    "https://example.invalid/?key=private",
    "https://u:p@example.invalid/token",
    "https://example.invalid/#private",
    "https://example.invalid/actual-token",
    "not-an-address-1234",
  ];
  const { hide } = setup(t, {
    fixture: {
      type: "oauth",
      tokenEndpoint: endpoint,
      env: { TOKEN_ENDPOINT: endpoint, TOKEN_URL: privateValues[0] },
      token_uri: privateValues[1],
      nested: { tokenEndpoint: privateValues[2] },
      accessToken: privateValues[3],
      other: { TOKEN_ENDPOINT: privateValues[4] },
    },
  });
  assert.equal(hide(endpoint), endpoint);
  for (const value of privateValues) assert.equal(hide(value), marker("fixture"));
});

test("placeholders of local servers stay readable; a short key is hidden only where it stands alone", (t) => {
  const placeholders = [
    "ollama",
    "lm-studio",
    "none",
    "dummy",
    "x",
    "a123456",
    "a12345😀",
    "plainlettersabc",
    "123456789012345",
  ];
  const { hide, guard } = setup(t, {
    ...Object.fromEntries(placeholders.map((value, index) => [`local-${index}`, key(value)])),
    short: key("Ab12.cd3"),
    oauth: { type: "oauth", access: "a12345678901234", refresh: "1234567" },
    long: key("abcdefghijklmnop"),
  });
  const inside = "preAb12.cd3 Ab12.cd3post _Ab12.cd3 Ab12.cd3_ 中Ab12.cd3 9a12345678901234 Ab12xcd3";
  const readable = `ollama list: ${placeholders.join(" ")} 1234567 ${inside}`;
  assert.equal(hide(readable), readable);
  assert.equal(
    hide(`${inside} (Ab12.cd3) key=a12345678901234! ZabcdefghijklmnopZ`),
    `${inside} (${marker("short")}) key=${marker("oauth")}! Z${marker("long")}Z`,
  );
  const patch = guard.check({ content: [], details: { alone: Buffer.from("Ab12.cd3"), inside: Buffer.from(inside) } });
  assert.deepEqual(patch.details, { alone: "[redacted binary data]", inside: Buffer.from(inside) });
});

test("a secret inside another is hidden with it, and a secret hidden in JSON escapes is found", (t) => {
  const inner = "synthetic-inner-secret-0123456789";
  const quoted = 'synthetic-"quoted"-key';
  const { hide } = setup(t, {
    a: key(inner),
    b: key(`prefix-${inner}-suffix`),
    c: key(quoted),
    d: key(`${inner}-and-more`),
  });
  assert.equal(hide(`prefix-${inner}-suffix ${inner}`), `${marker("b")} ${marker("a")}`);
  assert.equal(hide(`${inner}-and-more.`), `${marker("d")}.`);
  assert.equal(hide(JSON.stringify({ quoted })), `{"quoted":"${marker("c")}"}`);
});

test("details and structured content are cleaned in a copy; what Pi would drop with new content is returned", (t) => {
  const { guard } = setup(t);
  const details = { command: "cat auth.json", output: [`token ${ACCESS}`, { nested: REFRESH }], exitCode: 0 };
  const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
  const patch = guard.check({ content: [image, text(ACCESS)], details, structuredContent: { status: "ok" } });
  assert.deepEqual(patch, {
    content: [image, text(ULTRA)],
    details: { command: "cat auth.json", output: [`token ${ULTRA}`, { nested: ULTRA }], exitCode: 0 },
    structuredContent: { status: "ok" },
  });
  assert.equal(patch.content[0], image);
  assert.deepEqual(details.output[1], { nested: REFRESH }, "the tool's own object is left alone");
  assert.deepEqual(guard.check({ content: [text("ok")], structuredContent: { apiKey: API_KEY } }), {
    structuredContent: { apiKey: marker("deepseek-api-1") },
  });
  const clean = { content: [text("nothing")], details: { exitCode: 0 }, structuredContent: { ok: true } };
  assert.equal(guard.check(clean), undefined);
});

test("names, maps, sets, bytes and objects that contain themselves cannot carry a secret out", (t) => {
  const { guard } = setup(t);
  const details = {
    [ACCESS]: { value: REFRESH },
    bytes: Buffer.from(API_KEY),
    array: new Uint8Array(Buffer.from(API_KEY)),
    buffer: Uint8Array.from(Buffer.from(API_KEY)).buffer,
    latin1: Buffer.concat([Buffer.from([0xff]), Buffer.from(API_KEY)]),
    map: new Map([[API_KEY, ACCESS]]),
    set: new Set([ACCESS]),
    date: new Date(0),
  };
  details.self = details;
  const patch = guard.check({ content: [], details });
  const rendered = inspect(patch.details, { depth: null });
  for (const secret of [ACCESS, REFRESH, API_KEY]) assert.equal(rendered.includes(secret), false);
  for (const name of ["bytes", "array", "buffer", "latin1"])
    assert.equal(patch.details[name], "[redacted binary data]");
  assert.deepEqual([patch.details.self, patch.details.date], ["[circular reference]", new Date(0)]);
  assert.ok(details[ACCESS], "the tool's own object is left alone");
});

test("a secret is hidden as JSON and URLs write it", (t) => {
  const { hide } = setup(t, {
    google: { type: "oauth", refresh: REFRESH },
    odd: key("synthetic-\ud800-half-a-character"),
  });
  for (const written of [encodeURIComponent(REFRESH), REFRESH.replaceAll("/", "\\/")])
    assert.equal(hide(`refresh_token=${written}&x`), `refresh_token=${marker("google")}&x`);
});

test("a result that cannot be checked is withheld instead of passed on", (t) => {
  const { guard } = setup(t);
  const details = {
    get output() {
      throw new Error("no");
    },
  };
  const patch = guard.check({ content: [text(ACCESS)], details });
  assert.equal(patch.isError, true);
  assert.match(patch.content[0].text, /withheld this tool result/);
  assert.deepEqual(patch.details, {});
});

test("a refreshed token is hidden from the next result on, and the one it replaced stays hidden, also in later sessions", (t) => {
  const { file, agentDir, hide } = setup(t);
  const other = new CredentialGuard(new AuthFile(agentDir));
  const fresh = "ya29.synthetic-refreshed-access-token-9876543210";
  writeFileSync(file, JSON.stringify({ ...AUTH, "google-ai-ultra": { ...AUTH["google-ai-ultra"], access: fresh } }));
  assert.equal(hide(`${fresh} ${ACCESS}`), `${ULTRA} ${ULTRA}`);
  assert.equal(other.check({ content: [text(fresh)] }).content[0].text, ULTRA);
  writeFileSync(file, "{}");
  const reloaded = new CredentialGuard(new AuthFile(agentDir));
  assert.equal(reloaded.check({ content: [text(ACCESS)] }).content[0].text, ULTRA, "signed out, and Pi reloaded");
  assert.equal(setup(t, {}).hide(fresh), fresh, "another agent folder has secrets of its own");
});

test("account and decision reads protect intermediate credentials even after logout before the next result", (t) => {
  const agentDir = tempDir(t);
  const file = new AuthFile(agentDir);
  const guard = new CredentialGuard(file);
  writeFiles(agentDir, { "auth.json": { subscription: { type: "oauth", access: ACCESS, refresh: REFRESH } } });
  file.signIns();
  writeFiles(agentDir, { "auth.json": { decision: key(API_KEY) } });
  file.read();
  writeFiles(agentDir, { "auth.json": {} });
  const reloaded = new CredentialGuard(new AuthFile(agentDir));
  for (const instance of [reloaded, guard]) {
    const result = instance.check({ content: [text(ACCESS)], details: [REFRESH, API_KEY] });
    assert.deepEqual(result, {
      content: [text(marker("subscription"))],
      details: [marker("subscription"), marker("decision")],
    });
  }
});

test("an auth.json that is half written, deleted, or starts with a byte order mark hides what it should", (t) => {
  const { file, hide } = setup(t);
  writeFileSync(file, '{"google-ai-ultra": {"type": "oauth", "acc');
  assert.equal(hide(PRIVATE_KEY), ULTRA);
  writeFileSync(file, `\ufeff${JSON.stringify({ later: key("synthetic-key-after-a-mark") })}`);
  assert.equal(hide("synthetic-key-after-a-mark"), marker("later"));
  rmSync(file);
  assert.equal(hide(PRIVATE_KEY), ULTRA);
  assert.equal(setup(t, null).hide(ACCESS), ACCESS);
  assert.equal(setup(t, [AUTH]).guard.check({ content: [text(ACCESS)] })?.isError, true, "an array cannot be verified");
});

test("a 300 KB auth.json with sixty subscriptions is read", (t) => {
  const tokens = Array.from({ length: 60 }, (_, n) => `eyJ-synthetic-${n}-${"x".repeat(5000)}`);
  const auth = Object.fromEntries(tokens.map((access, n) => [`openai-sub-${n}`, { type: "oauth", access }]));
  const { hide } = setup(t, auth);
  assert.equal(hide(`${tokens[7]} ${tokens[59]}`), `${marker("openai-sub-7")} ${marker("openai-sub-59")}`);
});

/** Repeatable numbers below a bound. */
function numbers(seed) {
  let state = seed;
  return (bound) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % bound;
  };
}

test("no text gets a secret past the guard, and no near miss is touched", (t) => {
  const next = numbers(20261222);
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_."\\ \n密';
  const word = (length, from = letters.length) => Array.from({ length }, () => letters[next(from)]).join("");
  // The shortest ones, long ones, and families that share their first characters, as real tokens do.
  const auth = Object.fromEntries(
    Array.from({ length: 60 }, (_, n) => [
      `slot-${n}`,
      { type: "oauth", access: `eyJhbGci${word(n % 3 ? 8 : 400, 64)}`, refresh: word(16 + next(40), 64) },
    ]),
  );
  const { guard } = setup(t, auth);
  const secrets = Object.values(auth).flatMap(({ access, refresh }) => [access, refresh]);
  const pick = () => secrets[next(secrets.length)];
  for (let round = 0; round < 1500; round++) {
    const planted = round % 3 ? [pick(), pick()].slice(0, 1 + next(2)) : [];
    const nearMisses = round % 5 ? [] : [pick().slice(0, 15), "|", pick().slice(-15)];
    const input = [word(next(40)), ...planted.flatMap((secret) => [secret, word(next(40))]), ...nearMisses].join("");
    const patch = guard.check({
      content: [text(input)],
      details: { nested: [input] },
      structuredContent: { [input]: 1 },
    });
    const holds = secrets.some((secret) => input.includes(secret));
    assert.equal(patch !== undefined, holds, JSON.stringify(input));
    for (const secret of holds ? secrets : []) assert.equal(JSON.stringify(patch).includes(secret), false);
  }
});

test("after days of refreshed tokens a result is checked as fast as at the start, with a secret in it or without", (t) => {
  const { file, guard, hide } = setup(t);
  const output = "export const rate = 0.25; // eyJ rt- ya29 tokens\n".repeat(20_000);
  const fastest = (value) =>
    Math.min(
      ...Array.from({ length: 15 }, () => {
        const started = performance.now();
        guard.check({ content: [text(value)] });
        return performance.now() - started;
      }),
    );
  const before = Math.max(fastest(output), fastest(output + ACCESS));
  for (let hour = 0; hour < 400; hour++) {
    const access = `eyJ-synthetic-${hour}-${"x".repeat(1200)}`;
    writeFileSync(
      file,
      JSON.stringify({ rotating: { type: "oauth", access, refresh: `rt-synthetic-refresh-${hour}` } }),
    );
    guard.check({ content: [] });
  }
  assert.equal(hide("see rt-synthetic-refresh-7."), `see ${marker("rotating")}.`);
  const after = Math.max(fastest(output), fastest(output + ACCESS));
  assert.ok(after < before * 4 + 1, `${after.toFixed(2)} ms instead of ${before.toFixed(2)} ms for a megabyte`);
});

test("an existing marker in a collection does not keep the original credential beside it", (t) => {
  const { guard } = setup(t);
  const details = {
    set: new Set([ACCESS, ULTRA]),
    map: new Map([
      [ACCESS, 42],
      [ULTRA, 42],
    ]),
  };
  const patch = guard.check({ content: [], details });
  const clean = patch?.details ?? details;
  assert.equal(clean.set.has(ACCESS), false);
  assert.equal(clean.map.has(ACCESS), false);
  assert.ok(clean.set.has(ULTRA) && clean.map.has(ULTRA));
});

test("literal secrets in text metadata and image blocks never survive a tool result", (t) => {
  const { guard } = setup(t);
  const content = [
    { ...text("ok"), textSignature: ACCESS },
    { type: "image", mimeType: "image/png", data: REFRESH },
  ];
  const clean = guard.check({ content })?.content ?? content;
  assert.equal(clean[0].textSignature, ULTRA);
  assert.equal(clean[1].type, "text");
  assert.equal(JSON.stringify(clean).includes(REFRESH), false);
});

test("the value Pi serializes cannot change after its credential check", (t) => {
  const { guard } = setup(t);
  let reads = 0;
  const details = {
    get rotating() {
      return ++reads === 1 ? "checked" : ACCESS;
    },
    custom: {
      toJSON() {
        return REFRESH;
      },
    },
  };
  const patch = guard.check({ content: [], details });
  const saved = JSON.stringify(patch?.details ?? details);
  assert.equal(saved.includes(ACCESS) || saved.includes(REFRESH), false);
});

test("a credential store that cannot be checked withholds results until it is readable", (t) => {
  const { file, guard } = setup(t, null);
  mkdirSync(file);
  const withheld = guard.check({ content: [text("unchecked")] });
  assert.equal(withheld?.isError, true);
  assert.ok(withheld.content[0].text.includes(file), "it names the file to repair");
  rmSync(file, { recursive: true });
  writeFileSync(file, JSON.stringify(AUTH));
  assert.equal(guard.check({ content: [text(ACCESS)] }).content[0].text, ULTRA);
});

test("an unreadable first snapshot cannot silently disable the guard", (t) => {
  const { guard, file } = setup(t, "{");
  const patch = guard.check({ content: [text("unchecked")] });
  assert.equal(patch?.isError, true);
  writeFileSync(file, "{}");
  assert.equal(guard.check({ content: [text("checked")] }), undefined);
});
