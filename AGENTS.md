# Project Instructions — lamp (`webpage-v2`)

## Authoritative Vision & Clean-Room Guardrail (turn-1 non-negotiables)
- Read `/root/Knowledge/Projects/lamp/Vision.md` (and the local `Vision.md` copy when present; note `Vision.md` is gitignored so fresh clones/worktrees read the `/root/Knowledge/` canonical copy) before planning, coding, or reviewing.
- **CLEAN-01:** Never read or reference any file under `/root/pi-projects/lamp-v1/web`.
- **NAME-01 / ENV-01:** Never hardcode any brand name (`HAVN`, `HVILE`, `LAZYLAMP`, `ATELIER`) in source files, tests, DB migrations, or container names.
- Never force layout with magic fixed dimensions, mask horizontal overflow, or fake a first-fold fit below `lg:`.
- Never claim a UI/UX task is complete from `curl`, raw HTML/regex, or unit tests alone; real Chromium evidence is mandatory.
- Never load `.jpg`/`.png` screenshots into the primary context; `reviewer`/`alt-reviewer` grades them, never `worker` or yourself.
- `build`/`plan` own Vision alignment, planning, commits, and user reporting. Subagents cannot ask the user or commit. `reviewer` (or `alt-reviewer` when Claude wrote the code) audits every diff before commit/completion. Never use `GPT-6.1 Terra`.
- Global engineering rules still apply: `/root/.config/opencode/AGENTS.md`.

## On-demand guides
Read the matching guide before touching that area. Each preserves the original rules verbatim.

| Guide | Read when |
|---|---|
| `docs/agent-guides/01-routing-and-verification.md` | Choosing `worker` vs escalation, exact lint/typecheck/build/test commands, review/commit gates. |
| `docs/agent-guides/02-frontend-css.md` | Any layout/CSS: intrinsic sizing, first fold, `subgrid`, bilingual zero-shift, hover/focus/reduced-motion, media CLS. |
| `docs/agent-guides/03-responsive-mobile.md` | Responsive work: 320px overflow/bounding-box sweep, mobile header parity, header height, containers, touch targets. |
| `docs/agent-guides/04-storefront-rules.md` | Storefront, PDP, header, Hero carousel, i18n/copy, brand fallback, warranty or price display changes. |
| `docs/agent-guides/05-ui-verification.md` | Any UI/UX task: mandatory 5-stage Playwright pipeline, screenshot archive, vision critique, fix ledger. |
| `docs/agent-guides/README.md` | Guide map and maintenance rules. |
