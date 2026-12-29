import {
  isModelType,
  type AnyModel,
  type Api,
  type AssistantMessageEventStream,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import type { Alias } from "./alias.ts";
import type { Catalog } from "./catalog.ts";
import type { Channel } from "./channel.ts";
import { accountAuth, type SignInStart } from "./sign-in.ts";

interface AccountParts {
  readonly channel: Channel;
  readonly name: string;
  readonly rank: number;
  readonly alias: Alias;
  readonly catalog: Catalog;
  readonly signIn: SignInStart;
}

const isChat = (model: AnyModel): model is Model<Api> => isModelType(model, "chat");

/** The models as /model lists them. Pi asks many times a second, so they are made anew only for a changed catalog. */
class Listing {
  readonly #parts: AccountParts;
  #source: readonly AnyModel[] | undefined;
  #all: readonly AnyModel[] = [];
  #chat: readonly Model<Api>[] = [];

  constructor(parts: AccountParts) {
    this.#parts = parts;
  }

  get all(): readonly AnyModel[] {
    this.#update();
    return this.#all;
  }

  get chat(): readonly Model<Api>[] {
    this.#update();
    return this.#chat;
  }

  #update(): void {
    const { alias, catalog } = this.#parts;
    const { models } = catalog;
    if (models === this.#source) return;
    this.#source = models;
    this.#all = models.map((model) => this.#place(alias.own(model)));
    this.#chat = this.#all.filter(isChat);
  }

  #place(model: AnyModel): AnyModel {
    if (!isChat(model)) return model;
    const { channel, rank } = this.#parts;
    const name = channel.account === channel.id ? "" : channel.account;
    const label = [model.label, name].filter(Boolean).join(" · ");
    return { ...model, ...(label ? { label } : {}), ...(rank ? { rank: (model.rank ?? 0) + rank } : {}) };
  }
}

/** What the base can do besides chatting; Pi takes a missing function as "cannot". */
function otherOperations(base: Provider, alias: Alias): Partial<Provider> {
  const { generateImages, classify, fetchDeferred, cancelDeferred } = base;
  const answering =
    <M extends AnyModel, More extends unknown[], Answer extends { provider: string }>(
      ask: (model: M, ...more: More) => Promise<Answer>,
    ) =>
    async (model: M, ...more: More): Promise<Answer> => ({
      ...(await ask.call(base, alias.model(model), ...more)),
      provider: alias.id,
    });
  return {
    ...(generateImages && { generateImages: answering(generateImages) }),
    ...(classify && { classify: answering(classify) }),
    ...(fetchDeferred && {
      fetchDeferred: (model, ...more) => alias.reply(model, fetchDeferred.call(base, alias.model(model), ...more)),
    }),
    ...(cancelDeferred && {
      cancelDeferred: (model, ...more) => cancelDeferred.call(base, alias.model(model), ...more),
    }),
  };
}

/** The base under an id and a sign-in of its own. A plain object of closures: Pi takes functions off a provider. */
export function mirrorProvider(base: Provider, parts: AccountParts): Provider {
  const { channel, name, alias, catalog, signIn } = parts;
  const listing = new Listing(parts);
  const request =
    <M extends Model<Api>, C extends Parameters<Provider["streamSimple"]>[1], O>(
      send: (model: M, context: C, options?: O) => AssistantMessageEventStream,
    ) =>
    (model: M, context: C, options?: O): AssistantMessageEventStream =>
      alias.reply(model, send(alias.model(model), alias.context(context), options));
  return {
    id: channel.id,
    name,
    baseUrl: base.baseUrl,
    headers: base.headers,
    auth: accountAuth(base, channel, signIn),
    getModels: () => listing.chat,
    getAllModels: () => listing.all,
    filterModels: base.filterModels?.bind(base),
    filterAllModels: base.filterAllModels?.bind(base),
    refreshModelsAuth: base.refreshModelsAuth,
    refreshModels: base.refreshModels && ((context) => catalog.refresh(context)),
    chatApis: base.chatApis,
    imageApis: base.imageApis,
    classifierApis: base.classifierApis,
    stream: request((model, context, options) => base.stream(model, context, options)),
    streamSimple: request((model, context, options) => base.streamSimple(model, context, options)),
    ...otherOperations(base, alias),
  };
}
