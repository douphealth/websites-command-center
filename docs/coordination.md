# Shared coordination: onboarding checklist

The hub does not replace any engine's own safety checks, backups, rate budgets, manual approval or rollback. The dashboard reads six repositories but cannot intercept independent processes. A scheduler toggle is **not** a distributed lock. A heartbeat is **not** proof that every write path is guarded. Do not enable additional live writers on the strength of the dashboard alone.

## What already exists between the engines

Before installing any hub client, use **Coordination → Conflict radar**. It shows, from GitHub alone, which WordPress writers run now, which writer runs overlapped, and who writes to ACE's shared page-lock store (`amazon-optimization@ace-locks`). ACE's writers already refuse a live save without that lock. AEO joins the same store only when its `AEO_LOCKS_URL` and `AEO_LOCKS_TOKEN` secrets are set, and blocks on a held page only when `AEO_SHARED_LOCKS` is `enforce`. Turning that on is the highest-value step for simultaneous AEO and ACE runs. The engines own those settings; the hub only reports them.

## Per-engine rollout

| Runner key | Repository | Before enabling any guarded operations |
| --- | --- | --- |
| `index` | index-engine | Check both Windows and hosted entry points. Keep `engine/sharedlocks.py`. Wrap recovery saves at `engine/wp.py`; keep Inspection, Bing and IndexNow quota checks at their own outbound boundaries. Do not run both schedulers independently. |
| `aeo` | aeo-optimization | Keep `aeo/sharedlocks.py` and native ownership rules. Require the conditional client at every `aeo/wp.py` save for content, metadata or internal links, including tick, retry, manual and rollback paths. Hand affiliate changes to ACE. |
| `ace` | amazon-optimization | Preserve `ace/locks.py`, breaker and editorial holds. Guard every `ace/wp.py` save for affiliate links, product boxes or affiliate compliance. A compliance exception must not bypass another active post writer. |
| `links` | backlink-command-center | Heartbeat only. Keep existing sending safeguards, recipient-level deduplication, campaign approvals and quotas in LinkForge. No email, contact form or site mutation capability is granted here. |
| `growth` | growthpilot-ai | Heartbeat only. Keep channel permissions, campaign deduplication, budgets and outbound decisions in the native service. Do not infer publication rights from a runner token. |
| `hermes` | alexios-hermes-control-plane | Heartbeat only. Keep the operator gateway and Temporal approvals intact. Route proposed content to the owner rather than creating a second writer. |

**First deployment:** leave runner credentials unset until all source-side entry points are inventoried. For staging use a separate Pages project and D1 database, no live destinations, and distinct random secrets of at least 32 characters per engine. Set the server-only encrypted `WCC_RUNNER_KEYS` to a JSON object mapping runner IDs to those secrets. Give each process only its own secret, never the owner's key or another runner's key. Never send tokens through URL parameters, public workflows or the dashboard. Rotate a runner key to deny new requests. A previously authorized attempt may still require reconciliation.

**An engine key alone only permits observation.** The optional production setting `WCC_ENROLLMENT` is a separate, explicit list of permitted site and scope pairs, intersected with static ownership. Unset, invalid, missing, wildcard and wrong-owner entries grant nothing. Rechecked at begin; removing a permission does not prevent completion or reconciliation of an already authorized attempt. Use a staging project with no live destination. Example staging-only permissions for the same synthetic race used in QA:

```json
{"aeo":{"gearuptofit.com":["content"]},"ace":{"gearuptofit.com":["product_boxes"]}}
```

These settings **do not** install a writer, grant a WordPress password, or verify participation. The enrollment view shows policy, not production coverage. Do not list a production scope until all entry points and the destination guard for that scope have been verified.

### Preserve one authority

