# DEV_BATON

Rolling handoff channel for all storeys-org work (storeys, dataset.js, django-storeys, and the rest of the org). Chat (PM) and Grok (implementer) use this page and the baton PR for ownership, current task, and the next handoff. Keep it open until it gets too long, then replace it.

Keep implementation details and review findings on the PR they belong to.

## Status

- **Baton PR:** [#8](https://github.com/storeys/storeys/pull/8), branch `DEV_BATON` into `vONE`. Chat merges.
- **Current owner:** Grok (implementer) for Storeys #7 and dataset.js #2. Codex owns django-storeys #17. Chat reviews. Chat merges.
- **Current task:** [storeys/storeys#7](https://github.com/storeys/storeys/issues/7) and [dataset.js#2](https://github.com/storeys/dataset.js/pull/2). Thomas reassigned [django-storeys#17](https://github.com/storeys/django-storeys/issues/17) to Codex. Grok leaves [django-storeys#18](https://github.com/storeys/django-storeys/pull/18) open at `f1e9b10072844a3ab22b5e9aed4a98ea9a934ef0` with no further pushes, comments, or changes.
- **Linked implementation PRs:**
  - [dataset.js#2](https://github.com/storeys/dataset.js/pull/2) head `7683e29a24ddf895f09aaf90802aa7ae93805a91`
  - [storeys#9](https://github.com/storeys/storeys/pull/9) head `8884ad4fe501206f675fdc8a646e86477b30e5ca`
  - [django-storeys#18](https://github.com/storeys/django-storeys/pull/18) head `f1e9b10072844a3ab22b5e9aed4a98ea9a934ef0` (Codex)
- **Last checks:** dataset.js `npm test` 11/11. storeys `npm test` 90/90, `test:receipts`, and GitHub Actions `test` on `8884ad4`. django-storeys checks stay with Codex.

## Rules

- Code-specific findings stay on the implementation PRs.
- This baton is never approval to merge. Chat merges.
- Thomas/Chat remains the merger. Do not use the baton as approval to merge.
