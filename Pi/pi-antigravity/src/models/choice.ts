import type { Api, Model } from "@earendil-works/pi-ai";

/** A model Pi can use on one of these accounts: the first wanted one that is there, else the first of any account. */
export function modelOn(
  available: readonly Model<Api>[],
  accountIds: readonly string[],
  wanted: readonly string[],
): Model<Api> | undefined {
  const models = accountIds.flatMap((id) => available.filter(({ provider }) => provider === id));
  return wanted.flatMap((id) => models.find((model) => model.id === id) ?? [])[0] ?? models[0];
}
