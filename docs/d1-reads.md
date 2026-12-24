# What each query costs in D1

D1 counts every row a query scans, not the rows it returns. The free plan allows 5,000,000 rows read and 100,000 rows written a day **for the whole Cloudflare account**, reset at 00:00 UTC. Check a change with `npm --prefix qa run reads` (add `-- --base <older checkout>` to compare two versions and every answer they give).

Tables that grow: `ops` and `aliases` (operation identities, never deleted), `history` (180 days, pruned at sign-in), `tasks` (owner decisions, never deleted), `commands` (one row per target; inbox decisions 30 days), `tickets` and `throttle` (cleared at sign-in). Bounded: `source` 17 rows, `gates` at most 29, `runner` 6, `meta` and `rev` 1. There is no schedule in this project: nothing runs unless a page or a runner asks.

## An open, visible page

| Query | Before: every 60 s, and after every sync | Now: every 120 s, and after every sync |
| --- | --- | --- |
| `meta` schema check, `auth` sign-out check | by key, 1–2 rows | same |
| `rev` counters | – | 1 row, decides which parts below are read at all |
| **`ops`: active reservations** | **the whole table, however old** | only open rows (`open_ops`), only after `ops` changed or a lease ran out |
| `ops`: latest 40 | 40, by index | same, only after `ops` changed |
| `history`: latest 120 | 120 | only events newer than the last one shown |
| `tasks`: 250 for the queue | the whole table, twice (scan and sort) | at most 250 (`task_order`), only after a decision |
| `commands` | the whole table, twice | same, only after an action |
| `source`, `gates`, `runner` | 17 + holds + runners | same, only after they changed |
| `sync` of one due source (radar and inbox 5 min, engines 15 min, sites 60 min) | about 6, by key | about 8 (each of its two writes also moves the counter) |

## Runners (`/api/coordinate`), unchanged

Every statement is a lookup by primary key, request ID or resource index, whatever the table size: heartbeat 3 rows, reserve 21, begin 10, finish 7 (one more than before, for the counter), status 2. Nothing here is cached. The adapters contain no timer or retry loop; how often an engine calls is decided in the engine.

## Owner actions

Hold, resolve, decide, preview, execute: by key, a handful of rows. `queue` looks for the same suggestion by `task_key` (it scanned `tasks`). Reconciling an ambiguous action scans `commands` once. Sign-in clears expired `auth`, `throttle`, `tickets` and `commands` rows with one pass over each (small tables), and history through its stamp index in steps of 500, at most 5,000.

## The one-time step

`readSaving` in [src/store.js](../src/store.js) adds three indexes, the one-row table `rev` and 18 triggers in one transaction, the first time the owner's page finds no counters. It changes no existing row or column, leaves `meta.schema` at `1` so an earlier release still runs on the database, and costs one pass over `ops` and four over `tasks`. If it is refused (for example the day's write quota is spent) the page keeps its full reads and tries again ten minutes later. Do not drop `rev` while its triggers exist: every write would fail. Remove the triggers first.

After restoring an older copy of the database, reload open pages once: they remember counters from the newer copy.
