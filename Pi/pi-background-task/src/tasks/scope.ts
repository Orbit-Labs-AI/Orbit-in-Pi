export class BranchScope {
  readonly #named: () => ReadonlySet<string>;
  /** Started since the branch was last read: a tool's entries reach it only when the tool returns. */
  readonly #started = new Set<string>();

  constructor(named: () => ReadonlySet<string>) {
    this.#named = named;
  }

  add(taskId: string): void {
    this.#started.add(taskId);
  }

  /** After a move in the session tree the entries of the branch alone decide. */
  reset(): void {
    this.#started.clear();
  }

  shows(taskId: string): boolean {
    return this.filter()(taskId);
  }

  filter(): (taskId: string) => boolean {
    const named = this.#named();
    return (taskId) => this.#started.has(taskId) || named.has(taskId);
  }
}
