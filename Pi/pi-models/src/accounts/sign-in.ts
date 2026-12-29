import {
  defaultProviderAuthContext,
  envApiKeyAuth,
  type ApiKeyAuth,
  type AuthContext,
  type OAuthAuth,
  type Provider,
  type ProviderAuth,
  type ProviderEnv,
} from "@earendil-works/pi-ai";
import { askForKey } from "../host/key-prompt.ts";
import type { Channel } from "./channel.ts";

/** Called as a sign-in begins. What it returns is called just before Pi stores the credential and can still refuse it. */
export type SignInStart = () => () => void;

/** The environment is the built-in provider's: ANTHROPIC_API_KEY must not sign an account in or pay for it. */
function withoutEnvironment(context: AuthContext): AuthContext {
  return { env: async () => undefined, fileExists: (path) => context.fileExists(path) };
}

/** The base's own sign-in, which may ask for several fields or for none. */
function sameKeySignIn(base: ApiKeyAuth, login: NonNullable<ApiKeyAuth["login"]>): ApiKeyAuth {
  const resolve: ApiKeyAuth["resolve"] = async (input) =>
    input.credential && base.resolve({ ...input, ctx: withoutEnvironment(input.ctx) });
  return {
    name: base.name,
    async login(interaction) {
      const credential = await login.call(base, interaction);
      const { signal } = interaction;
      const usable = await resolve({ ctx: defaultProviderAuthContext(), credential, signal }).catch(() => undefined);
      if (usable) return credential;
      throw new Error(
        `This sign-in method uses the environment of the built-in ${base.name}; an added account needs a method that stores its own credentials.`,
      );
    },
    check:
      base.check &&
      (async (input) => input.credential && base.check?.({ ...input, ctx: withoutEnvironment(input.ctx) })),
    resolve,
  };
}

function plainKeySignIn(name: string, id: string): ApiKeyAuth & Required<Pick<ApiKeyAuth, "login">> {
  return { ...envApiKeyAuth(name, []), login: (interaction) => askForKey(interaction, `Enter the ${name} for ${id}`) };
}

/** Only a bearer token: a stored AWS profile can fall back to the environment's token or the AWS SDK's own chain. */
function bedrockSignIn(id: string): ApiKeyAuth {
  const token = plainKeySignIn("Amazon Bedrock bearer token", id);
  const skipped = (env?: ProviderEnv): boolean =>
    (env?.AWS_BEDROCK_SKIP_AUTH || process.env.AWS_BEDROCK_SKIP_AUTH) === "1";
  const refuseSkipped = (env?: ProviderEnv): void => {
    if (skipped(env))
      throw new Error(
        "AWS_BEDROCK_SKIP_AUTH disables the account's bearer token. Unset it to use an added Bedrock account.",
      );
  };
  return {
    name: token.name,
    async login(interaction) {
      refuseSkipped();
      return token.login(interaction);
    },
    check: async ({ credential }) =>
      credential?.key && !skipped(credential.env) ? { type: "api_key", source: "stored credential" } : undefined,
    async resolve(input) {
      const { credential } = input;
      if (!credential) return undefined;
      if (!credential.key)
        throw new Error(
          "Added Bedrock accounts require their own bearer token. Use /login or use an AWS profile on the built-in provider.",
        );
      refuseSkipped(credential.env);
      return token.resolve(input);
    },
  };
}

function keySignIn({ id, auth: { apiKey } }: Provider, channel: Channel): ApiKeyAuth {
  if (id === "amazon-bedrock") return bedrockSignIn(channel.id);
  return apiKey?.login ? sameKeySignIn(apiKey, apiKey.login) : plainKeySignIn("API key", channel.id);
}

function reporting<Credential, Input extends unknown[]>(
  login: (...input: Input) => Promise<Credential>,
  begin: SignInStart,
): (...input: Input) => Promise<Credential> {
  return async (...input) => {
    const finish = begin();
    const credential = await login(...input);
    finish();
    return credential;
  };
}

export function accountAuth(base: Provider, channel: Channel, begin: SignInStart): ProviderAuth {
  if (channel.auth === "api_key") {
    const apiKey = keySignIn(base, channel);
    return { apiKey: { ...apiKey, ...(apiKey.login ? { login: reporting(apiKey.login, begin) } : {}) } };
  }
  const { oauth } = base.auth;
  if (!oauth) throw new Error(`${base.id} has no subscription login`);
  const login: OAuthAuth["login"] = (...input) => oauth.login(...input);
  return { oauth: { ...oauth, login: reporting(login, begin) } };
}
