interface RenderBatch<T> {
  type: "render";
  id: number;
  requests: readonly T[];
}
interface Reply {
  result?: unknown;
  problem?: unknown;
}
export function renderBatch<T>(id: number, requests: readonly T[]): RenderBatch<T>;
export function isBatch(message: unknown): message is RenderBatch<unknown>;
export function answer(
  id: number,
  offset: number,
  results: readonly Reply[],
): {
  type: "result";
  id: number;
  offset: number;
  results: readonly Reply[];
};
export function resultsFor(
  message: unknown,
  id: number,
  offset: number,
  remaining: number,
): readonly Reply[] | undefined;
