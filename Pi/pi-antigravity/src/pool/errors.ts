/** The turn fails instead of reaching AGY's own prompt and tools, which the user did not choose. */
export class AcpStrictCarrierError extends Error {
  constructor(reason: string) {
    super(
      `Antigravity's codemode-only carrier could not start (${reason}). The turn was not sent to AGY's own prompt and tools; set acp.strictFallback on to allow that.`,
    );
  }
}

/** Every current release of AGY appends a prompt per session; an older one could not get Pi's at all. */
export class AgyUpdateRequiredError extends Error {
  constructor(version: string | undefined) {
    super(
      `AGY ${version ?? "(release unknown)"} cannot take Pi's system prompt per session, which Pi Antigravity needs. Run \`agy update\` in a shell; the next turn uses the new release.`,
    );
  }
}
