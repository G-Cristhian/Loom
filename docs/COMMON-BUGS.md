# Common bugs in Loom

Mistakes we have already made and how to avoid repeating them. Read the checklist before writing code and again before committing.

Last updated: 2026-12-28

## Quick checklist

- [ ] Do two quick saves, clicks or events in a row leave the right result?
- [ ] If a read fails, do we avoid saving over the good data?
- [ ] If cleanup or a side task fails, does the main action still count as done?
- [ ] Is every file, reply, list and wait limited in size or time?
- [ ] Is text from users, files or models escaped before it goes into a prompt?
- [ ] Does it work on Windows, including paths and file permissions?
- [ ] Do loading, empty and error each show the right message, once?
- [ ] Does keyboard focus stay somewhere sensible after the action?
- [ ] Does every setting on screen actually do something?
- [ ] Did we look at the page in light, dark and narrow widths?

## Saving and files

### Overlapping saves lose changes

- **What happened:** two quick changes to a project's agents each started from the same old copy, so one could undo the other.
- **Do this:** put saves to the same item in a queue, and start each one from the last saved result. File stores use `queued()` in `src/safe-directory.ts`.
- **Seen in:** `5fa355a`

### A failed read treated as empty data

- **What happened:** when settings could not be read, the app carried on with defaults. Saving after a failed read can wipe good data.
- **Do this:** keep "missing" and "could not be read" separate. Never save after a failed read.
- **Seen in:** `81c2260`, `06b9d63`

### A cleanup failure reported as a failed action

- **What happened:** an agent was already deleted, but the app reported an error because removing the leftover folder failed.
- **Do this:** once the main change is saved, treat cleanup and history as best effort. Clear leftovers at the next start.
- **Seen in:** `355513a`, `8ad40ff`, `1a71f45`

### Writing through links or into protected files

- **What happened:** output could be written through a hard link into Loom's own data.
- **Do this:** check the real target just before writing, and refuse links and Loom's data folder.
- **Seen in:** `15ae264`, `f258204`, `7454b8a`

## Timing and shutdown

### Old results arriving late

- **What happened:** a slow answer for an old folder, login or schedule replaced the current one.
- **Do this:** when a result arrives, check that it still belongs to the current item. Ignore it if not.
- **Seen in:** `f89006c`, `cab9ca5`, `94b4abc`

### Stop or quit in the middle of work

- **What happened:** work kept going, or was recorded wrongly, when the user stopped it during setup.
- **Do this:** check for a stop after every `await`, and test stopping before, during and after the work.
- **Seen in:** `7bb36a3`, `6a67938`, `2f7b2bc`

### One failure stopping everything

- **What happened:** one bad schedule could stop the scheduler from running the others.
- **Do this:** handle errors for each item, not once around the whole loop.
- **Seen in:** `09ec602`, `ac07934`

## Limits and input

### No limit on size or time

- **What happened:** large files, endless responses and stuck folders could hang the app.
- **Do this:** set a limit before reading, count bytes as they arrive, and give every outside call a timeout.
- **Seen in:** `66c6439`, `2f7b2bc`, `f8807f3`

### Cutting text in the wrong place

- **What happened:** shortening text split an emoji in half, or counted characters where the limit was in bytes.
- **Do this:** cut by whole characters, and check bytes when the limit is in bytes.
- **Seen in:** `4adb5dd`, `b2d7d51`, `4d747c9`

### Text that breaks out of its section

- **What happened:** a project name could add its own Markdown heading, and saved text could close its own prompt block.
- **Do this:** use `escapeHarnessBody` or `escapeBlockBody` from `src/agents/harness-config.ts` for anything placed in a prompt.
- **Seen in:** `587dd8f`, `ec62975`

### Trusting saved or imported data

- **What happened:** hand-edited files, old versions and imports had missing or wrong fields.
- **Do this:** validate on load, fill in new fields with defaults, and skip only the bad item.
- **Seen in:** `81c2260`, `8ad40ff`, `6034852`

## Screens

### Settings that look active but do nothing

- **What happened:** built-in tools and skills could be turned on, but never reached the agent. Test prompt looked real but only echoed.
- **Do this:** follow each setting from the screen to the model before calling it done. If it isn't connected, say so on screen.
- **Seen in:** harness review, 2026-12-28 (fixed the same day)

### Text that goes out of date

- **What happened:** the Knowledge base page said search was coming after search already worked.
- **Do this:** when a feature ships, search `src/strings.ts` and `README.md` for "later", "placeholder" and "simulated".
- **Seen in:** harness review, 2026-12-28 (fixed the same day)

### Wrong or repeated error messages

- **What happened:** the same load error appeared twice, or a failed load looked like an empty list.
- **Do this:** handle loading, error and empty as separate states, and choose one place to show each error.
- **Seen in:** `65815a2`, `5fa355a`

### False "unsaved changes" warnings

- **What happened:** forms warned about leaving when nothing had really changed.
- **Do this:** compare with the starting values, not with "was anything touched". Test changing a field and changing it back.
- **Seen in:** `81c2260`, `021d723`

### Losing keyboard focus

- **What happened:** focus disappeared after a button was disabled or removed.
- **Do this:** decide where focus goes after each action and test it.
- **Seen in:** `45881f4`, `6a67938`, `8b96708`

### Layout that collapses

- **What happened:** cover choices shrank to thin lines, and list columns didn't line up.
- **Do this:** set row sizes in scrolling grids (`grid-auto-rows: max-content`), use fixed widths for shared columns, and check in Edge.
- **Seen in:** agents redesign, 2026-12-28

## Windows and tests

### Assuming Linux

- **What happened:** Loom looked for `claude` instead of `claude.exe`, so it said Claude was not installed. Also, many tests fail on Windows because they create symlinks, check Linux file permissions or expect `/` in paths.
- **Do this:** try each feature in the desktop app on Windows, not only in tests with stand-ins. Use `path.join`, avoid checking permission numbers on Windows, and skip symlink tests where Windows blocks them.
- **Seen in:** live test and Windows test run, 2026-12-28 (Claude lookup fixed, tests not fixed yet)

### Blaming a new change for an old failure

- **What happened:** 183 of the 185 failing tests already failed before the redesign.
- **Do this:** compare with a run from before the change. Rerun new failures alone, since some only time out when the computer is busy.
- **Seen in:** agents redesign, 2026-12-28

## Adding a bug

Add a bug when it has happened twice, or once if it lost data or was hard to find. If it fits an entry above, add its commit there instead.

```md
### Short name

- **What happened:** what went wrong, in one sentence.
- **Do this:** the habit or helper that prevents it.
- **Seen in:** commit or date
```
