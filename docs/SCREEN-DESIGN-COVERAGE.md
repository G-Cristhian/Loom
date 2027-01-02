# Loom screen design coverage

Updated 2026-12-31. This inventory follows `ui/src/App.tsx`, the hash router, nested components, and standalone browser/export surfaces. A route alone is not a complete screen checklist.

## Coverage

**Existing** means the dedicated Home/Agents/Projects/Teams redesign is retained. **Reworked** means this pass changes that screen's composition or styling. **Shared** means the screen uses the existing redesigned form, card, editor, or dialog system; it has not received a separate composition redesign.

| Area / entry point | Screens and nested views included | Treatment |
| --- | --- | --- |
| App shell | Expanded/collapsed sidebar, saved-item quick lists, top bar (app name, notifications menu, settings, profile), page bar, Create menu, workspace search and results | Existing; quick lists compacted, constrained to one column, restored on saved-item and edit routes |
| Home `#/` | Greeting, attention panels, recent work, active work and empty states | Existing |
| Agents `#/agents` | Library, search/filter views, cards, row menus, import entry | Existing |
| New agent `#/agents/new` | Starting choices, template selection, builder | Existing |
| Agent builder / edit | Identity, backend, harness, skills, memory, tools, preview/test prompt; provider connection panels; cover picker | Existing shared form system |
| Agent detail `#/agents/:id` | Profile, project/team memberships, context files, memory, knowledge base, version history, tests | Existing; auxiliary tests/disclosure styling refreshed |
| Agent transfer | Import review, validation/conflict choices, import result, export selection/status | Shared dialogs; bounded scrolling |
| Projects `#/projects` | Grid/list views, filtering, cards | Existing |
| Project create/edit | Code, Academic, Research, Writing and Other variants; agent picker; context files; live preview | Existing |
| Project detail `#/projects/:id` | Overview, assignments, context files, recent sessions, project editor | Existing; shared editor surface |
| Teams `#/teams` | Cards, member table, type filters | Existing |
| Team create/edit/detail | Type variants, cover, member roles/lead, member cards, add-member dialog, task launcher | Existing |
| Sessions `#/sessions` | Search, tag filters, saved list, recent-conversation overview, live-run count | Reworked |
| Session launcher `#/sessions/new` | Blank, agent preset, project preset; template selection; image attachments | Reworked shared launcher surface |
| Continue `#/sessions/:id/continue` | Continuation source, agent/project selection, deleted-agent and unavailable-source states | Reworked shared launcher surface |
| Session conversation `#/sessions/:id` | Idle, streaming, stopped/failed/held turns, Markdown/source view, tool notices, tags, composer, images, dictation and memory updates | Reworked shared conversation surfaces; controls preserved |
| Session trace | Summary, model/tool/knowledge/helper/judge/guardrail steps, expandable details, live/empty states | Reworked |
| Session editor | Split chat/editor, file tree, dirty-file controls, editor loading/error states | Shared editor; narrow workspace layout |
| Session comparison | Picker/search; `#/sessions/:left/compare/:right`; side-by-side prompts, diff, swap sides, loading/failure | Reworked |
| Session share/export | Share dialog, active-share banner, export format/action controls | Shared dialogs and existing controls |
| Review `#/review` | Queue metrics, matched rules, held response, approve/discard, confirmation, empty/loading/error/retry | Reworked |
| Schedules `#/schedules` | Searchable finder, overview, enabled/paused totals, schedule cards, inline enable switch | Reworked |
| Schedule create/detail | Task/agent/project/template, Interval/Cron/Watch folder tabs, file output, notification, webhook, enabled state | Reworked |
| Schedule runs | Run now, skip next, history, expanded response/error, held-delivery link, delete dialog | Reworked shared automation panels |
| Workflows `#/workflows` | Searchable finder, overview, task/review totals, ordered-agent preview | Reworked |
| Workflow create/detail | Name, steps, agent/project/prompt, reordering, parallel groups, branch conditions, review pauses | Reworked |
| Workflow runs | Run/stop/continue, latest run, paused/held/failed states, step output, expanded history, delete dialog | Reworked shared automation panels |
| Usage `#/usage` | Period controls, estimate notes, totals, agent/project tables, forecast, performance, empty/error | Reworked |
| Files `#/files` | Template library, content search, new/edit forms, expanded draft, delete dialog, empty/error | Reworked; searching preserves an open draft |
| Profile `#/profile` | Identity, session defaults, Auto/Light/Dark theme; storage disclosure; data/agent export; shortcuts; version | Reworked grouped sections with focus-aware section navigation |
| Settings `#/settings` | Browser access; global rule editor; local storage/clear confirmation; Claude/Codex/Gemini connections; CLI overrides | Reworked grouped sections; connection and security behavior retained |
| Browser access details | Enabled/disabled, URLs, sign-in link/QR/expiry, passcode display/rotation confirmation | Shared settings cards/dialogs |
| Browser entry | Passcode sign-in, failed sign-in, desktop-offline/reconnect surface | Reworked branded panel and keyboard focus styles; authentication unchanged |
| Standalone session document | Shared conversation and HTML export, metadata, messages, code, tables, optional trace, narrow/print layouts | Reworked self-contained styles; CSP and escaping unchanged |
| Global fallbacks | Not-found/missing item, resource loading/empty/error, unsaved-change prompt, destructive confirmations | Shared existing cards/dialogs, bounded dialog scrolling |

## Verification record

- TypeScript and production build passed. The combined 17-file UI suite passed 407 tests; the final navigation/review/session check passed 69 tests, including an additional route-scroll regression test.
- UI regression suites cover the redesigned screens and nested session/agent views. New checks cover filtering without losing drafts, section navigation focus, and quick-list visibility.
- Electron sample-data review: Schedules overview/detail, Workflows overview/editor, Review queue/error, Files library/editor, Usage, Profile, Settings, Sessions overview/chat/trace, comparison picker and comparison page. Light and dark themes inspected across representative screens.
- Minimum-size Electron review at 720 x 520: schedule navigation/create form and session overview; sidebar overflow corrected. Desktop workspace scrolling is constrained; compact windows use page scrolling.
- Windows settings tests have nine failures reproduced using the original Settings/App components: CLI path fixtures, symlink permissions, and platform-specific folder labels. These are not redesign regressions.
- Two knowledge-base path display tests also fail with the original App component.
- Shared styling coverage is not a claim that every dialog, every error state, or every real-provider flow has been manually exercised. Real provider sign-in/replies, OS file dialogs, live delivery, browser authentication and exported-document print output require separate integration review.

## Regression review checklist

- [ ] Review every listed surface in both themes at desktop and minimum window sizes.
- [ ] Check keyboard traversal, visible focus, Escape, dialog focus return and section navigation.
- [ ] Exercise loading, empty, unavailable, error and retry states without showing false zero totals.
- [ ] Keep drafts while searching; retain the unsaved-change navigation guard.
- [ ] Check long names, long paths, long output, and tables without horizontal page overflow.
- [ ] Exercise live sessions, workflow review/continue, schedule triggers, and approvals against real services separately from the sample-data preview.

Do not mark an item visually verified solely because it inherits a shared CSS class or passes a DOM test.
