# DEV_BATON

Rolling handoff channel for all storeys-org work (storeys, dataset.js, django-storeys, and the rest of the org). Chat (PM) and Grok (implementer) use this page and the baton PR for ownership, current task, and the next handoff. Keep it open until it gets too long, then replace it.

Keep implementation details and review findings on the PR they belong to.

## Status

- **Baton PR:** [#8](https://github.com/storeys/storeys/pull/8), branch `DEV_BATON` into `vONE`. Chat merges.
- **Current owner:** Grok (implementer) for Storeys #7 and dataset.js #2. Chat reviews. Chat merges.
- **Current task:** [storeys/storeys#7](https://github.com/storeys/storeys/issues/7) and [dataset.js#2](https://github.com/storeys/dataset.js/pull/2). django-storeys #17 is complete on `vONE` as `3619e3f`. #16 remains separate.
- **Linked implementation PRs:**
  - [dataset.js#2](https://github.com/storeys/dataset.js/pull/2) head `e25fab5d0458936736d1c4dec7a31d7ce679c19e`
  - [storeys#9](https://github.com/storeys/storeys/pull/9) head `babe2e505b2658e2db60dde557b0ba9ac2c98827`
- **Last checks:** dataset.js `npm test` 15/15, including PATCH/PUT/POST with 204, empty body, and a full record. storeys `npm test` 90/90, `test:receipts`, and `test:browser`.

## Client cache

An empty or 204 PATCH used to put response metadata into the dataset cache. dataset.js #2 now keeps the confirmed fields. A missing body refetches the record. If that refetch fails, the previous fields stay and the submitted write is applied on top. Storeys #9 vendors that revision.

## Remaining #7 checks

- Shared loop includes: the list still mounts fragment hosts and fills them from `receipts/row.html`. Nunjucks `{% include %}` does not see a loop variable. Independent `row.html` matches Jinja and Nunjucks.
- Reload of client routes `/receipts/` and `/receipts/1/`: Back and Forward work in the running app, including the note dialog. A hard reload of those URLs on `python3 -m http.server` returns 404 because that server has no fallback to `example/index.html`.
- `form=` controls are collected by Storeys. The receipts editor keeps one valid form in the row.
- Native `data-server` opt-outs still pass the unit tests.
- Closing and reopening Splits, then saving, posted one batch.

## Rules

- Code-specific findings stay on the implementation PRs.
- This baton is never approval to merge. Chat merges.
- Thomas/Chat remains the merger. Do not use the baton as approval to merge.
