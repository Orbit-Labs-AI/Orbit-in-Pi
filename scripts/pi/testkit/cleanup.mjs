const undone = new WeakMap();

/**
 * Undoes what a test set up, the last thing first: a program ends before the folder it runs in goes. The `after` hooks
 * of node:test run in the order they were added, and hundreds of terminals once outlived their tests that way.
 */
export function cleanUp(t, undo) {
  const known = undone.get(t);
  if (known) {
    known.push(undo);
    return;
  }
  const steps = [undo];
  undone.set(t, steps);
  t.after(async () => {
    const errors = [];
    while (steps.length) {
      try {
        await steps.pop()();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw errors.length === 1 ? errors[0] : new AggregateError(errors, "Cleaning up after a test failed");
  });
}
