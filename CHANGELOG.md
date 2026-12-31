# Orbit in Pi changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

### Pi Antigravity 0.1.13

- **Swarm and orchestration can run unattended with `acp.mode = always-proceed`.** Choosing `always-proceed` (or aliases `bypass` / `yolo`) launches AGY's orchestration process with `--dangerously-skip-permissions`, maps the wire mode cleanly to `auto`, and auto-approves non-plan permission requests from both foreground and background Swarm workers without opening interactive dialogs. Toggling the mode starts a fresh orchestration process so permission flags never leak across modes, while `/plan` still requires review.

## 0.1.12 — 2026-12-29

### Pi Antigravity 0.1.12

- **Gemini works with Pi's tools again without a question for every call.** In 0.1.11 each call of a Pi tool opened an “AGY permission” dialog, and in `pi -p`, JSON and RPC runs it was refused, so an ordinary turn stopped at its first tool. Pi's own tools pass again in every mode: they keep Pi's permission rules.
- **AGY can read and edit again without a terminal.** In 0.1.11 Pi also refused requests for AGY's own reads, edits, searches and thinking. `accept-edits` and `auto` approve them again unless an AGY rule, protection or hook requires confirmation.
- Without a terminal, Pi follows the conversation's current permission mode. It could approve a read or edit in a `/plan` workflow because the default mode allowed it.
- The permission dialog also shows the details AGY gives for asking, such as the rule that matched.
- A question from AGY shows the words of your choice before you submit it. It showed the number behind them.

## 0.1.11 — 2026-12-29

- **Run `/reload` in every Pi that was open during this update.** Until then, artifacts and commands such as `/rich copy` and `/rich status` fail there with “Cannot find module”, because the old version looks for files that the update has replaced. From this version on, such a window tells you to run `/reload`.
- **What to look at first.** Rich Content: choose several blocks of an answer or a document and reply to all of them, open a comment again where you wrote it, and move the viewer into Pi and back. Antigravity: a Swarm that reads like a group chat, with `/agy activity` for the details. Background Task and Rich Content: tasks and pages one click away, in the row below the input field. Metrics: a dashboard for a phone, and speed figures you can rely on.
- **One version number for all.** The bundle and all seven plugins now share it. Numbers that one of them had used before are skipped, so there is no release between 0.1.3 and this one.
- **Settings at every window size.** The settings of a plugin, such as `/metrics settings`, and its help fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used a plugin's command such as `/metrics update`, `pi update` or `pi install` with a version. A plugin's command also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. `update.check` of any plugin now looks for a newer bundle; it did nothing here before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If a plugin is installed on its own and in Orbit in Pi, uninstalling it removes only the copy in use and leaves settings, accounts and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. An account you signed in to again meanwhile stays signed in. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **After a Rex restart.** The open dashboard and Swarm board come back with the same Pi session. Task panes reconnect without rerunning commands. A page gets twice the height of a task unless you move the divider.
- **Rex panes.** A pane opens about 60 ms sooner, and beside Pi even if you moved an earlier one to another tab. Closing panes while Rex quits no longer starts a second Rex server that takes over your sessions.
- **Faster start.** The npm packages now contain compiled JavaScript. With all seven plugins on an M-series Mac, the first start after an installation takes 0.45 seconds instead of 2.1, later starts 0.28 instead of 0.39, and `/reload` 0.06 instead of 0.13. Pi alone needs 0.24, 0.18 and 0.02. After ten reloads the bundle has 48 MB in use instead of 66. Pi also no longer asks npm at every start because some other package in its settings is missing, which cost the bundle about half a second.
- **Quitting Pi.** Pi waits up to two seconds for all Orbit plugins to stop, even if a program such as `rex` or `tmux` no longer answers. Before, its last frame could stand there for more than half a minute.

### Pi Antigravity 0.1.11

#### Swarm and subagents

- **See in the chat which agent speaks to whom.** In a Swarm, and when AGY starts subagents, every message names its sender and receivers, with role, model and task: `coordinator → parser`, `parser → coordinator`, `you → coordinator`. What an agent did before it spoke is one row that opens with a click. A reopened session shows the same, and no model is sent these rows.
- **See what every agent does right now.** The rows above the input field show who works, waits, needs approval, is done or has failed, what each one is doing and the newest message, from 32 columns up.
- **Read everything with `/agy activity`.** It lists what the agents said and did, down to every argument and result, and follows live. `/agy activity @parser` opens one agent, `/agy activity #12` one message. A Swarm also has an entry in the row below the input field.
- **A Swarm that works is no longer cancelled because its coordinator is silent.** Steps and messages of its agents, a command that still runs and an answer of up to ten minutes count as activity. If nobody does anything, Pi warns you halfway through the time limit.
- **A Swarm that is over lets go of the session.** One idle agent, or a Swarm that had ended together with Pi, used to send all your messages to AGY's own prompt and tools until you ran `/agy swarm close`. The final card, `/agy activity` and `/agy swarm status` agree on who finished, even when the coordinator dismissed its workers before writing its summary. Only agents interrupted at work are marked `stopped`.
- **The Swarm board opens beside Pi with Homebrew's `tmux` too.** Rex doesn't know the `PATH` of your shell, so the panes of the board, `/agy tasks` and `/agy subagents` did not open on a Mac. They now also find tmux sockets under your `TMUX_TMPDIR`. Answer AGY's setup questions in the pane once per account. The board, task list, agent list and `/agy diff` wait up to five minutes for setup or a folder trust decision, then open automatically.
- A Swarm goes on and delivers its report after you move to another branch with `/tree`. What its agents use while another session is open is counted, and a conversation ID quoted in a task no longer counts as an agent.

#### Commands

- **Start anything AGY offers with `/agy run <command>`:** your own skills, those of plugins and new workflows, with completion. `/agy commands` lists them with AGY's descriptions: search, pick one and add its task in the input field. `/agy skills` opens the same list instead of naming folders.
- **An AGY command always runs as a command.** `/agy swarm` and the others now also work as the first prompt of a session, after `Esc`, and next to hidden notes of other extensions. Before, they could reach the model as plain text, or a note could start a workflow of its own.
- **Commands wait for their turn.** What you enter while Pi works or compacts, such as `/agy goal`, runs once Pi is idle, one command after another, on the account and model shown when you entered it. It used to go into the running turn as text. `Esc` takes back what waits and says so.
- **Reports fit every window.** `/agy status`, `accounts`, `usage`, `models`, `context` and `orchestrator` open in a panel for a phone as well as a wide screen, with whole percentages, prices and conversation IDs. Long texts such as `/agy changelog` can be read to the end; they were cut after 40 lines.
- A command that AGY does not offer costs no turn: Pi shows what it does offer.
- Your answer to a workflow such as `/agy grill-me` goes to that workflow, chosen or typed, and before the next waiting command starts.
- `/agy status` shows how much space the conversation databases of the active account take, and how to preview a cleanup. `/agy help` says where to find AGY's own screens, such as `/config`.

