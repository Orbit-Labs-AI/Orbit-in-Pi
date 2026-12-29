import type { DashboardDelta, SnapshotSection } from "../protocol/delta.ts";
import type { AnswerTo, DashboardSource, Question } from "../protocol/questions.ts";
import {
  windowed,
  type DashboardSessionMeta,
  type DashboardSnapshot,
  type DashboardTelemetry,
} from "../protocol/snapshot.ts";
import type { EngineListener, MetricsEngine } from "./engine.ts";
import { Inspector, listTotals } from "./inspector.ts";
import { modelParams } from "./model-params.ts";
import { DashboardPublisher, type Additions, type ChangedPart } from "./publisher.ts";

/** The metrics as dashboards see them. It listens to the engine as long as a dashboard listens to it. */
export class DashboardFeed implements DashboardSource, EngineListener {
  readonly #engine: MetricsEngine;
  readonly #inspector: Inspector;
  readonly #publisher = new DashboardPublisher({
    section: (name) => this.#sections[name](),
    version: () => this.#engine.version,
    listTotals: () => listTotals(this.#engine.session),
    scripts: () => this.#engine.session.codemode.view("changed"),
  });
  readonly #sections: { readonly [S in SnapshotSection]: () => DashboardSnapshot[S] } = {
    session: () => this.#session(),
    model: () => {
      const { pi, session, catalog, billing } = this.#engine;
      return { ...modelParams(pi, session.usage, catalog, session.meter.usage), billing };
    },
    telemetry: () => this.#telemetry(),
    agents: () => this.#engine.session.agents.overview(this.#engine.mainAgent),
    context: () => this.#engine.session.context.counts,
    contents: () => this.#engine.session.context.contents,
    codemode: () => this.#engine.session.codemode.view(),
  };

  constructor(engine: MetricsEngine) {
    this.#engine = engine;
    this.#inspector = new Inspector(engine);
  }

  subscribe(listener: (delta: DashboardDelta) => void): () => void {
    const stop = this.#publisher.subscribe(listener);
    this.#engine.listener = this;
    return () => {
      stop();
      if (!this.#publisher.hasListeners) this.#engine.listener = undefined;
    };
  }

  getSnapshot(): DashboardSnapshot {
    const engine = this.#engine;
    const { context } = engine.pi;
    if (context) engine.sync(context);
    // What waits to be sent is in the snapshot: sent later, it would be added a second time.
    this.#publisher.flush();
    const { turns, points, events } = engine.session.timeline;
    return {
      version: engine.version,
      listTotals: listTotals(engine.session),
      session: this.#sections.session(),
      model: this.#sections.model(),
      telemetry: this.#sections.telemetry(),
      agents: this.#sections.agents(),
      context: this.#sections.context(),
      contents: this.#sections.contents(),
      turns: windowed(turns),
      trajectory: { points: windowed(points), events: windowed(events) },
      codemode: this.#sections.codemode(),
    };
  }

  answer<Q extends Question>(question: Q): AnswerTo<Q> {
    return this.#inspector.answer(question);
  }

  changed(parts: readonly ChangedPart[], added?: Additions): void {
    this.#publisher.schedule(parts, added);
  }

  restored(): void {
    this.#publisher.send({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  ticked(): void {
    // Otherwise a running script could reach the pane before a finished one in a pending patch.
    this.#publisher.flush();
    const { version, session, live } = this.#engine;
    const { codemode, requests } = session;
    this.#publisher.send({
      type: "live_tick",
      version,
      status: this.#status,
      ...requests.live(live.request, live.run),
      ...(codemode.activeCount ? { codemodeLive: codemode.view("running") } : {}),
    });
  }

  get #status(): DashboardSessionMeta["status"] {
    const { recordingFailed, working } = this.#engine;
    if (recordingFailed) return "error";
    return working ? "working" : "idle";
  }

  #session(): DashboardSessionMeta {
    const { sessionName, gitBranch, recordingFailed, pi } = this.#engine;
    return {
      sessionName: sessionName ?? null,
      cwd: pi.context?.cwd ?? "",
      gitBranch,
      status: this.#status,
      appearance: pi.appearance,
      recordingError: recordingFailed,
    };
  }

  #telemetry(): DashboardTelemetry {
    const { session, live, grandTotals } = this.#engine;
    const { usage, requests, agents } = session;
    return {
      unresolvedOverlap: agents.unresolvedOverlap,
      nativeTotals: { ...usage.native },
      unattributedChildTotals: { ...agents.unattributed },
      grandTotals,
      latency: requests.latency(live.request, live.run),
      cacheHealth: requests.cacheHealth,
      perModel: usage.rows,
      httpErrors: [...requests.errors]
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => a.status - b.status),
    };
  }
}
