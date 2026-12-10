<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

## Elnope Harness Conventions

### Identity and language

- The Windows Electron app is **Elnope Harness** with app ID `com.elnope.harness` (`electron-builder.yml`). Keep internal SDK and plugin identifiers compatible.
- Write new user-facing labels in natural Vietnamese. Knowledge Graph extraction defaults to Vietnamese through `graph.extractionLanguage: "vi"`. Mistakes analysis also generates Vietnamese text. Preserve LaTeX and retain English equivalents in Graph aliases.

### Windows verification

- Tests (PowerShell) — `$env:NODE_ENV="test"; node --import tsx --test --test-concurrency=1 --test-reporter=spec <files>`. The `npm test` script uses POSIX environment syntax. On full-suite runs, exclude only the known Windows symlink test if it still fails with `EPERM`.
- Typecheck — `node .\node_modules\typescript\bin\tsc --noEmit --incremental false`.
- Lint and hygiene — `npx eslint .` and `git diff --check`.

### Data safety and Electron packaging

- Treat live `data/` and `profile/` directories as read-only during tests and smoke checks. Use temporary copies for write-flow smoke tests. Verify that SHA-256 hashes of the live directories match before and after read-only smoke checks.
- Keep secrets, `.env` files, live `data/` and `profile/`, and local build artifacts out of Git.
- Confirm that no `Elnope Harness.exe` process is running before replacing `win-unpacked`. Close smoke-test processes and clean up temporary build, staging, and test directories after verification.

### Custom feature map

- **Vietnamese Graph extraction** — `src/core/settings.ts` sets the default. `src/agent/subagents/extraction.ts` owns session and notes extraction and the identity auditor.
- **Store caching and transcript windowing** — `src/store/file-cache.ts` provides the `(mtimeMs, size)` cache used by `src/store/graph.ts` and `src/store/chats.ts`. `components/chat.tsx` windows the transcript in 20-row pages using `components/transcript-rows.ts`.
- **Fast PDF and Markdown ingestion** — `app/api/graph/import/route.ts` and `src/agent/subagents/extraction.ts` handle notes import and bounded chunk extraction. `src/agent/subagents/pdf-ops.ts`, `src/agent/subagents/pdf-markdown.ts`, and `src/agent/subagents/pdf-reader.ts` handle PDF conversion, reading, and caching. `src/agent/tools/read.ts` provides bounded Markdown excerpts and outlines.
- **Study Modes and pedagogy** — `src/core/settings.ts`, `components/study-mode-control.tsx`, `src/agent/prompt-segments.ts`, and `src/agent/tools/practice.ts` cover `fast`, `balanced`, `deep`, Faded Worked Examples, Transfer Mastery, and Interleaved Practice. Scope and anti-tangent rules also live in `src/agent/prompts/teacher/10-planning.md` and `src/agent/prompts/teacher/20-teaching.md`.
- **Ghi vào vở** — `src/core/notebook-notes.ts` parses and compiles session notes. `components/notebook-note-card.tsx` and `components/chat.tsx` handle collapsed notes and session Markdown export.
- **Môn học and Subject Graph Sync** — `src/store/subjects.ts` and `components/subject-workspace.tsx` own Subjects. `src/server/graph.ts` derives Subject provenance, and `src/server/subject-graph-sync.ts` coordinates incremental sync and reconciliation through `src/agent/subagents/extraction.ts`.
- **Sổ lỗi** — `app/mistakes/page.tsx` exposes `/mistakes`. `src/store/mistakes.ts` persists records, and `src/agent/subagents/mistakes.ts` analyzes learner mistakes in Vietnamese.
- **30-day Chat Trash, smart auto-extraction, and Subject memory** — `src/store/chats.ts` and `src/server/chats.ts` manage Trash and expiration. `src/server/turn-service.ts` schedules background extraction. `src/server/subject-memory.ts` builds cross-session context for the Prober and Planner.
- **Automatic ZIP Backup and Safe Restore** — `src/server/backup.ts` owns snapshots and restore. `src/server/backup-runtime.ts` schedules backups, `app/api/backup/` exposes the endpoints, and `components/settings/backup-settings.tsx` owns the settings UI.

### Git remote safety

- Verify the push URL before pushing. Push only to `minminmin-gmnh1310/learnharness-vietnamese` (remote `vietnamese`). Never push to upstream `amosblomqvist/learnharness`.
