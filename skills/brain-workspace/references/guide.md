# Brain workspace

Check identity before provisioning, erasing or diagnosing an unexpected read.
Use the [memory guide](../../brain-memory/references/guide.md) for the normal
recall-before-work and durable-facts-after-work loop.

## `whoami`

When recall is unexpectedly empty or a workspace change is planned, call
`whoami({})`. Verify the returned namespace and `space_id` match the project.
A space key is bound to its space. A namespace key needs an explicit space in
client configuration (`X-Brain-Space` on HTTP or `BRAIN_SPACE` on stdio).
To switch namespaces or spaces, run `brain connect` and pick an existing
workspace in the browser handoff. If the workspace is missing from the picker,
create it in the dashboard first, then rerun `brain connect` and pick it.
Verify the identity again before resuming.
If identity fails or the target is unclear, stop any write or erasure.

Sources: brain-mcp/src/server/tools/identity.ts:73,
brain-mcp/src/server/result.ts:313, brain-kit/src/commands/connect.ts:376,
arc-labs-ai/apps/dashboard/app/(sheet)/(connect)/connect/page.tsx:748–786, :818–879.

## `list_spaces`

To inspect the key-visible namespace registry, call `list_spaces({"limit":10})`.
Pass a returned cursor as `cursor` to continue, or supply `ids` as an array
of space IDs to narrow the list. Treat `meta.cross_shard_complete: false` as
partial. This registry can omit spaces provisioned by `create_space`. Use
`whoami` for the bound space and avoid inferring absence from a failed or
empty listing.

Source: brain-mcp/src/server/tools/workspace.ts:112.

## `create_space`

