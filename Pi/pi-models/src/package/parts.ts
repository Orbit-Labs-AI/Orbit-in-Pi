import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import type { ProviderFeature } from "../host/provider-feature.ts";
import type { PackageLifecycle } from "../kit/lifecycle/lifecycle.ts";
import type { Settings } from "../settings.ts";

export interface PackageParts {
  readonly pi: ExtensionAPI;
  readonly lifecycle: PackageLifecycle;
  readonly settings: Settings;
  readonly features: readonly ProviderFeature[];
  readonly accounts: Accounts;
}
