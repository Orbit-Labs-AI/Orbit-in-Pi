import type { Provider } from "@earendil-works/pi-ai";
import type { SignIns } from "../host/auth-file.ts";
import type { Builtins } from "./builtins.ts";
import { baseOf, companyOf, idParts, KINDS, type AccountSet, type Channel, type Kind } from "./channel.ts";

/** Radius signs in to one gateway for each configuration, so a second account could not share its catalog. */
const SINGLE_ACCOUNT = new Set(["radius"]);

export function takesAccounts(base: Provider | undefined, { auth }: Pick<Kind, "auth">): boolean {
  if (!base || SINGLE_ACCOUNT.has(base.id)) return false;
  return Boolean(auth === "oauth" ? base.auth.oauth : base.auth.apiKey);
}

/** Slots named like an account that nobody saved: signed in through /login, or copied from another machine. */
export function unsavedChannels({ channels }: AccountSet, signIns: SignIns, builtins: Builtins): Channel[] {
  const saved = new Set(channels.map(({ id }) => id));
  return [...signIns].flatMap(([id, auth]) => {
    const { company, kind, number } = idParts(id);
    if (kind?.auth !== auth || saved.has(id) || builtins.has(id)) return [];
    const base = baseOf(company, kind);
    return takesAccounts(builtins.get(base), kind) ? [{ id, base, auth, account: kind.accountName(number) }] : [];
  });
}

/** The /login entry that adds an account, for each base and kind whose accounts, the built-in one included, are signed in. */
export function nextChannels({ channels }: AccountSet, signIns: SignIns, builtins: Builtins): Channel[] {
  const taken = new Set([...channels.map(({ id }) => id), ...builtins.keys(), ...signIns.keys()]);
  const bases = new Set([...channels.map(({ base }) => base), ...signIns.keys()]);
  return [...bases].flatMap((base) =>
    KINDS.flatMap((kind) => {
      const { auth, suffix } = kind;
      const siblings = channels.filter((channel) => channel.base === base && channel.auth === auth);
      const waiting = [base, ...siblings.map(({ id }) => id)].some((id) => signIns.get(id) !== auth);
      if (waiting || !takesAccounts(builtins.get(base), kind)) return [];
      const idOf = (number: number): string => `${companyOf(base, kind)}-${suffix}-${number}`;
      let number = siblings.length + 2;
      while (taken.has(idOf(number))) number++;
      taken.add(idOf(number));
      return [{ id: idOf(number), base, auth, account: kind.accountName(number) }];
    }),
  );
}
