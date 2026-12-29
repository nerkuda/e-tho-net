[Русский](README.md) | **English**

# ETN — The Endless Thought Network

A digital brain for you and your AI agents. Notes, ideas, tasks and files are
linked into a graph that both you and the agents can walk. On your own server,
free of charge, under MIT.

![CI](https://github.com/nerkuda/e-tho-net/actions/workflows/ci.yml/badge.svg) ![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

![demo-gif](docs/images/ETN-Вторая%20память.gif)

## See it in action

You ask the agent:

> What is needed to migrate server X to new hardware?

The agent finds the thought "Server X", sees its links — "depends on",
"published services", "critical procedures" and others — and follows them to
the services, tasks, people, decisions and problems. The answer is grounded in
explicitly connected facts, not in accidentally similar fragments.

> Draw up a migration plan for server X. Do not forget the backups.

The agent creates a thought-plan for the migration and links it to "Server X",
and links to that thought the backup requirements and the critical procedures.
You see the plan on the map right away and can review and adjust it.

Hand the thought-plan to another chat or another agent: there is no need to
retell the whole context — the agent will get it from the thought itself and
its links.

## A graph instead of vector search

Vector search finds pieces of text that look similar. But "similar" does not
mean "related": a decision, its cause and its consequences may be described in
completely different words.

In ETN a link is named explicitly: "depends on", "works at", "proves",
"implemented in". That is logic, not "similarity". The agent follows it via
MCP, and you can visually walk the same path and verify it. This is not
theory: the project itself came to a graph instead of vectors during its own
development — see [the creation story](docs/history-creation.md).

## What you get

- 🧠 **A thought map.** One thought lives in all of its contexts, with no
  "which folder to put it in" dilemma.
- 📝 **Everything in one place.** Markdown notes, files, properties and a
  chronology inside every thought.
- 📅 **A diary, tasks and reminders**, linked to whatever they relate to.
- 📖 **Publications.** Scattered thoughts assemble into a document with a
  table of contents; export to Markdown, HTML and PDF.
- 🗂️ **Layers.** Rebuild the base in a separate branch: merge it if you like
  it, delete it if you do not.
- 👥 **Collaboration.** People and agents edit the base in real time, with
  authorship and locking. No synchronizations.
- 🚀 **Easy start on Windows.** The installer sets up the server and the
  client; the server updates right from the client.
- 🌍 Interface in Russian, English and Chinese.

![demo-gif](docs/images/ETN-Основные%20экраны.gif)

These and other capabilities in detail — in the
[user documentation](docs/userdocs/overview.md).

## Where ETN came from

For years I kept a knowledge base in Obsidian and TheBrain side by side. In
Obsidian I liked the notes; in TheBrain — the plex. But I wanted links to have
meaning, thoughts to have properties, and my data to stay with me without a
paid subscription. That is how ETN appeared. [A detailed
comparison](docs/userdocs/comparison.md).

## Who it fits, and who it does not

- For those who feel cramped in folders. Who need the logic of links, not a
  pile of backlinks.
- For those who want agents to work with their knowledge. And to never lose
  context between conversations.
- For those who value open source and control over their data.

Not a fit yet, if you need a mobile client or an autonomous copy of the base
on every device. You need an always-on server: a home PC or a VPS.

## Quick start

From zero to your first thought network in a few minutes — no terminal and no
knowledge of servers.

### Windows — the simplest path

1. Download the installer `ETN-Setup-<version>.exe` from the
   [project releases](https://github.com/nerkuda/e-tho-net/releases) page (the
   latest version is at the top of the list) and run it.
2. Check the **server** and **client** components — the installer does the rest
   on its own: it installs Node.js and the Windows service and creates the
   first administrator.
3. Save the shown **initial API key**: it is displayed only once and is needed
   to connect to the server.
4. Open the ETN client and connect to the server at `http://127.0.0.1:4321`
   using the saved key.
5. Create the first thought network — and off you go: add thoughts, link them,
   keep a diary, share publications.

### Linux

The client is installed with one command, no sudo:

```bash
curl -fsSL https://github.com/nerkuda/e-tho-net/releases/latest/download/install.sh | bash
```

The server — from the distribution archive or as a Docker image: a couple of
commands from the [installation guide](docs/userdocs/install.md).

### macOS

There is no ready-made build of the **client** in the release — the application
is built from source: [installation guide](docs/userdocs/install.md).

If you only need MCP access from an AI agent, there is nothing to build: since
release 0.16.2 macOS has a ready-made **MCP server** — the bundles
`etn-mcp-<version>-darwin-x64.mcpb` and `etn-mcp-<version>-darwin-arm64.mcpb` on
the [project releases](https://github.com/nerkuda/e-tho-net/releases) page
(download the file and open it in Claude Desktop or a similar client) or the
`npx etn-mcp` npm package (only Node.js 22.2+ required).

Installation with an LLM agent, Docker, systemd, HTTPS, updates and backup —
[`docs/userdocs/install.md`](docs/userdocs/install.md): all commands,
environment variables and common errors are there.

## Installation

A quick overview of the options:

| Platform | Server | Client |
|---|---|---|
| Windows | `ETN-Setup-<version>.exe` — service + client in one package | same installer |
| Linux | `etn-server-<version>.tar.gz` (Node.js 22 required) or the Docker image `ghcr.io/nerkuda/e-tho-net/etn-server:v<version>` | `install.sh` in one command |
| macOS | MCP server — the `etn-mcp-<version>-darwin-x64/arm64.mcpb` bundle or `npx etn-mcp` (Node.js 22.2+ required); HTTP server — from source | from source |

All builds are on the [project releases](https://github.com/nerkuda/e-tho-net/releases)
page; verify downloads against `SHA256SUMS`.

**Detailed instructions** — every installation route, updates (including the
server service right from the client), environment variables, backups and
recovery, HTTPS access — in
[`docs/userdocs/install.md`](docs/userdocs/install.md).

## Unsigned builds

Ready-made distributions and the ETN installer are not yet **signed** with a
developer certificate due to geopolitical problems. Windows and a self-built
macOS application may show warnings:

- **Windows:** SmartScreen — "Windows protected your PC" ("More info" →
  "Run anyway" is needed); in Windows 11 with Smart App Control enabled, launching
  an unsigned application may be blocked.
- **macOS:** there is no ready-made build in the release — the client is built from source; if
  you pass the built application to others, Gatekeeper may show
  "Apple cannot check it for malicious software"; on macOS 15 and newer the workaround
  is System Settings → Privacy & Security → Open Anyway.
- **Linux:** a signature is usually not required; verify the SHA-256 of the archives against
  `SHA256SUMS` from the release.

If in doubt, review the source code and build the distribution yourself
— instructions in [`docs/userdocs/install.md`](docs/userdocs/install.md).

## Status

Active feature development. Work planning and progress control are kept in the
maintainer's thought network. How this process works is described in
[`docs/development-in-etn.en.md`](docs/development-in-etn.en.md).

## Specifications and ADRs

Since version 0.6 all technical documentation has been kept in the maintainer's
thought network. Since version 0.12 the application generates documentation files in the
[`docs/`](docs/) directory. How development management and documentation generation
are organized on the basis of the thought network is described in
[`docs/development-in-etn.en.md`](docs/development-in-etn.en.md).

## User documentation

Since version 0.12 the application generates user documentation files in the
[`docs/userdocs`](docs/userdocs/) directory. Start with [`overview.md`](docs/userdocs/overview.md).

## Stack

- **Server:** Node.js 22 LTS (`.nvmrc`; better-sqlite3 has a ready prebuilt binary for it — Node 24 requires Python in PATH), TypeScript, Fastify, better-sqlite3, WebSocket.
- **Client:** Electron, TypeScript.
- **Storage:** SQLite — one `_system.db` + `networks/<id>/data.db` per network.
- **MCP:** `@modelcontextprotocol/sdk`.

## Monorepo structure

```
etn/
├── docs/      # specifications, ADRs and user documentation
├── server/    # server application + CLI (etn init)
├── client/    # Electron desktop client
├── shared/    # shared types (DTOs, constants, real-time protocols)
└── package.json
```

## Development

```bash
npm install              # install dependencies of all workspaces
npm run dev:server       # start the server in development mode
npm run dev:client       # start the client
npm run typecheck        # type-check all workspaces
npm test                 # all tests
```

## License

The project is distributed under the [MIT License](LICENSE).

## Built with AI

I single-handedly set the tasks and approve plans and specifications.
All project code, as well as the technical and user documentation, is fully
(100%!) written with the help of several LLMs and the desktop agentic development environments
[ZCode](https://zcode.z.ai) and [Opencode](https://opencode.ai/). How this work is organized is told
in [`docs/development-in-etn.en.md`](docs/development-in-etn.en.md).


---

## Tech projects

- [ ] Mobile apps
- [ ] Access rights development
- [ ] Scripts for automating thought networks
- [ ] Concept maps
- [ ] Discussions and chats for users and agents
- [ ] User-defined appearance styles
- [ ] List/table/kanban view switcher
- [ ] Local searches
- [ ] Localization into other languages
- [ ] Onboarding
- [X] Timelapse of a thought network, with the ability to correct history
- [X] Improvement of the local thought graph
- [X] Hierarchy by selected link types in views and publications
- [X] Command palette
- [X] Keyboard support and keyboard shortcuts
- [X] MCP server packaging and distribution (npm, MCPB, Docker)
- [X] To-do lists and thought reminders
- [X] Preinstalled appearance themes and background image choice
- [X] Localization into English and Chinese
- [X] Server and client installer; updating the server service from the client
- [X] Out-of-type thought views
- [X] Out-of-type thought properties
- [X] Complex view and filter builder
- [X] Icon library
- [X] Markdown editor evolution (editing commands, transclusions)
- [X] Publications — living documents from a thought network (documentation generator)
- [X] Diary and evolution of chronological notes
- [X] Faster server queries
- [X] Unified design system
- [X] ETN MCP interface optimization
- [X] Shared knowledge graph across several thought networks
- [X] Link type filtering on the thought map
- [X] Properties and links: a single list and a single editor
- [X] Unified link model: typed edges as properties
- [X] Dynamic lists for thought types via views
- [X] Unified property handling
- [X] Change layers
- [X] Collaboration: authorship, locking and events
- [X] MCP tool revision
- [X] Development management via a thought network
- [X] Markdown editor with dynamic preview
- [X] Attachment management, icons
- [X] MVP (phases A-Q)
