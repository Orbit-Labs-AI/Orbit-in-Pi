import type { ApiKeyCredential, ProviderAuthInteraction } from "@earendil-works/pi-ai";

export async function askForKey(interaction: ProviderAuthInteraction, message: string): Promise<ApiKeyCredential> {
  interaction.signal.throwIfAborted();
  const key = (await interaction.prompt({ type: "secret", message })).trim();
  interaction.signal.throwIfAborted();
  if (!key) throw new Error("API key is empty");
  return { type: "api_key", key };
}
