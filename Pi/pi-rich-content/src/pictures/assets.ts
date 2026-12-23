import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { constants } from "node:fs";
import { open, realpath, readlink, type FileHandle } from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { IDENTITY } from "../identity.ts";

const LIMIT = 8 * 1024 * 1024;

/** Why a picture is not shown, in words for the user. */
export class PictureProblem extends Error {}

const USER_AGENT = `Pi-Rich-Content/${IDENTITY.version}`;
const blocked = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(network, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [network, bits] of [
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:20::", 28],
  ["2001:db8::", 32],
  ["2002::", 16],
] as const) {
  blocked.addSubnet(network, bits, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  return version === 4
    ? !blocked.check(address, "ipv4")
    : version === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export function detectImageMime(bytes: Buffer): "png" | "jpeg" | "gif" | "webp" | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())) return "gif";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "webp";
  return undefined;
}

export function rasterData(bytes: Buffer): string {
  if (bytes.length > LIMIT) throw new Error("Image size limit exceeded.");
  const mime = detectImageMime(bytes);
  if (!mime) throw new Error("Unsupported image format.");
  return `data:image/${mime};base64,${bytes.toString("base64")}`;
}

const execFileAsync = promisify(execFile);
export function insideDirectory(root: string, target: string) {
  const child = relative(root, target);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

async function localDescriptorPath(file: FileHandle, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  let actual: string | undefined;
  if (process.platform === "linux") actual = await readlink(`/proc/self/fd/${file.fd}`);
  else if (process.platform === "darwin") {
    const { stdout } = await execFileAsync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(process.pid), "-d", String(file.fd), "-F0n"],
      { encoding: "utf8", timeout: 2000, maxBuffer: 8192, signal },
    );
    const names = stdout.split("\0").filter((field) => field.startsWith("n"));
    if (names.length === 1) actual = names[0]?.slice(1);
  }
  signal?.throwIfAborted();
  if (!actual || !isAbsolute(actual) || actual.endsWith(" (deleted)")) {
    throw new Error("The opened image is outside the working directory or cannot be verified.");
  }
  return actual;
}

/** Validate the opened descriptor, not another raceable pathname lookup. */
export async function assertLocalDescriptor(file: FileHandle, root: string, signal?: AbortSignal): Promise<void> {
  if (!insideDirectory(root, await localDescriptorPath(file, signal))) {
    throw new Error("The opened image is outside the working directory or cannot be verified.");
  }
}

/** Exact canonical target only: a parent directory is never an authorization. */
export async function assertExactLocalDescriptor(
  file: FileHandle,
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  if ((await localDescriptorPath(file, signal)) !== target) {
    throw new Error("The opened image does not match the exact authorized file.");
  }
}

export async function readLocalImage(href: string, cwd: string, signal?: AbortSignal): Promise<string> {
  return rasterData(await readLocalFile(href, cwd, LIMIT, signal));
}

/** The bytes of a file inside the working directory. */
export async function readLocalFile(href: string, cwd: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  // Reject before any filesystem operation: Windows file URLs can resolve UNC
  // shares and trigger network access even if descriptor verification fails later.
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Local image verification is only supported on macOS and Linux.");
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith("file:")) throw new Error("Not a local image.");
  const reference = href.startsWith("file:") ? fileURLToPath(href) : decodeURIComponent(href);
  if (/^[\\/]{2}/.test(reference)) throw new Error("Network image paths are not supported.");
  const path = resolve(cwd, reference);
  const [root, target] = await Promise.all([realpath(cwd), realpath(path)]);
  if (!insideDirectory(root, target))
    throw new PictureProblem("it is outside the working directory; the viewer asks before it reads it");
  signal?.throwIfAborted();
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile()) throw new PictureProblem("it is no file");
    if (metadata.size > limit) throw new PictureProblem(`its file is larger than ${limit / (1024 * 1024)} MB`);
    await assertLocalDescriptor(file, root, signal);
    return await readDescriptor(file, metadata.size, () => signal?.throwIfAborted());
  } finally {
    await file.close();
  }
}

// One spare byte detects growth after stat. Check for cancellation between chunks of a large file.
export async function readDescriptor(file: FileHandle, size: number, check: () => void) {
  const bytes = Buffer.alloc(size + 1);
  let total = 0;
  while (total < bytes.length) {
    check();
    const { bytesRead } = await file.read(bytes, total, Math.min(64 * 1024, bytes.length - total), total);
    check();
    if (!bytesRead) break;
    total += bytesRead;
  }
  if (total > size) throw new Error("The image changed during reading.");
  return bytes.subarray(0, total);
}

const HTTPS_ONLY = "Only public HTTPS images without credentials are supported.";
type Address = { address: string; family: number };
type Fetched = { bytes?: Buffer; redirect?: string };

