import { createHash } from "node:crypto";
import { PictureProblem } from "./assets.ts";
import { fitPicture, pictureProblem } from "./fit-picture.ts";
import { readPictureFile, type ExactFile } from "./picture-file.ts";
import { MAX_FILES, MAX_HREF } from "./references.ts";

interface ImageDimensions {
  widthPx: number;
  heightPx: number;
}
type DraftImage =
  | { state: "ready"; data: string; mime: string; dimensions: ImageDimensions }
  | { state: "blocked" | "loading" }
  | { state: "unavailable"; problem?: string };
interface DraftImagesOptions {
  cwd: string;
  dimensions: (base64: string, mime: string) => ImageDimensions | undefined;
  onChange: () => void;
  /** Tests may shorten the read deadline; values above the production limit are ignored. */
  deadlineMs?: number;
}

interface Entry {
  href: string;
  image: DraftImage;
  bytes: number;
  file?: ExactFile;
  approved?: boolean;
}
interface Job {
  entry: Entry;
  generation: number;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  expires: number;
}
interface Approval {
  generation: number;
  controller: AbortController;
}
const MAX_TOTAL = 16 * 1024 * 1024; // Decoded base64 bytes of the pictures as they are kept, not encoded string length.
/** Longest time for one picture, a large one's scaling included. */
export const DRAFT_READ_MS = 15_000;
function confirmUnlessCancelled(
  confirm: (names: string[], signal: AbortSignal) => Promise<boolean>,
  names: string[],
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise<boolean>((done) => {
    const finish = (value: boolean) => {
      signal.removeEventListener("abort", cancel);
      done(value);
    };
    const cancel = () => finish(false);
    signal.addEventListener("abort", cancel, { once: true });
    // Do not show a dialog if the draft changes in the calling stack.
    void Promise.resolve()
      .then(() => (signal.aborted ? false : confirm(names, signal)))
      .then(
        (value) => finish(value === true),
        () => finish(false),
      );
  });
}

// Snapshot per reference, never a file watch. Only one reader may hold a descriptor, even after timeout.
export class DraftImages {
  private cwd: string;
  private dimensions: DraftImagesOptions["dimensions"];
  private onChange: () => void;
  private entries = new Map<string, Entry>();
  private signature = "";
  private generation = 0;
  private active?: Job;
  private approval?: Approval;
  private disposed = false;
  private deadlineMs: number;

  constructor(options: DraftImagesOptions) {
    this.cwd = options.cwd;
    this.dimensions = options.dimensions;
    this.onChange = options.onChange;
    const deadline = options.deadlineMs;
    this.deadlineMs =
      deadline !== undefined && Number.isFinite(deadline)
        ? Math.max(1, Math.min(DRAFT_READ_MS, deadline))
        : DRAFT_READ_MS;
  }

  update(hrefs: readonly string[]): void {
    if (this.disposed) return;
    const hash = createHash("sha256");
    const selected = new Set<string>();
    for (const href of hrefs) {
      hash.update(`${href.length}:`).update(href, "utf16le");
      if (selected.size < MAX_FILES && href.length <= MAX_HREF) selected.add(href);
    }
    const signature = hash.digest("hex");
    if (signature === this.signature) return;
    this.signature = signature;
    this.generation++;
    this.cancelApproval();
    this.active?.controller.abort();
    clearTimeout(this.active?.timer);
    const next = new Map<string, Entry>();
    for (const href of selected) {
      const previous = this.entries.get(href);
      next.set(href, previous ? { ...previous } : { href, image: { state: "loading" }, bytes: 0 });
    }
    for (const entry of this.entries.values()) if (!next.has(entry.href)) this.forget(entry);
    this.entries = next;
    this.pump();
  }

  get(href: string): DraftImage | undefined {
    const image = this.entries.get(href)?.image;
    if (!image) return undefined;
    return image.state === "ready" ? { ...image, dimensions: { ...image.dimensions } } : { ...image };
  }

