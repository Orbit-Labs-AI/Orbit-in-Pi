import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import type { ConversationRef } from "../acp/types.ts";
import { agyAppDataDir, agySwarmDir } from "../agy/files.ts";
import { AGY, YOU, type Speaker } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { PROVIDER_ID } from "../identity.ts";
import { lazy } from "../kit/lazy.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { AgyPanes, PaneConversation } from "../panes/panes.ts";
import { VIEWS } from "../panes/views.ts";
import type { AcpPool } from "../pool/pool.ts";
import { swarmEnded } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { SettingsReader } from "../settings.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { SwarmWatch } from "../swarm/watch.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import type { TurnDisplay } from "../transcript/display.ts";
import type { ActivityWidget } from "../transcript/widget.ts";
import { field } from "../values.ts";
import type { Conversations } from "./conversations.ts";
import { speakerOf, SwarmStory } from "./swarm-story.ts";
import { TeamTray } from "./team-tray.ts";

const activityModule = lazy(() => import("../activity/show.ts"), "tui");

const PROFILES = ["orchestration", "strict"] as const;

interface SwarmOptions {
  readonly host: PiHost;
  readonly settings: SettingsReader;
  readonly accounts: Pick<Accounts, "active">;
  readonly store: Pick<SessionStore, "list" | "patch">;
  readonly conversations: Pick<Conversations, "of">;
  readonly pool: Pick<AcpPool, "isOpen">;
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly usage: Pick<UsageReports, "swarmWorked">;
  readonly panes: Pick<AgyPanes, "view" | "close">;
  readonly widget: Pick<ActivityWidget, "clear" | "showCommand" | "showTeam">;
  readonly display: Pick<TurnDisplay, "write">;
}

interface Watched {
  readonly conversation: PaneConversation;
  readonly watch: SwarmWatch;
  /** Also what its agents are in the middle of: nobody looks at them any more. */
  readonly tellLast: () => void;
  hasBoard: boolean;
}

/** The agents that work for the session on the screen, as a Swarm or as subagents: their chat, display, board and usage. */
export class Swarms {
  readonly #options: SwarmOptions;
  readonly #watched = new Map<string, Watched>();
  readonly #tray = new TeamTray(() => this.open());
  /** Whose agents work, or worked last. */
  #latest: PaneConversation | undefined;

  constructor(options: SwarmOptions) {
    this.#options = options;
  }

  /** The user says something new: what is over has been seen. */
  seen(): void {
    this.#tray.seen();
  }

  started(piSessionId: string, conversation: PaneConversation): void {
    this.#options.widget.showCommand("swarm");
    this.#watch(piSessionId, conversation);
    this.#openBoard(conversation);
  }

  subagentStarted(piSessionId: string, conversation: PaneConversation): void {
    this.#watch(piSessionId, conversation);
  }

