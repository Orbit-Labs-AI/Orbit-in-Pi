import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ownedFolder } from "../files/temporary.ts";
import { whenLeftBehind } from "../host/processes.ts";
import type { SessionScope } from "../host/scope.ts";
import { nodeProgram } from "../kit/programs.ts";
import type { Stand } from "../viewer/saved-view.ts";
import { DockView, type DockHost } from "./dock-view.ts";
import { PANE_PROGRAM } from "./exec.ts";
import { split, type Launch as Split, type Pane } from "./launch.ts";
import type { Driver } from "./place.ts";
import { fromPane, receive, type Loan, type Output, type Screen } from "./protocol.ts";

export class NodeUnavailable extends Error {}

function viewerNode(): string {
  try {
    return nodeProgram();
  } catch (cause) {
    throw new NodeUnavailable("The viewer needs Node.js 22.19+ on PATH. Install it and restart Pi.", { cause });
  }
}

export type Destination = Driver | "dock";
export interface Launch {
  readonly scope: SessionScope;
  readonly driver: Destination | "window" | "hidden";
  readonly stand?: Stand | undefined;
  readonly focus: boolean;
  readonly automatic?: boolean;
}
export interface Program {
  focus(where: "chat" | "viewer"): Promise<unknown>;
  close(): Promise<unknown>;
  readonly screens?: Screens;
}

interface Host extends DockHost {
  readonly signal: AbortSignal;
  ended(dismissed: boolean): void;
}

interface Lent extends Pane {
  readonly loan: Loan;
}

/** The pane lends its terminal device. Only its size and lifetime travel through Pi, never a frame or key. */
async function openPane(options: Split, host: Host, session: string, resize: () => void): Promise<Lent> {
  const folder = await ownedFolder("viewer");
  const address = join(folder, "t");
  const ready = Promise.withResolvers<void>();
  let peer: Socket | undefined;
  let loan: Loan | undefined;
  let ended = false;
  const timer = setTimeout(() => ready.reject(new Error("The pane did not connect.")), 5_000);
  const server = createServer((socket) => {
    if (peer || host.signal.aborted) return void socket.destroy();
    peer = socket;
    socket.once("close", () => {
      if (!loan) ready.reject(new Error("The pane did not lend a terminal."));
      else if (peer === socket) host.ended(ended);
    });
    receive(socket, fromPane, (message) => {
      if (message.type === "ended") {
        ended = true;
        return;
      }
      if (message.type === "terminal") {
        if (loan) return void socket.destroy();
        loan = message;
        ready.resolve();
      } else {
        if (!loan) return void socket.destroy();
        Object.assign(loan, { columns: message.columns, rows: message.rows });
        host.send(message);
        resize();
      }
    });
  });
  const abort = () => ready.reject(new Error("The viewer closed before the pane arrived."));
  const release = () => {
    const socket = peer;
    peer = undefined;
    socket?.destroy();
  };
  host.signal.addEventListener("abort", abort, { once: true });
  ready.promise.catch(() => undefined);
  let pane: Pane | undefined;
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address, resolve));
    host.signal.throwIfAborted();
    pane = await split(options, [viewerNode(), PANE_PROGRAM, address, session]);
    await ready.promise;
    const opened = pane;
    if (!loan) throw new Error("The lent terminal is missing.");
    return {
      loan,
      ...opened,
      async close() {
        release();
        await opened.close();
      },
    };
  } catch (error) {
    release();
    await pane?.close();
    throw error;
  } finally {
    clearTimeout(timer);
    host.signal.removeEventListener("abort", abort);
    server.close();
    await rm(folder, { recursive: true, force: true });
  }
}

type Tell = (wait?: boolean) => void;

class Screens {
  readonly #host: Host;
  #scope: SessionScope;
  #driver: Destination;
  #pane: Lent | undefined;
  #dock: DockView | undefined;
  #stand: Stand | undefined;
  #keyboard: boolean;
  #room: { columns: number; at: number } | undefined;
  #awaited: PromiseWithResolvers<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #paused = false;

