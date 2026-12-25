export function privateChrome(profile: string): string[];
export const DENIED_PERMISSIONS: readonly Readonly<{ name: string; sysex?: boolean; userVisibleOnly?: boolean }>[];
export function discoverBrowser(explicit?: string): Promise<string>;
