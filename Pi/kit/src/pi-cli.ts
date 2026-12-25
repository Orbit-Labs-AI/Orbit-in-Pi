/** The pi command of this process, to run it once more; undefined when an SDK program embeds Pi. */
export function piCli(): string[] | undefined {
  if (/(?:^|[\\/])pi(?:\.exe)?$/i.test(process.execPath)) return [process.execPath];
  const entry = process.argv[1] ?? "";
  const launcher = /(?:^|[\\/])pi(?:\.m?js)?$|[\\/]pi-coding-agent[\\/]dist[\\/](?:bundle[\\/])?cli\.m?js$/;
  return launcher.test(entry) ? [process.execPath, entry] : undefined;
}
