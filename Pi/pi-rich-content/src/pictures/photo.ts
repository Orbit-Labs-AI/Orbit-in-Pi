import { fork, type ChildProcess } from "node:child_process";
import { constants, type Stats } from "node:fs";
import { open } from "node:fs/promises";
import { isRecord } from "../kit/json.ts";
import { nodeProgram } from "../kit/programs.ts";
import { readDescriptor } from "./assets.ts";
import { boundedDimensions, boundedRaster, PHOTO_LIMITS } from "./raster.mjs";

export interface PhotoFile {
  readonly data?: never;
  readonly file: string;
  readonly stamp: string;
  readonly mimeType: string;
}
export type PhotoSource = PhotoFile | { readonly data: string | Buffer; readonly mimeType: string };
interface Size {
  width: number;
  height: number;
}
export interface Crop extends Size {
  x: number;
  y: number;
}
export interface PhotoFrame extends Size {
  png: Buffer;
  naturalWidth: number;
  naturalHeight: number;
}

export const photoStamp = ({ dev, ino, size, ctimeMs, mtimeMs }: Stats): string =>
  [dev, ino, size, ctimeMs, mtimeMs].join(":");

export async function photoBytes(source: PhotoFile, signal: AbortSignal): Promise<Buffer> {
  const file = await open(source.file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > PHOTO_LIMITS.bytes || photoStamp(info) !== source.stamp)
      throw new Error("The photo changed.");
    const data = await readDescriptor(file, info.size, () => signal.throwIfAborted());
    if (data.length !== info.size || photoStamp(await file.stat()) !== source.stamp)
      throw new Error("The photo changed.");
    return data;
  } finally {
    await file.close();
  }
}

function smallPng(bytes: Buffer, side: number): PhotoFrame | undefined {
  if (bytes.length > 2_000_000 || bytes.length < 24) return;
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (width > side || height > side || width * height > 4_000_000) return;
  boundedRaster(bytes, "image/png");
  return { png: bytes, naturalWidth: width, naturalHeight: height, width, height };
}

function frameOf(value: unknown): value is PhotoFrame {
  if (!isRecord(value)) return false;
  const { png, width, height, naturalWidth, naturalHeight } = value;
  return (
    Buffer.isBuffer(png) &&
    png.length >= 45 &&
    png.length <= 17_000_000 &&
    png.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
    png.readUInt32BE(16) === width &&
    png.readUInt32BE(20) === height &&
    typeof width === "number" &&
    typeof height === "number" &&
    width <= 4096 &&
    height <= 4096 &&
    boundedDimensions({ widthPx: width, heightPx: height }) &&
    typeof naturalWidth === "number" &&
    typeof naturalHeight === "number" &&
    boundedDimensions({ widthPx: naturalWidth, heightPx: naturalHeight }, PHOTO_LIMITS)
  );
}

/** A decoder belongs to one visible picture. Only a preview and requested crops come back to Pi. */
export class Photo {
  readonly #abort = new AbortController();
  #child: ChildProcess | undefined;
  #pending: PromiseWithResolvers<PhotoFrame> | undefined;

  open(source: PhotoSource, size: Size, thumbnail = false): PhotoFrame | Promise<PhotoFrame> {
    const { signal } = this.#abort;
    if (source.data === undefined)
      return photoBytes(source, signal).then((bytes) => this.#decode(bytes, source.mimeType, size, thumbnail));
    try {
      if (typeof source.data === "string" && source.data.length > 4 * Math.ceil(PHOTO_LIMITS.bytes / 3))
        throw new Error("Photo is too large.");
      const bytes = typeof source.data === "string" ? Buffer.from(source.data, "base64") : source.data;
      return this.#decode(bytes, source.mimeType, size, thumbnail);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  #decode(bytes: Buffer, mime: string, size: Size, thumbnail: boolean): PhotoFrame | Promise<PhotoFrame> {
    this.#abort.signal.throwIfAborted();
    const direct = mime === "image/png" && smallPng(bytes, thumbnail ? size.width : 4096);
    if (direct) return direct;
    const child = fork(new URL("./photo-worker.mjs", import.meta.url), [], {
      execArgv: [],
      execPath: nodeProgram(),
      env: {},
      serialization: "advanced",
      stdio: ["pipe", "ignore", "ignore", "ipc"],
    });
    this.#child = child;
    const stopped = () => this.dispose();
    child.on("error", stopped);
    child.once("exit", stopped);
    child.stdin!.on("error", stopped);
    child.on("message", (frame: unknown) => {
      if (!frameOf(frame)) return stopped();
      this.#pending?.resolve(frame);
      this.#pending = undefined;
      if (thumbnail || (frame.width === frame.naturalWidth && frame.height === frame.naturalHeight)) this.dispose();
    });
    child.stdin!.end(bytes);
    return this.#render(size, undefined, mime);
  }

  crop(box: Crop, size: Size): Promise<PhotoFrame> {
    return this.#render(size, box);
  }

  async #render(size: Size, box?: Crop, mime?: string): Promise<PhotoFrame> {
    if (!this.#child || this.#pending) throw new Error("Photo decoder is unavailable.");
    const pending = (this.#pending = Promise.withResolvers<PhotoFrame>());
    const timer = setTimeout(() => this.dispose(), 10000).unref();
    try {
      this.#child.send({ ...size, box, mime });
      return await pending.promise;
    } finally {
      clearTimeout(timer);
    }
  }

  dispose(): void {
    this.#abort.abort();
    const child = this.#child;
    this.#child = undefined;
    if (child && child.exitCode === null && !child.killed) child.kill("SIGKILL");
    this.#pending?.reject(new Error("The photo could not be decoded."));
    this.#pending = undefined;
  }
}
