# Super Terminal

A local desktop collection of your terminals, with continuous Conductor coordination and a compact view of work across projects.

**Current source version: 0.11.0.** [Public project page](https://super-terminal.romagnolo.eu/). Build from source using the instructions below; no prebuilt installer is published. The source is available under the [MIT License](LICENSE).

[Implementation status](docs/implementation-status.md) · [Implementation record](docs/implementation.md) · [Supporting plans](docs/plans/README.md) · [Architecture and operations](docs/README.md) · [Verification](docs/verification.md)

**Graph** is the main workspace. Agents are grouped by project across Local and configured SSH environments. A node canvas connects projects to agents and their subagents. Compact provider nodes show model, work state, branch and question/activity previews. Drag nodes to arrange them, pan and zoom, use the minimap, or choose **Fit** and **Tidy up**. **Details** opens full questions, paths, observation age, reports and task progress in an inspector. Click a node to open its existing terminal alongside the graph. Worktree and subfolder sessions share their repository project, with branch and actual location retained. Activity badges distinguish working, explicit input requests, questions detected in replies, blockers, recently finished turns, idle and unknown activity. Filter by attention or work state; search models, branches and tasks. Known managed and native subagents connect to their parent sessions; saved child output is labelled separately from live terminals.

**Sessions** provides a compact alternative list. Rows identify project, current task or conversation, provider, recorded model, location, terminal and state. Search by project, model or terminal; filter an environment without losing your open tabs. Unknown/disconnected sources remain explicitly unverified. Process state is separate from task progress.

Select an interactive session and type directly into its original CLI. There is no extra input bar. **New terminal** starts Codex, Claude, Grok or a shell in the chosen environment and directory. Tabs, split panes and additional windows attach to existing sessions; closing a view or quitting the app preserves their processes.

Ordinary external processes started outside tmux are view only: matched saved output is readable, but their screen and keyboard cannot safely be transplanted. Provider metadata supplies model labels without model calls; missing identities are labelled unknown. Discovery covers readable configured accounts and supported sockets, not every possible process.

**More** contains Conductor, System graph, projects, teams, messages, working-session controls, saved conversations, services and settings. Projects retain their task squares, tables and details; human work-session controls remain separate from process controls. Each concrete environment keeps its own working directory and Markdown work records. The all-environments session filter does not merge project context or Conductor conversations.

## Conductor

Conductor remembers the conversation for the selected environment and can retrieve earlier direct exchanges and saved project histories even when their agents have exited. Focusing a project, task, or agent does not lock the conversation to that project. Agent-facing instructions use an isolated internal project dispatch, so you can coordinate across projects in the environment without forwarding unrelated context. It can ask about priorities and uncertain progress. It reads provider histories, caches assessments, and separates unfinished work from completed, uncertain, stale, and unreviewed conversations. The conversation list includes unreviewed history instead of pretending it has all been assessed.

Ask it naturally, for example:

- “What did I leave unfinished?”
- “Start Claude in this project and ask it to review the tests.”
- “Create a team with a Codex implementer and a Claude reviewer for this task.”
- “Pause the agent working on the import, then resume it.”
- “Stop that terminal and clean up stopped sessions.”
- “Create a project for this existing folder and assign the agent to it.”
- “Start a working session with these topics.”
- “Wrap up this session and carry unfinished goals into the next one.”

Actions run through a small validated platform API. Conductor sees the actual result before replying and reports partial failures. It can start/resume agents, start teams, queue agent messages, manage project records and assignments, start/pause/wrap human working sessions, update goals, pause/resume/stop processes, search history, and clean up stopped terminal entries. Cleanup preserves provider conversations and project files. Platform cleanup does not delete project files. Direct chat also has native shell and file tools under the selected access setting.

**Team messages** shows the agents’ mailbox conversations, including sender, recipient, team, and queued, fetched or explicitly acknowledged delivery state. Acknowledgment is not proof of completed work. New agents receive peer/mailbox instructions and the team mission automatically. Messages are queued, not injected as keystrokes; agents check their inbox at milestones. External agents can be tracked and assigned but do not gain a mailbox or startup instructions retroactively.

Conductor uses the installed Codex CLI and login. Direct chat supports shell commands, file edits, configured integrations and installed skills. Its header shows the model and file access; expand it to save model, reasoning, file access and skill preferences separately for the selected working session. With no working session, chat has its own settings and works immediately. Empty model/reasoning fields use CLI defaults. Use the skill picker or mention $name. Each turn records its effective configuration, and changes apply to the next message. Full file access is the default; workspace-write and read-only are selectable. These file permissions are distinct from platform project-context checks. Its continuous loop collects structured work without model calls, then makes bounded decision rounds for relevant changes and unfinished authorized work. It listens without paid idle rounds when there is no eligible work. Run, pause and stop controls show the loop state and next round. Errors back off; only one reply runs at once. Context has a byte cap, and usage is summed across model rounds. The optional first history briefing remains read-only. “Review more history” reads another bounded batch.

Conductor can name, start, pause, stop, assign and prompt managed agents; create and update tasks/goals; create teams, add missing members and brief them; and manage human sessions. Continuous rounds are restricted to active assignments. Prompts are queued in cooperative agent mailboxes, with delivery shown honestly; they do not answer CLI approval prompts. Replies render Markdown and code, with tool activity under **Working details** and visible partial failures. Output follows the newest text by default; scroll up to read, use **Jump to latest** to return, or enable **Pin to bottom** to keep the latest output visible. Reply/code copy controls preserve the original text.

## Isolated teams and helpers

In **Teams**, check runtime availability and prepare the image, or run `npm run build:sandbox` with Docker running. Then ask Conductor: “Create an isolated team for this project with a Codex implementer and a Claude reviewer. Enable helpers, allow four active agents, twelve total launches and depth one.” Team configuration stays in chat.

Each agent starts at committed `HEAD` with a private Linux checkout, home and browser. Sign in inside its terminal; host logins and uncommitted edits are not copied. Teams shows access, resource limits and helper relationships. **Runtime & browser** opens controls, source details, an actual browser preview and **Export changes**. Export produces a patch to review; it does not apply or merge it.

Closing the app preserves running containers. Stop releases containers and team services while retaining workspaces, provider homes and browser profiles. Export remains available after stop. Agents request helpers through `st_request_helper`; inherited scope, concurrent capacity, cumulative launches and depth are enforced. Failed and uncertain requests remain visible. Provider-internal workers and billing are not separately capped by this helper allowance.

Docker is the supported local baseline; optional `runsc` must already be installed. SSH Docker and authenticated provider flows still require environment-specific acceptance. The default image includes Codex and Claude; Grok needs a compatible custom image. See [isolation, persistence and remaining acceptance](docs/plans/isolated-teams.md) and [actual checks](docs/verification.md#isolated-team-runtime-verification).

## Desktop app

Prerequisites are macOS Ventura or later, Node.js 22.13 or later with npm, tmux, Python 3, and the agent CLIs you use with their sign-ins. For host browser tools, install Chrome or Chromium. Native dependency builds may require the Xcode Command Line Tools.

```sh
brew install tmux
npm ci
npm run install:desktop
open "$HOME/Applications/Super Terminal.app"
```

The installed app bundles its own Electron/Node runtime and starts its loopback service automatically. Open it through Finder, Spotlight, or the Dock. No separate browser or server terminal is needed.

| Shortcut | Action |
| --- | --- |
| ⌘N | New window |
| ⌘T | New terminal tab in the selected environment |
| ⌘D / ⇧⌘D | Split right / below |
| ⌘] | Focus next panel |
| ⌘W / ⇧⌘W | Close tab / window |
| ⌘1 | Agent graph |
| ⌘2 | Sessions |
| ⇧⌘E | Environment selector |
| ⌘3 | Activity |
| ⌘, | Settings |

**File → New Agent** starts Codex, Claude, or Grok with default instructions in the selected location. Settings contains text size, completion notifications, the automatic first briefing, and agent startup prompts. The app uses a minimal dark terminal appearance: charcoal surfaces, monospace text, flat tabs, and a restrained green accent. Native macOS window chrome follows the dark theme. Each agent CLI retains its own formatting.

Use **Split Right** or **Split Below** to display up to six panels per window. Click a panel and select an agent from the sidebar. Drag the sidebar or panel dividers to resize; double-click a panel divider to return to equal sizes. Focused dividers also respond to arrow keys. Tab selection and split proportions survive a reload and restore in the main window when reopening. **New Window** in the toolbar opens the selected conversation in a separate desktop window. Closing a tab detaches the screen without stopping its agent.

Conductor chooses which updates deserve native notifications. Raw response completions and process exits remain in **Activity**, alongside its notification decisions; a completed response does not certify that a task is done. Notifications are deduplicated and honor Settings. The watcher is shared across windows and continues while the app runs with windows closed. macOS permissions and Focus still control banners and sound; Settings includes a test button. Native banner/click acceptance remains in the [notification plan](docs/plans/desktop-and-notifications.md).

Closing the window keeps the app running on macOS. Quitting stops an app-owned local service, its host browser tools and active Conductor request; isolated containers and their browsers remain running. A separately started compatible service reused by the app is left running. tmux terminals survive service shutdown and can reconnect when the app reopens. Rebooting ends processes but preserves conversation histories and app data.

The macOS bundle uses an ad hoc signature for local installation.

## Discovery and SSH

Only destinations in `~/.super-terminal/connections.json` are enabled. Use [connections.example.json](connections.example.json) as a template. SSH uses existing keys and host-key verification. Configure ports and jump hosts in `~/.ssh/config`. Managed agents require the SSH server to allow reverse TCP forwarding for the configured account, with loopback binds. Check `AllowTcpForwarding`, `GatewayPorts`, and any `PermitListen` restrictions before launching a managed agent.

Local processes, remote processes, and history indexes refresh independently. Failed or partial scans disclose source health and retain usable evidence without false exit events. A versioned minimal remote history index survives restart as stale metadata, never as proof of a live process. Local filesystem readers have a deadline and run outside the service event loop. Zombie processes are excluded. Process existence does not mean an agent is currently doing work. Discovery is limited to visible processes, supported history formats, and the tmux sockets the readers inspect; see [coverage and remaining work](docs/plans/discovery-and-history.md).

Remote discovery is read-only. If the SSH account already permits passwordless sudo, the reader uses that existing permission to inspect root-owned provider histories and histories belonging to discovered agent accounts. It never enables sudo, requests passwords, or changes permissions. Without that access it reads what the SSH account can access. Root-owned tmux panes can be attached using the same existing sudo permission. Resumed conversations retain their original server user.

Provider history readers support Codex SQLite/JSONL, Claude project JSONL, and Grok session summaries/JSONL. Saved-output views include available messages, commentary, tool calls and results. Load earlier output without replacing the recent tail; readers preserve record boundaries, tolerate partial writes, and never modify provider history. Reads are bounded, with an explicit notice for an individual record over 8 MiB. Internal/encrypted reasoning and unlogged output are unavailable. Codex indexing includes up to 2,000 unarchived threads per account.

External conversations are linked using a resume ID, an open transcript file, or a unique provider/folder/start-time match (labelled in the view). Ambiguous same-folder conversations are offered as candidates, not asserted to belong to a process. A shared Codex runtime may have several open conversations. An inaccessible or unlogged conversation cannot be reconstructed.

Ordinary terminal processes started outside the app cannot have their live screen/input safely adopted. Their saved conversations remain readable, and individual processes can be paused/stopped where OS permissions permit. Existing tmux sessions can be attached directly. Shared provider services cannot be stopped through Conductor because they may host unrelated agents. Process control is not a container sandbox; detached child services may have their own lifetimes.

## Agent communication and browsers

Managed agents receive a private Python helper and session-scoped credential. Only explicit team membership permits peer context sharing; equal names, folders or human working sessions do not. Remote agents connect through a loopback-only reverse SSH tunnel to the separate scoped agent listener. **Reconnect remote** reattaches the existing managed remote terminal and verifies that its helper reaches the current backend. Their credentials cannot control arbitrary terminals or call Conductor’s management API.

The helper exposes mailbox/context commands, scoped task creation and reports, legacy goal progress, and browser tools. A private outbox retains structured updates for retry. Agents report meaningful changes with short notes and completion evidence; collection needs no model or repeated document parsing. Implementation files can be linked as evidence, but private task state is kept outside repositories. Each agent browser owns its own persistent profile, cookies, and storage, separate from personal tabs. Host-mode agent browsers use a proxy that checks the resolved destination for each connection. Loopback, private, link-local and other reserved addresses are blocked by default. To preview a private development service, start Super Terminal with `SUPER_TERMINAL_BROWSER_ALLOW_PRIVATE=1`. Owner and scoped API ports stay blocked. CLI permissions and approval mechanisms remain in effect.

## Local data and development

Persistent data lives under `~/.super-terminal/`: approved connections, terminal metadata, Conductor chat/memory/assessments, project and working-session records, team mail, startup prompts, private bridge credentials, and isolated browser profiles. Provider CLIs keep their own sign-ins and source histories. Nothing in that folder is uploaded to GitHub. Conductor requests send bounded work context through your existing Codex account.

The renderer is sandboxed with no Node integration or arbitrary navigation. The owner service binds to loopback, validates Host and Origin, and requires a fresh per-start token. The desktop gets it through its preload API. Keep both local listeners off public proxies.

```sh
npx --no-install playwright install chromium
npm run lint             # JavaScript and Python syntax checks
npm run build
npm test                 # backend, PTY, Chromium UI and public site fixtures
npm run dev              # desktop development
npm run test:desktop     # bundled runtime, crash recovery and tmux persistence
npm run test:native      # isolated native windows/output/clipboard checks
npm run test:environments # opt-in checks against configured SSH targets
npm run package:desktop  # build into release/
```

For browser development, run `npm run build && npm run start:web`, open `http://127.0.0.1:4319`, and enter the owner token from the user-only `owner-4319.token` file in the data directory. The browser keeps it in memory for the page session. The owner port can be set with `PORT`. The agent listener defaults to 4317 with the standard owner port or whenever SSH is configured. Use `SUPER_TERMINAL_AGENT_PORT` to give each additional SSH-enabled instance a distinct fixed agent port. See the [upgrade notes](CHANGELOG.md) for existing tunnels.

## License

Super Terminal is available under the [MIT License](LICENSE). The bundled Playwright seccomp profile retains its [Apache 2.0 license and attribution](runtime/NOTICE.md).