  async approve(confirm: (names: string[], signal: AbortSignal) => Promise<boolean>): Promise<void> {
    if (this.disposed || this.approval) return;
    const entries = [...this.entries.values()].filter(
      (entry): entry is Entry & { file: NonNullable<Entry["file"]> } =>
        entry.image.state === "blocked" && Boolean(entry.file),
    );
    if (!entries.length) return;
    const approval: Approval = { generation: this.generation, controller: new AbortController() };
    this.approval = approval;
    const names = [...new Set(entries.map((entry) => entry.file.target))];
    const signal = approval.controller.signal;
    const accepted = await confirmUnlessCancelled(confirm, names, signal);
    if (this.approval !== approval) return;
    this.approval = undefined;
    if (!accepted || this.disposed || signal.aborted || approval.generation !== this.generation) return;
    for (const entry of entries) {
      entry.approved = true;
      entry.image = { state: "loading" };
    }
    this.pump();
    this.notify();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.cancelApproval();
    this.active?.controller.abort();
    clearTimeout(this.active?.timer);
    for (const entry of this.entries.values()) this.forget(entry);
    this.entries.clear();
    this.signature = "";
    this.onChange = () => {};
  }

  private cancelApproval() {
    this.approval?.controller.abort();
    this.approval = undefined;
  }

  private forget(entry: Entry) {
    // An aborted job/dialog may still hold this entry until its promise drains.
    Object.assign(entry, { image: { state: "unavailable" }, file: undefined, approved: false, bytes: 0 });
  }

  private current(job: Job) {
    return !this.disposed && job.generation === this.generation && this.entries.get(job.entry.href) === job.entry;
  }

  private notify() {
    if (!this.disposed) {
      try {
        this.onChange();
      } catch {
        /* A repaint cannot break cleanup. */
      }
    }
  }

  private check(job: Job) {
    if (!this.current(job) || performance.now() >= job.expires) job.controller.abort();
    job.controller.signal.throwIfAborted();
  }

  private finish(job: Job, image: DraftImage, file?: ExactFile, bytes = 0) {
    if (!this.current(job) || job.entry.image.state !== "loading") return;
    Object.assign(job.entry, { image, file, bytes, approved: false });
    this.notify();
  }

  private pump() {
    if (this.disposed || this.active) return;
    const entry = [...this.entries.values()].find((candidate) => candidate.image.state === "loading");
    if (!entry) return;
    const job: Job = {
      entry,
      generation: this.generation,
      controller: new AbortController(),
      expires: performance.now() + this.deadlineMs,
    };
    this.active = job;
    job.timer = setTimeout(() => {
      job.controller.abort();
      this.finish(job, { state: "unavailable", problem: "it took too long to read" });
    }, this.deadlineMs);
    job.timer.unref();
    void this.load(job)
      .catch((error) => this.finish(job, { state: "unavailable", problem: pictureProblem(error) }))
      .finally(() => {
        clearTimeout(job.timer);
        this.active = undefined;
        this.pump();
      });
  }

  private async decode(job: Job, raw: Buffer): Promise<{ image: DraftImage; bytes: number }> {
    const { bytes, mime, widthPx, heightPx } = await fitPicture(raw);
    this.check(job);
    const kept = [...this.entries.values()].reduce((total, item) => total + item.bytes, 0);
    if (kept + bytes.length > MAX_TOTAL) throw new PictureProblem("the draft holds too many large pictures");
    const data = bytes.toString("base64"),
      dimensions = this.dimensions(data, mime);
    if (dimensions?.widthPx !== widthPx || dimensions.heightPx !== heightPx)
      throw new Error("Invalid image dimensions.");
    return { image: { state: "ready", data, mime, dimensions: { widthPx, heightPx } }, bytes: bytes.length };
  }

  private async load(job: Job) {
    await Promise.resolve();
    this.check(job);
    const { entry } = job;
    const read = await readPictureFile({
      href: entry.href,
      cwd: this.cwd,
      expected: entry.approved ? entry.file : undefined,
      check: () => this.check(job),
      signal: job.controller.signal,
    });
    this.check(job);
    if ("file" in read) return this.finish(job, { state: "blocked" }, read.file);
    const picture = await this.decode(job, read.bytes);
    this.finish(job, picture.image, undefined, picture.bytes);
  }
}
