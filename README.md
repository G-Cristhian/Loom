# Loom

AI Agent Factory: build, configure, and deploy AI agents for your coding projects, academic work, and general tasks

New agent opens a template picker, then one page where you configure the agent and see its card as you type.
The Agent Library searches and filters saved agents. Open one to view its profile, edit it, export it, or delete it.
The New Project button is a placeholder.

Agents are saved as readable files in one folder per agent under Electron's
app data directory: `~/.config/Loom/agents/` on Linux,
`~/Library/Application Support/Loom/agents/` on macOS, and
`%APPDATA%/Loom/agents/` on Windows. API keys go to the system keychain
through `secret-tool` on Linux or `security` on macOS. Saving without a key
also works when a keychain is unavailable.

## Requirements

- Node.js `^20.19.0 || >=22.12.0` and npm.
- A desktop session to open the Electron window.

## Run

```sh
npm install
npm run app
```

The app builds before opening. Use the sidebar's Auto, Light, and Dark controls
to choose a theme. Light is the default, and the choice is saved locally.

## Develop with live reload

```sh
npm run dev
```

Quit any open Loom window first. Interface changes in `ui/` appear as you save.
Changes in `src/` recompile and restart the app, which stops any running sessions.
It uses the same saved data as `npm run app`.

## Check

```sh
npm run typecheck
npm run format:check
npm test
npm run build
```

Run `npm run format` to format the code with Prettier.

Electron's entry and desktop lifecycle live in `src/`. The React renderer
lives in `ui/`, and all UI wording lives in `src/strings.ts`. Builds go to `dist/`.
