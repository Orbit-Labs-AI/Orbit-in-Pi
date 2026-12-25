import { createHash } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import type { ArtifactReport } from "../artifacts/report.ts";
import { TemporaryFiles, ownedFolder } from "../files/temporary.ts";
import { JobQueue } from "../kit/process-state.ts";
import { photoStamp, type PhotoFile } from "../pictures/photo.ts";
import { PHOTO_LIMITS } from "../pictures/raster.mjs";
import type { MediaItem, PageItem } from "../viewer/media.ts";
import { launch, type Launch, type Program } from "./launch.ts";
import { receive, send, toChat, type Position, type ToChat, type ToViewer } from "./protocol.ts";

const CONNECT_MS = 5_000;
const HEARTBEAT_MS = 5_000;
const REPORT_MS = 55_000;
const SHUTDOWN_MS = 2_000;
const closed = "The viewer has closed.";

interface Listener {
  message(value: ToChat): void;
  lost(): void;
}

/**
 * One viewer from the wish to open it until its end. Opening is the first of its moves: what is sent and pressed meanwhile
 * waits its turn. It outlives the extension during a reload, never the Pi process. No reconnect to a reused path.
 */
export class Connection {
  /** Settles once the viewer is there, or will not come. */
  readonly opened: Promise<void>;
  readonly #ready = Promise.withResolvers<Socket>();
  readonly #gone = Promise.withResolvers<void>();
  readonly #pending = new Map<number, PromiseWithResolvers<ArtifactReport>>();
  #request = 0;
  #socket: Socket | undefined;
  #program: Program | undefined;
  readonly #moves = new JobQueue();
  readonly #files = new TemporaryFiles();
  readonly #pictures = new Map<string, Promise<PhotoFile>>();
  /** What was sent before the viewer was there. */
  #early: ToViewer[] | undefined = [];
  /** Whether the user wants it out of the way, from the last press on. The pane follows. */
  #away = false;
  /** Whether it is out of the way by now. */
  #hidden = false;
  #disposed = false;
  #listener: Listener | undefined;
  #dismissed = false;
  readonly #held: ToChat[] = [];
  #heldBytes = 0;
  #overflow = false;
  #pendingPing = false;
  #timer: NodeJS.Timeout | undefined;

