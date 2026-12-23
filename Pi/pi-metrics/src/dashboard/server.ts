import { once } from "node:events";
import { createServer, type Server } from "node:net";
import type { DashboardSource } from "../protocol/questions.ts";
import { ClientLink } from "./client-link.ts";
import { SocketFolder } from "./socket-folder.ts";

/** One pane needs one connection. The limit keeps a program that connects again and again from filling Pi's memory. */
const MAX_CLIENTS = 4;

/** Lets dashboards in other processes see what happens in this one, through a socket only the user can open. */
export class DashboardServer {
  readonly folder = new SocketFolder();
  readonly #links = new Set<ClientLink>();
  readonly #server: Server;
  readonly #unsubscribe: () => void;
  #served = false;

  private constructor(source: DashboardSource, abandoned: () => void) {
    this.#server = createServer((socket) => {
      if (this.#links.size >= MAX_CLIENTS) {
        socket.destroy();
        return;
      }
      const link = new ClientLink(socket, source, () => {
        this.#links.delete(link);
        if (!this.#links.size && this.#server.listening) abandoned();
      });
      this.#links.add(link);
      this.#served = true;
    });
    this.#unsubscribe = source.subscribe((delta) => {
      for (const link of this.#links) link.send(delta);
    });
  }

  /** `abandoned` is called when the last dashboard has left. */
  static async start(source: DashboardSource, abandoned: () => void): Promise<DashboardServer> {
    const server = new DashboardServer(source, abandoned);
    try {
      server.#server.listen(server.folder.socket).unref();
      await once(server.#server, "listening");
      return server;
    } catch (error) {
      server.close();
      throw error;
    }
  }

  get connected(): boolean {
    return this.#links.size > 0;
  }

  /** Whether a dashboard ever came. */
  get served(): boolean {
    return this.#served;
  }

  close(): void {
    this.#unsubscribe();
    this.#server.close();
    for (const link of this.#links) link.close();
    this.folder.remove();
  }
}
