<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="./assets/pi.dark.svg"><img alt="Pi" src="./assets/pi.light.svg" width="104" align="middle"></picture><img alt="×" src="./assets/times.svg" width="88" align="middle"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/orbit.dark.svg"><img alt="Orbit" src="./assets/orbit.light.svg" width="104" align="middle"></picture>

# Orbit in Pi

**All of Orbit Labs' plugins for Pi: one command for everything, or just the one you want.**

English | [简体中文](./README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/orbit-in-pi?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/orbit-in-pi)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/orbit-in-pi)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="A day in Pi with all seven plugins and simulated data. In the chat an Antigravity agent reports what it found, a Chinese prompt goes out in English, and the answer has a typeset formula. The page the model made for it is open beside the chat, with a comment on one sentence that waits at the input field. The row below lists a background task, the Swarm and the page; the footer names the second account of a provider and shows speed, context and cost. Above the window, a macOS notification says that Pi is ready for input." src="./assets/screen.light.png" width="840">
</picture>

## Install

```sh
pi install npm:@orbit-labs-ai/orbit-in-pi
```

Or from GitHub, with the same contents:

```sh
pi install git:github.com/Orbit-Labs-AI/Orbit-in-Pi
```

Then run `/reload` in Pi. `pi config` switches off a plugin you do not want.

## Plugins

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/overview.en.dark.svg">
  <img alt="A Pi window that shows where each plugin works: attachment labels, formulas and the file viewer with a comment are Pi Rich Content, the messages between two agents Pi Antigravity, a Chinese prompt in English Translator, the tasks below the input field Pi Background Task, the account in the footer Pi Models, speed and cost Pi Metrics, the notification Pi Notify" src="./assets/overview.en.light.svg" width="840">
</picture>

A name leads to its guide.

| Plugin | What it does | Needs besides Pi |
| --- | --- | --- |
| [Pi Rich Content](Pi/pi-rich-content/README.md) | A click on `[PDF #1]` opens the file beside the chat: PDF, Word, Excel, PowerPoint, web pages, pictures. Choose any part of it, or of an answer, and reply to it with a comment. Formulas, diagrams and tables are typeset in the terminal, and the model can show you pages you can operate | For files and pictures Chrome and the terminal Ghostty, Kitty or Rex |
| [Pi Metrics](Pi/pi-metrics/README.md) | How long each turn made you wait, how fast the model writes, what the cache saved, how much context is left; the cost of subagents is included | |
| [Pi Background Task](Pi/pi-background-task/README.md) | Builds, tests and dev servers run in the background while Pi goes on; it hears when they end, and you open their output with a click below the input field | `tmux` |
| [Pi Antigravity](Pi/pi-antigravity/README.md) | The models and the multi-agent workflows of Google Antigravity in Pi, where the chat shows which agent speaks to whom; several Google accounts stay apart | `agy` and a Google account |
| [Pi Models](Pi/pi-models/README.md) | Several accounts of one provider, chosen by name in `/model`; sign-ins that show up in tool output are masked | |
| [Pi Notify](Pi/pi-notify/README.md) | A macOS notification when Pi is done and waits for you | macOS |
| [Translator](Pi/translator/README.md) | Write prompts in Chinese and send English to the model; read the answers in Chinese if you like | |

After a Rex restart, resume the same Pi session in its original pane. The viewer, dashboard and Swarm board return, and a task pane reconnects only if the task is still running. Pi leaves shells you have started using alone.

## Just one

Each plugin is a complete npm package you can install on its own. It has the same version number as the bundle; a number that any package has used before is skipped.

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
pi install npm:@orbit-labs-ai/pi-metrics
pi install npm:@orbit-labs-ai/pi-background-task
pi install npm:@orbit-labs-ai/pi-antigravity
pi install npm:@orbit-labs-ai/pi-models
pi install npm:@orbit-labs-ai/pi-notify
pi install npm:@orbit-labs-ai/translator
```

To install a single plugin from GitHub, set `VERSION` to the number from [Releases](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases) without the leading `v`. For example, to install Pi Metrics:

```sh
pi install "npm:@orbit-labs-ai/pi-metrics@https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases/download/pi-metrics-v${VERSION}/orbit-labs-ai-pi-metrics-${VERSION}.tgz"
```

Choose one way, all or single; where both are installed, the single one is used. Uninstalling it then leaves the settings and data to the one in the bundle.

## Update and remove

```sh
pi update --extensions
pi remove npm:@orbit-labs-ai/orbit-in-pi
```

Pi skips npm packages pinned to an exact version. For a pinned bundle, run `pi install npm:@orbit-labs-ai/orbit-in-pi@VERSION` with the new version in place of `VERSION`. Add `--local` for a project install.

With a plugin command such as `/metrics update`, you can read the highlights for each plugin before you agree. For long releases choose **All notes** (`v`) for the full text.

After an update, run `/reload` in every Pi window that was open: until then it runs the version it started with. The first new session shows what has changed since your last version. Before you remove the bundle, a plugin's own command deletes its settings and data, for example `/rich uninstall` or `/metrics uninstall`.

## Development

The seven plugins are in `Pi/`. They share a core, `Pi/kit`: settings, commands, updating and removing, the side strip in Rex. They share it only here. Each package takes along the parts it uses when it is released, so a single plugin is complete, too.

The npm packages include ready-to-run JavaScript so Pi starts and reloads faster. A Git checkout runs the source directly: try `pi -e Pi/pi-metrics` without a build.

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-in-Pi.git
cd Orbit-in-Pi && npm ci
cd Pi/pi-notify && npm test
```

The tests use the Pi you have installed and a stand-in for the model, so they cost nothing. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for structure, tests and documentation. Please open an [issue](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/issues) for problems and ideas.

## License

[MIT](LICENSE) © 2026 Orbit Labs.

Orbit in Pi is an independent project. It is not affiliated with, sponsored or endorsed by [Earendil](https://github.com/earendil-works/pi), who make Pi. The name and logo of Pi belong to Earendil, those of Orbit to Orbit Labs; the MIT license does not cover them.
