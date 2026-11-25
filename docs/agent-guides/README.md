# Agent Guides

Lean, on-demand extracts from the root [`AGENTS.md`](../../AGENTS.md). The root file keeps the turn-1 non-negotiables plus this index; the detail lives here so it loads only when relevant.

| Guide | Read when |
|---|---|
| [`01-routing-and-verification.md`](01-routing-and-verification.md) | Choosing `worker` vs escalation, exact lint/typecheck/build/test commands, review and commit gates. |
| [`02-frontend-css.md`](02-frontend-css.md) | Any layout/CSS: intrinsic sizing, first fold, `subgrid`, bilingual zero-shift, hover/focus/reduced-motion, media CLS. |
| [`03-responsive-mobile.md`](03-responsive-mobile.md) | Responsive work: 320px overflow/bounding-box sweep, mobile header parity, header height, containers, touch targets. |
| [`04-storefront-rules.md`](04-storefront-rules.md) | Storefront, PDP, header, Hero carousel, i18n/copy, brand fallback, warranty or price display changes. |
| [`05-ui-verification.md`](05-ui-verification.md) | Any UI/UX task: mandatory 5-stage Playwright pipeline, screenshot archive, vision critique, fix ledger. |

**Maintenance:** when a rule changes, update the relevant guide and the root index in the same change. Never delete a rule — move it into the correct guide.
