import { createHash, randomBytes } from "node:crypto";
import { observeFrames, type TerminalWriter } from "./kitty-frames.ts";
import {
  graphicsCommand,
  imagesIn,
  MAX_PLACEHOLDER_DIMENSION,
  placeholderRows,
  pixelCount,
  type DeflatedPixels,
  validId,
} from "./kitty-wire.ts";
export { markCell, imageIdAt } from "./kitty-wire.ts";

export type SequenceSink = (text: string) => void;

interface KittyTransportOptions {
  /** Asked when something is about to be sent. Whoever lays pictures out has to know it already. */
  enabled(): boolean;
  write?: SequenceSink;
  // Only a fullscreen TUI knows which rows remain visible. A native scrollback cannot ask for images again.
  screen?(): readonly string[] | undefined;
  gaveUp?(): void;
  forget?(id: number): void;
}

interface Placement {
  data: string | DeflatedPixels;
  columns: number;
  rows: number;
  pixels: number;
  sent: boolean;
  asked: boolean;
}

// The terminal stores RGBA. Share 256 MB between layers instead of reserving 128 MB for each.
// Leave room for the viewer and always admit at least one maximum-size picture per layer.
const SCREEN_PIXELS = 64_000_000;
const LAYER_PIXELS = 48_000_000;
const FRAME_PIXELS = 4_000_000;
const MAX_SENT = 1024;
const MAX_HELD = 4096;
const MAX_HELD_BYTES = 64_000_000;
const MAX_KEYS = 65_536;
export class KittyTransport {
  private readonly placements = new Map<number, Placement>();
  private readonly pending = new Set<number>();
  /** Images whose cells are gone, deleted from the terminal after the frame that no longer shows them. */
  private readonly expired = new Set<number>();
  /** Images that went for newer ones and stay away until the next reset. */
  private readonly past = new Set<number>();
  private readonly keys = new Map<number, string>();
  private readonly namespace = randomBytes(8);
  private readonly options: KittyTransportOptions;
  private write: SequenceSink;
  private unbind?: () => void;
  private bytes = 0;
  private sent = 0;
  private sentPixels = 0;
  private otherPixels?: () => number;
  private disposed = false;
  private scheduled = false;
  private renewing = false;
  private epoch = 0;

  constructor(options: KittyTransportOptions) {
    this.options = options;
    this.write =
      options.write ??
      ((text) => {
        if (!process.stdout.isTTY) return;
        try {
          process.stdout.write(text);
        } catch {
          /* A closing terminal must not break shutdown. */
        }
      });
  }

  static supportedDimension(columns: number, rows: number): boolean {
    return (
      Number.isSafeInteger(columns) &&
      Number.isSafeInteger(rows) &&
      columns > 0 &&
      rows > 0 &&
      columns <= MAX_PLACEHOLDER_DIMENSION &&
      rows <= MAX_PLACEHOLDER_DIMENSION
    );
  }

  /** Stable within this transport, salted against other renderers; no source retained. */
  id(key: string): number {
    const digest = createHash("sha256").update(this.namespace).update(key).digest();
    const ownerKey = digest.toString("hex");
    let id = digest.readUInt32BE(0) || 1;
    for (let probe = 0; probe < 64; probe++) {
      const owner = this.keys.get(id);
      if (owner === ownerKey) return id;
      if (owner === undefined) {
        if (this.keys.size >= MAX_KEYS && !this.reclaimIds()) return 0;
        this.keys.set(id, ownerKey);
        return id;
      }
      id = (id % 0xffff_ffff) + 1;
    }
    return 0; // Never alias somebody else's image on exhaustion.
  }

  // Failed or superseded requests still reserve IDs. Reclaim in batches, never an ID naming live cells.
  private reclaimIds(): boolean {
    for (const id of this.keys.keys()) {
      if (this.placements.has(id) || this.expired.has(id)) continue;
      this.keys.delete(id);
      this.past.delete(id);
      if (this.keys.size <= MAX_KEYS * 0.75) break;
    }
    return this.keys.size < MAX_KEYS;
  }

  attach(terminal: TerminalWriter): void {
    this.unbind?.();
    const previousSink = this.write;
    const binding = observeFrames(terminal, {
      drawing: (ids) => this.draw(ids),
      pixels: () => this.sentPixels,
      cleared: () => {
        for (const placement of this.placements.values()) this.unsend(placement);
        if (this.renewing) this.schedule();
      },
    });
    this.write = binding.write;
    this.otherPixels = binding.otherPixels;
    this.unbind = () => {
      this.epoch++;
      this.scheduled = this.renewing = false;
      this.pending.clear();
      for (const [id, item] of this.placements)
        if (item.sent) {
          this.expired.add(id);
          this.unsend(item);
        }
      this.eraseExpired();
      binding.dispose();
      this.write = previousSink;
      this.otherPixels = undefined;
      this.unbind = undefined;
    };
  }