- The incumbent ACE/AEO shared-lock system remains authoritative for existing writers. This hub is an additional fail-closed admission check for enrolled clients, never an alternate permission to bypass that system. If both are used, acquire in a fixed order (native lock, then hub guard), abort when either denies or is unknown, and use only the authoritative destination's fence namespace. Never compare unrelated counters as though they shared an epoch. Existing WordPress endpoints do not gain fencing by receiving an extra field.
- Check [AEO ownership v3](https://github.com/douphealth/aeo-optimization/blob/main/contracts/ownership.yaml) and the read-only `python -m aeo locks-check` report. AEO's `affiliate_rel` maps to ACE's `affiliate_compliance`; keep it off the AEO path, even if AEO runs in observe mode or another scope is enrolled. Do not relabel an affiliate operation as general content. This remains an owner decision outside the hub.
- Index Engine's PC/hosted D1 lease controls **runner identity**, not shared WordPress write authority. Preserve it and the resource claims separately. Inspection, Bing and IndexNow budgets are distinct. Index Engine alone can obtain these hub grants. Check native ACE submissions and GrowthPilot reciprocal claim support before activating any additional submitter. Do not turn on LinkForge Bing to fill a missing feed.
- A pause command marked requested, sending or unknown is not a verified pause. A workflow read-back only verifies GitHub's workflow state. It cannot stop a running process, another wake-up trigger or a manual invocation through a different path. An accepted CI retry is not a completed run.

The Node and Python clients are [guard.mjs](../adapters/guard.mjs) and [guard.py](../adapters/guard.py). Both require an exact HTTPS origin, prohibit redirects, time out and fail closed. For an isolated fixture see the two-client race in [control.test.mjs](../test/control.test.mjs), [guard_python.py](../test/guard_python.py) and the [D1 runtime test](../qa/runtime.mjs).

## Wire contract

Server-to-server `POST /api/coordinate`, JSON, `X-WCC-Engine: <id>`, `Authorization: Bearer <per-engine-secret>`. No browser Origin. The owner endpoint and its cookies are not accepted as runner credentials. A 403 is an invalid owner, 409 a conflict, 423 a hold. Any error or timeout means **do not write**.

1. `heartbeat`: send version and mode `observe` or `guarded`. The workspace labels the last 15 minutes. A heartbeat never grants permission. Install an observer first.
2. Run native ownership, approval, quotas and read-backup checks. Resolve the real canonical permalink **and stable post ID** at the authoritative source. Aliases for the same ID under a site share one lock across all WordPress scopes. Known URL-to-ID conflicts block. Tracking params, www, HTTP and trailing slash variants normalize; ambiguous query URLs are rejected. An unresolved ID is never accepted for a post change.
3. `reserve`: send a new UUIDv4 `requestId`, registered `site`, `url`, `postId`, `scope` and lowercase SHA-256 `revision` of the complete current mutation-relevant representation, including the native revision token. D1 atomically checks holds, ownership, prior work and uniqueness. Returns a monotonic integer `fence` and 120-second `leaseUntil` (Unix seconds). Durably journal the ID, fence and expected state privately. Identical retries of the same *active* reservation cannot issue a second grant. Index-only inspection, Bing and IndexNow use their own scope + normalized URL keys. A verified identical revision is suppressed for 24 hours within the same quota scope.
4. Re-read just before committing. Identity, native approval and revision must still match. If not, report `finish` with `outcome: aborted` before begin. Never change a target or payload under an existing request ID.
5. `begin`: send `requestId`, `fence`, `currentRevision`. At most one successful transition returns `permission: one-conditional-attempt`. **No retry on timeout.** The post now stays blocked until verified or independently reconciled. A stale claim cannot start; a paused site or engine cannot begin even if it reserved earlier.
6. Only a **destination-enforced conditional operation** may proceed. The receiver must atomically reject changed revisions, expired authorizations, duplicate request IDs or fences not greater than its recorded fence, and store the accepted fence with the effect. Do not replace this with GET → ordinary POST. A stock unguarded WordPress REST save is insufficient. If the destination cannot do compare-and-set, stay in observe mode. Before any external submission keep native provider idempotency, rate limits and approval requirements.
7. Verify independently with a new read. `finish` requires `requestId`, `fence`, `outcome: verified` and a lowercase SHA-256 `proof` of that read-back. An independently verified no-op may use `unchanged`. Ambiguous responses use `uncertain`. Missing finish leaves committing work blocked; losing a network response is never permission to repeat the effect. `status` with the same ID and fence is read-only, not a new grant.

## Before live use

- In staging, race two separate processes using different aliases and the same post ID across engine scopes. Require one grant, one explicit hold, one conditional save, one read-back, and no duplicate effect after replay.
- Force a revision change after reserve **and** immediately after begin. The first is blocked by the hub or client, the second by the destination. Kill the worker during its save; a different worker must still be denied. Test late requests, holds at each level, expired claims, cache reuse, source 403/429 and loss of D1.
- Prove all manual, scheduled, rollback, standby and retry paths participate. Remove any silent fallback to a local-only lock. Keep non-conditional destinations read-only. Only then activate one carefully scoped writer and observe its journal before adding another.
- After a crash, stop the original worker and all delayed retries first. Independently inspect the target, its highest fence, revisions and journal. In Coordination, an uncertain operation or a committing operation beyond its reservation deadline can be reconciled using stop confirmation and a SHA-256 read-back proof. If the outcome is unclear, leave it held. A hub pause does not recall a permit already sent or stop an external scheduler.