  constructor(options: Launch, driver: Destination, host: Host) {
    this.#host = host;
    this.#scope = options.scope;
    this.#driver = driver;
    this.#stand = options.stand;
    this.#keyboard = options.focus;
  }

  get stand(): Stand | undefined {
    return this.#dock?.stand ?? this.#stand;
  }

  get driver(): Destination {
    return this.#driver;
  }

  /** Where it comes back to. Only for a viewer that is hidden. */
  reseat(driver: Destination): void {
    this.#driver = driver;
  }

  /** Whether the viewer takes its columns from the chat, which may get too narrow then. */
  get beside(): boolean {
    const side = this.#stand?.side;
    return this.#dock ? this.#dock.beside : side === "right" || side === "left";
  }

  /** The columns that the chat and a viewer beside it share: none for a dock outside fullscreen mode. */
  get room(): number {
    const { fullscreen, screen } = this.#scope.surface;
    if (this.#driver === "dock" && !fullscreen) return 0;
    const columns = screen?.terminal.columns ?? 80;
    const side = this.stand?.side;
    if (this.#pane && (side === "right" || side === "left")) return columns + this.#pane.loan.columns;
    return columns;
  }

  async #remember(unzoom = false): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#dock) {
      this.#stand = this.#dock.stand;
      this.#keyboard = this.#dock.focused;
    }
    const pane = this.#pane;
    if (!pane?.position) return;
    const { place, keyboard, room } = await pane.position(unzoom);
    if (pane !== this.#pane) return;
    this.#room = { columns: room, at: performance.now() };
    this.#stand = { ...pane.stand, ...place };
    this.#keyboard = keyboard;
  }

  #resized(): void {
    this.#host.changed();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.#remember().then(
        () => this.#host.changed(),
        () => this.#scope.notify("Could not read the viewer pane's new position.", "warning"),
      );
    }, 500).unref();
  }

  async #wait(send: () => void): Promise<void> {
    const ready = (this.#awaited = Promise.withResolvers<void>());
    const timer = setTimeout(() => ready.reject(new Error("The viewer did not attach to its screen.")), 5_000);
    try {
      send();
      await ready.promise;
    } finally {
      clearTimeout(timer);
      this.#awaited = undefined;
    }
  }

  async open(driver: Destination, focus: boolean, initial = false, automatic = false): Promise<void> {
    const oldDock = this.#dock;
    const oldPane = this.#pane;
    let next: Screen;
    if (driver === "dock") {
      this.#dock = new DockView(this.#scope, this.#host, this.#stand, focus, oldPane && this.room);
      next = this.#dock.spec;
    } else {
      const { ctx, agentDir } = this.#scope;
      // Rex reports the new width of the chat some time after closing the pane.
      const room =
        this.#room && performance.now() - this.#room.at < 1000
          ? this.#room.columns
          : this.#scope.surface.screen?.terminal.columns;
      const pane = await openPane(
        { driver, focus, automatic, agentDir, stand: this.#stand, ...(room ? { room } : {}) },
        this.#host,
        ctx.sessionManager.getSessionId(),
        () => this.#resized(),
      );
      this.#pane = pane;
      next = { ...pane.loan, focused: focus };
    }
    if (this.#host.signal.aborted) {
      await this.dispose();
      return;
    }
    const send = () => this.#host.send({ type: "screen", screen: next, wait: !initial });
    if (initial) send();
    else await this.#wait(send);
    this.#keyboard = next.focused;
    this.#driver = driver;
    if (oldDock) {
      oldDock.dispose();
      if (oldDock === this.#dock) this.#dock = undefined;
    }
    if (oldPane) {
      if (oldPane === this.#pane) this.#pane = undefined;
      await oldPane.close();
      this.#dock?.settle();
    }
    this.#stand = this.#dock?.stand ?? this.#pane?.stand;
    this.#host.changed();
  }

  async move(driver: Destination, away: boolean, keyboard: boolean): Promise<void> {
    if (!away && driver === this.#driver) return;
    await this.#remember(true);
    await this.open(driver, (!away || keyboard) && this.#keyboard);
    if (away) this.#host.send({ type: "visibility", shown: true });
  }

  async hide(tell: Tell): Promise<void> {
    await this.#remember(true);
    this.withdraw();
    try {
      await this.#wait(() => tell(true));
    } catch (error) {
      this.#dock?.restore();
      throw error;
    }
    await this.#release();
  }

  /** The dock shares Pi's keyboard, so it goes at once. What the viewer still has to do can take a while. */
  withdraw(): void {
    this.#dock?.withdraw();
  }

  async show(tell: Tell, keyboard: boolean): Promise<void> {
    await this.open(this.#driver, keyboard && this.#keyboard);
    tell();
  }

  async focus(where: "chat" | "viewer"): Promise<void> {
    if (this.#dock) this.#dock.focus(where);
    else await this.#pane?.focus(where);
  }

  accept(message: Output): void {
    if (message.type === "mounted") this.#awaited?.resolve();
    else if (message.type === "keyboard") this.#keyboard = message.focused;
    else this.#dock?.output(message);
  }

  leave(): void {
    if (this.#dock?.focused) this.#dock.focus("chat");
  }

  reconcile(): void {
    this.#dock?.reconcile();
  }

  pause(): void {
    if (!this.#dock) return;
    this.#stand = this.#dock.stand;
    this.#keyboard = this.#dock.focused;
    this.#paused = true;
    this.#dock.dispose();
    this.#dock = undefined;
  }

  resume(scope: SessionScope): void {
    this.#scope = scope;
    if (!this.#paused) return;
    this.#paused = false;
    this.#dock = new DockView(scope, this.#host, this.#stand, this.#keyboard);
    this.#host.send({ type: "screen", screen: this.#dock.spec });
  }

  async #release(): Promise<void> {
    clearTimeout(this.#timer);
    this.#dock?.dispose();
    this.#dock = undefined;
    const pane = this.#pane;
    this.#pane = undefined;
    await pane?.close();
  }

  async dispose(): Promise<void> {
    this.#awaited?.reject(new Error("The viewer closed."));
    await this.#release();
  }
}

/** Longer than the viewer needs to save its pages and to end by itself, which it does once it hears that Pi is gone. */
const LEFT_S = 3;

/** The viewer belongs to Pi, not a pane. Its imports and the split can run at the same time. */
export async function launch(options: Launch, socket: string, host: Host): Promise<Program> {
  const { driver, focus } = options;
  const child = spawn(
    viewerNode(),
    ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("./main.mjs", import.meta.url)), socket, driver],
    // In a process group of its own: Ctrl+Z stops all of Pi's, and a pane beside a suspended Pi has to go on.
    { stdio: "ignore", detached: true },
  );
  await new Promise<void>((resolve, reject) => child.once("error", reject).once("spawn", resolve));
  whenLeftBehind(child, () => {
    // Pi's time was up, maybe before the viewer heard of it. One that is suspended wakes up, and one that hangs is killed.
    const script = `kill -CONT ${child.pid}; sleep ${LEFT_S}; kill -KILL ${child.pid}`;
    spawn("/bin/sh", ["-c", script], { stdio: "ignore", detached: true });
  });
  const stop = () => child.kill("SIGKILL");
  if (driver === "window" || driver === "hidden") return { focus: async () => undefined, close: async () => stop() };
  const screens = new Screens(options, driver, host);
  try {
    await screens.open(driver, focus, true, options.automatic);
    return {
      screens,
      focus: (where) => screens.focus(where),
      async close() {
        stop();
        await screens.dispose();
      },
    };
  } catch (error) {
    stop();
    await screens.dispose();
    throw error;
  }
}
