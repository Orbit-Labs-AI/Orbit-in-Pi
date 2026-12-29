import { createConnection } from "node:net";
import { Colors } from "../dashboard-view/colors.ts";
import { DashboardView, type DashboardHost } from "../dashboard-view/view.ts";
import { Panel } from "../kit/layout/panel.ts";
import { createNdjsonParser, encodeFrame, type ClientMessage, type ServerMessage } from "../protocol/messages.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import type { Appearance } from "../protocol/snapshot.ts";
import { PaneScreen } from "./pane-screen.ts";
import { SocketFolder } from "./socket-folder.ts";
import { feed, type InputTarget } from "./terminal-keys.ts";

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
class PaneProgram implements DashboardHost, InputTarget {
  readonly #path: string;
  readonly #socket;
  readonly #screen = new PaneScreen(process.stdout, process.stdin);
  readonly #panel: Panel;
  readonly #view: DashboardView;
  readonly #waiting = new Map<number, Waiting>();
  #lastQuestion = 0;
  #frame: ReturnType<typeof setTimeout> | undefined;
  /** The last frame as high as the screen, which a lower menu stands on, and the rows above that. */
  #full: readonly string[] = [];
  #above = 0;

  constructor(path: string, theme: Appearance) {
    this.#path = path;
    const colors = new Colors(theme, true);
    this.#panel = new Panel({ look: colors, quit: "q", close: () => this.#end(0), redraw: () => this.#schedule() });
    this.#view = new DashboardView(this.#panel, this, colors);
    this.#panel.open(this.#view);
    this.#socket = createConnection(path);
    this.#socket.on("connect", () => this.refresh());
    this.#socket.on(
      "data",
      createNdjsonParser<ServerMessage>((message) => this.#take(message)),
    );
    // "close" follows every error.
    this.#socket.on("error", () => undefined);
    this.#socket.on("close", () => this.#abandoned());
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => this.#end(0));
    process.once("uncaughtException", () => this.#end(1));
    this.#screen.enter(
      "Pi Metrics",
      (data) => {
        feed(this, data);
        this.#paint();
      },
      () => {
        this.#full = [];
        this.#paint();
      },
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

  press(key: string, text: string): void {
    this.#panel.press(key, text);
  }

  click(column: number, row: number): void {
    this.#panel.at(column, row - this.#above)?.();
  }

  scroll(rows: number): void {
    this.#panel.scroll(rows);
  }

  #send(message: ClientMessage): void {
    this.#socket.write(encodeFrame(message));
  }

  #take(message: ServerMessage): void {
    if (message.type === "answer") this.#answered(message.id, message.answer);
    else if (!this.#view.receive(message.delta)) return;
    this.#schedule();
  }

  #schedule(): void {
    this.#frame ??= setTimeout(() => this.#paint(), FRAME_MS);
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
    const { columns, rows } = this.#screen;
    const drawn = this.#panel.draw(columns, rows);
    this.#above = rows - drawn.length;
    if (!this.#above) this.#full = drawn;
    this.#screen.paint([...Array.from({ length: this.#above }, (_, row) => this.#full[row] ?? ""), ...drawn]);
  }

  /** Pi closed the dashboard, or died. */
  #abandoned(): void {
    SocketFolder.removeOf(this.#path);
    this.#end(0);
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
