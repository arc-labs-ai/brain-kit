import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import {
  http,
  CSRF_HEADERS,
  REFRESH_COOKIE,
  createAccounts,
} from "../../.work/bin/observe/accounts.mjs";

const gateway = "http://127.0.0.1:8080";
const mcp = "http://127.0.0.1:8765/mcp";
const mailpit = "http://127.0.0.1:8025";
const kit = fileURLToPath(new URL("../", import.meta.url));
const pluginId = "brain@arc-labs";
const scratchRoot = resolve(kit, "../.work/scratchpad");
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const space = "live-probe";
let failed = false;
let interrupted = false;

async function step(label, action) {
  if (interrupted) throw new CheckFailure("harness interrupted");
  return runCheck(label, action);
}

async function runCheck(label, action, successLabel = () => label) {
  try {
    const result = await action();
    console.log(`PASS ${successLabel(result)}`);
    return result;
  } catch (error) {
    failed = true;
    const detail = error instanceof CheckFailure ? ` (${error.message})` : "";
    console.error(`FAIL ${label}${detail}`);
    throw error;
  }
}

class CheckFailure extends Error {}

async function cleanup(label, action, successLabel) {
  try {
    await runCheck(label, action, successLabel);
  } catch {
    // Every failed cleanup is recorded and makes the run exit nonzero.
  }
}

async function revokeCredential(label, path, bearer, providerKey, revokedLabel = label) {
  await cleanup(
    label,
    () => requestCredentialRevocation(label, path, bearer, providerKey, revokedLabel),
    (result) => result,
  );
}

export async function requestCredentialRevocation(label, path, bearer, providerKey, revokedLabel) {
  const { status, json } = await http(gateway, "DELETE", path, { bearer });
  if (status === 204) return label;
  if (status === 410 && json?.code === "api_key.revoked") return revokedLabel;
  const code = safeProblemCode(json?.code, providerKey, bearer);
  throw new CheckFailure(`HTTP ${status} ${code}`);
}

function safeProblemCode(code, ...secrets) {
  return typeof code === "string" &&
    /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/.test(code) &&
    !secrets.some((secret) => secret && code.includes(secret))
    ? code
    : "no problem code";
}

