# Reliability standard for background work

Apply this standard when changing asynchronous or scheduled processing, queues, retries, job state, provider side effects, shared quotas, object cleanup, DLQs, or their migrations and deployment. Use the existing architecture unless the task calls for changing it. The required artifact can be a concise review note, PR description, or task report; it need not be a new permanent document.

## 1. Map the workflow before changing it

Identify each externally visible operation and every boundary between request/queue, D1, R2, cron, and providers. For each stage state: durable state and owner; operation identity; side effects; what counts as success; retry/ack decision; and the recovery owner. Specify whether the product permits duplicate logical requests and duplicate external effects. Identify dependencies between optional and required stages.

For each boundary, trace a crash or timeout **before and after** the state change, provider call, enqueue, and acknowledgement. Record the observed durable state, whether the result is known or uncertain, and how the system resumes or stops. Include failures before a job can be claimed, failure to persist the failure itself, lost responses, duplicate/out-of-order messages, and concurrent recovery. Separate Cloudflare's documented guarantees from application invariants and unverified assumptions. Check current provider docs for behavior and limits.

## 2. Establish and enforce invariants

For each applicable invariant, state its mechanism and the evidence that checks it:

- **Durable intent:** no acknowledged job may rely only on an uncommitted database write or an unconfirmed enqueue. Explain the atomic scope and the recovery path; an outbox is one option, not a cross-service transaction.
- **Identity and duplicates:** define a stable logical operation ID and duplicate policy, including repeated HTTP submissions, queue redelivery, cron redispatch, replay and concurrent requests. Check whether each external API supports idempotency; if not, describe the possible repeated effect and cost.
- **Ownership and fencing:** identify lease acquisition, expiry, loss and renewal. Check ownership atomically at each guarded write and its affected-row result. Re-check the right to start a later side effect when it can have changed, and describe the remaining race if the provider cannot enforce a token. Never claim that a lease alone cancels an in-flight call or guarantees exactly once.
- **Retry and terminal state:** cover transient, permanent, unknown, throttled and quota failures, including claim/persistence failures and outages longer than the retry window. Account for all layers (queue retries, cron and application counters), backoff/jitter, retention, poison work and bounded redispatch. Specify who can retry or inspect a terminal failure.
- **Capacity and security:** bound and measure each external call, response and storage read separately, including preflight/metadata calls; specify concurrency, quota, backlog and ownership limits. Validate URLs and redirects at each relevant boundary; document DNS resolution, redirect and provider-network assumptions instead of claiming complete SSRF protection without evidence.
- **Operation and evolution:** state how failures, oldest eligible work, backlog, DLQ retention, costs and recovery are observed. Define the manual investigation/replay path and behavior during D1 or cron outages. Check deployment and rollback order, migrations, old/new producers and consumers, and existing queued messages.

## 3. Prove the relevant failure paths

Create a failure matrix for the changed workflow. For every applicable boundary list the injected failure or interleaving, expected persisted state, external-call count, ack/retry/DLQ outcome and recovery path. Include a reason for any inapplicable scenario. Use deterministic integration tests with isolated D1/Queues/R2 and controlled providers for the highest-risk paths, including:

1. Commit succeeds but enqueue/response fails; retry a logical request and deliver duplicate messages concurrently.
2. Claim fails before the attempt counter changes; repeated cron runs meet a poison job or a backlog exceeding one recovery batch.
3. A lease expires or a link is deleted during an in-flight step; resume the old worker and check both persisted state and whether a new external call begins.
4. Provider times out after an uncertain side effect; retry limits, quota exhaustion, delayed retry, DLQ storage/replay and long outages behave as designed.
5. Migrations and rolling version changes preserve old data and old messages. For D1, a successful `UPDATE` matching zero rows does not imply the intended transition occurred.

Adapt the matrix to the change; avoid creating tests for unrelated scenarios. Keep regression tests for fixed failures in the repository and run them with relevant integration and existing project checks. Use mocks only for controlled boundaries; run at least one real local queue/storage path where the change crosses those boundaries. Never inject failures into production or trigger billable external calls without authorization. State what local emulation does not prove.

## 4. Review and report

For changes to these boundaries, have a separate agent independently review the final diff and failure matrix when delegation is available and permitted; give it the intended invariants and ask it to find concrete failure scenarios, not to implement the same change. Verify findings against the code, resolve in-scope defects, and report any remaining risk. If an independent review or required test cannot run, say so and do not claim that guarantee was verified.

Report the actual checks and results, residual failure modes, and deployment/migration requirements. A passing test suite or these instructions reduce risk but do not prove reliability.

## Primary references

- [Cloudflare Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) and [batching and retries](https://developers.cloudflare.com/queues/configuration/batching-retries/)
- [Cloudflare D1 `batch()` and zero-row updates](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [AWS Builders' Library: making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
- [Azure: transactional outbox pattern](https://learn.microsoft.com/en-us/azure/architecture/databases/guide/transactional-out-box-cosmos) — an Azure example, not a statement of D1 guarantees.
- [AWS: integrate resilience testing into deployments](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel08-bp03.html)
- [Google SRE: monitoring distributed systems](https://sre.google/sre-book/monitoring-distributed-systems/)
