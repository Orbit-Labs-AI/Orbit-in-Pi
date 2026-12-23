import { createConnection } from "node:net";
import { DashboardView, type DashboardHost } from "../dashboard-view/view.ts";
import type { DashboardDelta } from "../protocol/delta.ts";
import { createNdjsonParser, encodeFrame, type ClientMessage, type ServerMessage } from "../protocol/messages.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import type { Appearance } from "../protocol/snapshot.ts";
import { PaneScreen } from "./pane-screen.ts";
import { SocketFolder } from "./socket-folder.ts";
import { feed } from "./terminal-keys.ts";

const FRAME_MS = 16;
/** An answer that takes longer is lost, and the dashboard shows that there is none. */
const ANSWER_MS = 15_000;

interface Waiting {
  readonly receive: (answer: AnswerTo<Question>) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The program in a Rex pane: it draws the dashboard of the Pi whose socket it is given. The connection is its life, so
 * it ends with Pi, however Pi ends. It runs without npm packages; whatever it imports is copied with it.
 */
class PaneProgram implements DashboardHost {
  readonly #path: string;
  readonly #socket;
  readonly #screen = new PaneScreen(process.stdout, process.stdin);
  readonly #view: DashboardView;
  readonly #waiting = new Map<number, Waiting>();
  #lastQuestion = 0;
  #frame: ReturnType<typeof setTimeout> | undefined;

  constructor(path: string, theme: Appearance) {
    this.#path = path;
    this.#view = new DashboardView(this, { theme, truecolor: true });
    this.#socket = createConnection(path);
    this.#socket.on("connect", () => this.refresh());
    this.#socket.on(
      "data",
      createNdjsonParser<ServerMessage>((message) => this.#take(message)),
    );
    // "close" follows every error.
    this.#socket.on("error", () => undefined);
    this.#socket.on("close", () => this.#abandoned());
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => this.close());
    process.once("uncaughtException", () => this.#end(1));
    this.#screen.enter(
      "Pi Metrics",
      (data) => {
        feed(this.#view, data);
        this.#paint();
      },
      () => this.#paint(),
    );
    this.#paint();
  }

  ask<Q extends Question>(question: Q, receive: (answer: AnswerTo<Q>) => void): void {
    const id = ++this.#lastQuestion;
    const timer = setTimeout(() => this.#answered(id, null), ANSWER_MS);
    // SAFETY: the server answers the question that was asked.
    this.#waiting.set(id, { receive: receive as Waiting["receive"], timer });
    this.#send({ type: "ask", id, question });
  }

  refresh(): void {
    this.#send({ type: "refresh" });
  }

  close(): void {
    this.#end(0);
  }

  #send(message: ClientMessage): void {
    this.#socket.write(encodeFrame(message));
  }

  #take(message: ServerMessage): void {
    if (message.type === "answer") this.#answered(message.id, message.answer);
    else this.#receive(message.delta);
    this.#frame ??= setTimeout(() => this.#paint(), FRAME_MS);
  }

  #receive(delta: DashboardDelta): void {
    this.#view.receive(delta);
    if (delta.type === "live_tick") return;
    const { session } = delta.type === "snapshot" ? delta.snapshot : delta;
    if (session) this.#view.appearance(session.appearance);
  }

  #answered(id: number, answer: AnswerTo<Question>): void {
    const waiting = this.#waiting.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.#waiting.delete(id);
    waiting.receive(answer);
  }

  #paint(): void {
    clearTimeout(this.#frame);
    this.#frame = undefined;
    this.#screen.paint(this.#view.render(this.#screen.columns, this.#screen.rows));
  }

  /** Pi closed the dashboard, or died. */
  #abandoned(): void {
    SocketFolder.removeOf(this.#path);
    this.close();
  }

  #end(code: number): never {
    this.#screen.leave();
    process.exit(code);
  }
}

const [path, theme] = process.argv.slice(2);
if (path) new PaneProgram(path, theme === "light" ? theme : "dark");
else {
  process.stderr.write("This program shows the dashboard of a running Pi, which starts it: /metrics pane.\n");
  process.exitCode = 2;
}
