import { createHash } from "node:crypto";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import type { Compression } from "../settings.ts";
import { decodedSize, type AttachmentMime, type ImageAttachment, type ImageDimensions } from "./attachment.ts";

interface Limits {
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** Of the base64 text, as Pi's resizer measures it. */
  readonly maxBytes: number;
  readonly jpegQuality: number;
}

const limits = (side: number, maxBytes: number, jpegQuality: number): Limits => ({
  maxWidth: side,
  maxHeight: side,
  maxBytes,
  jpegQuality,
});

/** Modelled on Claude Code (2000 px under a byte budget) and Codex (resize only when needed, keep the format). */
export const PRESETS: Readonly<Record<Exclude<Compression, "off">, Limits>> = {
  high: limits(2576, 4.5 * 1024 * 1024, 90),
  balanced: limits(2000, 1.5 * 1024 * 1024, 85),
  small: limits(1568, 600 * 1024, 80),
};

const MAX_CACHED = 32;

interface Compressed {
  readonly data: string;
  readonly mimeType: AttachmentMime;
  readonly dimensions: ImageDimensions;
}

interface CompressorOptions {
  preset(): Compression;
  changed(item: ImageAttachment): void;
  readonly resize?: typeof resizeImage;
}

/** Makes pasted pictures smaller in the background, once for each picture and preset. */
export class ImageCompressor {
  readonly #options: CompressorOptions;
  readonly #cache = new Map<string, Compressed>();
  #disposed = false;

  constructor(options: CompressorOptions) {
    this.#options = options;
  }

  compress(item: ImageAttachment): Promise<void> | undefined {
    const preset = this.#options.preset();
    // GIFs may be animated; models read only their first frame, so they are sent as pasted.
    if (preset === "off" || item.mimeType === "image/gif") return undefined;
    const key = `${preset}:${createHash("sha1").update(item.base64).digest("hex")}`;
    const known = this.#cache.get(key);
    if (!known) return this.#shrink(item, PRESETS[preset], key);
    this.#apply(item, known);
    return undefined;
  }

  dispose(): void {
    this.#disposed = true;
    this.#cache.clear();
  }

  async #shrink(item: ImageAttachment, wanted: Limits, key: string): Promise<void> {
    const { resize = resizeImage } = this.#options;
    // Without a result the pasted bytes are sent; Pi still applies its own limit of 2000 px.
    const made = await resize(new Uint8Array(Buffer.from(item.base64, "base64")), item.mimeType, wanted).catch(
      () => null,
    );
    if (this.#disposed || !made?.wasResized || (made.mimeType !== "image/png" && made.mimeType !== "image/jpeg"))
      return;
    const { data, mimeType, height, width } = made;
    const compressed: Compressed = { data, mimeType, dimensions: { widthPx: width, heightPx: height } };
    this.#cache.set(key, compressed);
    const [oldest] = this.#cache.keys();
    if (this.#cache.size > MAX_CACHED && oldest) this.#cache.delete(oldest);
    this.#apply(item, compressed);
  }

  #apply(item: ImageAttachment, { data, dimensions, mimeType }: Compressed): void {
    item.original = { sizeBytes: item.sizeBytes, dimensions: item.dimensions };
    item.base64 = data;
    item.mimeType = mimeType;
    item.sizeBytes = decodedSize(data);
    item.dimensions = dimensions;
    this.#options.changed(item);
  }
}
