import { createHash, randomBytes } from "node:crypto";
import { observeFrames, type TerminalWriter } from "./kitty-frames.ts";
import {
  graphicsCommand,
  imagesIn,
  MAX_PLACEHOLDER_DIMENSION,
  placeholderRows,
  pngPixels,
  validId,
} from "./kitty-wire.ts";
export { FIRST_COLUMN, PLACEHOLDER, PLACEHOLDER_CELLS, markCell, imageIdAt } from "./kitty-wire.ts";

export type SequenceSink = (text: string) => void;

interface KittyTransportOptions {
  enabled(): boolean;
  write?: SequenceSink;
  // Only a fullscreen TUI knows which rows remain visible. A native scrollback cannot ask for images again.
  screen?(): readonly string[] | undefined;
  gaveUp?(): void;
  forget?(id: number): void;
}

interface Placement {
  data: string;
  columns: number;
  rows: number;
  pixels: number;
  sent: boolean;
  asked: boolean;
}

/** What one transport keeps in the terminal. 32 million pixels are 128 MB there, of the 320 MB Kitty and Ghostty give a screen. */
const MAX_SENT = 1024;
const MAX_SENT_PIXELS = 32_000_000;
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
  private disposed = false;
  private scheduled = false;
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
      cleared: () => {
        for (const placement of this.placements.values()) this.unsend(placement);
      },
    });
    this.write = binding.write;
    this.unbind = () => {
      this.epoch++;
      this.scheduled = false;
      this.pending.clear();
      for (const [id, item] of this.placements)
        if (item.sent) {
          this.expired.add(id);
          this.unsend(item);
        }
      this.eraseExpired();
      binding.dispose();
      this.write = previousSink;
      this.unbind = undefined;
    };
  }

  detach(): void {
    this.unbind?.();
  }

  placed(id: number): { columns: number; rows: number } | undefined {
    const known = this.placements.get(id);
    if (!known || this.disposed || !this.options.enabled()) return undefined;
    this.ask(id, known);
    return { columns: known.columns, rows: known.rows };
  }

  isPast(id: number): boolean {
    return this.past.has(id);
  }

  // Upload on the write or the next microtask, never during render: Pi can erase the screen before the frame.
  transmit(id: number, base64Data: string, columns: number, rows: number): boolean {
    if (
      this.disposed ||
      !this.options.enabled() ||
      !validId(id) ||
      this.past.has(id) ||
      !KittyTransport.supportedDimension(columns, rows)
    )
      return false;
    const known = this.placements.get(id);
    if (known) {
      if (known.columns !== columns || known.rows !== rows) return false;
      this.ask(id, known);
      return true;
    }
    const pixels = pngPixels(base64Data);
    if (pixels === undefined) return false;
    const placement = { data: base64Data, columns, rows, pixels, sent: false, asked: true };
    this.placements.set(id, placement);
    this.expired.delete(id);
    this.bytes += base64Data.length;
    this.ask(id, placement);
    const over = (share: number) => this.placements.size > MAX_HELD * share || this.bytes > MAX_HELD_BYTES * share;
    if (over(1)) this.giveUp(over, this.visible() ?? new Set());
    return true;
  }

  private ask(id: number, placement: Placement): void {
    placement.asked = true;
    if (placement.sent) return;
    this.pending.add(id);
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const epoch = this.epoch;
    queueMicrotask(() => {
      if (this.disposed || epoch !== this.epoch) return;
      this.scheduled = false;
      const ids = [...this.pending];
      this.pending.clear();
      this.eraseExpired();
      const visible = ids.length ? this.visible() : undefined;
      this.draw(new Set(visible ? ids.filter((id) => visible.has(id)) : ids));
    });
  }

  private visible(): Set<number> | undefined {
    const rows = this.options.screen?.();
    return rows && imagesIn(rows.join("\n"));
  }

  private draw(ids: ReadonlySet<number>): void {
    if (!this.options.enabled()) return;
    const fresh = new Map<number, Placement>();
    for (const id of ids) {
      const placement = this.placements.get(id);
      if (!placement) continue;
      this.placements.delete(id);
      this.placements.set(id, placement);
      if (placement.sent) continue;
      placement.sent = true;
      this.sent++;
      this.sentPixels += placement.pixels;
      fresh.set(id, placement);
    }
    if (this.sent > MAX_SENT || this.sentPixels > MAX_SENT_PIXELS) this.makeRoom(ids, fresh);
    for (const [id, placement] of fresh) if (placement.sent) this.send(id, placement);
  }

  // A fullscreen scroll may reveal an old picture, so reclaim only off-screen terminal copies.
  private makeRoom(drawn: ReadonlySet<number>, fresh: ReadonlyMap<number, Placement>): void {
    const over = (share: number) => this.sent > MAX_SENT * share || this.sentPixels > MAX_SENT_PIXELS * share;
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
    const { data: base64Data, columns, rows } = placement;
    const command = graphicsCommand(`a=T,f=100,q=2,U=1,C=1,i=${id},c=${columns},r=${rows}`, base64Data);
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
    const visible = this.visible(),
      gone: number[] = [];
    for (const [id, placement] of this.placements) {
      if (placement.asked && visible?.has(id)) {
        // If Pi actually clears the screen the frame observer marks it unsent.
        placement.asked = false;
        continue;
      }
      if (placement.sent) gone.push(id);
      if (placement.asked) this.unsend(placement);
      else this.remove(id, placement);
      placement.asked = false;
    }
    // Every width gives a formula another key: numbers nobody uses go too, or a window that is dragged would use them up.
    for (const id of this.keys.keys()) if (!this.placements.has(id) && !this.past.has(id)) this.keys.delete(id);
    this.erase(gone);
  }

  reset(): void {
    this.epoch++;
    this.scheduled = false;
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
