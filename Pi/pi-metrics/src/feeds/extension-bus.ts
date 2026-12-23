import type { EventBus, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CAPABILITIES, CAPABILITIES_REQUEST, capabilities, isCapabilityRequest } from "../contract/capabilities.ts";
import { AGENT_EVENT, AGENT_EVENT_V2 } from "../contract/observation.ts";
import { QUOTA_EVENT } from "../contract/quota-report.ts";
import type { MetricsEngine } from "../engine/engine.ts";
import type { SessionWriter } from "../engine/session-writer.ts";
import { IDENTITY } from "../identity.ts";
import { isRecord } from "../kit/json.ts";

/** Reports kept until the session is read; other extensions can start before this one. */
const MAX_EARLY = 5000;

interface BusOptions {
  readonly events: EventBus;
  readonly engine: MetricsEngine;
  readonly writer: SessionWriter;
  /** The context of Pi's latest event; undefined before the first. */
  context(): ExtensionContext | undefined;
  /** After a report was taken. */
  received(): void;
}

/** What other extensions report on Pi's event bus, and which reports they are told this one understands. */
export class ExtensionBus {
  readonly #options: BusOptions;
  readonly #unsubscribe: (() => void)[] = [];
  #early: (() => void)[] | undefined = [];

  constructor(options: BusOptions) {
    this.#options = options;
  }

  attach(): void {
    const { events } = this.#options;
    this.#unsubscribe.push(
      events.on(AGENT_EVENT, (data) => this.#take(() => this.#takeReport(data))),
      events.on(AGENT_EVENT_V2, (data) => this.#take(() => this.#takeReport(data))),
      events.on(QUOTA_EVENT, (data) => this.#take(() => this.#takeQuota(data))),
      events.on(CAPABILITIES_REQUEST, (data) => {
        if (isCapabilityRequest(data)) this.#announce();
      }),
    );
  }

  /** The session was read: takes the reports that came before, and tells the others what this one understands. */
  ready(): void {
    const early = this.#early ?? [];
    this.#early = undefined;
    for (const take of early) take();
    this.#announce();
  }

  detach(): void {
    for (const unsubscribe of this.#unsubscribe.splice(0)) unsubscribe();
  }

  /** Reports a tool put into the `piMetrics` field of its details for this. Other text of a tool is never searched. */
  takeDetails(result: unknown, toolCallId: string, ctx: ExtensionContext): void {
    const details = isRecord(result) ? result.details : undefined;
    const reports = isRecord(details) ? details.piMetrics : undefined;
    if (!Array.isArray(reports) || !reports.length) return;
    const { engine } = this.#options;
    engine.sync(ctx);
    for (const report of reports) {
      if (isRecord(report) && report.toolCallId === toolCallId) this.#receive(report, ctx);
      else engine.rejectReport();
    }
    this.#options.received();
  }

  #take(report: () => void): void {
    if (!this.#early) report();
    else if (this.#early.length < MAX_EARLY) this.#early.push(report);
  }

  #takeReport(data: unknown): void {
    const { engine, context, received } = this.#options;
    const ctx = context();
    if (!ctx) return;
    engine.sync(ctx);
    this.#receive(data, ctx);
    received();
  }

  #receive(report: unknown, ctx: ExtensionContext): void {
    const { engine, writer } = this.#options;
    engine.receiveReport(report, (type, data) => writer.save(type, data, ctx));
  }

  #takeQuota(data: unknown): void {
    const { engine, writer, context, received } = this.#options;
    const ctx = context();
    if (ctx && engine.receiveQuota(data, (type, report) => writer.save(type, report, ctx))) received();
  }

  #announce(): void {
    const { events, context } = this.#options;
    const sessionId = context()?.sessionManager.getSessionId() ?? null;
    events.emit(CAPABILITIES, capabilities(IDENTITY.version, sessionId));
  }
}