async function readProviderKey() {
  const explicitKey = process.env.BRAIN_HARNESS_OPENAI_KEY?.trim();
  if (explicitKey) return explicitKey;

  let source;
  try {
    source = await readFile(resolve(kit, "../.env"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT")
      throw new CheckFailure("could not read the work-tree .env");
  }
  const key = source && parseEnv(source).BRAIN_EMBED_OPENAI_KEY?.trim();
  if (!key)
    throw new CheckFailure(
      "set BRAIN_HARNESS_OPENAI_KEY or BRAIN_EMBED_OPENAI_KEY in the work-tree .env for the memory probe",
    );
  return key;
}

async function gatewayRequest(method, path, expected, opts) {
  const result = await http(gateway, method, path, opts);
  if (result.status !== expected) throw new CheckFailure(`HTTP ${result.status}`);
  return result.json;
}

async function mail(path, options) {
  const response = await fetch(mailpit + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new CheckFailure(`Mailpit HTTP ${response.status}`);
  if (options?.method !== "DELETE") return response.json();
}

async function verifyEmail(email, messageIds) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const search = await mail(
      `/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    for (const entry of search.messages) {
      if (!entry.To.some(({ Address }) => Address === email)) continue;
      messageIds.add(entry.ID);
      const message = await mail(`/api/v1/message/${encodeURIComponent(entry.ID)}`);
      const match = `${message.Text}\n${message.HTML}`.match(
        /\/auth\/verify-email\?token=([\w.%~-]+)/,
      );
      if (match) {
        await gatewayRequest("POST", "/v1/auth/verify-email", 200, {
          body: { token: decodeURIComponent(match[1]) },
        });
        return;
      }
    }
    await delay(400);
  }
  throw new CheckFailure("verification mail deadline");
}

function nativeRun(env, command, args, input) {
  const result = spawnSync(command, args, {
    cwd: env.HOME,
    env,
    input,
    encoding: "utf8",
    timeout: 360_000,
  });
  if (result.status !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    const diagnostic = [
      "could not check Claude Code for a conflicting MCP entry",
      "could not install the Brain plugin",
      "could not refresh the arc-labs marketplace",
      "could not save Brain plugin options",
      "cannot install plugins non-interactively",
      "configured plugin lacks",
      "installed configuration or credential check failed",
      "remember check failed",
      "recall check failed",
      "cleanup check failed",
    ].find((phrase) => output.toLowerCase().includes(phrase.toLowerCase()));
    throw new CheckFailure(
      result.signal
        ? "child interrupted or timed out"
        : `child exit ${result.status}${diagnostic ? `: ${diagnostic}` : ""}`,
    );
  }
  return result.stdout;
}

function brain(env, args, input) {
  return nativeRun(env, process.execPath, [join(kit, "dist/bin.js"), ...args], input);
}

function claudePlugin(env) {
  const plugins = JSON.parse(nativeRun(env, "claude", ["plugin", "list", "--json"]));
  return plugins.find((entry) => entry.id === pluginId && entry.scope === "user");
}

async function codexServer(home) {
  try {
    const source = await readFile(join(home, ".codex/config.toml"), "utf8");
    const { getStaticTOMLValue, parseTOML } = await import("toml-eslint-parser");
    return getStaticTOMLValue(parseTOML(source)).mcp_servers?.brain;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function installedProfile(env, client, key) {
  if (client === "codex") {
    const server = await codexServer(env.HOME);
    assert.ok(server && server.enabled !== false);
    return {
      url: server.url,
      headers: server.http_headers,
      skills: join(env.HOME, ".agents/skills"),
    };
  }
  const plugin = claudePlugin(env);
  assert.equal(plugin.enabled, true);
  const server = plugin.mcpServers.brain;
  const config = JSON.parse(
    nativeRun(env, "claude", ["plugin", "configure", pluginId, "--json"]),
  );
  assert.equal(config.pluginId, pluginId);
  assert.ok(
    ["api_key", "mcp_url", "brain_space"].every((name) =>
      config.configured.includes(name),
    ),
  );
  assert.ok([gateway, "http://localhost:8080"].includes(config.inputs.brain_url));
  assert.equal(server.type, "http");
  assert.equal(server.url, "${user_config.mcp_url}");
  assert.equal(server.headers.Authorization, "Bearer ${user_config.api_key}");
  assert.equal(server.headers["X-Brain-Space"], "${user_config.brain_space}");
  return {
    url: config.inputs.mcp_url,
    headers: {
      Authorization: `Bearer ${key}`,
      "X-Brain-Space": config.inputs.brain_space,
    },
    skills: join(plugin.readFromFolder || plugin.installPath, "skills"),
  };
}

async function checkSkills(directory) {
  const source = join(kit, "skills");
  const names = (await readdir(source)).filter((name) => name.startsWith("brain-"));
  assert.ok(names.length > 0);
  for (const name of names) {
    const relative = join(name, "SKILL.md");
    const expected = await readFile(join(source, relative), "utf8");
    assert.match(expected, new RegExp(`^name: ${name}$`, "m"));
    assert.match(expected, /^description: \S/m);
    assert.equal(await readFile(join(directory, relative), "utf8"), expected);
  }
}

function profileRpc(profile, identity, evidence) {
  let id = 0;
  let session;
  let protocol;
  return async (method, params, timeout = 15_000) => {
    const notification = method === "notifications/initialized";
    const request = {
      jsonrpc: "2.0",
      method,
      params,
      ...(notification ? {} : { id: ++id }),
    };
    const headers = new Headers(profile.headers);
    headers.set("accept", "application/json, text/event-stream");
    headers.set("content-type", "application/json");
    if (session) headers.set("mcp-session-id", session);
    if (protocol) headers.set("mcp-protocol-version", protocol);
    const response = await fetch(profile.url, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    assert.ok(response.ok);
    if (notification) {
      await response.body?.cancel();
      return {};
    }
    const body = await response.text();
    const payload = response.headers.get("content-type")?.startsWith("text/event-stream")
      ? body
          .split(/\r?\n/)
          .find((line) => line.startsWith("data:"))
          .slice(5)
      : body;
    const message = JSON.parse(payload);
    assert.equal(message.jsonrpc, "2.0");
    assert.equal(message.id, request.id);
    assert.ok(message.result && !message.error);
    if (method === "initialize") {
      session = response.headers.get("mcp-session-id");
      protocol = message.result.protocolVersion;
      assert.equal(protocol, "2025-06-18");
    }
    if (params?.name === "whoami") {
      assertIdentity(JSON.parse(message.result.content[0].text), identity);
      evidence.approved = true;
    }
    if (message.result.isError) {
      const diagnostic = message.result.content?.[0]?.text;
      evidence.refusal = [
        "llm_credential.missing",
        "llm_credential.unavailable",
        "engine.unavailable",
      ].find((code) => diagnostic?.includes(`\ncode: ${code} `));
    }
    return message.result;
  };
}

function assertIdentity(received, approved) {
  assert.equal(received.namespace, approved.namespace);
  assert.equal(received.space, space);
  assert.equal(received.space_id, approved.spaceId);
}

async function withScratchKeychain(env, verify) {
  const realEnv = { ...process.env, HOME: userInfo().homedir };
  const security = (profile, ...args) => nativeRun(profile, "/usr/bin/security", args);
  const realSettings = () => [
    security(realEnv, "default-keychain"),
    security(realEnv, "list-keychains"),
  ];
  const before = await step("real keychain settings baseline", realSettings);
  const directory = join(env.HOME, "Library/Keychains");
  const keychain = join(directory, "login.keychain-db");
  try {
    await step("claude-code scratch keychain setup", async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      security(env, "create-keychain", "-p", "brain-scratch-fixture", keychain);
      if (realSettings().some((value, index) => value !== before[index])) {
        throw new CheckFailure("real default keychain or search list changed");
      }
    });
    await verify();
  } finally {
    await cleanup("claude-code scratch keychain removal", async () => {
      try {
        await lstat(keychain);
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
      security(env, "delete-keychain", keychain);
    });
    await cleanup("real keychain settings preserved", () => {
      if (realSettings().some((value, index) => value !== before[index])) {
        throw new CheckFailure("real default keychain or search list changed");
      }
    });
  }
}

async function verifyProfile(root, client, key, identity) {
  const home = join(root, client);
  await mkdir(home, { mode: 0o700 });
  const env = {
    PATH: process.env.PATH,
    USER: process.env.USER ?? "brain-verifier",
    LOGNAME: process.env.LOGNAME ?? "brain-verifier",
    SHELL: "/bin/sh",
    HOME: home,
    TMPDIR: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    DISABLE_AUTOUPDATER: "1",
    CI: "1",
  };
  const verify = () => verifyInstallation(env, client, key, identity);
  if (client === "claude-code" && process.platform === "darwin") {
    await withScratchKeychain(env, verify);
  } else {
    await verify();
  }
}

async function verifyInstallation(env, client, key, identity) {
  const home = env.HOME;
  const connect = [
    "connect",
    "--backend",
    gateway,
    "--mcp-url",
    mcp,
    "--client",
    client,
    "--key-stdin",
  ];
  const disconnect = () =>
    brain(env, ["disconnect", "--backend", gateway, "--client", client]);
  try {
    await step(`${client} install`, () => brain(env, connect, key));
    await step(`${client} reinstall`, () => brain(env, connect, key));
    const profile = await step(`${client} native route and skills`, async () => {
      const profile = await installedProfile(env, client, key);
      assert.equal(profile.url, mcp);
      assert.equal(profile.headers.Authorization, `Bearer ${key}`);
      assert.equal(profile.headers["X-Brain-Space"], space);
      await checkSkills(profile.skills);
      if (client === "codex") {
        const instructions = await readFile(join(home, ".codex/AGENTS.md"), "utf8");
        assert.match(instructions, /<!-- brain:start\b/);
      }
      return profile;
    });
    const evidence = { approved: false };
    await cleanup(
      `${client} MCP initialize, tools/list, identity and memory round trip`,
      async () => {
        const { probeWorkspace } = await import("../dist/commands/doctor-probe.js");
        const result = await probeWorkspace(
          profileRpc(profile, identity, evidence),
          { ...identity, space },
          "local-verification",
        );
        if (result)
          throw new CheckFailure([result, evidence.refusal].filter(Boolean).join(", "));
      },
    );
    if (!evidence.approved) return;
    console.log(
      `PASS ${client} initialized, listed required tools and verified exact identity`,
    );
    await step(`${client} doctor`, () => brain(env, ["doctor", "--client", client]));
  } finally {
    await cleanup(`${client} disconnect and removal`, async () => {
      disconnect();
      if (client === "claude-code") {
        if (claudePlugin(env)) throw new CheckFailure("Brain plugin is still installed");
      } else {
        assert.equal(await codexServer(home), undefined);
        const entries = await readdir(join(home, ".agents/skills"), { recursive: true });
        assert.ok(!entries.some((name) => name.startsWith("brain-")));
        const instructions = await readFile(join(home, ".codex/AGENTS.md"), "utf8").catch(
          (error) => {
            if (error.code !== "ENOENT") throw error;
            return "";
          },
        );
        assert.doesNotMatch(instructions, /<!-- brain:start\b/);
      }
      assertIdentity(
        await gatewayRequest("GET", "/v1/whoami", 200, { bearer: key }),
        identity,
      );
    });
  }
}

async function run() {
  const providerKey = await step("provider key preflight", readProviderKey);
  const [, , flag, input, ...extra] = process.argv;
  assert.ok(flag === "--scratch" && input && extra.length === 0);
  const scratch = await realpath(input);
  assert.ok(scratch.startsWith(`${await realpath(scratchRoot)}/`));
  await step("gateway readiness and advertised loopback deployment", async () => {
    await gatewayRequest("GET", "/health/ready", 200);
    const config = await gatewayRequest("GET", "/v1/connect/config", 200);
    assert.equal(config.mcp_url, mcp);
    assert.ok([gateway, "http://localhost:8080"].includes(config.backend_url));
  });
  const root = await mkdtemp(join(scratch, "verify-local-clients-"));
  const accounts = createAccounts({
    base: gateway,
    pacer: { take: async () => {}, note: () => {} },
  });
  const email = accounts.newEmail();
  const password = accounts.newPassword();
  const messageIds = new Set();
  let session;
  let orgRoute;
  let namespaceRoute;
  let spaceRoute;
  let setupKeyRoute;
  let keyRoute;
  const namespace = `live${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  try {
    await step("disposable account registration", () =>
      accounts.register(email, password),
    );
    await step("Mailpit account verification", () => verifyEmail(email, messageIds));
    session = await step("disposable account login", async () => {
      const result = await accounts.login(email, password);
      assert.ok(result.access && result.refresh);
      return result;
    });
    const bearer = session.access;
    const identity = await step("disposable workspace", async () => {
      const org = await gatewayRequest("POST", "/v1/orgs", 201, {
        bearer,
        body: { name: "Brain CLI live verification" },
      });
      assert.match(org.id, uuid);
      orgRoute = `/v1/orgs/${org.id}`;
      const ns = await gatewayRequest("POST", `${orgRoute}/namespaces`, 201, {
        bearer,
        body: { slug: namespace },
      });
      assert.match(ns.id, uuid);
      namespaceRoute = `${orgRoute}/namespaces/${ns.id}`;
      const created = await gatewayRequest("POST", `${namespaceRoute}/spaces`, 201, {
        bearer,
        body: { slug: space },
      });
      assert.match(created.id, uuid);
      spaceRoute = `${namespaceRoute}/spaces/${created.id}`;
      return { namespace, spaceId: created.id };
    });
    await step("provider credential registered", async () => {
      const setupKey = await gatewayRequest("POST", `${orgRoute}/api-keys`, 201, {
        bearer,
        body: {
          name: "Setup",
          kind: "setup",
          scope: "namespace",
          namespace,
          capabilities: [],
        },
      });
      assert.match(setupKey.id, uuid);
      setupKeyRoute = `${orgRoute}/api-keys/${setupKey.id}`;
      assert.ok(
        typeof setupKey.secret === "string" && setupKey.secret.startsWith("brain_"),
      );
      const result = await http(gateway, "PUT", "/v1/llm-credential", {
        bearer: setupKey.secret,
        body: { provider: "openai", base_url: null, model: null, api_key: providerKey },
      });
      if (result.status !== 200) {
        const safeCode = safeProblemCode(result.json?.code, providerKey, setupKey.secret);
        throw new CheckFailure(`HTTP ${result.status} ${safeCode}`);
      }
    });
    const key = await step("mint and verify space credential", async () => {
      const minted = await gatewayRequest("POST", `${orgRoute}/api-keys`, 201, {
        bearer,
        body: { name: "live-clients", namespace, scope: "space", space },
      });
      assert.match(minted.id, uuid);
      keyRoute = `${orgRoute}/api-keys/${minted.id}`;
      assert.match(minted.secret, /^brain_[!-~]+$/);
      assertIdentity(
        await gatewayRequest("GET", "/v1/whoami", 200, { bearer: minted.secret }),
        identity,
      );
      return minted.secret;
    });
    for (const client of ["claude-code", "codex"]) {
      try {
        await verifyProfile(root, client, key, identity);
      } catch {
        if (!failed) console.error(`FAIL ${client} profile setup`);
        failed = true;
      }
    }
  } finally {
    const bearer = session?.access;
    if (keyRoute)
      await revokeCredential(
        "revoke disposable credential",
        keyRoute,
        bearer,
        providerKey,
      );
    if (setupKeyRoute)
      await revokeCredential(
        "revoke disposable setup credential",
        setupKeyRoute,
        bearer,
        providerKey,
        "setup credential already revoked by onboarding",
      );
    if (spaceRoute)
      await cleanup("delete disposable space", () =>
        gatewayRequest("DELETE", spaceRoute, 200, { bearer }),
      );
    if (namespaceRoute)
      await cleanup("delete disposable namespace", () =>
        gatewayRequest("DELETE", namespaceRoute, 200, { bearer }),
      );
    if (orgRoute)
      await cleanup("delete disposable organization", () =>
        gatewayRequest("DELETE", orgRoute, 204, { bearer }),
      );
    if (session)
      await cleanup("sign out disposable account", () =>
        gatewayRequest("POST", "/v1/auth/logout", 204, {
          bearer,
          headers: { ...CSRF_HEADERS, cookie: `${REFRESH_COOKIE}=${session.refresh}` },
        }),
      );
    if (messageIds.size)
      await cleanup("delete owned verification mail", () =>
        mail("/api/v1/messages", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ IDs: [...messageIds] }),
        }),
      );
    await cleanup("remove scratch profiles", () => rm(root, { recursive: true }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!interrupted) console.error(`FAIL harness interrupted (${signal})`);
      interrupted = true;
    });
  }

  try {
    await run();
  } catch {
    if (!failed) console.error("FAIL harness setup");
    failed = true;
  }
  process.exitCode = failed || interrupted ? 1 : 0;
}
