import type { Socket } from "node:net";
import { oneOf, Shape, type Check } from "../contract/shape.ts";
import { isRecord } from "../kit/json.ts";
import { isCount } from "../numbers.ts";
import type { DashboardDelta } from "../protocol/delta.ts";
import { createNdjsonParser, encodeFrame, type ClientMessage, type ServerMessage } from "../protocol/messages.ts";
import type { AnswerTo, DashboardSource, Question } from "../protocol/questions.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import { ClientFlow } from "./client-flow.ts";

/** What a dashboard may leave unread before it is sent no more changes, and before it is cut off. */
const MAX_BACKLOG = 256 * 1024;
const MAX_UNREAD = 32 * 1024 * 1024;
/** The reader skips longer lines. */
const MAX_FRAME = 16 * 1024 * 1024 - 1024;
const RESYNC_MS = 1000;

/** The engine made the names it is asked for, some from paths and the ids of providers. Longer than this is none. */
const MAX_NAME = 16 * 1024;
const isName: Check = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_NAME;

const QUESTIONS: { readonly [K in Question["kind"]]: Shape<Extract<Question, { kind: K }>> } = {
  turn: new Shape({ required: { kind: isName, entryId: isName } }),
  context: new Shape({ required: { kind: isName, blockId: isName } }),
  // A run that called nothing has no span: then the run itself is meant.
  codemode: new Shape({ required: { kind: isName, callId: isName }, optional: { spanId: isName } }),
  agent: new Shape({ required: { kind: isName, agentKey: isName } }),
  page: new Shape({
    required: {
      kind: isName,
      list: oneOf(["turns", "points", "events", "codemode"]),
      start: isCount,
      limit: isCount,
    },
  }),
};

function isQuestion(value: unknown): value is Question {
  const kind = isRecord(value) ? value.kind : undefined;
  return (
    typeof kind === "string" && Object.hasOwn(QUESTIONS, kind) && QUESTIONS[kind as Question["kind"]].matches(value)
  );
}

/** One dashboard on the socket: it is sent what changes as fast as it reads, and answered what it asks. */
export class ClientLink {
  readonly #socket: Socket;
  readonly #source: DashboardSource;
  readonly #flow = new ClientFlow(MAX_BACKLOG, RESYNC_MS);
  #resyncTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(socket: Socket, source: DashboardSource, gone: () => void) {
    this.#socket = socket;
    this.#source = source;
    const read = createNdjsonParser<ClientMessage>((message) => this.#take(message));
    socket.on("data", read);
    socket.on("drain", () => {
      this.#flow.drained();
      this.#resync();
    });
    // "close" follows every error.
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(this.#resyncTimer);
      gone();
    });
  }

  /** A change. A dashboard that is too far behind gets a whole snapshot instead, once it has caught up. */
  send(delta: DashboardDelta): void {
    if (this.#flow.resyncNeeded) this.#resync();
    else if (delta.type === "snapshot") this.#sendSnapshot(delta.snapshot);
    else if (this.#flow.acceptDelta(this.#socket.writableLength)) this.#write({ type: "delta", delta });
  }

  /** At once: a dashboard that reads nothing would never take the rest, and keep its connection. */
  close(): void {
    this.#socket.destroy();
  }

  #take(message: ClientMessage): void {
    if (message.type === "refresh") this.#sendCurrent();
    else if (message.type === "ask" && isCount(message.id))
      this.#write({ type: "answer", id: message.id, answer: this.#answer(message.question) });
  }

  /** Always an answer, or the dashboard would wait for it. */
  #answer(question: unknown): AnswerTo<Question> {
    try {
      return isQuestion(question) ? this.#source.answer(question) : null;
    } catch {
      return null;
    }
  }

  #resync(): void {
    if (this.#resyncTimer) return;
    const delay = this.#flow.resyncDelay(this.#socket.writableLength);
    if (delay === 0) this.#sendCurrent();
    else if (delay !== null)
      this.#resyncTimer = setTimeout(() => {
        this.#resyncTimer = undefined;
        this.#resync();
      }, delay).unref();
  }

  #sendCurrent(): void {
    try {
      this.#sendSnapshot(this.#source.getSnapshot());
    } catch {
      // Pi replaced the session, and its context throws. The dashboard is about to be closed.
    }
  }

  #sendSnapshot(snapshot: DashboardSnapshot): void {
    const bytes = this.#write({ type: "delta", delta: { type: "snapshot", snapshot } });
    if (bytes) this.#flow.sentSnapshot(bytes);
  }

  /** Returns the size of what was sent. */
  #write(message: ServerMessage): number {
    const socket = this.#socket;
    if (!socket.writable) return 0;
    if (socket.writableLength > MAX_UNREAD) {
      socket.destroy();
      return 0;
    }
    let frame = Buffer.from(encodeFrame(message));
    if (frame.length > MAX_FRAME && message.type === "answer")
      frame = Buffer.from(encodeFrame({ ...message, answer: null }));
    socket.write(frame);
    return frame.length;
  }
}
