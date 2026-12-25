import { Article } from "./article.mjs";
import { markup } from "./markup.mjs";
import { bytes, decode, node } from "./view.mjs";

function transfer(text, encoding) {
  if (/^(?:b|base64)$/i.test(encoding)) return atob(text);
  if (/^(?:q|quoted-printable)$/i.test(encoding))
    return text
      .replace(/=\r?\n/g, "")
      .replace(/=([\da-f]{2})/gi, (_, n) => String.fromCharCode(Number.parseInt(n, 16)));
  return text;
}

function decoded(raw, charset, state) {
  const buffer = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  if (!charset) return decode(buffer);
  try {
    return new TextDecoder(/^cp936$/i.test(charset) ? "gb18030" : charset).decode(buffer);
  } catch {
    state.notes.add("Unknown charset " + charset + "; showing the closest readable text.");
    return decode(buffer);
  }
}

function words(header, state) {
  const pattern = /=\?([^?]+)\?([qb])\?([^?]*)\?=/gi;
  let result = "",
    charset = "",
    pending = "",
    at = 0;
  for (const match of header.matchAll(pattern)) {
    const gap = header.slice(at, match.index);
    if (gap.trim() || match[1] !== charset) {
      result += decoded(pending, charset, state);
      pending = "";
    }
    if (!at || gap.trim()) result += gap;
    charset = match[1];
    try {
      pending += transfer(/^q$/i.test(match[2]) ? match[3].replaceAll("_", " ") : match[3], match[2]);
    } catch {
      state.notes.add("One encoded header could not be decoded.");
      pending += match[0];
    }
    at = match.index + match[0].length;
  }
  return result + decoded(pending, charset, state) + header.slice(at);
}

const parameter = (s, key) =>
  new RegExp("(?:^|;)\\s*" + key + '\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))', "i").exec(s)?.slice(1).find(Boolean);

function split(source) {
  const end = /^\r?\n|\r?\n\r?\n/.exec(source);
  if (!end || end.index > 64 * 1024) throw new Error("Invalid or oversized mail headers.");
  const fields = new Map();
  for (const header of source
    .slice(0, end.index)
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)) {
    const i = header.indexOf(":");
    if (i > 0) fields.set(header.slice(0, i).toLowerCase(), header.slice(i + 1).trim());
  }
  return { fields, body: source.slice(end.index + end[0].length) };
}

function parts(body, boundary, state, depth) {
  if (!boundary || boundary.length > 200) throw new Error("Invalid multipart boundary.");
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp("^--" + escaped + "(--)?[ \\t]*\\r?(?:\\n|$)", "gm");
  const children = [];
  let start;
  const add = (end) => {
    if (start === undefined) return;
    try {
      children.push(message(split(body.slice(start, end)), state, depth + 1));
    } catch (error) {
      state.notes.add("Part omitted: " + error.message);
    }
  };
  for (const marker of body.matchAll(pattern)) {
    if (state.parts >= 200 || children.length >= 200) {
      state.notes.add("Remaining parts omitted: mail exceeds 200 parts.");
      return children;
    }
    add(marker.index);
    if (marker[1]) return children;
    start = marker.index + marker[0].length;
  }
  add(body.length);
  state.notes.add("Incomplete multipart message; the last boundary is missing.");
  return children;
}

function message({ fields, body }, state, depth) {
  if (depth > 10 || ++state.parts > 200) throw new Error("Mail exceeds 10 levels or 200 parts.");
  const type = fields.get("content-type") ?? "text/plain";
  const mime = type.split(";")[0].toLowerCase().trim();
  if (mime.startsWith("multipart/")) {
    const children = parts(body, parameter(type, "boundary"), state, depth);
    if (mime === "multipart/alternative")
      return children.find((items) => items.some((part) => part.plain)) ?? children.find((items) => items.length) ?? [];
    return children.flat();
  }
  const disposition = fields.get("content-disposition") ?? "";
  const encoded = parameter(disposition, "filename\\*")?.match(/^([^']*)'[^']*'(.*)$/);
  const filename = encoded
    ? decoded(
        encoded[2].replace(/%([a-f0-9]{2})/gi, (_, n) => String.fromCharCode(Number.parseInt(n, 16))),
        encoded[1],
        state,
      )
    : (parameter(disposition, "filename") ?? parameter(type, "name"));
  if (filename || /^attachment/i.test(disposition) || !["text/plain", "text/html"].includes(mime)) {
    state.files.push(words(filename ?? mime, state));
    return [];
  }
  if (body.length > 2 * 1024 ** 2) throw new Error("Mail body exceeds 2 MB.");
  const text = decoded(transfer(body, fields.get("content-transfer-encoding")), parameter(type, "charset"), state);
  const plain = mime === "text/plain";
  return [{ plain, title: "Message", body: plain ? node("pre", "", text.trimEnd()) : markup(text) }];
}

export async function openView(stage, options) {
  const data = await bytes(options.source);
  let raw = "";
  for (let i = 0; i < data.length; i += 16384) raw += String.fromCharCode(...data.subarray(i, i + 16384));
  const mail = split(raw);
  const state = { files: [], parts: 0, notes: new Set() };
  const header = (key) => words(decoded(mail.fields.get(key) ?? "", undefined, state), state);
  const title = header("subject") || "No subject";
  const from = ["From", "To", "Cc", "Date"].flatMap((key) => {
    const value = header(key.toLowerCase());
    return value ? [key + ": " + value] : [];
  });
  if (!from.length && !mail.fields.has("subject")) throw new Error("Missing mail headers.");
  const body = node("div");
  body.append(node("h1", "", title), node("p", "address", from.join("\n")));
  const sections = [{ title, body }, ...message(mail, state, 0)];
  for (const note of state.notes) body.append(node("p", "failure", note));
  if (state.files.length)
    sections.push({ title: "Attachments", body: node("p", "address", "Attachments: " + state.files.join(", ")) });
  return new Article(stage, options, sections);
}
