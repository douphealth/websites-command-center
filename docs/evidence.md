# Reading the evidence

All reports for one website are fetched from the same AEO commit. A sync pins AEO main first; when sufficiently fresh it reuses that commit across properties. Source URLs in the detail view retain the SHA. Independent caches can have different revisions; the dashboard aligns measurement windows, not fetch times.

| Signal | Evidence and limits |
| --- | --- |
| Search demand | `data/search/<domain>/meta.json` must identify the property and 28-day date range. `gsc_daily.csv` must have one valid row per day: duplicate, absent, malformed or impossible counts suppress that window. CTR is summed clicks / summed impressions. Mean position is impression weighted. |
| Portfolio comparisons | Only fresh, complete core properties with the same latest eligible end date. A missing prior for any included site suppresses the comparative total. No source older than 24 hours in the cache or with a failed refresh contributes to the current totals. Reports dated more than seven days ago or in the future are not fresh. |
| Page/query signals | `gsc_pages.csv`, `gsc_queries.csv` and `gsc_queries_prior.csv`. The detail drawer lists the eight highest-impression unique canonical page + query pairs. Prior rows require identical pairs and an adjacent verified metadata window. Missing or privacy-suppressed rows are not zero. Query exports do not necessarily sum to property totals. |
| Index coverage | `data/indexation/<domain>.json`: reported indexed / inspected URLs, not a Google-wide count. Inspection, discovery and crawl evidence are different stages; a submission is never recorded as a successful index result. |
| AI and answer engines | `data/geo/<domain>.json`: GA4 AI referral sessions need a measured, non-stale source and valid 28-day window. These visits are not AI citations. A direct citation count requires separate tracker evidence. No paid answer provider is called. Heuristic GEO findings are review suggestions only. |
| Overlap | `data/coord/report/<domain>.json` compares reports from siblings. A shared inspection or two edits in a short interval do not prove duplicate spending or lost changes. Missing feeds limit detection. |
| Links and revenue | Only selected operational counts and feed status. A link is not a conversion; a click is not an earning. No projected revenue, ranking guarantee or claimed uplift. |

## How a suggestion enters review

1. Fresh inspection coverage below 50% routes that property to discovery and canonical checks, not snippet work. Unknown, crawled or discovered examples are ordered using available inlinks, not assumed business value.
2. A complete current 28-day property with an eligible page (≥75 impressions, CTR below 1.5%, mean position 3–18) can produce a search review. Priority is a bounded logarithm of impressions plus a small bonus for recent index evidence. Absence of index proof changes the next step to confirming index status.
3. Recently reported, open GEO audit actions can propose a lower-priority answer-quality review. Check claims and original evidence; do not mass-produce summaries or structured data.
4. Sort by deterministic priority and show at most one top decision per property on Overview. Scores are triage rules, not ML probabilities. The full queue is URL-deduplicated. Selecting a suggestion saves the source revision, stated reason, matched query if reported, site baseline and inspection coverage.
5. Before acting, confirm real URL ownership, current content and intent in the source engine. Use its native owner, backup, approval, validation and rollback rules. A queue decision cannot start a publisher. Mark work complete only after verifying it separately; record a concise outcome without credentials.
6. Revisit after non-overlapping 7- and 28-day windows. Compare clicks, impressions, CTR, matched query positions and inspected coverage with the same scope. Site baseline and later site totals are observational, not proof of causal impact. Preserve URLs, avoid bulk redirects and keep an unchanged group where possible.

## Missing data

A dash, an unavailable count or “not reporting” means unknown. A numeric zero is retained only when the source explicitly measured zero. Source read failures preserve the last successful snapshot with an error indicator, but exclude it from current aggregates and new decisions. Missing optional feeds do not erase unrelated valid measurements. If the read path stops working, check the exact SHA, schema, public availability and GitHub rate limit before changing any site.
