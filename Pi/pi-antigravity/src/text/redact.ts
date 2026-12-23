export function redactSecrets(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/(x-bridge-token["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/(ya29\.[A-Za-z0-9._-]{10,})/g, "[REDACTED_TOKEN]")
    .replace(/(AIza[0-9A-Za-z_-]{20,})/g, "[REDACTED_KEY]")
    .replace(/(sk-(?:ant-)?[A-Za-z0-9_-]{16,})/g, "[REDACTED_KEY]");
}
