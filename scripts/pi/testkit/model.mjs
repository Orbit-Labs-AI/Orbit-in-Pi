import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { cleanUp } from "./cleanup.mjs";

/** The text of a message, whichever way the provider's format holds it. */
export const textOf = ({ content }) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");

const USAGE = { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 };

/**
 * A model on this machine that speaks the OpenAI completions format, so a test runs the real Pi without a paid call.
 * `respond` gets each request and returns what the model does: text, `{ tool, args }`, or steps such as
 * `[{ thinking }, { wait: 500 }, { text }, { usage }]`. `{ status: 429, error: "rate limit" }` refuses the request.
 */
export class LoopbackModel {
  static PROVIDER = "loopback";
  static ID = "fixture";

  /** Every request body, in order. */
  requests = [];
  respond;
  #server;
  #details;

  constructor(respond = () => "Done.", details = {}) {
    this.respond = respond;
    this.#details = details;
  }

  static async start(t, respond, details) {
    const model = new LoopbackModel(respond, details);
    model.#server = createServer(
      (request, response) => void model.#serve(request, response).catch(() => response.destroy()),
    );
    await new Promise((resolve) => model.#server.listen(0, "127.0.0.1", resolve));
    cleanUp(t, () => model.stop());
    return model;
  }

  async stop() {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  /** The provider entry for models.json. */
  get provider() {
    return {
      baseUrl: `http://127.0.0.1:${this.#server.address().port}/v1`,
      api: "openai-completions",
      apiKey: "synthetic-local-only",
      models: [
        {
          id: LoopbackModel.ID,
          name: "Offline fixture",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 1024,
          ...this.#details,
        },
      ],
    };
  }

  async #serve(request, response) {
    this.requests.push(await json(request));
    const steps = [await this.respond(this.requests.at(-1), this.requests.length)].flat();
    const [{ status, error: message } = {}] = steps;
    if (status) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message } }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.flushHeaders();
    const send = (record) => {
      if (!response.destroyed)
        response.write(
          `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: LoopbackModel.ID, ...record })}\n\n`,
        );
    };
    const say = (delta, finish_reason = null) => send({ choices: [{ index: 0, delta, finish_reason }] });
    let usage = USAGE;
    let finish = "stop";
    for (const step of steps) {
      if (response.destroyed) return;
      const part = typeof step === "string" ? { text: step } : step;
      if (part.wait) await delay(part.wait);
      if (part.thinking) say({ reasoning_content: part.thinking });
      if (part.usage) usage = part.usage;
      if (part.tool) {
        finish = "tool_calls";
        const call = { name: part.tool, arguments: JSON.stringify(part.args ?? {}) };
        say({ tool_calls: [{ index: 0, id: `call-${this.requests.length}`, type: "function", function: call }] });
      }
      for (const line of part.text?.split(/(?<=\n)/) ?? []) {
        say({ content: line });
        await delay(part.pace ?? 5);
      }
    }
    say({}, finish);
    send({ choices: [], usage });
    if (!response.destroyed) response.end("data: [DONE]\n\n");
  }
}
