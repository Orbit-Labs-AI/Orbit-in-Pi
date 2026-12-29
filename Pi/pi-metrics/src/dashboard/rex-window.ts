import { join } from "node:path";
import { nodeProgram } from "../kit/programs.ts";
import type { PaneProgram, RexClient } from "../kit/rex/client.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import type { DashboardSource } from "../protocol/questions.ts";
import type { Appearance } from "../protocol/snapshot.ts";
import { PANE_PROGRAM } from "./pane-files.ts";
import { DashboardServer } from "./server.ts";
import type { DashboardWindow } from "./window.ts";

/** How long the program in a new pane has to connect, before the pane counts as failed. */
const CONNECT_MS = 15_000;

type First = NonNullable<Parameters<SideStrip["open"]>[1]>;

interface RexWindowOptions {
  readonly rex: RexClient;
  readonly old?: string | undefined;
  readonly mark?: PaneProgram["mark"];
  readonly source: DashboardSource;
  /** Where the pane goes when it is the first one beside Pi; the others make room for a later one. */
  readonly first: First;
  readonly focus: boolean;
  readonly appearance: Appearance;
}

/** The dashboard in a pane beside Pi. A program of its own draws it, with what it gets through a socket. */
export class RexWindow implements DashboardWindow {
  readonly kind = "rex";
  readonly #rex: RexClient;
  readonly #strip: SideStrip;
  #server: DashboardServer | undefined;
  #block: string | undefined;
  #connecting: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  private constructor(rex: RexClient) {
    this.#rex = rex;
    this.#strip = new SideStrip(rex);
  }

  static async open(options: RexWindowOptions): Promise<RexWindow> {
    const window = new RexWindow(options.rex);
    try {
      await window.#open(options);
      return window;
    } catch (error) {
      await window.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** A program that is connected proves the pane; otherwise Rex knows. */
  async alive(): Promise<boolean> {
    if (this.#closed) return false;
    return this.#server?.connected || this.#rex.exists(this.#block);
  }

  focus(): Promise<boolean> {
    return this.#closed ? Promise.resolve(false) : this.#rex.focus(this.#block);
  }

  resize(share: number): Promise<boolean> {
    return this.#closed || !this.#block ? Promise.resolve(true) : this.#strip.resize(this.#block, share);
  }

  /** It shows nothing from here on. A pane that Rex could not close stays its own until it is gone. */
  async close(): Promise<boolean> {
    this.#closed = true;
    clearTimeout(this.#connecting);
    this.#server?.close();
    this.#server = undefined;
    const block = this.#block;
    if (block && ((await this.#strip.close(block)) || !this.#rex.owns(block))) this.#block = undefined;
    return this.#block === undefined;
  }

  async #open({ source, first, focus, appearance, mark, old }: RexWindowOptions): Promise<void> {
    const node = nodeProgram();
    // The program ends when the user quits it, and its pane with it.
    const server = await DashboardServer.start(source, () => void this.close().catch(() => undefined));
    this.#server = server;
    const { path, socket } = server.folder;
    const command = [node, PANE_PROGRAM.writeTo(join(path, "program")), socket, appearance];
    const program = { label: "pi-metrics", command, focus, mark };
    this.#block = old ? await this.#strip.replace(old, program) : await this.#strip.open(program, first);
    this.#connecting = setTimeout(() => {
      if (!server.served) void this.close().catch(() => undefined);
    }, CONNECT_MS).unref();
  }
}