#### Questions and permissions

- **Answer AGY's forms in Pi.** A question from AGY or one of its agents opens as a form: check the defaults, change the answers, submit. They go straight to the conversation that asked, without another chat message. Long options keep their full text; they used to be cut in the answer.
- **See what you allow.** A permission shows the arguments as AGY's hooks left them, the complete edit and only the choices AGY offers. You can approve once you have read it to the end. `Esc` never allows anything.
- **Typing no longer answers by accident.** A dialog that opens while you type takes only `Esc` until your keys and clicks have paused for half a second. Before, a stray `Enter` picked the first choice.
- Several requests wait in one queue, and the time you take does not count as inactivity. What an agent asks stays open when its coordinator's turn ends; it used to vanish and count as refused.
- On a short screen you can read the full account name and path before you agree to remove an account or delete its local data.

#### Turns

- **A hung `agy` is replaced without restarting Pi.** Every further message used to go to the same dead process. `/new`, `/resume`, `/tree` and `/fork` no longer freeze for up to 20 seconds either.
- **A new model or thinking level takes effect during a turn**, with the result of the tool that runs. Changes to Pi's own prompt reach AGY at the same moment. Both used to be ignored until the next turn or for good.
- A message sent into a running turn is not lost when AGY ends or refuses it at that moment: it goes along with the next prompt.
- A message with a `[Reply #1]` chip of Pi Rich Content waits for its quotation and comment, also while AGY works.
- When AGY reads files or its board several times in a row, the calls share one row that opens. Edits, commands, artifacts and failures keep a card each.
- An opened card shows all the text the session has; it used to end after 120 lines. After 200 steps in one turn, the chat says how many it leaves out.
- A call that AGY announced and never made leaves no card and no longer holds up the turn. A call that begins and ends at once keeps its output, and one that still runs is not shown as done.

#### Cost and files

- API-equivalent costs follow Pi's price for the same chat model, such as Gemini 3.5 Flash, Claude Opus 5.6 and Sonnet 5.6. The price of another provider or an image model can no longer replace it.
- Pi stops retrying when AGY says when a used-up quota resets. Short rate limits are still retried.
- Pictures from AGY no longer make the session file larger by their full size: Pi keeps only type and size.
- `sessions.json` is smaller and written faster: with 736 saved conversations, a change takes 4 ms instead of 16.
- Pi windows that start together run `agy update` once a day, not once each.
- A damaged usage record no longer hides a valid one when you resume a session.

### Pi Background Task 0.1.11

#### Opening tasks

- **Open a task from the row below the input field.** Your tasks stand there, also those started before `/new` or on another branch. A click or tap opens and closes the Rex pane of a running task or shows its output in Pi. Without a mouse, press `↓` in an empty input field; `⌃⇧T` (`Ctrl+Alt+B` outside macOS, setting `keys.tasks`) opens and closes the newest task.
- **Read the output in `/bg`, also on a phone.** `Enter` or a tap on a task opens its output, with the whole panel to scroll in by keys, wheel or touch. `i` shows its ID, command, folder and paths. These used to come first, so a small terminal had no room left for the output.
- **Small windows stay whole.** Below 64 columns or 20 rows, a new task no longer splits the window: it stays in the row, one tap from its output. A ninth task beside eight open panes does the same and no longer brings a warning.
- The message about finished tasks says how long each one took, and the exit code of one that failed, instead of its ID. `Ctrl+O` shows the ID.
- `/bg clear` keeps the question and both choices in reach, even on a short screen.

#### Running commands

- **A task runs its command as Pi's `bash` tool does,** with the same shell, command prefix and environment variables. Before, a login shell could put the system's Python in front of your virtual environment, and zsh refused addresses such as `http://localhost:3000/?a=1`.
- **You hear how a task ended even if Pi was closed.** When you resume a branch after Pi quit or crashed, the model learns how its tasks ended, without a request of its own. It used to take them for running.
- `git log` and other commands that page their output end by themselves instead of waiting for a key.
- A log that has reached its 50 MiB also keeps the last 64 KiB, so the error at the end is there.
- Cleaning a project, for example with `git clean -fdx`, no longer cuts running tasks off from Pi: their records come back.
- Stopping several tasks at once no longer reports errors for tasks that did end, and a deleted tmux socket no longer makes a running task look interrupted. One call to tmux checks all tasks of a server.
- `/bg status` says when the model cannot find the tools because neither `codemode` nor `tool_search` is active.
- Records of ended tasks are cleaned up on time even if the computer's name has changed.
- With the standalone Pi program, tasks run in Node.js as they should, instead of starting Pi again.

#### Shared by the Orbit plugins

- `Esc` ends a call of a task tool within about a second, even if `tmux` hangs. A cancelled call still waiting for the project to open no longer runs when it finally opens.

### Pi Metrics 0.1.11

#### Speed

- **Speed figures you can rely on.** Providers hold the start of a reply back and send it in one piece, which used to read as thousands of tokens per second. Metrics now leaves out the first 100 ms and gives a rate only if the reply streams for at least another half second. A failed request no longer hides the speed of the whole activity, and `TTFT` in the footer is the wait of the current request instead of the first one.
- Live speed counts a Chinese, Japanese or Korean character as one token. It used to show about a quarter of the real speed.
- Going back to a reply with `/tree` keeps its timing and that of its scripts.

#### Dashboard

- **A dashboard for every window.** All six tabs work from 32 columns by 10 rows up, in Rex and over Pi, by keys, mouse and touch. What you open appears beside the list, below it or in its place, depending on the room, and a resized window keeps your place. Tabs and keys without room are behind **More**, and numbers are never cut.
- **The Inspector follows the conversation.** It starts at the latest turn and moves on with new ones until you go elsewhere or open a turn. Tool results appear in the open turn as they arrive.
- **Labels say what is counted.** An estimated context is marked `≈`, skills are no longer listed as tools, Pi's own section about the model belongs to the system prompt, and a turn of the main session is a reply. “Waiting” appears only while a request waits. Before the first request, each text shows its estimated size instead of 0. Overview also says how many requests were replies; the others kept the cache warm or wrote a summary.
- Codemode keeps counting while a script waits for a slow call. Its times used to stand still until the next call began or ended.
- Overview keeps the time spent on compactions after a reload or a resume.
- An open dashboard is sent only what changed. A script with 20 calls takes 0.1 MB instead of 2 to 6.

#### Footer and reports

