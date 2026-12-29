import { InMemoryCredentialStore, type Provider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export type Builtins = ReadonlyMap<string, Provider>;

/** Pi's own providers as Pi sets them up, from a runtime of their own: what happens to them here changes nothing in Pi. */
export async function loadBuiltins(): Promise<Builtins> {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  try {
    return new Map(runtime.getProviders().map((provider) => [provider.id, provider]));
  } finally {
    await runtime.dispose();
  }
}
