import { getKeybindings } from "@earendil-works/pi-tui";
import { formatKey } from "../kit/keys.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import { Panel } from "../kit/layout/panel.ts";
import { Reader } from "../kit/layout/reader.ts";
import { PanelComponent } from "../kit/layout/show.ts";
import type { StageButton, StageQuestion } from "./stage.ts";

interface Ground {
  look(): Look;
  rows(): number;
  redraw(): void;
}

/** What stands over the lower part of the stage, as high as it needs. */
export interface Above {
  /** The text of the question it asks. */
  readonly asks?: string;
  readonly view: PanelComponent;
  dispose(): void;
}

function above(ground: Ground, close: () => void, open: (panel: Panel) => void): Omit<Above, "asks"> {
  const { redraw, rows } = ground;
  const panel = new Panel({
    get look() {
      return ground.look();
    },
    close,
    redraw,
  });
  open(panel);
  return { view: new PanelComponent(panel, { rows, redraw, keys: getKeybindings() }), dispose: () => panel.dispose() };
}

/** A question in full, which is answered once its end has been on the screen. */
class Question extends Reader {
  readonly #question: StageQuestion;

  constructor(question: StageQuestion) {
    super(() => ({
      title: question.title,
      body: question.text,
      leave: "no",
      actions: [{ key: "enter", label: question.yes, afterReading: true, run: () => question.answer(true) }],
    }));
    this.#question = question;
  }

  override press(key: string, text = ""): boolean {
    if (key === "y" && !this.unread) this.#question.answer(true);
    else if (key === "n") this.#question.answer(false);
    else if (super.press(key)) return true;
    else if (text && this.#question.wary) this.#question.answer(false);
    else return false;
    return true;
  }
}

export function asked(ground: Ground, question: StageQuestion): Above {
  const no = (): void => question.answer(false);
  return { asks: question.text, ...above(ground, no, (panel) => panel.open(new Question(question))) };
}

/** Everything about what is on show that the bars shortened, and all that can be done with it. */
export function everything(
  ground: Ground,
  { about, commands, closed }: { about: string; commands: readonly StageButton[]; closed(): void },
): Above {
  return above(ground, closed, (panel) =>
    panel.open(
      new List<StageButton>(panel, {
        title: "More",
        intro: about,
        items: () => commands,
        id: ({ label }) => label,
        columns: [
          { head: "", min: 12, cell: ({ label, name }) => name ?? label },
          {
            head: "",
            cell: ({ key }) => (key ? formatKey(key) : ""),
            paint: (text) => ground.look().fg("accent", text),
          },
        ],
        empty: "There is nothing to do here.",
        choose: {
          label: "do it",
          run: (command) => {
            panel.close();
            command.run();
          },
        },
      }),
    ),
  );
}