  get agents(): string[] {
    return [...this.#watched.values()].flatMap(({ conversation }) => {
      return this.team(conversation)?.members.map(({ name }) => name) ?? [];
    });
  }

  /** Shows what the agents of a conversation said and did: all of it, `@name`'s part of it or the message `#12`. */
  async open(about = "", conversation = this.#latest): Promise<void> {
    const { host, telemetry } = this.#options;
    const { ui } = host.session;
    if (!ui || !conversation) return;
    const { showActivity } = await activityModule();
    const crew = (): SwarmStatus => this.crew(conversation);
    await showActivity(ui, { crew, reader: telemetry.for(conversation.accountId) }, about);
  }

  /** The agents of a conversation, also when only its own works. Without its process nobody does. */
  crew(conversation: PaneConversation): SwarmStatus {
    const { id, accountId = PROVIDER_ID } = conversation;
    const crew = this.#options.telemetry.for(accountId).readCrew(id);
    const active = crew.isSwarm
      ? this.isWorking(conversation, crew)
      : PROFILES.some((profile) => this.#options.pool.isOpen({ id, accountId, profile }));
    return active ? crew : crew.atEnd();
  }

  /** Everybody who has worked for a conversation; undefined when it never started an agent. */
  team({ id, accountId }: PaneConversation): SwarmStatus | undefined {
    return this.#options.telemetry.for(accountId).readTeam(id);
  }

  speaker(conversation: PaneConversation): Speaker {
    const team = this.team(conversation);
    if (team) return speakerOf(team.coordinator);
    const model = this.#options.telemetry.for(conversation.accountId).lastModel(conversation.id);
    return { name: AGY, conversationId: conversation.id, ...field("model", model) };
  }

  /** A reply is complete, and Pi stores it next: whose it is stands above it, below all that was said before. */
  replied(conversation: ConversationRef): void {
    this.#watched.get(conversation.id)?.watch.look();
    // The profile with Pi's tools has none that start agents.
    const team = conversation.profile === "strict" ? undefined : this.team(conversation);
    if (!team) return;
    const [timestamp, from] = [Date.now(), speakerOf(team.coordinator)];
    this.#options.display.write({ kind: "agent_message", timestamp, from, to: [YOU] });
  }

  /** Whether a Swarm works, and holds its session. It ends with its process, although its files call every member running. */
  isWorking(conversation: PaneConversation, team = this.team(conversation)): boolean {
    return this.#isOpen(conversation) && team?.isWorking() === true;
  }

  /** A run has ended, or the session is on the screen again. True when agents of it work, which are watched then. */
  settle(piSessionId: string): boolean {
    const teams = new Map(this.#teams(piSessionId).map((team) => [team.id, team]));
    // A refused spawn has a watch too, but never made a team.
    for (const [id, { conversation }] of this.#watched) teams.set(id, conversation);
    for (const conversation of teams.values()) {
      this.#watch(piSessionId, conversation);
      if (this.#watched.has(conversation.id) && !this.isWorking(conversation)) this.#ended(conversation.id);
    }
    return this.#watched.size > 0;
  }

  /** The user closes the board, and the session goes back to its normal conversation. */
  async close(piSessionId: string): Promise<boolean> {
    const isClosed = await this.#options.panes.close(VIEWS.board.key);
    this.stop();
    for (const { id } of this.#teams(piSessionId)) this.#ended(id);
    return isClosed;
  }

  stop(): void {
    for (const { watch, tellLast } of this.#watched.values()) {
      watch.stop();
      tellLast();
    }
    this.#watched.clear();
    this.#tray.dispose();
    this.#latest = undefined;
    this.#options.widget.showTeam(undefined);
  }

  /** A Swarm holds its session over a restart too. Subagents end with their coordinator: only an open one has any. */
  #teams(piSessionId: string): PaneConversation[] {
    return this.#options.conversations
      .of(piSessionId)
      .flatMap(({ activeSwarmConvId, orchSessionId: id, accountId = PROVIDER_ID }) => {
        if (activeSwarmConvId) return [{ id: activeSwarmConvId, accountId }];
        const other = id ? { id, accountId } : undefined;
        if (!other || !this.#isOpen(other)) return [];
        // A Swarm among them that the user has closed stays closed.
        return this.team(other)?.members.some(({ startedBy }) => startedBy) ? [other] : [];
      });
  }

  #isOpen({ id, accountId = PROVIDER_ID }: PaneConversation): boolean {
    return this.#options.pool.isOpen({ id, accountId, profile: "orchestration" });
  }

  #watch(piSessionId: string, conversation: PaneConversation): void {
    const { id, accountId } = conversation;
    const known = this.#watched.get(id);
    if (known) {
      known.watch.look();
      return;
    }
    const { host, accounts, display, telemetry } = this.#options;
    const reader = telemetry.for(accountId);
    const story = new SwarmStory(
      {
        stepsOf: (agentId) => reader.readAgentSteps(agentId),
        textOf: (agentId, step) => reader.readStepText(agentId, step),
        write: (event) => display.write(event),
      },
      host.session.context?.sessionManager.getEntries() ?? [],
    );
    const teamOnScreen = () => (host.session.is(piSessionId) ? this.team(conversation) : undefined);
    const watch = new SwarmWatch({
      folder: agySwarmDir(id, accounts.active(accountId)?.appDataDir ?? agyAppDataDir()),
      onLook: () => {
        const team = teamOnScreen();
        if (team) this.#look(piSessionId, conversation, team, story);
      },
    });
    const tellLast = (): void => {
      const team = teamOnScreen();
      if (team) story.tell(team, { isLast: true });
    };
    this.#watched.set(id, { conversation, watch, tellLast, hasBoard: false });
    watch.start();
  }

  #look(piSessionId: string, conversation: PaneConversation, team: SwarmStatus, story: SwarmStory): void {
    const { host, widget, usage } = this.#options;
    usage.swarmWorked(piSessionId, team, conversation.accountId ?? PROVIDER_ID);
    const isOver = team.hands.length > 0 && !this.isWorking(conversation, team);
    story.tell(team, { isLast: isOver });
    this.#latest = conversation;
    const { context } = host.session;
    if (isOver) {
      story.end(team, !this.#isOpen(conversation));
      this.#tray.show(context, team.atEnd(), true);
      this.#ended(conversation.id);
      // Between runs all that stands above the editor is theirs.
      if (context?.isIdle()) widget.clear();
      else widget.showTeam(undefined);
    } else if (team.members.length) {
      widget.showTeam(team);
      if (team.hands.length) this.#tray.show(context, team);
      if (team.isSwarm) this.#openBoard(conversation);
    }
  }

  #ended(coordinatorId: string): void {
    const { store } = this.#options;
    this.#watched.get(coordinatorId)?.watch.stop();
    this.#watched.delete(coordinatorId);
    for (const binding of store.list())
      if (binding.activeSwarmConvId === coordinatorId) store.patch(binding.piSessionId, swarmEnded(binding));
  }

  /** Once for each Swarm: a board the user closed stays closed. */
  #openBoard(conversation: PaneConversation): void {
    const { settings, host } = this.#options;
    const watched = this.#watched.get(conversation.id);
    const ctx = host.session.context;
    if (!watched || watched.hasBoard || !ctx || !settings.get("rex.swarmPane")) return;
    watched.hasBoard = true;
    void this.#showBoard(conversation, ctx);
  }

  async #showBoard(conversation: PaneConversation, ctx: Pick<ExtensionContext, "cwd" | "mode">): Promise<void> {
    const { panes, host } = this.#options;
    try {
      if (!(await panes.view(VIEWS.board, conversation, ctx, false)))
        host.session.notify(
          "AGY started a Swarm. In the Rex terminal its board opens beside Pi; /agy swarm web shows it in the browser.",
        );
    } catch {
      // The Swarm works without it, and /agy swarm board opens it.
    }
  }
}
