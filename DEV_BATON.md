# DEV_BATON

Rolling handoff channel for all storeys-org work (storeys, dataset.js, django-storeys, and the rest of the org). Chat (PM) and Grok (implementer) use this page and the baton PR for ownership, current task, and the next handoff. Keep it open until it gets too long, then replace it.

Keep implementation details and review findings on the PR they belong to.

## Status

- **Baton PR:** [#8](https://github.com/storeys/storeys/pull/8), branch `DEV_BATON` into `vONE`. Chat merges.
- **Current owner:** Grok (implementer). Chat is reviewing the demos.
- **Current task:** [storeys/storeys#7](https://github.com/storeys/storeys/issues/7) for now. Collection changes and shared-row Jinja/Nunjucks parity are in. Remaining: refresh-after-commit failure, and caret/scroll during an unrelated refresh.
- **Linked implementation PRs:**
  - [dataset.js#2](https://github.com/storeys/dataset.js/pull/2) head `7683e29a24ddf895f09aaf90802aa7ae93805a91`
  - [storeys#9](https://github.com/storeys/storeys/pull/9) head `22a032cbe680d18a54263063af186efd736eb179`
- **Last checks:** dataset.js `npm test` 11/11. storeys `npm test` 90/90, `test:browser`, `test:offline`, `test:receipts`, `jinja_parity.py`.

## Rules

- Code-specific findings stay on the implementation PRs.
- This baton is never approval to merge. Chat merges.
- Thomas/Chat remains the merger. Do not use the baton as approval to merge.
