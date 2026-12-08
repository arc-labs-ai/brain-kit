import { describe, expect, it } from "vitest";
import { REDACTED, redact } from "../../clients/claude-code/hooks/safety/index.mjs";

const SHA40 = "70b0ff4c0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const HEX32 = "0123456789abcdef0123456789abcdef";
const HEX64 = "ab".repeat(32);

describe("redact: secrets in prose", () => {
  it.each([
    ["the password is hunter2.", "the password is [REDACTED]."],
    [
      "The password for db.internal is Tr0ub4dor&3 now",
      "The password for db.internal is [REDACTED] now",
    ],
    ["pw: correcthorse", "pw: [REDACTED]"],
    ["passphrase was opensesame99", "passphrase was [REDACTED]"],
    ["the api key is abc123def456", "the api key is [REDACTED]"],
    ["the refresh token is r-77aa", "the refresh token is [REDACTED]"],
  ])("removes the value in %j", (text, out) => {
    expect(redact(text)).toBe(out);
  });

  it.each([
    "the password is required for the admin route",
    "the token is expired after an hour",
    "the secret is that we never cache auth",
    "rotate the password when it is wrong",
    "the password was reset by the operator",
  ])("keeps %j", (text) => {
    expect(redact(text)).toBe(text);
  });
});

describe("redact: bearer tokens", () => {
  it.each([
    ["curl -H 'Authorization: Bearer abc.def-ghi_jkl123'", "abc.def-ghi_jkl123"],
    ["login uses bearer s3cr3tT0kenValue", "s3cr3tT0kenValue"],
    ["the bearer token is 9f8e7d6c5b4a", "9f8e7d6c5b4a"],
  ])("removes the token in %j", (text, secret) => {
    const out = redact(text);
    expect(out).toContain(REDACTED);
    expect(out).not.toContain(secret);
  });

  it("keeps the words 'bearer token' with no token after them", () => {
    const text = "the gateway expects a bearer token on every route";
    expect(redact(text)).toBe(text);
  });
});

describe("redact: private and internal URLs with credentials", () => {
  it.each([
    ["postgres://arclabs:supersecret@db.internal:5432/arc", "supersecret"],
    ["https://ghx0abcdefghijklmnop@git.corp.example/repo.git", "ghx0abcdefghijklmnop"],
    ["https://ci.corp.internal/build?token=abc123&x=1", "abc123"],
    [
      "http://10.0.0.5:9000/bucket/f?X-Amz-Signature=deadbeefcafe&X-Amz-Date=1",
      "deadbeefcafe",
    ],
    ["https://hooks.internal/notify?key=k-998877&sig=zz11", "k-998877"],
  ])("removes the credential in %j", (text, secret) => {
    const out = redact(text);
    expect(out).toContain(REDACTED);
    expect(out).not.toContain(secret);
  });

  it("keeps the rest of the URL", () => {
    expect(redact("https://ci.corp.internal/build?token=abc123&x=1")).toBe(
      "https://ci.corp.internal/build?token=[REDACTED]&x=1",
    );
  });

  it.each([
    "the dashboard is at http://localhost:3002/settings?tab=keys",
    "see https://github.com/arc-labs-ai/brain-kit/pull/42",
    "metadata runs on http://127.0.0.1:8082",
  ])("keeps a URL with no credential: %j", (text) => {
    expect(redact(text)).toBe(text);
  });
});

describe("redact: lowercase hex secrets", () => {
  it.each([
    ["the signing key 0123456789abcdef0123456789abcdef is used"],
    [`BRAIN key ${HEX64}`],
    [`set it to ${HEX32.toUpperCase()}`],
    [`token ${SHA40} rotated`],
  ])("removes the hex run in %j", (text) => {
    const out = redact(text);
    expect(out).toContain(REDACTED);
    expect(out).not.toMatch(/[0-9a-fA-F]{32,}/);
  });

  it.each([
    `Commit ${SHA40} fixed shard-lint`,
    `the fix landed in commit ${SHA40}`,
    `git revert ${SHA40} undid it`,
    `see https://github.com/o/r/commit/${SHA40}`,
    "fixed in 70b0ff4 last week",
    `the image digest is sha256:${HEX64}`,
    `checksum ${HEX64} matches the release`,
    "memory 158456325029105417414368100352 is relevant",
    "request id 8e820da7-4ec7-487d-b24b-ee14c7602776 failed",
  ])("keeps %j", (text) => {
    expect(redact(text)).toBe(text);
  });

  it("removes a 64-digit hex run that only follows the word commit", () => {
    expect(redact(`commit ${HEX64}`)).toBe(`commit ${REDACTED}`);
  });
});