  private constructor(options: Launch, start: typeof launch, timeout: number) {
    this.opened = this.#moves.run(() => this.#open(options, start, timeout));
    // Whoever still wants the viewer waits for these. Nobody has to.
    for (const promise of [this.opened, this.#ready.promise]) promise.catch(() => undefined);
  }

  static open(options: Launch, start = launch, timeout = CONNECT_MS): Connection {
    return new Connection(options, start, timeout);
  }

  async #open(options: Launch, start: typeof launch, timeout: number): Promise<void> {
    const folder = await ownedFolder("viewer");
    const socket = join(folder, "v");
    const server = createServer((peer) => this.#accept(peer));
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => late.reject(new Error("The viewer did not connect.")), timeout);
    try {
      const listening = new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
      const started = listening.then(async () => {
        if (this.#disposed) return;
        const program = await start(options, socket);
        if (this.#disposed) await program.close();
        else this.#program = program;
      });
      await Promise.race([Promise.all([this.#ready.promise, started]), late.promise]);
      this.#timer = setInterval(() => this.#ping(), HEARTBEAT_MS).unref();
      const early = this.#early;
      this.#early = undefined;
      for (const message of early ?? []) this.send(message);
    } catch (error) {
      await this.dispose();
      throw error;
    } finally {
      clearTimeout(timer);
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** Also while it opens. */
  get live(): boolean {
    return !this.#disposed && !this.#socket?.destroyed;
  }

  get away(): boolean {
    return this.#away;
  }

  /** A press counts at once, even while the pane opens or another move is under way: only the last one matters then. */
  setVisible(shown: boolean, keyboard: boolean): Promise<void> {
    this.#away = !shown;
    return this.#moves.run(async () => {
      const away = this.#away;
      const { hide, show } = this.#program ?? {};
      if (!this.live || !hide || !show || away === this.#hidden) return;
      const tell = () => this.send({ type: "visibility", shown: !away });
      try {
        await (away ? hide(tell) : show(tell, keyboard));
        this.#hidden = away;
      } catch {
        // It stays where it is, with all that is in it, and the next press tries again.
        this.#away = this.#hidden;
        this.send({ type: "visibility", shown: away });
        const wish = away ? "hide the viewer" : "bring the viewer back";
        this.#deliver({ type: "notice", text: `The terminal could not ${wish}. Try again.` });
      }
    });
  }

  get dismissed(): boolean {
    return this.#dismissed;
  }

  listen(listener: Listener | undefined): void {
    this.#listener = listener;
    if (!listener) return;
    for (const message of this.#held.splice(0)) listener.message(message);
    if (this.#overflow)
      listener.message({ type: "notice", text: "Too many actions during reload. Please repeat the last ones." });
    this.#heldBytes = 0;
    this.#overflow = false;
  }

  #deliver(message: ToChat): void {
    if (this.#listener) return this.#listener.message(message);
    if (this.#overflow || this.#disposed) return;
    this.#heldBytes += Buffer.byteLength(JSON.stringify(message));
    if (this.#held.length >= 32 || this.#heldBytes > 512 * 1024) this.#overflow = true;
    else this.#held.push(message);
  }

  send(message: ToViewer): void {
    if (this.#early) this.#early.push(message);
    else if (this.live && this.#socket) send(this.#socket, message);
  }

  /** A paste has no trusted file to reopen. The connection owns its private copy, including across reloads. */
  picture(item: MediaItem): MediaItem | Promise<MediaItem> {
    if (item.kind !== "picture" || item.data === undefined || item.data.length <= 512 * 1024) return item;
    const { data, ...info } = item;
    if (data.length > 4 * Math.ceil(PHOTO_LIMITS.bytes / 3))
      throw new Error("The picture is too large to preview (64 MB limit). Open it in its default app instead.");
    const { mimeType } = info;
    const key = createHash("sha256").update(mimeType).update(data).digest("hex");
    let pending = this.#pictures.get(key);
    if (!pending) {
      pending = this.#files
        .write("picture." + mimeType.split("/")[1], Buffer.from(data, "base64"))
        .then(async (file) => ({
          file,
          mimeType,
          stamp: photoStamp(await stat(file)),
        }));
      this.#pictures.set(key, pending);
      void pending.catch(() => this.#pictures.delete(key));
    }
    return pending.then((photo) => ({ ...info, ...photo }));
  }

  /** After every move that is under way: a pane that is not in its place cannot take the keyboard. */
  focus(where: "chat" | "viewer" = "viewer"): Promise<void> {
    return this.#moves.run(async () => {
      if (this.live) await this.#program?.focus(where);
    });
  }

  async present(item: PageItem, picture: boolean, position: Position): Promise<ArtifactReport> {
    if (!this.live) throw new Error(closed);
    const id = ++this.#request;
    const wait = Promise.withResolvers<ArtifactReport>();
    this.#pending.set(id, wait);
    const timer = setTimeout(() => {
      wait.reject(new Error("The viewer did not answer."));
      void this.dispose();
    }, REPORT_MS);
    this.send({ type: "present", item, picture, id, ...position });
    try {
      return await wait.promise;
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    clearInterval(this.#timer);
    this.#ready.reject(new Error(closed));
    for (const request of this.#pending.values()) request.reject(new Error(closed));
    this.#listener?.lost();
    this.#listener = undefined;
    const peer = this.#socket;
    if (peer && !peer.destroyed) {
      send(peer, { type: "quit" });
      const timer = setTimeout(() => peer.destroy(), SHUTDOWN_MS);
      await this.#gone.promise;
      clearTimeout(timer);
    }
    await this.#program?.close().catch(() => false);
    await Promise.allSettled(this.#pictures.values());
    this.#pictures.clear();
    await this.#files.dispose();
  }

  #ping(): void {
    if (this.#pendingPing) void this.dispose();
    else {
      this.#pendingPing = true;
      this.send({ type: "ping" });
    }
  }

  #accept(peer: Socket): void {
    if (this.#disposed || this.#socket) {
      peer.destroy();
      return;
    }
    this.#socket = peer;
    let ready = false;
    peer.once("close", () => {
      this.#gone.resolve();
      this.#ready.reject(new Error(closed));
      void this.dispose();
    });
    receive(peer, toChat, (message) => {
      // Any valid response proves that the pane is still processing events, even if a pong is queued.
      this.#pendingPing = false;
      if (!ready) {
        if (message.type !== "ready") return void peer.destroy();
        ready = true;
        this.#ready.resolve(peer);
      } else if (message.type === "ready") peer.destroy();
      else if (message.type === "pong") return;
      else if (message.type === "report") this.#pending.get(message.id)?.resolve(message.report);
      else if (message.type === "closed") {
        this.#dismissed = true;
        void this.dispose();
      } else this.#deliver(message);
    });
  }
}