When the intended space is missing and the user wants it provisioned, call
`create_space({})` with the intended connection. Optional `metadata` is an
opaque, write-only string. The call ensures the space addressed by the
credential and client configuration exists. To choose a different workspace,
follow the reconnect steps in [`whoami`](#whoami). Retry the original operation
after provisioning is confirmed. On permission or plan-limit refusal, stop
and report the blocker.

Source: brain-mcp/src/server/tools/workspace.ts:170.

## `space_state`

To check counts and stored bytes, call
`space_state({"space":"<space_id>","view":"state"})` with the ID from
`whoami`. Use `"view":"status"` for the settlement frontier and write
failures. An `unknown` figure is rebuilding. On refusal, report state
unavailable and check the connection and ID before drawing conclusions.

Source: brain-mcp/src/server/tools/workspace.ts:136.

## `delete_space`

For an explicit request to erase a whole workspace, call `whoami({})`, show
the resolved `space_id` to the user, and ask them to confirm that exact
space and irreversible erasure. Stop without calling `delete_space` if
confirmation is missing, if the ID is missing, or if the IDs differ. After
confirmation call `delete_space({"confirm_space_id":"<confirmed space_id>"})`.
The server checks the ID against the credential. A mismatch or an exact-space
refusal deletes nothing. On timeout or any unconfirmed outcome, report that
erasure is unconfirmed and check state before considering another call.
For individual memories, use the memory guide's `forget` section.
Subject-level erasure is outside the MCP surface.

Source: brain-mcp/src/server/tools/workspace.ts:197.

## `capabilities`

Before relying on a deployment limit or extractor tier, call
`capabilities({})`. For request or space quota failures, use the error
guidance below. If the call fails or omits a limit, treat the limit as unknown.

Source: brain-mcp/src/server/tools/identity.ts:95.

## `llm_credential_status`

When diagnosing extraction or a missing provider key, call
`llm_credential_status({})` on HTTP or stdio. The response reports provider
and model when configured and never returns the key. Call
`llm_credential_status({"defaults":true})` for the deployment defaults by
provider. A failed status call
leaves configuration unknown. A missing key needs workspace admin action.

Source: brain-mcp/src/server/tools/identity.ts:115.

## `verify_llm_credential`

When an installed key may be stale, call `verify_llm_credential({})` on
HTTP or stdio. If verification fails, distinguish a temporary broker failure
from a provider rejection and follow the returned retry guidance. Ask the
admin to check the provider configuration on rejection.

Source: brain-mcp/src/server/tools/identity.ts:142.

## `put_llm_credential`

To configure or replace an authorized workspace's key, use stdio only. Call
`put_llm_credential({"provider":"openai","model":"gpt-4o-mini","api_key_env":"OPENAI_API_KEY"})`
with the selected provider (`openai` or `anthropic`), its model and the
variable name. Set the secret in the environment of the client-launched MCP
process. Never paste the key into tool arguments or chat. On HTTP, stop and
use the dashboard's provider settings or a user-controlled stdio connection.
For a missing variable, ask the user to configure it and restart the client.
On provider or deployment refusal, report the error and leave the operation
unconfirmed.

Source: brain-mcp/src/server/tools/identity.ts:166.

## `delete_llm_credential`

To remove a compromised provider key with user confirmation, use stdio only
and call `delete_llm_credential({})`. Removing it blocks writes that require
the provider key until a replacement is configured. On HTTP, stop and use
a user-controlled stdio connection. On refusal, cancellation or timeout,
report removal as unconfirmed and check status.

Source: brain-mcp/src/server/tools/identity.ts:166.

## `create_session`

To attribute writes to a run, call
`create_session({"session_id":123,"title":"Project review"})` with a stable
nonnegative safe integer and optional title. Reusing an ID keeps the existing
session. If creation fails, check the ID and workspace before attributing writes.

Source: brain-mcp/src/server/tools/workspace.ts:26.

## `list_sessions`

To inspect a run, call `list_sessions({"session_id":123})`. To page through
sessions by recent activity, call `list_sessions({"limit":10})` and pass
the returned cursor as `cursor` for the next page. Keep paging arguments out
of the single-ID call. If a read fails, report the session as unverified.

Source: brain-mcp/src/server/tools/workspace.ts:53.

## `delete_session`

For an authorized retirement, call
`delete_session({"session_id":123})`. Use `"hard":true` only for confirmed
erasure. A created space refuses this operation. Stop on refusal and report
that the session was left in place.

Source: brain-mcp/src/server/tools/workspace.ts:89.

## `subscribe_events`

To observe settlement or lifecycle changes for a write, call
`subscribe_events({"memories":["<memory_id>"],"max_events":20,"wait_ms":1000})`.
Resume with the returned `final_cursor` unchanged as `from_cursor`. The
limits are 1–500 events and 100–30,000 ms. A quiet slice establishes only
that no matching event arrived during the wait. Report lagged ranges as gaps.
On refusal or an expired task deadline, stop and report unconfirmed settlement.

Source: brain-mcp/src/server/tools/workspace.ts:244.

## `explain_query`

To inspect a query plan and estimated cost before running it, call
`explain_query({"text":"<query>","limit":10})`. If planning fails, correct
invalid inputs or report that the plan is unavailable.

Source: brain-mcp/src/server/tools/query.ts:58.

## `trace_query`

To measure a namespace-store query, call
`trace_query({"text":"<query>","limit":10})`. For a space recall, use the
memory guide's `recall` call with `include_trace: true`. If the trace fails,
report that timing is unavailable.

Source: brain-mcp/src/server/tools/query.ts:82.

## Quota and errors

Read MCP `isError` and the returned `code`, `retry`, `fix` and
`trace_id` lines when present. Honor the server's quoted wait, derived from
`Retry-After`. Keep retries within the task deadline. Before repeating a
write with an uncertain outcome, read state to check whether it landed.
Report the trace ID when escalating a failure and keep credentials private.

| Code | Meaning and action |
|---|---|
| `rate_limited` or HTTP 429 | Request allowance exhausted. Wait as instructed and spread out later calls. Tell the user memory was unavailable for the refused step. |
| `space.limit_reached` | Namespace space quota reached. Use an existing space or ask an admin to raise the limit. |
| `unauthorized`, `auth.invalid_key` | Caller key rejected. Refresh the client credential through the user or admin. |
| `auth.missing_key` | Gateway received no key. Check authorization forwarding with the operator. |
| `forbidden`, `auth.forbidden` | Key lacks permission or workspace access. Check identity and ask an admin to verify the grant. |
| `scope.space_required` | Namespace key has no selected space. Set the intended space in the client. |
| `scope.space_forbidden` | Space selection conflicts with the bound key. Remove or correct the client setting. |
| `scope.space_invalid` | Space setting has an invalid ID or slug. Correct it in the client. |
| `space.not_found` or an explicit space-not-found detail | The addressed space is missing. Verify intent before provisioning. |
| `not_found`, `resource.not_found` | Record absent in this workspace. Check the ID and connection. |
| `bad_request`, `request.malformed`, `validation.failed` | Arguments rejected. Fix the reported field or stop if the operation is unsupported in this space. |
| `request.unsupported_media` | Request content type rejected. Report the client or deployment issue. |
| `conflict`, `resource.conflict` | Request conflicts with current state. Read state before changing the request. |
| `idempotency.conflict` | Same idempotency key used for different parameters. Stop and reconcile the original request before trying again. |
| `llm_credential.missing` | Provider key missing. Ask the admin to configure it in dashboard Settings → Providers. |
| `llm_credential.unavailable` | Broker temporarily unavailable. Follow retry guidance. |
| `auth.unavailable`, `engine.unavailable`, `server.overloaded` | Auth store or engine unavailable, or gateway shedding load. Back off and follow retry guidance. |
| `server.timeout` or HTTP 504 | Result uncertain. Check state before repeating a write. |
| HTTP 502 without a code | Backend unreachable. Ask the operator to check backend configuration and availability. |
| `not_implemented` | Deployment lacks the capability. Ask the operator to check configuration. |
| `engine.error`, `upstream.error`, `server.error` | Backend failure. Follow retry guidance and escalate a repeat with the trace ID. |
| `internal` | Unclassified edge fault. Escalate with the trace ID. |

For unknown codes and MCP validation failures, follow the response's retry
guidance and report the code or error. If a destructive call was refused or
cancelled, report that outcome directly.

Sources: brain-mcp/src/server/result.ts:144, :466 and :538.
