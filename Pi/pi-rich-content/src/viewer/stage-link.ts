import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { detectImageMime } from "../pictures/assets.ts";
import { pictureProblem } from "../pictures/fit-picture.ts";
import { photoBytes, type PhotoFile } from "../pictures/photo.ts";
import { readPicture } from "../pictures/visuals.ts";
import type { Area } from "./camera.ts";
import type { DrawingScreen } from "./display.ts";
import { MessageStage, type Stage, type StageButton, type StageHost, type StageQuestion } from "./stage.ts";

/** An address can hold the picture itself. */
const MAX_NAME = 2000;

/** A picture an answer or a draft names: read when it is shown, and from outside the working directory only when allowed. */
export class LinkStage implements Stage {
  readonly #controller = new AbortController();
  #inner: Stage;
  #region: string | undefined;

  constructor(
    host: StageHost,
    link: { href: string; cwd: string } | PhotoFile,
    show: (data: Buffer, mimeType: string) => Stage,
  ) {
    const href = "href" in link ? link.href : link.file;
    const { signal } = this.#controller;
    const put = (stage: Stage): void => {
      if (signal.aborted) {
        stage.dispose();
        return;
      }
      this.#inner.dispose();
      this.#inner = stage;
      if (this.#region) stage.revealRegion?.(this.#region);
      host.changed();
    };
    this.#inner = new MessageStage(host, "Opening the picture…");
    if (/^https?:/i.test(href)) {
      this.#inner = new MessageStage(
        host,
        "This picture is on the web and is not loaded here.\nClick Open above to view it in your browser.",
        { status: href },
      );
      return;
    }
    const read =
      "href" in link
        ? readPicture(href, {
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
        : photoBytes(link, signal);
    void read
      .then((data) => {
        if (!data) return "it was not allowed or took too long";
        const format = detectImageMime(data);
        return format ? show(data, "image/" + format) : "it cannot be decoded";
      }, pictureProblem)
      .then((shown) => {
        put(
          typeof shown === "string"
            ? new MessageStage(host, `This picture is not shown: ${shown}.`, { status: href.slice(0, MAX_NAME) })
            : shown,
        );
      });
  }

  revealRegion(anchor: string): void {
    this.#region = anchor;
    this.#inner.revealRegion?.(anchor);
  }
  get select() {
    return this.#inner.select?.bind(this.#inner);
  }
  get selecting(): boolean {
    return this.#inner.selecting === true;
  }
  get holdsEscape(): boolean {
    return this.#inner.holdsEscape === true;
  }
  selectionBar(width: number) {
    return this.#inner.selectionBar?.(width);
  }
  get buttons(): readonly StageButton[] {
    return this.#inner.buttons;
  }
  get question(): StageQuestion | undefined {
    return this.#inner.question;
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

  attach(screen: DrawingScreen | undefined): void {
    this.#inner.attach?.(screen);
  }

  dispose(): void {
    this.#controller.abort();
    this.#inner.dispose();
  }
}
