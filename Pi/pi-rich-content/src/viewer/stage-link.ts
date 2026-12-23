import * as tui from "@earendil-works/pi-tui";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { pictureProblem } from "../pictures/fit-picture.ts";
import { loadPicture } from "../pictures/visuals.ts";
import type { Area } from "./camera.ts";
import { MessageStage, type Stage, type StageButton, type StageHost } from "./stage.ts";

const DATA_URL = /^data:(image\/[\w.+-]+);base64,(.+)$/;

/** A picture an answer or a draft names: read when it is shown, and from outside the working directory only when allowed. */
export class LinkStage implements Stage {
  readonly #controller = new AbortController();
  #inner: Stage;

  constructor(host: StageHost, link: { href: string; cwd: string }, show: (data: string, mimeType: string) => Stage) {
    const { signal } = this.#controller;
    const put = (stage: Stage): void => {
      if (signal.aborted) {
        stage.dispose();
        return;
      }
      this.#inner.dispose();
      this.#inner = stage;
      host.changed();
    };
    this.#inner = new MessageStage(host, "Opening the picture…");
    if (/^https?:/i.test(link.href)) {
      this.#inner = new MessageStage(host, "This picture is on the web and is not loaded here.", { status: link.href });
      return;
    }
    void loadPicture(tui, link.href, {
      cwd: link.cwd,
      signal,
      allow: (names) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(false), { once: true });
          put(
            new MessageStage(host, `This picture is outside the working directory:\n${names.join("\n")}`, {
              action: { key: "s", label: "Show it", run: () => resolve(true) },
            }),
          );
        }),
    })
      .then((url) => {
        const [, mimeType, data] = DATA_URL.exec(url ?? "") ?? [];
        return mimeType && data ? show(data, mimeType) : "it was not allowed or took too long";
      }, pictureProblem)
      .then((shown) => {
        put(
          typeof shown === "string"
            ? new MessageStage(host, `This picture is not shown: ${shown}.`, { status: link.href.slice(0, 200) })
            : shown,
        );
      });
  }

  get buttons(): readonly StageButton[] {
    return this.#inner.buttons;
  }
  render(area: Area): readonly string[] {
    return this.#inner.render(area);
  }
  status(): string {
    return this.#inner.status();
  }
  hint(): string {
    return this.#inner.hint();
  }
  key(data: string): boolean {
    return this.#inner.key(data);
  }
  mouse(event: TuiMouseEvent, area: Area): TuiMouseEventResult | undefined {
    return this.#inner.mouse(event, area);
  }

  dispose(): void {
    this.#controller.abort();
    this.#inner.dispose();
  }
}