- **The context stays in view.** The footer keeps the percentage of the context in use at any width. Below 20 rows it folds to one line, which now has the cost too. A tap on **More** opens a report with everything that does not fit.
- `/metrics details` opens that report as text to scroll, from the top, instead of an editor that stood at its end. The summary of `/metrics` is shorter.
- An agent whose source measures no times, such as one of a Swarm, no longer fills the footer with dashes. The report and the dashboard list it as before.
- With Radius, the footer says who pays: `(sub)` for the membership, `(payg)` for pay-as-you-go. Overview names the thinking level that was sent, without a token limit that adaptive models do not have.
- Long words of the thinking indicator stay on one line.

#### Cost and records

- **What your plan covers.** The footer and reports separate metered cost (`COST`) from the estimated API price of work covered by a plan (`PLAN`). The dashboard shows both parts of a mixed total. The Agents tab keeps `on plan` next to a fully covered total even at 40 columns.
- **Translations count.** Their tokens and cost are part of the session's totals, and Agents lists them as Translator. This needs Translator from this release or later. The separate section “Translator reported usage” is gone, and receipts of earlier versions are no longer read.
- New work of background runs and Swarm agents counts after you restart Pi. A report that arrives twice counts once.
- Kimi K3.2 Flash on a plan shows what it would cost at API prices. New prices of a provider apply at once instead of leaving estimates at the old ones.
- **Smaller sessions.** Metrics writes about a tenth of what it did: 12 MB instead of 145 over 289 real sessions. Existing sessions still open, with their speeds calculated by the new rule. An earlier version of Pi Metrics cannot read the new timings.

### Pi Models 0.1.11

#### Accounts

- **`/model` follows sign-ins in other Pi windows.** Sign in to or out of a saved account in one window, and its models appear or go in the others when you open `/model` again, also where `auth.json` is a link. A renewed token no longer rebuilds the whole list of accounts.
- **Two windows that add an account at the same moment no longer lose a sign-in.** The second one tells you. Before, it replaced the first without a word.
- A model list that Pi rejects no longer appears for the other accounts of that provider. Image models from an older saved OpenRouter list work offline as they do in Pi itself.

#### Credential guard

- **Secrets stay masked after they change.** Tool results also hide keys and tokens that Pi Models has read between two calls, even if another Pi has replaced or removed them since. Addresses of public token services stay readable.
- Keys and tokens are recognized in the spelling of URLs and JSON too, such as `1%2F%2F…`.
- If `auth.json` cannot be read, the result that is held back names the file to repair.

#### Gemini Decision 1

- **An impossible answer is an error, not a result.** This covers a probability, confidence or score out of range and a choice that is missing or unknown.
- Requests at the same moment share one lookup of a key that a command supplies; two lookups at once could leave no usable key. If you remove a key and add it again, it starts without its old cooldown.

### Pi Notify 0.1.11

- **Subagents stay silent,** also those that Rex starts. An alert now always means that Pi waits for you.
- **Alerts follow the settings of every window.** If you switched them off in another Pi window, this one notices before its next alert.
- **An alert that has become pointless ends.** When you start a run or switch alerts off, a sound or dialog that is still open closes. `/notify test` is not affected.
- Pi takes your next message while the dialog of a `/notify test` is open. It used to wait until the dialog closed.
- On Linux and Windows, where only the terminal bell works, Orbit in Pi no longer shows a warning after every answer.

### Pi Rich Content 0.1.11

#### Replies and comments

- **Reply to several blocks at once.** Press `⌃⇧X` (`Ctrl+Alt+X` outside macOS), run `/rich select` or click **Select**, and take paragraphs, cells, code, formulas or diagrams across answers, or blocks of a web page, Markdown, a Word file, slides, a spreadsheet, a PDF or a picture. Then write one comment on all of them, ask aside or copy them, by mouse, touch or keyboard.
- **Write a comment beside its passage, and open it again there.** A small box now opens at the selected words of an answer too, and only a chip such as `[Reply #1]` goes into your prompt. Until you send it, the passage stays marked with that number, in answers, pages and documents. Click the words, the number or the chip to change or delete the comment, instead of rewriting it in the input field.
- **What you write is not lost.** A comment Pi cannot take stays open; after a pause, **Ask aside** used to close the field and send nothing. If you close the viewer, start another session or the viewer stops while you write, your words come to the prompt, as they do when a side conversation cannot start. If they cannot, because the comment is over 128 KiB or its last block is gone, the viewer warns you before it closes. A draft that goes along to another session keeps its quotations.
- **A page cannot touch your comment.** Before, its scripts could change or read what you were writing, or take the keyboard away. The bar now also works in pages that stop every click, in dialogs and above full-screen parts.
- **Quotations say exactly what you selected.** When you copy or quote a paragraph with Select, the line breaks added by the chat or a PDF page stay out. Lists, addresses and code keep theirs, as do short labels and aligned equations on a PDF page. Chinese from a PDF has no stray blanks, and no radicals that only look like its characters. A shortened label ends in `…` instead of cutting off a word or part of an emoji without warning. Copy and Reply no longer leave out words of a web page: “Alice did not sign” could become “Alice sign”. Code keeps the indentation you selected. A spreadsheet quote names its cells, such as `A2:C3` even with a blank column A, and an entry of JSON, YAML, TOML or XML its path, such as `$.items[0]["unit.price"]`. Beyond 10,000 filled cells, the quote says where it was cut.
- **Marks and labels find their passage.** After a change of the file, a mark no longer appears on equal words elsewhere. A label leads back into code, headings, quotations and tables at every width of the chat, and to the view its passage is from, such as **Source**.
- The model reads your instructions before the replies, so a leading `/skill:name` works. After sending, the transcript shows every comment in full, with a link to each passage.
- `replies.bar` now lists all three buttons: **Reply**, **Ask aside** and **Select**.
- A selection in the chat stays with its words when a formula above it arrives or the width changes. A drag in the viewer ends wherever you let go of the button.

#### Viewer

- **Move the open viewer between its own pane and Pi.** Press `⌃⇧E` (`Ctrl+Alt+E` elsewhere), click **Dock** or **Pane** in its title bar, or set `viewer.place`. The same page goes along, with form entries, scroll position and zoom, and Pi remembers the choice. The value `auto` is gone: `pane`, the default, does the same.
- **The viewer comes back with its session.** Leave a page open when you quit, and a resumed session shows it again at the same place, also after a crash or a restart of Rex, without taking the keyboard. If you allow it with `/rich setup rex`, Rex shows the title of the page while it waits for Pi, instead of a shell.
- **Open the latest artifact with one click.** Its title stands in the row below the input field; another click hides the viewer. Without a mouse, press `↓` in an empty input field.
- **Hiding gives the terminal its pane back,** also in WezTerm and Kitty, and the dock survives `/reload`. In a window that becomes narrow, a viewer beside the chat steps aside until there is room. On a phone, a new artifact waits below the input field instead of covering the chat.
- **One viewer for the Mac and the phone.** A viewer you hid in a large window comes back over the chat in a small one, and in its pane in the large one again. One that covers a narrow chat moves beside it as soon as both have room.
- **Nothing is cut off on a small screen.** **More** in the title bar, or `F1`, has the full title, path, last notice and every command. A question from a page and the address it wants to open can be read to the end before you agree; their end used to be missing.
- **A new artifact opens where you can see it.** It no longer opens unseen behind a chat that Rex has zoomed. Where the dock is not available, Pi tries a pane before a browser window. After a refused split, a change of another setting no longer closes the viewer.
- **Artifacts no longer overwrite one another** when their titles differ only in punctuation or capitals or after 60 letters, or when two branches use the same title. After `/tree`, the shortcut and `/rich view` stay with the artifacts of the current branch.
- The viewer also works with the standalone Pi download, as long as Node.js is on `PATH`.
- Pictures and diagrams follow the settings of the running Pi at once, and `attachments.transcript` also changes messages you have already sent. A missing `@sample.png` no longer opens `sample.png` instead.

