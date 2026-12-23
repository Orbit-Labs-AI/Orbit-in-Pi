import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { host } from "./host.mjs";

const HOSTED = /^(?:@earendil-works\/[^/]+|typebox|@types\/node)(?:\/.*)?$/;
let parentURL;

/**
 * Resolve the packages Pi provides to its extensions from the discovered Pi install, the way Pi's extension
 * loader does, so a fresh checkout runs its tests without linking anything into node_modules.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!HOSTED.test(specifier)) return nextResolve(specifier, context);
    parentURL ??= pathToFileURL(host().sdkEntry).href;
    return nextResolve(specifier, { ...context, parentURL });
  },
});