  detach(): void {
    this.unbind?.();
  }

  placed(id: number): { columns: number; rows: number } | undefined {
    const known = this.placements.get(id);
    if (!known) return undefined;
    this.ask(id, known);
    return { columns: known.columns, rows: known.rows };
  }

  isPast(id: number): boolean {
    return this.past.has(id);
  }

  // Upload on the write or the next microtask, never during render: Pi can erase the screen before the frame.
  transmit(id: number, data: string | DeflatedPixels, columns: number, rows: number): boolean {
    if (this.disposed || !validId(id) || this.past.has(id) || !KittyTransport.supportedDimension(columns, rows))
      return false;
    const known = this.placements.get(id);
    if (known) {
      if (known.columns !== columns || known.rows !== rows) return false;
      this.ask(id, known);
      return true;
    }
    const pixels = pixelCount(data);
    if (pixels === undefined) return false;
    const placement = { data, columns, rows, pixels, sent: false, asked: true };
    this.placements.set(id, placement);
    this.expired.delete(id);
    this.bytes += data.length;
    this.ask(id, placement);
    const over = (share: number) => this.placements.size > MAX_HELD * share || this.bytes > MAX_HELD_BYTES * share;
    if (over(1)) this.giveUp(over, this.visible() ?? new Set());
    return true;
  }

  private ask(id: number, placement: Placement): void {
    placement.asked = true;
    if (!placement.sent) this.pending.add(id);
    if (!placement.sent || this.renewing) this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const epoch = this.epoch;
    queueMicrotask(() => {
      if (this.disposed || epoch !== this.epoch) return;
      this.scheduled = false;
      const visible = this.pending.size || this.renewing ? this.visible() : undefined;
      if (this.renewing) this.finishResize(visible);
      const ids = [...this.pending];
      this.pending.clear();
      this.eraseExpired();
      this.draw(new Set(visible ? ids.filter((id) => visible.has(id)) : ids));
    });
  }

  private visible(): Set<number> | undefined {
    const rows = this.options.screen?.();
    return rows && imagesIn(rows.join("\n"));
  }

  private draw(ids: ReadonlySet<number>): void {
    const fresh = new Map<number, Placement>();
    for (const id of ids) {
      const placement = this.placements.get(id);
      if (!placement) continue;
      placement.asked = true;
      this.placements.delete(id);
      this.placements.set(id, placement);
      if (!placement.sent) fresh.set(id, placement);
    }
    if (!fresh.size || !this.options.enabled()) return;
    for (const placement of fresh.values()) {
      placement.sent = true;
      this.sent++;
      this.sentPixels += placement.pixels;
    }
    const room = Math.min(LAYER_PIXELS, SCREEN_PIXELS - (this.otherPixels?.() ?? 0));
    if (this.sent > MAX_SENT || this.sentPixels > room) this.makeRoom(ids, fresh, room);
    for (const [id, placement] of fresh) if (placement.sent) this.send(id, placement);
  }

  // A fullscreen scroll may reveal an old picture, so reclaim only off-screen terminal copies.
  private makeRoom(drawn: ReadonlySet<number>, fresh: ReadonlyMap<number, Placement>, room: number): void {
    const over = (share: number) =>
      this.sent > MAX_SENT * share || this.sentPixels > Math.max(FRAME_PIXELS, room * share);
    const visible = this.visible(),
      gone: number[] = [];
    if (!visible) {
      this.giveUp(over, new Set(), fresh);
      return;
    }
    for (const [id, placement] of this.placements) {
      if (!over(1)) break;
      if (!placement.sent || visible.has(id) || drawn.has(id)) continue;
      this.unsend(placement);
      gone.push(id);
    }
    this.erase(gone);
  }

  /** The oldest images go until the next reset, a quarter of the limit at once, because everything is drawn again for it. */
  private giveUp(
    over: (share: number) => boolean,
    visible: ReadonlySet<number>,
    fresh?: ReadonlyMap<number, Placement>,
  ): void {
    const before = this.past.size,
      gone: number[] = [];
    for (const [id, placement] of this.placements) {
      if (!over(0.75)) break;
      if (visible.has(id)) continue;
      if (placement.sent && !fresh?.has(id)) gone.push(id);
      this.remove(id, placement);
      this.past.add(id);
    }
    this.erase(gone);
    if (this.past.size > before) this.options.gaveUp?.();
  }

