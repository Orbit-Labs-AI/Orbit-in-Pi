type Step = () => unknown;

/**
 * Takes back what was set up, the latest first. Every step runs, also when one before it failed; what they wait for, such
 * as a browser that ends, goes on side by side.
 */
export class Disposal {
  readonly #steps: Step[] = [];

  add(step: Step): void {
    this.#steps.push(step);
  }

  async run(): Promise<void> {
    const running = this.#steps
      .splice(0)
      .reverse()
      .map(async (step) => step());
    const failed = (await Promise.allSettled(running)).find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
}
