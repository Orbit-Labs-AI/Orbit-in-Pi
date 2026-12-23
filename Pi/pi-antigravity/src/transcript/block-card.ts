import type { AcpContentBlock } from "../acp/types.ts";
import { asRecord, asString, firstString } from "../values.ts";
import { joined, type View } from "./view.ts";

const bytesIn = (base64: string): number => Math.floor((base64.length * 3) / 4);

interface Described {
  readonly about: string;
  readonly details?: readonly string[] | string;
}

function describe(block: AcpContentBlock): Described {
  const raw: Record<string, unknown> = block;
  const { type } = block;
  const [mimeType, data, uri] = [asString(raw.mimeType), asString(raw.data) ?? "", asString(raw.uri) ?? ""];
  if (type === "image" || type === "audio") {
    const size = data && `(${(bytesIn(data) / 1024).toFixed(1)} KB)`;
    return { about: joined(type, mimeType ?? `${type}/*`, size) };
  }
  if (type === "resource") {
    const resource = asRecord(raw.resource);
    const [text, blob, kind] = [asString(resource.text), asString(resource.blob), asString(resource.mimeType)];
    const details = text || (blob === undefined ? "" : `[binary blob: ${bytesIn(blob)} bytes]`);
    return { about: joined(asString(resource.uri) || "resource", kind && `(${kind})`), details };
  }
  if (type === "resource_link") {
    const title = firstString(raw.title, raw.name, uri) ?? type;
    return { about: title, details: [uri === title ? "" : uri, asString(raw.description) ?? ""].filter(Boolean) };
  }
  return { about: `${type || "unknown"} block`, details: JSON.stringify(block, null, 2) };
}

export function blockCard(block: AcpContentBlock | undefined, view: View): string[] {
  if (!block) return [`📎 ${view.title("Attachment")}`];
  const { about, details = "" } = describe(block);
  return [
    `📎 ${view.title("AGY attachment")} ${view.muted(about)}`,
    ...view.details(() => (details.length ? view.block(details, "toolOutput") : [])),
  ];
}