  private unsend(placement: Placement): void {
    if (!placement.sent) return;
    placement.sent = false;
    this.sent--;
    this.sentPixels -= placement.pixels;
  }

  private remove(id: number, placement: Placement): void {
    this.unsend(placement);
    this.placements.delete(id);
    this.options.forget?.(id);
    this.pending.delete(id);
    this.bytes -= placement.data.length;
  }

  private send(id: number, placement: Placement): void {
    const { data, columns, rows } = placement;
    const format = typeof data === "string" ? "f=100" : `f=32,o=z,s=${data.width},v=${data.height}`;
    const command = graphicsCommand(
      `a=T,${format},q=2,U=1,C=1,i=${id},c=${columns},r=${rows}`,
      typeof data === "string" ? data : data.base64(),
    );
    try {
      this.write(command);
    } catch {
      this.unsend(placement); /* A closing terminal must not break rendering or shutdown. */
    }
  }

  placeholders(id: number, columns: number, rows: number): string[] | undefined {
    if (this.disposed || !validId(id) || !KittyTransport.supportedDimension(columns, rows)) return undefined;
    return placeholderRows(id, columns, rows);
  }

  private erase(ids: readonly number[]): void {
    if (!ids.length) return;
    try {
      this.write(ids.map((id) => `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`).join(""));
    } catch {
      /* The terminal may already be closed. */
    }
  }

  private eraseExpired(): void {
    this.erase([...this.expired]);
    for (const id of this.expired) if (!this.placements.has(id)) this.keys.delete(id);
    this.expired.clear();
  }

  retain(rows: readonly string[]): Set<number> {
    if (!this.placements.size) return new Set();
    const shown = imagesIn(rows.join("\n"));
    for (const [id, placement] of this.placements) {
      if (shown.has(id)) continue;
      if (placement.sent) this.expired.add(id);
      this.remove(id, placement);
      if (!this.expired.has(id)) this.keys.delete(id);
    }
    if (this.expired.size) this.schedule();
    return new Set(this.placements.keys());
  }

  renew(): void {
    for (const placement of this.placements.values()) placement.asked = false;
    this.renewing = true;
    this.schedule();
  }

  // Only after the new frame do we know which old widths were not reused.
  private finishResize(visible: ReadonlySet<number> | undefined): void {
    // A separate preview can see the new width before the chat does. An unasked picture still on screen
    // belongs to the old frame: wait for the chat to ask, even if it only needs pictures already sent.
    if (visible) for (const id of visible) if (this.placements.get(id)?.asked === false) return;
    this.renewing = false;
    for (const [id, placement] of this.placements) {
      if (placement.asked) continue;
      if (placement.sent) this.expired.add(id);
      this.remove(id, placement);
    }
    // Every width gives a formula another key: numbers nobody uses go too, or a window that is dragged would use them up.
    for (const id of this.keys.keys()) if (!this.placements.has(id) && !this.past.has(id)) this.keys.delete(id);
  }

  reset(): void {
    this.epoch++;
    this.scheduled = this.renewing = false;
    this.pending.clear();
    for (const [id, placement] of this.placements) if (placement.sent) this.expired.add(id);
    this.eraseExpired();
    if (this.options.forget) for (const id of this.placements.keys()) this.options.forget(id);
    this.placements.clear();
    this.past.clear();
    this.keys.clear();
    this.bytes = 0;
    this.sent = 0;
    this.sentPixels = 0;
  }

  status(): { images: number; bytes: number; sent: number; past: number } {
    return { images: this.placements.size, bytes: this.bytes, sent: this.sent, past: this.past.size };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    this.unbind?.();
  }
}

export function placeholderSupport(
  env: NodeJS.ProcessEnv = process.env,
  images: "kitty" | "iterm2" | null | undefined,
): boolean {
  if (images !== "kitty") return false;
  const term = (env.TERM ?? "").toLowerCase();
  if (env.TMUX || term.startsWith("tmux") || term.startsWith("screen")) return false;
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  return Boolean(
    env.KITTY_WINDOW_ID ||
    program === "kitty" ||
    program === "ghostty" ||
    program === "rex" ||
    env.GHOSTTY_RESOURCES_DIR ||
    term.includes("xterm-kitty") ||
    term.includes("ghostty") ||
    term.includes("xterm-rex"),
  );
}
