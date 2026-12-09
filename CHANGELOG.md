# Changelog

## 0.2.4 — 2026-12-09

- Sync sessions and word counts between computers with Obsidian Sync. Each computer merges the other's sessions into its own instead of overwriting them, so the daily total adds up writing from both.
- Keep one active session per computer. Another computer's open session appears in history but never receives local credit or is ended locally.
- Merge settings by most recent change and keep every celebrated day. An open session from an older version is taken over by the first upgraded computer.

## 0.2.3 — 2026-12-06

- Add a one-click play/pause button in the status bar to start, pause, and resume writing sessions without opening the controls modal.
- Add a three-state status-bar indicator (active/counting, paused, idle) with distinct icons, dot/ring shapes, and accessible state labels.
- Pause and resume active writing sessions while keeping the same session ID, counts, and pause state across reloads.

## 0.2.2 — 2026-11-10

- End active sessions automatically at the 04:00 local writing-day cutoff. Require a manual start for the next day while preserving prior totals and history.
- Close expired sessions on startup, wake, and before editor transactions, including when a cutoff timer was delayed. Record the actual cutoff time as the session end.

## 0.2.1 — 2026-11-10

- Celebrate reaching the daily goal with a brief status-bar pulse, a message, and a checkmark. Respect Reduce Motion and offer a setting to disable celebrations.
- Celebrate once per writing day, including across sessions, deletion/undo, mode changes, and restarts. Changing the goal or loading existing progress does not trigger a celebration.

## 0.2.0 — 2026-11-10

- Subtract deleted words only when they were credited to the active writing session. Older text and pasted words do not reduce the added-word counter.
- Keep credit through spelling edits, note switches, single-selection cut/paste, editor move-line commands, and undo/redo. Rewriting session words no longer inflates the count.
- Persist word ownership with fingerprints so deletions still subtract correctly after restarts for unchanged notes. Migrate existing totals without recalculating history.
- Add versioned GitHub releases on pushes to main, gated on tests and an isolated Obsidian run. Require desktop Obsidian 1.15 or newer.
- The active writing vault is not changed by the release pipeline.

## 0.1.0 — 2026-11-09

- Manual writing sessions with a live status-bar counter across notes.
- Words added and net change, with paste excluded from writing credit.
- Daily word cue, local 04:00 day boundary, and daily/session history.
- Saved session state and undo/redo accounting through CodeMirror history.
