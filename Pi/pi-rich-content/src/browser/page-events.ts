/** A request Chrome holds back until it is answered. */
export interface PausedRequest {
  readonly requestId?: unknown;
  readonly resourceType?: unknown;
  readonly frameId?: unknown;
  readonly request?: {
    readonly url?: unknown;
    readonly urlFragment?: unknown;
    readonly method?: unknown;
    readonly headers?: Readonly<Record<string, unknown>>;
  };
}

export interface ExceptionDetails {
  readonly text?: unknown;
  readonly url?: unknown;
  readonly lineNumber?: unknown;
  readonly columnNumber?: unknown;
  readonly exception?: { readonly description?: unknown };
}
export interface ConsoleValue {
  readonly value?: unknown;
  readonly description?: unknown;
}
export interface LogEntry {
  readonly level?: unknown;
  readonly text?: unknown;
  readonly url?: unknown;
}

/**
 * The events of a page this plugin listens to, with what Chrome's protocol says they carry. Whatever a page itself
 * decides, such as a text or an address, is checked where it is used.
 */
interface PageEventMap {
  "Fetch.requestPaused": PausedRequest;
  "Page.screencastFrame": { readonly data?: unknown; readonly sessionId?: unknown };
  "Page.frameAttached": { readonly frameId: string };
  "Page.frameDetached": { readonly frameId: string };
  "Page.frameStoppedLoading": { readonly frameId: string };
  "Page.javascriptDialogClosed": object;
  "Page.javascriptDialogOpening": { readonly type: string; readonly message: string };
  "Page.fileChooserOpened": object;
  "Runtime.bindingCalled": { readonly payload?: unknown; readonly name?: string };
  "Runtime.exceptionThrown": { readonly exceptionDetails: ExceptionDetails };
  "Runtime.consoleAPICalled": { readonly type: string; readonly args: readonly ConsoleValue[] };
  "Log.entryAdded": { readonly entry: LogEntry };
  "Inspector.targetCrashed": object;
  "Inspector.detached": object;
  /** Of our own: the browser is gone, and every page with it. */
  "Browser.ended": object;
}
export type PageListeners = { readonly [K in keyof PageEventMap]?: (event: PageEventMap[K]) => void };
