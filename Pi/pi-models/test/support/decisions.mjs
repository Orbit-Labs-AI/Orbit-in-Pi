import { createServer } from "node:http";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";

/** The answer of Google's Decisions API to QUESTIONS. */
export const REPLY = {
  answers: {
    ok: { type: "noul", noul: 0.95, confidence: 0.95 },
    q1_kind_of: { type: "choice", choice: "ci", probabilities: { ci: 0.99, chat: 0.01 }, confidence: 0.99 },
    tone: { type: "score", score: 1.9, probabilities: { 0: 0.01, 1: 0.09, 2: 0.9 }, confidence: 0.9 },
  },
  usage: { total_input_tokens: 200, total_output_tokens: 0, total_tokens: 200 },
};

export const QUESTIONS = {
  ok: { type: "bool", instructions: "Does the message report success?", criteria: { true: "Success", false: "" } },
  "kind/of": {
    type: "choice",
    instructions: "What kind is it?",
    criteria: { ci: "Build status", chat: "Conversation" },
  },
  tone: { type: "score", instructions: "How positive is it?", criteria: ["Negative", "Neutral", "Positive"] },
};

export const CONTEXT = { state: { message: "The build passed." }, questions: QUESTIONS };

/** A fetch that answers from a list, in order; an Error rejects, a function answers itself. It records the calls. */
export function scriptedFetch(...script) {
  const calls = [];
  const fetch = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), headers, key: headers.get("x-goog-api-key"), body: JSON.parse(init.body) });
    const next = script.length > 1 ? script.shift() : script[0];
    if (next instanceof Error) throw next;
    if (typeof next === "function") return next(init);
    const { status = 200, body = REPLY, headers: more } = next;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: more });
  };
  return { fetch, calls };
}

/** The Decisions API on this machine, for a Pi in a process of its own. */
export async function decisionsServer(t, respond = () => ({ body: REPLY })) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const key = request.headers["x-goog-api-key"];
    requests.push({ path: request.url, key, body: JSON.parse(body) });
    const { status = 200, headers = {}, body: reply = {} } = respond(key, requests.length);
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(reply));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanUp(t, () => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1beta`, requests };
}
