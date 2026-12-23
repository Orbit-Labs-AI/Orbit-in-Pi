/** Where pages may load libraries and fonts from: the hosts Claude Code allows its artifacts, so a page works in both. */
export const LIBRARY_HOSTS: readonly string[] = [
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
  "cdn.tailwindcss.com",
  "cdn.plot.ly",
  "code.jquery.com",
];
const FONT_HOSTS: readonly string[] = ["fonts.googleapis.com", "fonts.gstatic.com"];

export const pageHosts = (online: boolean): readonly string[] => (online ? [...LIBRARY_HOSTS, ...FONT_HOSTS] : []);

export function allowedHost(address: string, online: boolean): boolean {
  const url = URL.parse(address);
  return url?.protocol === "https:" && !url.port && !url.username && pageHosts(online).includes(url.hostname);
}

/**
 * The content security policy of a page that brings its own code. It can run that and the libraries it names, and reach
 * nothing else. What it reads from the folder it lives in can leave the machine only in a request to a library host, or
 * in an address the user is shown and says yes to.
 */
export function contentPolicy(online: boolean): string {
  const hosts = pageHosts(online)
    .map((host) => ` https://${host}`)
    .join("");
  return [
    `default-src 'self' data: blob:${hosts}`,
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:${hosts}`,
    `style-src 'self' 'unsafe-inline' data: blob:${hosts}`,
    "worker-src 'self' data: blob:",
    "frame-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}
