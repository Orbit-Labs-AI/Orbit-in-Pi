import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertExactLocalDescriptor, insideDirectory, PictureProblem, readDescriptor } from "./assets.ts";
import { PICTURE_BYTES } from "./fit-picture.ts";
import { MAX_HREF } from "./references.ts";

export interface ExactFile {
  target: string;
  metadata: BigIntStats;
}

interface ReadRequest {
  cwd: string;
  href: string;
  expected?: ExactFile;
  signal: AbortSignal;
  check(): void;
}
interface Located {
  path: string;
  root: string;
  target: string;
  before: BigIntStats;
}

const UNSAFE_TEXT = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

function checkPath(path: string) {
  if (
    !path ||
    path.length > MAX_HREF ||
    UNSAFE_TEXT.test(path) ||
    /^[\\/]{2}/.test(path) ||
    /^\/?[a-z]:[\\/]/i.test(path)
  ) {
    throw new Error("Not a supported local image path.");
  }
}

/** Draft parser output is already unquoted. Percent signs in ordinary paths
 * are literal; only an explicit local file:/// URL is URL-decoded. */
function localPath(href: string, cwd: string): string {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Local image verification is only supported on macOS and Linux.");
  }
  checkPath(cwd);
  checkPath(href);
  let reference = href;
  if (SCHEME.test(href)) {
    if (!/^file:\/\/\//i.test(href)) throw new Error("Not a local image.");
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      throw new Error("Not a local file URL.");
    }
    if (url.hostname || url.search || url.hash) throw new Error("Not a local file URL.");
    reference = fileURLToPath(url);
    checkPath(reference);
  }
  const path = resolve(cwd, reference);
  checkPath(path);
  return path;
}

/** The canonical file a reference names: as written, or without a leading `@` when nothing has that name (`@shots/a.png`). */
async function locateReference(path: string, href: string, cwd: string): Promise<{ path: string; target: string }> {
  try {
    return { path, target: await realpath(path) };
  } catch (error) {
    if (!href.startsWith("@")) throw error;
    const rest = href.slice(1);
    const plain = localPath(rest.startsWith("~/") ? join(homedir(), rest.slice(2)) : rest, cwd);
    return { path: plain, target: await realpath(plain) };
  }
}

function regular(metadata: BigIntStats) {
  if (!metadata.isFile() || metadata.size < 1n) throw new PictureProblem("it is no picture file");
  if (metadata.size > BigInt(PICTURE_BYTES))
    throw new PictureProblem(`its file is larger than ${PICTURE_BYTES / (1024 * 1024)} MB`);
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

async function locate({ cwd, href, check, expected }: ReadRequest): Promise<Located> {
  const reference = localPath(href, cwd); // Reject an unsupported reference before touching the file system.
  const root = await realpath(cwd);
  check();
  checkPath(root);
  const { path, target } = await locateReference(reference, href, cwd);
  check();
  checkPath(target);
  if (expected && expected.target !== target) throw new Error("The image target changed.");
  const before = await lstat(target, { bigint: true });
  check();
  regular(before);
  if (expected && !sameFile(expected.metadata, before)) throw new Error("The authorized file changed.");
  return { path, root, target, before };
}

async function openedFile({ signal, check }: ReadRequest, file: FileHandle, located: Located) {
  check();
  const metadata = await file.stat({ bigint: true });
  check();
  regular(metadata);
  if (!sameFile(located.before, metadata)) throw new Error("The opened file changed.");
  await assertExactLocalDescriptor(file, located.target, signal);
  check();
  return metadata;
}

async function verifyPaths({ cwd, check }: ReadRequest, located: Located, metadata: BigIntStats) {
  if ((await realpath(cwd)) !== located.root) throw new Error("The working directory changed.");
  check();
  if ((await realpath(located.path)) !== located.target) throw new Error("The image target changed.");
  check();
  if (!sameFile(metadata, await lstat(located.target, { bigint: true }))) throw new Error("The image file changed.");
  check();
}

export async function readPictureFile(request: ReadRequest): Promise<{ file: ExactFile } | { bytes: Buffer }> {
  const { check, signal, expected } = request;
  const located = await locate(request);
  const file = await open(located.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await openedFile(request, file, located);
    await verifyPaths(request, located, metadata);
    // Outside the project only metadata may be inspected until the exact file has been approved.
    if (!insideDirectory(located.root, located.target) && !expected)
      return { file: { target: located.target, metadata } };
    const size = Number(metadata.size);
    const bytes = await readDescriptor(file, size, check);
    if (bytes.length !== size || !sameFile(metadata, await file.stat({ bigint: true })))
      throw new Error("The image changed during reading.");
    check();
    await assertExactLocalDescriptor(file, located.target, signal);
    check();
    await verifyPaths(request, located, metadata);
    return { bytes };
  } finally {
    await file.close();
  }
}