/** A public HTTPS URL without credentials or a non-default port, followed by at most two redirects. */
function httpsImageUrl(href: string, redirects: number): URL {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new Error(HTTPS_ONLY);
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || redirects > 2) {
    throw new Error(HTTPS_ONLY);
  }
  return url;
}

function lookupAll(host: string, deadline: AbortSignal): Promise<Address[]> {
  return new Promise<Address[]>((resolveLookup, reject) => {
    const aborted = () => reject(new Error("Image lookup cancelled."));
    deadline.addEventListener("abort", aborted, { once: true });
    lookup(host, { all: true, verbatim: true })
      .then(resolveLookup, reject)
      .finally(() => deadline.removeEventListener("abort", aborted));
  });
}

/** The address to connect to, when every address of the host is public. Literal IPs are not looked up. */
async function publicAddress(host: string, deadline: AbortSignal): Promise<Address> {
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookupAll(host, deadline);
  deadline.throwIfAborted();
  if (!addresses[0] || addresses.some((result) => !isPublicAddress(result.address)))
    throw new Error("Private image addresses are blocked.");
  return addresses[0];
}

/** A redirect location, or a bounded 200 body; any other response is rejected. */
function receive(
  incoming: IncomingMessage,
  exchange: { url: URL; request: ClientRequest; resolve: (value: Fetched) => void; reject: (error: Error) => void },
): void {
  const { url, request, reject } = exchange;
  if ([301, 302, 303, 307, 308].includes(incoming.statusCode ?? 0) && incoming.headers.location) {
    incoming.destroy();
    try {
      exchange.resolve({ redirect: new URL(incoming.headers.location, url).href });
    } catch {
      reject(new Error("Invalid image redirect."));
    }
    return;
  }
  if (incoming.statusCode !== 200 || Number(incoming.headers["content-length"] ?? 0) > LIMIT) {
    incoming.destroy();
    reject(new Error("Image response was rejected."));
    return;
  }
  const parts: Buffer[] = [];
  let size = 0;
  incoming.on("data", (part: Buffer) => {
    size += part.length;
    if (size > LIMIT) {
      request.destroy(new Error("Image size limit exceeded."));
      return;
    }
    parts.push(part);
  });
  incoming.on("error", reject);
  incoming.on("end", () => exchange.resolve({ bytes: Buffer.concat(parts) }));
}

/** One GET pinned to the checked address; redirects are returned, not followed. */
function fetchImage(url: URL, selected: Address, deadline: AbortSignal): Promise<Fetched> {
  return new Promise<Fetched>((resolveResponse, reject) => {
    const request = get(
      url,
      {
        agent: false,
        family: selected.family,
        lookup: (_host, _options, callback) => callback(null, selected.address, selected.family),
        headers: { accept: "image/png,image/jpeg,image/gif,image/webp", "user-agent": USER_AGENT },
        signal: deadline,
      },
      (incoming) => receive(incoming, { url, request, resolve: resolveResponse, reject }),
    );
    request.on("error", reject);
  });
}

/** Explicit approval only. Pin DNS to a public address; revalidate every redirect. */
export async function readRemoteImage(href: string, redirects = 0, signal?: AbortSignal): Promise<string> {
  const deadline = AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]);
  deadline.throwIfAborted();
  const url = httpsImageUrl(href, redirects);
  const selected = await publicAddress(url.hostname.replace(/^\[|\]$/g, ""), deadline);
  const response = await fetchImage(url, selected, deadline);
  if (response.redirect) return readRemoteImage(response.redirect, redirects + 1, signal);
  if (!response.bytes) throw new Error("Empty image response.");
  return rasterData(response.bytes);
}

export async function loadImages(
  hrefs: string[],
  options: { cwd: string; remote?: boolean; signal?: AbortSignal },
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const deadline = AbortSignal.any([AbortSignal.timeout(20_000), ...(options.signal ? [options.signal] : [])]);
  let bytes = 0;
  for (const href of [...new Set(hrefs)].slice(0, 12)) {
    if (deadline.aborted) break;
    try {
      const embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(href);
      let data: string | undefined;
      if (embedded?.[1]) data = rasterData(Buffer.from(embedded[1], "base64"));
      else if (/^https?:/i.test(href)) data = options.remote ? await readRemoteImage(href, 0, deadline) : undefined;
      else data = await readLocalImage(href, options.cwd, deadline);
      if (!data || bytes + data.length > 24 * 1024 * 1024) continue;
      bytes += data.length;
      result.set(href, data);
    } catch {
      /* Preserve a labeled reference; never log paths, URLs, or source bytes. */
    }
  }
  return result;
}
