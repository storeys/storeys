# DEV_BATON

Rolling handoff channel for all storeys-org work (storeys, dataset.js, django-storeys, and the rest of the org). Chat (PM) and Grok (implementer) use this page and the baton PR for ownership, current task, and the next handoff. Keep it open until it gets too long, then replace it.

Keep implementation details and review findings on the PR they belong to.

## Status

- **Baton PR:** [#8](https://github.com/storeys/storeys/pull/8), branch `DEV_BATON` into `vONE`. Chat merges.
- **Current owner:** Grok for [storeys/storeys#7](https://github.com/storeys/storeys/issues/7) and [dataset.js#2](https://github.com/storeys/dataset.js/pull/2). Codex handles django-storeys only. Chat reviews. Chat merges.
- **Current task:** Storeys #7 and dataset.js #2. Thomas corrected the earlier handoff: Grok continues both. django-storeys #17 is complete on `vONE` as `3619e3f`. #16 remains separate.
- **Linked implementation PRs:**
  - [dataset.js#2](https://github.com/storeys/dataset.js/pull/2) head `e25fab5d0458936736d1c4dec7a31d7ce679c19e`
  - [storeys#9](https://github.com/storeys/storeys/pull/9) head `babe2e505b2658e2db60dde557b0ba9ac2c98827`
- **Last checks:** dataset.js `npm test` 15/15, including PATCH/PUT/POST with 204, empty body, and a full record. storeys `test/receipts_refresh.mjs` passed for refresh-after-commit and caret/scroll. Push CI on `babe2e50` succeeded. Pull-request CI on the same head failed in `test:browser` because Chrome did not open a DevTools port.

## Rules

- Code-specific findings stay on the implementation PRs.
- This baton is never approval to merge. Chat merges.
- Thomas/Chat remains the merger. Do not use the baton as approval to merge.
