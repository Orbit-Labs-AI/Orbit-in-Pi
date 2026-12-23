const VERSION = /^\d+\.\d+\.\d+$/;

export function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value);
}

export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

/** The package name of an `npm:` source, without its version. */
export function npmName(source: string): string | undefined {
  return /^npm:((?:@[^/@\s]+\/)?[^/@\s]+)(?:@.*)?$/.exec(source.trim())?.[1];
}

export function pinnedVersion(source: string): string | undefined {
  return /^npm:(?:@[^/@\s]+\/)?[^/@\s]+@v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/.exec(source.trim())?.[1];
}
