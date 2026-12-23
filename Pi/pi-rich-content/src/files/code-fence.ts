export function codeFence(raw: string): "indented" | "open" | "closed" {
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!opening) return "indented";
  const source = raw.trimEnd();
  const end = source.lastIndexOf("\n");
  if (end < 0) return "open";
  const closing = /^ {0,3}(`{3,}|~{3,})$/.exec(source.slice(end + 1))?.[1];
  return closing && closing[0] === opening[0] && closing.length >= opening.length ? "closed" : "open";
}
