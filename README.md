# pi-ui

keyboard-first minimal gui for [`pi`](https://pi.dev)

<div>
	<picture>
		<source
			srcset=".github/assets/demo-dark.webp"
			media="(prefers-color-scheme: dark)"
		>
		<source
			srcset=".github/assets/demo-light.webp"
			media="(prefers-color-scheme: light)"
		>
		<img src=".github/assets/demo-dark.webp" alt="pi-ui demo">
	</picture>
</div>

## features

- background sessions
- git review with commit history and inline comments
- markdown, syntax highlighting, and rich diffs
- diagrams and charts
- file attachments with image previews
- built-in `fetch_url` web reader
- tos-compliant antigravity provider via `agy acp`

## built with

- [`pi`](https://github.com/earendil-works/pi)
- [`datastar`](https://data-star.dev/)
- [`frag`](https://github.com/hyperpuncher/frag)
- [`pierre-diffs`](https://diffs.com/)
- [`pele`](https://github.com/obsidianmd/pele)
- [`yoink`](https://github.com/hyperpuncher/yoink)

## try

> requires bun 1.5+

```sh
bunx @hyperpuncher/pi-ui
```

## install

### quick install

> the quick installers start pi-ui in the background and at login

#### linux and macos

```sh
curl -fsSL https://pi-ui.app/install | sh
```

#### windows

```powershell
irm https://pi-ui.app/install.ps1 | iex
```

open [http://127.0.0.1:31415](http://127.0.0.1:31415) in your browser

### package managers

#### bun

> requires bun 1.5+

```sh
bun i -g @hyperpuncher/pi-ui
```

#### arch

```sh
paru -S pi-ui-bin
```

```sh
paru -S pi-ui-git
```

#### homebrew

```sh
brew install hyperpuncher/tap/pi-ui
```

> package-manager installs must be started with `pi-ui` or configured as a background service below

## updates

standalone installs (from the quick installers) check for updates and download them in the background. when an update is ready, pi-ui restarts automatically once idle (no open browser tabs and no running sessions) or when you click **Restart** in the UI.

run a manual update or check from the terminal:

```sh
pi-ui update
pi-ui update --check
```

package-manager installs (`paru`, `brew`, `bun i -g`) update through their package manager. the running pi-ui server detects the upgraded binary on disk and offers a one-click restart, or restarts when idle.

set `"updates": "check"` in `config.json` to only notify without auto-downloading or auto-restarting, or `"updates": "off"` to disable update checks.

## background service

start pi-ui now and at login:

```sh
pi-ui service install
```

restart or check the service:

```sh
pi-ui service restart
pi-ui service status
```

stop pi-ui and remove the service:

```sh
pi-ui service uninstall
```

### homebrew

homebrew manages the service separately:

```sh
brew services start pi-ui
brew services stop pi-ui
```

## development

> requires bun 1.5+

```sh
bun ci
bun run dev
```

## configuration

pi-ui stores its configuration in:

- linux: `~/.config/pi-ui/config.json`
- macos: `~/.config/pi-ui/config.json`
- windows: `%APPDATA%\pi-ui\config.json`

all options with their defaults:

<!-- config-defaults:start -->

```json
{
	"$schema": "https://pi-ui.app/config.schema.json",
	"autoTitle": {
		"enabled": true,
		"models": [
			"opencode-go/hy4-flash:off",
			"opencode-go/deepseek-v4.1-flash:low",
			"openai/gpt-5.6-luna:low",
			"openai-codex/gpt-5.6-luna:low"
		],
		"prompt": "use lowercase"
	},
	"codeTheme": {
		"dark": "pierre-dark-soft",
		"light": "pierre-light"
	},
	"fonts": {
		"mono": "system",
		"sans": "system"
	},
	"gitView": {
		"changesRatio": 0.5,
		"gitPaneRatio": 0.5,
		"layout": "split",
		"mode": "all",
		"reviewSidebarWidth": 272,
		"tab": "git",
		"wrap": true
	},
	"keybindHints": true,
	"keybinds": {
		"new-chat": "ctrl o",
		"new-temporary-chat": "ctrl alt o",
		"resume-session": "ctrl r",
		"previous-session": "ctrl ^",
		"command-palette": "ctrl k",
		"toggle-minimal-mode": "alt m",
		"toggle-tool-output": "alt o",
		"switch-model": "ctrl l",
		"cycle-model": "ctrl p",
		"cycle-thinking": "alt t",
		"cycle-thinking-backward": "alt shift t",
		"toggle-thinking": "ctrl alt t",
		"toggle-review": "ctrl g",
		"change-workspace": "ctrl /",
		"cycle-model-backward": "ctrl shift p",
		"toggle-sessions": "ctrl b",
		"focus-prompt": "alt p",
		"focus-conversation": "alt c",
		"focus-sessions": "alt s",
		"focus-workspace-files": "alt f",
		"focus-workspace-changes": "alt g",
		"focus-workspace-editor": "alt e"
	},
	"minimalMode": false,
	"sessionSidebar": {
		"archive": true,
		"archiveAfterDays": 1,
		"groupByWorkspace": true,
		"open": true,
		"width": 288,
		"workspaceSort": "name"
	},
	"theme": "system",
	"toolOutputHidden": true,
	"toolbarHidden": false,
	"tools": {
		"codemode": true,
		"fetchUrl": true,
		"mcp": true,
		"renderHtml": true
	},
	"updates": "auto"
}
```

<!-- config-defaults:end -->

restart pi-ui after you edit the config file directly.

## keybinds

| key                                                        | action                       |
| ---------------------------------------------------------- | ---------------------------- |
| <kbd>ctrl/⌘</kbd> <kbd>k</kbd>                             | command palette              |
| <kbd>alt</kbd> <kbd>p</kbd>                                | focus prompt                 |
| <kbd>alt</kbd> <kbd>c</kbd>                                | focus conversation           |
| <kbd>alt</kbd> <kbd>f</kbd>                                | focus workspace files        |
| <kbd>alt</kbd> <kbd>g</kbd>                                | focus git changes            |
| <kbd>alt</kbd> <kbd>e</kbd>                                | focus file or diff           |
| <kbd>alt</kbd> <kbd>s</kbd>                                | focus sessions               |
| <kbd>j</kbd> / <kbd>k</kbd> or <kbd>↑</kbd> / <kbd>↓</kbd> | move or scroll focused pane  |
| <kbd>gg</kbd> / <kbd>G</kbd>                               | top / bottom                 |
| <kbd>[</kbd> / <kbd>]</kbd>                                | previous / next user message |
| <kbd>ctrl/⌘</kbd> <kbd>o</kbd>                             | new session                  |
| <kbd>ctrl/⌘</kbd> <kbd>alt</kbd> <kbd>o</kbd>              | temporary chat               |
| <kbd>ctrl/⌘</kbd> <kbd>1–9</kbd>                           | switch session               |
| <kbd>ctrl/⌘</kbd> <kbd>^</kbd>                             | previous session             |
| <kbd>ctrl/⌘</kbd> <kbd>r</kbd>                             | session picker               |
| <kbd>ctrl/⌘</kbd> <kbd>b</kbd>                             | toggle session sidebar       |
| <kbd>ctrl/⌘</kbd> <kbd>/</kbd>                             | workspace picker             |
| <kbd>ctrl/⌘</kbd> <kbd>g</kbd>                             | toggle workspace             |
| <kbd>ctrl/⌘</kbd> <kbd>l</kbd>                             | model picker                 |
| <kbd>ctrl/⌘</kbd> <kbd>p</kbd>                             | cycle favorite model         |
| <kbd>ctrl/⌘</kbd> <kbd>shift</kbd> <kbd>p</kbd>            | cycle favorite model back    |
| <kbd>alt</kbd> <kbd>t</kbd>                                | cycle thinking level         |
| <kbd>alt</kbd> <kbd>shift</kbd> <kbd>t</kbd>               | cycle thinking back          |
| <kbd>ctrl/⌘</kbd> <kbd>alt</kbd> <kbd>t</kbd>              | toggle thinking blocks       |
| <kbd>alt</kbd> <kbd>m</kbd>                                | toggle minimal mode          |
| <kbd>alt</kbd> <kbd>o</kbd>                                | toggle tool output           |
| <kbd>/</kbd>                                               | slash commands               |
| <kbd>@</kbd>                                               | file picker                  |
| <kbd>alt</kbd> <kbd>enter</kbd>                            | queue follow-up              |
| <kbd>alt</kbd> <kbd>↑</kbd>                                | restore queued text          |

## license

mit
