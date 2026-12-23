/** For steps whose failure changes nothing: the value of a promise, or undefined when it rejects. */
export async function orUndefined<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise;
  } catch {
    return undefined;
  }
}
