---
description: Pin this project to its Brain space by writing .brain/project
allowed-tools: Bash(node:*)
---

Pin the current project to the Brain space its memory already uses, so the space stays the same when the git remote changes and teammates share it.

Run exactly this command and show the user its one line of output:

```
node "${CLAUDE_PLUGIN_ROOT}/hooks/brain/pin.mjs" "${CLAUDE_PLUGIN_DATA}" "$ARGUMENTS"
```

If it wrote `.brain/project`, tell the user to commit that file to share the space with their team. Do not commit it yourself.
