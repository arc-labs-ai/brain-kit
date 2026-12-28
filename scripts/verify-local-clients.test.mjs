import assert from "node:assert/strict";
import { test } from "node:test";
import { requestCredentialRevocation } from "./verify-local-clients.mjs";

const path = "/v1/orgs/test-org/api-keys/test-key";
const bearer = "fixture-bearer";
const label = "revoke disposable setup credential";
const revokedLabel = "setup credential already revoked by onboarding";
const tombstone = {
  code: "api_key.revoked",
  revoked_at: "2026-12-27T12:00:00Z",
  revoked_by: "00000000-0000-4000-8000-000000000001",
};

function revoke(t, response) {
  const fetch = t.mock.method(globalThis, "fetch", async () => response);
  const result = requestCredentialRevocation(label, path, bearer, "fixture-provider", revokedLabel);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, `http://127.0.0.1:8080${path}`);
  assert.equal(options.method, "DELETE");
  assert.equal(options.headers.authorization, `Bearer ${bearer}`);
  return result;
}

function problem(status, body) {
  return new Response(JSON.stringify({ ...body, status }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

test("204 reports successful revocation", async (t) => {
  assert.equal(await revoke(t, new Response(null, { status: 204 })), label);
});

test("410 api_key.revoked reports the already revoked credential", async (t) => {
  assert.equal(await revoke(t, problem(410, tombstone)), revokedLabel);
});

test("an unrelated 410 fails cleanup", async (t) => {
  await assert.rejects(revoke(t, problem(410, { code: "connect.session_expired" })), {
    message: "HTTP 410 connect.session_expired",
  });
});

test("obsolete 409 api_key.revoked fails cleanup", async (t) => {
  await assert.rejects(revoke(t, problem(409, tombstone)), {
    message: "HTTP 409 api_key.revoked",
  });
});
