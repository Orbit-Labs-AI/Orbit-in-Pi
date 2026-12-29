import type { AcpContentBlock } from "../acp/types.ts";
import type { ContentEvent } from "../entries.ts";
import { formatBytes } from "../kit/text.ts";
import { joined } from "../text/lines.ts";
import { asRecord, asString, finiteNumber, firstString } from "../values.ts";
import { indented, type Part } from "./card.ts";
import { handed } from "./speakers.ts";
import type { View } from "./view.ts";

/** Sessions of releases up to 0.1.0 hold the data itself, later ones how long it was. */
function sizeOf({ bytes, data, blob }: Record<string, unknown>): string {
  const base64 = asString(data) ?? asString(blob);
  const size = finiteNumber(bytes) ?? (base64 === undefined ? undefined : Buffer.byteLength(base64, "base64"));
  return size === undefined ? "" : `(${formatBytes(size)})`;
}

interface Described {
  readonly about: string;
  readonly details?: readonly string[] | string;
}

function describe(block: AcpContentBlock): Described {
  const raw: Record<string, unknown> = block;
  const { type } = block;
  const [mimeType, uri] = [asString(raw.mimeType), asString(raw.uri) ?? ""];
  if (type === "image" || type === "audio") return { about: joined(type, mimeType ?? `${type}/*`, sizeOf(raw)) };
  if (type === "resource") {
    const resource = asRecord(raw.resource);
    const [text, kind] = [asString(resource.text), asString(resource.mimeType)];
    const about = joined(asString(resource.uri) || "resource", kind && `(${kind})`, !text && sizeOf(resource));
    return { about, details: text ?? "" };
  }
  if (type === "resource_link") {
    const title = firstString(raw.title, raw.name, uri) ?? type;
    return { about: title, details: [uri === title ? "" : uri, asString(raw.description) ?? ""].filter(Boolean) };
  }
  return { about: `${type || "unknown"} block`, details: JSON.stringify(block, null, 2) };
}

export function blockCard(event: ContentEvent, view: View): Part[] {
  if (!event.block) return [handed(event, view, view.title("attachment"))];
  const { about, details = "" } = describe(event.block);
  return [
    handed(event, view, view.title("attachment"), view.muted(about)),
    ...view.details(() => (details.length ? view.block(details, "toolOutput").map((line) => indented(line)) : [])),
  ];
}
