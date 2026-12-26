---
name: brain-workspace
description: Diagnose Brain identity, space selection, quota, access, provider keys, sessions or query behavior. Use for workspace provisioning and erasure decisions. Skip for a plain remember or recall.
---

# Brain workspace

Call `whoami({})` for an unexpectedly empty recall or before a workspace
change. Check that the namespace and space match the intended project. To
switch, run `brain connect` through the browser handoff and verify the new
identity. Ask before provisioning a missing space or erasing data.

Use `capabilities({})` for deployment limits and
`llm_credential_status({})` for provider setup. Read the
[workspace guide](references/guide.md) for exact calls, transport restrictions,
quota and error recovery.