#### Documents

- **Word, PowerPoint and PDF files open as text where their pages would be too small to read.** `v` leads back to the pages, and your own choice stays when you resize the window.
- **Document controls fit a phone.** What has no room is behind `⋯` (or `m`). Long lines of code, logs and trees wrap, a patch puts the old lines above the new ones, password prompts and long error messages fit, and a search survives turning the screen.
- **Tap a cell to read all of it** below the grid. Numbers in data tables align on the right. A sorted sheet keeps the row numbers of the file, `g` goes to the row with that number, and columns without a name of their own get their letter.
- Task lists in Markdown files, notebooks and exported answers show each box in front of its words, without a bullet.

#### Chat and input field

- **Tables stay readable in a narrow chat.** They turn into lists of fields before a number or a heading breaks apart, and number columns align on the right. Titles of code blocks wrap, also those written as `title="…"`.
- **Copying keeps every cell and every tab.** Empty cells at either end used to be left out, which moved the others, and empty rows vanished. Code comes back with its tabs and in whole lines at every width, also from quotes, lists and HTML. A line or frame alone copies nothing.
- **HTML blocks lose nothing.** `&lt;b&gt;` shows as text instead of vanishing, code stays in its quote or list item, formulas work in table cells, and names of pictures may have spaces and brackets. Formulas and pictures in them appear as soon as they are ready.
- **Text can no longer give your terminal commands.** Escape sequences in answers, pages and files that color what follows, clear the screen or write the clipboard are left out, as are the bell and marks that turn the order of letters around. Hebrew, Arabic and emoji stay as they are.
- Quotes and lists within each other in a narrow chat, and HTML with thousands of unfinished tags, no longer freeze Pi.
- Many attachments and replies fold into short labels and **+N more**, and each half of a label that wraps opens its item.
- You can read the full question before confirming setup, removal or image previews. It lists every host for web images and every path for draft images outside the working directory.
- `/rich status` opens at the bottom of the chat, like `/rich settings`. Tap **diagnostics** to read the whole report, including long warnings, without a keyboard.

#### Speed

- **Long chats redraw less.** With 300 answers, changing the height of the window takes 1 ms instead of 400. While an answer with a Mermaid diagram arrives, drawing it takes half the work, because Pi no longer reads all of it again for every piece. Another width no longer colors the code anew, and 1,200 code blocks with tabs are laid out in 17 ms instead of 263. When you quit fullscreen Pi, Rich Content no longer redraws every formula and picture for the terminal.
- The viewer opens faster. On an M-series Mac, a click brings the first picture after 0.47 seconds instead of 0.61, and a hidden viewer is back after 33 ms instead of 56.
- The list of parts to reply to opens at once, also for a very long answer.

#### Shared by the Orbit plugins

- **Leave Pi from the dock.** `Ctrl+D` now ends Pi while the dock has the keyboard, too. It still belongs to the viewer when the cursor is in a text field, a search or a comment there, and does not quit Pi while your prompt holds text.
- When you click **Close** or use the shortcut to hide the dock, you can type at the prompt straight away without losing the first keys.
- An empty field for formatted text in a page takes your first letter, also a `q`, which used to close the viewer.
- `Ctrl+=`, `Ctrl+-` and `Ctrl+R` in a page count once. In terminals that also report when a key is let go, such as Rex, they zoomed two steps and loaded the page twice.

### Translator 0.1.11

#### Prompts on their way

- **Prompts stay visible and in order while they are translated.** Each waits in a row above the editor and reaches Pi in the order you typed it, and later ones steer the run as soon as it starts. Before, a fast translation could overtake a slow one, and what you typed in the meantime stayed out of sight until the first answer had ended. Commands such as `/translator` run at once.
- **A prompt that is not sent comes back to the editor,** whether its translation failed or you pressed `Esc`, reloaded, or switched, forked or cloned the session. `/new` and `/reload` used to drop it. You get one notice instead of up to three. Interrupting a run also returns the prompts that wait behind a translation.
- **Pi no longer refuses a prompt with “Agent is already processing”** when a run starts before the translation is back, for example because a background task has ended. The prompt steers that run.
- After a resume, `↑` brings back the right original even where two prompts had the same English. Prompts that return from the queue no longer change words in a draft you have begun.

#### What is translated

- **With Pi Rich Content, only your words and comments are translated.** Quotations, paths and attachment notes reach the main model unchanged, whichever plugin was installed first. Before, a Chinese prompt with `[PDF #1]` or a reply could arrive with a path that does not exist or a quotation turned into English.
- **Pasted code and logs stay as they are,** in Pi and in Claude Code. Lines without Chinese prose no longer go to the translation model: a question with 200 pasted lines sends 28 characters instead of 7,703. Translations cached by earlier versions are not reused.
- **The path of an existing file or folder stays whole,** also with Chinese and spaces, such as a screenshot `截屏2026-12-28 下午3.04.22.png` that you drag into Pi.
- **Arguments of skills and prompt templates are translated,** while the command and its definition stay as they are. An argument that becomes several English words still fills one slot such as `$1`.
- A `subagent` tool of another extension is left alone. Translator used to block some of its calls and to rewrite the task and the report of others.

#### Cost, retries and scripts

- **Translations are part of Pi's own totals.** Pi's footer, `/session` and Pi Metrics count each request once, and `/translator usage` breaks them down by direction. This needs Pi 1.8.0 or later. Receipts that earlier versions wrote into a session are no longer read.
- **A busy provider no longer stops your prompt.** Translator waits and tries again by Pi's `retry` settings and shows the attempt and the delay. It used to ask twice within milliseconds and give up. What waiting cannot mend, such as a used-up quota, still ends at once.
- `pi -p` and `pi --mode json` end with exit code 1 when a prompt was not sent because its translation failed. Pi still prints the last answer of a session you continue, so let a script check the code.

