export class ByteCache<V> {
  constructor(maxEntries: number, maxBytes: number, unread?: (key: string, value: V) => void);
  readonly size: number;
  readonly bytes: number;
  entry(key: string, refresh?: boolean): { readonly value: V } | undefined;
  peek(key: string): { readonly value: V } | undefined;
  set(key: string, value: V, cost: number): void;
  values(): IterableIterator<V>;
  clear(): void;
}

export function recordAttempt<K>(history: Set<K>, key: K, limit: number, pending?: Pick<ReadonlySet<K>, "has">): void;