#### Controls

- **New shortcuts on macOS:** `⌃⇧N` for Input, `⌃⇧L` for Instruction, `⌃⇧Y` for Output and `⌃⇧K` to cancel. The old ones needed a terminal that sends Option as Alt. Under `keys` in the configuration file you can change or disable each.
- **The panel and the model list fit small screens.** A row that is cut off opens in full before you choose it, with the provider and the thinking level the model will really use. The three switches share one line at any width.
- After `/reload`, the new version handles history, `/tree` and `/fork`. The first one could keep them until Pi restarted.
- Cards and previews show marks that reverse the direction of text instead of obeying them.
- With Output off, Translator no longer scans each finished answer, which took 18 ms for 36 KB.

## 0.1.3 — 2026-12-25

### Pi Rich Content 0.1.2

- Attachments count up across messages, including after a reload or resume. Clicking a chip or thumbnail opens the session gallery at that attachment, with earlier files, pictures, artifacts and the current draft a step away. Repeated numbers in older chats are fixed for display without changing saved messages.
- Switching from a small picture to a larger one no longer leaves the viewer blank when the terminal clears the previous picture during upload.
- Wide screenshot previews keep more text detail within the same pixel budget. Small PNGs that fit are shown without resampling.

## 0.1.2 — 2026-12-25

### Pi Rich Content 0.1.1

- **Viewer in a separate pane beside the chat.** In Rex (even outside fullscreen mode), tmux (with graphics passthrough), WezTerm and Kitty (with remote control), the viewer opens in its own terminal split beside the chat, or below it when narrower than 96 columns. Without a usable split, fullscreen Pi uses its built-in dock and plain terminals open a private Chrome window. Set `viewer.place` to choose directly; `/rich status` shows what was picked and why. The pane runs outside Pi, follows Pi's theme and keeps its state, waiting artifact and queued button presses across `/reload`. Resuming a saved session does not open the viewer; turning off Pi's **Show images** stops automatic opening while still letting `/rich view` or a file click open a private window on a local desktop; over SSH, `artifact` still reports pages to the model without opening a remote window.
- **Hide the viewer and pick up where you left off.** In Rex, tmux and Pi's dock, the viewer shortcut (`⌃⇧V` / `Ctrl+Alt+V`) hides the viewer and pauses the page for up to ten minutes, keeping your scroll position and form entries (returning a hidden pane in real Rex on macOS took 13–26 ms with 300 answers, already drawn; 56 ms median in 4-run pairs). A pane returns to the side and size you left it with (including zoomed tmux panes), returns the keyboard to whoever had it without pulling it away from a prompt you are typing in, resumes playing audio or video, reloads files changed while away (showing "Updated") and finishes downloads started right before hiding (notifying the chat where they were saved). If a new artifact arrives while you are using a page, it waits and the shortcut shows it first. `Esc` closes open document controls or a reply box first, then returns the keyboard to the chat while keeping the page open in a pane or side-by-side dock; in Pi's dock, `Esc` over the whole screen or a narrow window closes the view while keeping the page and entries for ten minutes. Click **Close** or press `q` outside a text field to end the viewer; in WezTerm, Kitty and private browser windows, the shortcut closes it too.
- **Faster viewer opening and interaction.** Compatible local terminals read frames from a single private temporary PNG instead of base64 text on every frame (SSH and other terminals keep inline transfers), unchanged frames are skipped, wheel turns coalesce cleanly, hidden pages pause once active reads finish, and Chrome's first blank page is prepared while the model writes an artifact. On a quiet M-series Mac (macOS arm64), click-to-first-picture measured 360 ms cold / 95 ms warm for HTML, 449 / 212 ms for PDF, 576 / 330 ms for Word and 462 / 218 ms for Excel; interaction latency measured 15–18 ms (wheel 15 ms, click 15 ms, key 16 ms, drag 18 ms, slowest 33 ms) at 59 pictures/s while scrolling (PDF 56, Excel 43, Word 31 pictures/s), with quiet pages using 0.1 ms/s of the plugin and sending no frames. Pages stuck in an endless script can now be hidden or closed cleanly without keeping a CPU core busy or blocking `/quit`. Dragging to select text in a page or document works from any point inside a letter, and dragging on already-selected text starts a new selection.
- **Large photos open right away and sharpen at rest.** In the pane and dock, large photos decode in a separate process into a fitted preview with Exif rotation respected, keeping Pi responsive. On macOS (median of 3 runs in the packed plugin), a 12 MP JPEG opened in 955 ms in the pane (489 ms in the dock) and a 48 MP JPEG in 1,349 ms (674 ms in the dock). Zoom with the wheel or `+`/`-`, pan by dragging or arrows, or press `1` / double-click for 1:1; once movement stops, the visible area is sharpened from the original pixels. Attachment thumbnails also decode at thumbnail size instead of full-size PNGs.
- **Reply to passages with comments.** Select text in an answer, page or document and click **Reply** or press `⌃⇧R` (`Ctrl+Alt+R` on Linux) to insert `[Reply #1]` at your prompt, or write a comment beside the passage in the viewer and send several replies together. Each reply quotes the exact text Copy would produce—line breaks, tabs between cells, LaTeX for formula pictures and only the selected cells of a table—never hidden page text, Markdown markers, frames or unselected headers. The model receives whose words they are (naming earlier answers by their prompt), the document's page, cells or lines, and surrounding text when the same words repeat; passages above 6,000 characters visibly omit the middle. Click a chip to return to the passage, even after resuming, without replacing your quote if the file changed.
- **Ask in a side conversation.** Click **Ask aside** or press `⌃⇧Q` (`Ctrl+Alt+Q` on Linux) to fork the current branch into its own saved session (`Aside: …`, with the same model, tools and instructions) beside the chat in Rex or over it elsewhere, without adding to the main chat. Once the answer finishes, press `⌃⇧Q` or click **Send back** to queue the last answer or your selection back to the original chat's prompt in order (waiting if the chat is closed or holds a command). Without a selection (including outside fullscreen mode), `⌃⇧R` / `/rich reply` and `⌃⇧Q` / `/rich aside` list your clipboard and the completed parts of the last answer. `replies.bar` hides the bar without disabling shortcuts.
- **Live-rendered input field.** The input field stays rendered wherever the cursor sits, instead of falling back to Markdown source when you move into the text or write more than 16 KB. Only the marks around the cursor appear, lines never shift up or down, `Up` and `Down` keep your visual column across formulas, links and pictures, and clicks land on the character hit.
- **Structure-aware editing and source toggle.** `Shift+Enter` or `Ctrl+J` continues lists, tasks and quotes anywhere in the draft, updates later numbers as you type, exits an empty item by one level and keeps indentation in code blocks. Offered markers and closing brackets appear dim and are never sent unless accepted. `Tab` and `Shift+Tab` indent or outdent a list item with its children; `Backspace` at the start of an item, quote or heading removes its marker first and steps back one level in code indentation. Press `⌃⇧S` (`Ctrl+Alt+S` on Linux, configurable via `keys.source`) to switch between rendered view and Markdown source; the choice persists in `input.mode`.
- **KaTeX formulas in the terminal.** KaTeX replaces MathJax for terminal formulas as well as Markdown previews. Every KaTeX command works alongside common extras (`\norm`, `\abs`, `\mathds{1}`, `\ce`, `\pu`, `\cancelto`, `multline`, `eqnarray`). Formulas can include text in any script installed on your machine (such as `\text{准确率}` or `n_{\text{样本}}`), including bold and right-to-left scripts, preferring a serif font. `\tag{…}` and numbered environments show right-aligned numbers counted across each answer, and `\\` breaks lines outside tables.
- **More readable inline formulas and 0.1.0 formula fixes.** Inline formulas render larger so fractions and sums stay readable; one that would still be too small or wide takes rows of its own inside its paragraph, list item, heading or table cell. Line breaks and unreadable neighboring formulas no longer turn the rest of a paragraph's math into plain text. Fixed bugs from 0.1.0: formulas that shift content outside their picture (such as `\moveright 1em{b}`) no longer crash Pi; formulas at the start of quotes or headings in fullscreen mode no longer stay blank; copying takes multi-row formulas once as LaTeX, keeps adjacent formulas (`$x$$y$`), copies only the selected cells of a table and leaves out the line drawn under a heading; text after a formula in a quote keeps the quote's color.
- **Formulas as strong as the text around them.** The hairlines of the formula font are about a pixel wide on a screen and looked pale beside the terminal's text, although both have the same color. Outlines are now slightly heavier, on light and dark backgrounds, and bold symbols still stand out. Tables without a frame have one continuous rule below the header; the short one below each title looked like the bar of a fraction in a narrow table.
- **Faster streaming, resizing and reopening.** On a quiet M-series Mac (macOS arm64, `scripts/benchmark.mjs`), reopening 60 answers with 419 formulas dropped from 3.4 s, 36 redraws and 2.3 s on the main thread to 455 ms, 2 redraws and 0.21 s on the main thread; the first formula dropped from 102–105 ms to 35 ms; streaming dropped to 1.08× Pi alone; and history redraws measured 1.8× Pi alone after a resize and 1.7× after a theme change. Answers and the input field share one lazy formula worker that starts only for math and stops when idle. Reopened chats draw visible pictures first, then off-screen formulas from the latest answer upward in small batches so paging up right after reopening shows them in 50–95 ms (down from 670–750 ms under load); resizes keep images the terminal still holds.
- **More document formats.** Open Jupyter notebooks (`.ipynb`, with saved output and Markdown formulas), collapsible JSON/GeoJSON/YAML/TOML/XML trees, side-by-side `.diff`/`.patch` files, SQLite and Parquet tables, EPUB books, `.eml` mail, ZIP/TAR/TGZ/GZIP listings without unpacking, TTF/OTF/WOFF/WOFF2 font samples, Mermaid (`.mmd`/`.mermaid`) and drawing files (`.excalidraw`/`.drawio`/`.canvas`/`.dot`), iWork previews (`.pages`/`.numbers`/`.key`), and on macOS HEIC, TIFF and PSD images.
- **Unified document controls and faster, safer opening.** Documents share `/` find, `g` jump, `o` contents, `+`/`-`/`0` zoom and `v` or **Source** for raw text. Broken structured text files fall back to raw text with the reason shown, and damaged or empty documents say so in plain words instead of showing a blank page. Code and logs support folding, ranged loading for large files and cross-screen copy; tables sort numbers and sizes by value and copy in columns. Parsing runs in a bounded subprocess, macOS conversion skips linked files, Word and slide decks display early pages while later ones finish laying out, PDFs read smaller ranges and Excel calculation starts alongside reader loading.
- **Smaller installation.** Clean npm installs on macOS arm64 dropped from 256.9 MB across 26,476 files (168 packages, 62.5 MB downloaded) to 49.4 MB across 1,177 files (10 packages, 19.4 MB downloaded; the plugin's own tarball is 16.4 MB, up from 5.6 MB as it bundles runtime browser assets). Removed MathJax and Puppeteer (diagrams connect to Chrome directly, and WebP previews no longer load Mermaid), reused the existing Pi installation as an optional peer, omitted unused Office, KaTeX and highlight.js files at pack time and embedded each math font once as WOFF2 in exported HTML.

## 0.1.1 — 2026-12-24

### Pi Background Task 0.1.1

#### Fixed

- Pi no longer shows the notes of 0.1.2 to 0.1.10 at every start. The first start after an update from one of them shows what is new since then, once.

#### Upgrading from 0.1.10 or earlier

Pi does not offer a lower version number as an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@latest` once, then `/reload`.

### Translator 0.1.1

#### Fixed

- Pi no longer shows the notes of 0.5.0 to 0.7.5 at every start.

#### Upgrading from 0.7.5 or earlier

Pi does not offer a lower version number as an update. Run `pi install npm:@orbit-labs-ai/translator@latest` once, then `/reload`. For Claude Code, see [Install](./README.md#install).

## 0.1.0 — 2026-12-24

- Install all Orbit plugins with one Pi package. Update them together or uninstall one plugin without removing the others.

### Pi Antigravity 0.1.0

#### Added

- With `commands.native` on, type `/usage` followed by a space and press Tab for `all` and your account IDs.
- Changing `acp.mode` to `default` in `/agy settings` or with `/agy set` now warns if AGY still suppresses permission prompts.

#### Changed

- Short commands such as `/agy mode plan` now show the setting they changed: `acp.mode = plan`.
- `/agy login` still works. For account suggestions, type `/agy accounts login` followed by a space.
- `/agy usage` aligns the quota bars and percentages so you can compare accounts.
- Help, settings, update and uninstall prompts under `/agy` now match the other Orbit packages.
- Edit cards show before-and-after text. Edits supplied only as a unified diff no longer appear in the card.

#### Fixed

- Loading or uninstalling Pi Antigravity now leaves other packages' data folders alone, even if those packages are no longer installed.
- `/agy commands` shows the active conversation's commands even if AGY sent the list at startup or you switched profiles.
- Cancelling a sign-in or closing AGY while Pi waits for a code frees the account slot immediately. A cancelled or failed sign-in no longer deletes conversations you kept after removing an account or uninstalling.
- Account edits preserve unknown entries and extra fields in `config.json`. If another window changes the same account, the edit stops instead of overwriting it.
- Account removal and `/agy uninstall` leave newly added or replaced account homes alone. Only the homes you approved are deleted.
- Pi Metrics counts the full turn, including `/agy btw` side questions, even when AGY has saved only some steps. Late steps are not counted again.
- Two Pi windows on the same session no longer overwrite each other's usage records. Accounts with matching conversation IDs are billed separately.
- A temporary read failure no longer discards session bindings or pending usage. A damaged `sessions.json` is set aside as `sessions.json.damaged`.
- Esc stops a reply immediately, even while Pi waits for the final usage counts.
- Closing a session cancels pending pane and web page opens. If Rex cannot close a pane, Pi keeps track of it and retries on the next close.
- Helper processes stop with AGY, even if they ignore the first stop request.
- The Swarm status line above the editor clears as soon as the Swarm finishes.

### Pi Background Task 0.1.0

#### Changed

- Orbit in Pi plugins share a version number starting at 0.1.0. If your installed version is higher, Pi won't offer an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@latest` once to reinstall.
- **`/bg` answers like the commands of the other Orbit plugins.** A mistyped subcommand, setting or value gets a hint with the right usage instead of an extension error. `/bg help`, `settings`, `set`, `reset`, `update` and `uninstall` use the same words everywhere, and `/bg status` marks a stored setting as `(file)`.
- `config.json` holds only what differs from the defaults. `/bg reset all` leaves entries alone that it does not know, such as those of a newer release.

#### Fixed

- An incomplete tool call can be drawn while its arguments are still arriving. Print, JSON and RPC sessions register the tools without loading terminal widgets.
- Task calls, saved results and completion notices display external text safely, even in an older or damaged transcript. `task_wait` retains `details.waiting` on progress events.
- The task panel keeps your selection if a refresh finishes while you move.
- Task records reject mismatched IDs, unsupported versions and invalid session fields. Linked task directories and named pipes are refused. History cleanup removes only the expired task folders it verified, not unrelated files.
- Shutdown waits for tasks still starting. A failed tmux server shutdown stops uninstall. Extra arguments to `tasks`, `attach`, `clear` or `panes` now give a usage hint instead of acting on a partial command.
- Cancelling a wait during the final record write no longer loses the completion. One broken task or a failed attempt to send a notice does not hide other completions.
- A stop now rechecks the task terminal before signalling a live runner. A changed process ID, an inaccessible runner or an expired observation cannot authorize killing a different process group.
- Tasks work in folders on exFAT and other drives without hard links. Their end could not be recorded there, so every task ended with an error.
- Stopping a task in the moment after its start took a second. It is immediate now, also when Pi quits after going on to another project.
- What a command started also ends when the task's own process was killed, for example by `pkill node`. A command that ignores the closing of its terminal ran on for good, while its task read as interrupted.
- If a project cannot hold tasks, for example because other users may write to its folder, every task tool says why, and works as soon as that is fixed. Before, the tools said only that they were not initialized, until `/reload`.
- Commands and raw output (`stripAnsi: false`) with control sequences are shown as text in the transcript and in the task panel. They could restyle or rewrite the terminal.
- In the task panel, long paths keep their indent and tabs in the output no longer break the frame.
- A task whose folder is deleted, or whose record is damaged, while it runs no longer stays in the status line.
- A damaged record of a task that has ended no longer blocks `/bg uninstall`, and a damaged stop request no longer keeps the tools of a project from starting.
- Task panes also open when `rex` is not on the `PATH` but Rex for macOS is installed.

### Pi Metrics 0.1.0

#### Added

- `/metrics summary` shows the same report as `/metrics`. Tab now suggests `summary`, `accounts`, pane and footer options, and setting names.

#### Changed

- Each dashboard tab starts with its key figures. Related values line up in columns below, side by side on wide screens. Words and symbols replace most abbreviations and color cues.
- `/metrics help` shows the arguments each subcommand accepts. An unknown subcommand is named in the reply. Outside the interactive terminal, `/metrics settings` lists the current values.
- For a child session, the token total now sums input, output and cache tokens. `API-eq` identifies estimates for providers Pi recognizes as subscriptions.
- `/metrics details` clarifies that child usage in top-level tool reports already counts toward native totals.

#### Fixed

- Reopening a session no longer counts a subagent twice when its ID or step differs from the name or position in the saved result. Reusing a tool-call ID in a later reply no longer merges two workers.
- A continued child’s session file no longer adds earlier runs to the latest one. If a tool and a linked run report the same usage for that child, the footer flags the possible overlap instead of adding it twice.
- A `pi -p` run now accounts for large child files before it starts and before it exits, so the parent neither pays for old work nor misses the last reply.
- A resumed session shows which model answered and which thinking level the provider received.
- When call IDs repeat, Codemode restores each script and nested call with its own name, arguments, timings and cost.
- Context shows edits in the middle of a request. It distinguishes hook messages from saved messages of the same length and matches each saved copy only once.
- Context keeps the selected item when token counts reorder categories. Folding a category with Left selects that category rather than its neighbor.
- Inspector search accepts phrases with spaces. Backspace removes a whole emoji or accented letter.
- The dashboard follows Pi’s light or dark theme, with stronger contrast for text and figures. Press `t` to switch manually.
- Outside Rex, the dashboard covers the full terminal width so chat text no longer shows at the edges. It stays inside the pane even during very narrow resizes.
- Model settings, request status and message roles stay on one dashboard line even if they contain line breaks or terminal controls.
- Agents with long IDs open in the Rex pane. If Rex cannot close the pane, `/metrics pane close` reports the failure and lets you retry.
- If another Pi updates the package, an open Pi session keeps using the matching version of its dashboard.

### Pi Models 0.1.0

#### Changed

- Pi Models finds and masks credentials in tool results faster, even after many token refreshes.
- When pi.dev does not answer, `/model` now says so for your added accounts too ("Could not refresh …; showing cached models."), once per provider. Pi's own code now fetches their model lists.
- If you answer No to `pi --pi-models-uninstall`, the session goes on as usual. It used to miss sign-ins from other Pi windows and Gemini keys supplied by a command until the next `/reload`.
- The start notice names what a setting accepts when it ignored your value.

#### Fixed

- Account and provider names taken from the settings cannot change terminal formatting.
- Damaged model entries in the cache are ignored. If Pi supersedes a catalog write, another waiting account can save the shared list.
- Pi Models reads Pi’s JSON files up to 16 MiB. If the first read of `auth.json` fails or the file is too large, Pi replaces affected tool results with an error. If a later read catches a partially written file, the guard can use the last valid copy.
- A new model-list refresh starts its own request when all callers of the previous one have cancelled.
- Saving a new account keeps unrecognized fields and skipped entries. The legacy Pi Metrics move verifies the destination on disk before clearing the source and leaves invalid or newer formats alone.
- Uninstall checks again before removal if another session changes your accounts, a sign-in or a provider you were asked about. Unrelated edits survive, including in a large `models.json`.
- An invalid account entry cannot replace a built-in provider or Google Decisions. Uninstall no longer claims a built-in login or a login method the account cannot use.
- Gemini Decision 1 masks echoed keys in errors, ignores attempts to override its key header, and respects cancellation during a reply. A payload replacement of `null` and the default endpoint work as before.
- A command-backed Gemini slot no longer reuses an old key after its environment changes or the slot is removed. A late lookup cannot replace a newer one.
- The credential guard now checks tool-result metadata as well as visible text, snapshots dynamic fields, and still masks a value when a map or set already contains its redaction marker. An image containing a literal stored secret is withheld.
- **An error of Gemini Decision 1 could show a stored key in full** if the key contained a line break, for example two keys pasted at once. Such a key is now passed over without being quoted, and the next key is used.
- A new Gemini key takes effect immediately when you replace a rejected key. It no longer inherits the old key’s cooldown of up to 5 minutes.
- A key stored with spaces around it is now also hidden when a tool prints it without them.
- A new account that cannot be saved, because `config.json` has a typo or its folder is read-only, works until Pi exits, and the start notice says why it was not saved.
- `pi --pi-models-uninstall` no longer signs out accounts that a standalone `model-accounts.ts` or `google-decisions.ts` still uses. If `models.json` contains comments, it stays as it is, and the question tells you what to remove from it yourself.
- Accounts that two Pi windows save at the same moment are both kept.
- A sign-in that another Pi window stores just as this one starts now appears here too. On macOS it could go unnoticed until the next one.
- An empty variable in a login's own environment now falls back to Pi's environment, as it does in Pi.

### Pi Notify 0.1.0

First public release of `@orbit-labs-ai/pi-notify` for macOS.

#### Added

- Pi Notify sends a notification when Pi finishes a turn and waits for you. The package includes the `pi-notify` command-line tool, so Pi does not need it on your `PATH`.
- `/notify` opens the settings in Pi. Use `/notify test` to check delivery, `/notify off` to silence alerts and `/notify on` to resume them. The command also supports `set`, `reset`, `update`, `uninstall` and `help`, with completion.
- In `~/.pi/agent/pi-notify/config.json`, turn alerts on or off (`alert.enabled`), choose a banner, a dialog, both or sound alone (`alert.mode`), set the sound or mute it (`alert.sound`) and set how long dialogs stay open (`dialog.seconds`). The terminal bell (`alert.bell`) and daily update checks (`update.check`) are off by default.
- Added a reusable desktop notification adapter.

#### Fixed

- If a notification fails, Pi shows one short warning without the command-line tool’s prefix.
- The desktop notifier reads each field once and reports unreadable fields without exposing the underlying error. If the host disposes of the notifier while creating a notification, the notification closes immediately.

### Pi Rich Content 0.1.0

#### Security

- Local HTML and SVG files now stay offline in the viewer, including attachments, linked files and files opened with `artifact(path)`. Scripts can still read non-hidden files in and below the same folder. `artifacts.libraries` applies only to pages created with `artifact(html)`.

#### Added

- **Read attachments beside the chat.** Click a label such as `[PDF #1]` in the input box, the bar above it or a sent message. Thumbnails work the same way. Command+click (Ctrl+click on Linux) opens the file in its usual app.
- **Read documents in the viewer.** Open PDFs, Word, PowerPoint, Excel, CSV and TSV, OpenDocument, legacy `.doc`, `.xls` and `.ppt` files, web pages, Markdown, source code, pictures, audio, video and folders. On macOS you can also read RTF.
- Jump to a page, zoom, search or enter a document password. Copy text with paragraph breaks and cells in columns. Large PDFs load a page at a time. The viewer also reads GB 18030 text and tables.
- When Excel formulas have no saved results, the viewer calculates values for cells and charts without changing the file. If it cannot calculate a formula, it shows the formula itself.
- The model can show a report or spreadsheet with `artifact`. Links to documents in answers open in the viewer, too. Links to source files still open in your editor.

#### Changed

- The package includes third-party notices and links to the source of elkjs. Exported HTML includes notices for its embedded styles, fonts and scripts.
- Attaching or viewing a file makes no copy. The viewer reads the original and follows changes. It opens beside the chat when there is room and uses the full screen otherwise.
- For attached documents and files attached from outside the project, Pi blocks `edit` and `write` on the original and directs the model to one working copy per file and session. Project text and source files are still edited in place.
- `/rich help` now explains each subcommand separately.
- Markdown documents can now contain up to 3,000 formulas and 2 MB of text, up from 128 formulas and 256 KB.
- The installation takes less space because it includes only the parts of Mermaid and the PDF reader needed for display.

#### Fixed

- `/reload` keeps draft attachments, their undo history and the links in sent messages. Undo no longer adds a suggested bracket or list marker after a reload.
- Prompt history, `/tree` and sent labels keep each picture tied to its own file, even when two prompts have the same text or two files contain the same picture.
- Ending a session cancels unsent artifact replies and prompts still waiting for image compression.
- Canceling an artifact update before it starts leaves the saved page and the viewer alone. Switching pages no longer lets one page save a download after you click another.
- The viewer reports missing files and pages that stop responding after a click. Closing a page during a reload no longer keeps Chrome running.
- If Pi cannot read your settings, it explains the problem and uses defaults without overwriting the file.
- In full screen, copying through the end of an answer keeps the last table row tab-separated and omits the last code border. Two identical display formulas in the selection are both copied.
- Resizing the editor or a long conversation no longer loses formulas or their formatting. Switching terminals frees the old images. New formulas and pictures keep appearing even in very long sessions.
- `render.placeholders` now applies to pictures and diagrams as well as formulas. Visible previews load first, and `/rich repaint` can restart a stalled renderer.
- After a change of font size or display, untouched pages redraw at the new resolution. Pages you have used keep their state until you reload them.

### Translator 0.1.0

#### Changed

- Translator is included in Orbit in Pi and remains available on its own as `@orbit-labs-ai/translator`. The source is now in `Pi/translator`. If you installed from a clone, move your config and records with it and update the link.
- Orbit in Pi plugins share a version number starting at 0.1.0. If you have a higher version such as 0.7.5, Pi won't offer an update. Run `pi install npm:@orbit-labs-ai/translator@latest` once to reinstall. Your settings, history and Claude Code registration still work. See [Install](./README.md#install).
- The package and Claude Code plugin now link to `Orbit-Labs-AI/Orbit-in-Pi` for source, documentation and issues.
- The Pi package listing and both guides now show an example Pi session with synthetic prompts and responses, including the Chinese original, English prompt and translated answer.

#### Fixed

- The opt-in `npm run eval:live` now translates answers as well as prompts. It reports skipped cases separately instead of counting them as passes. Both directions can incur charges.
