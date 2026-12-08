#!/usr/bin/env python3
"""Regenerate the skill tool index from the MCP server's own registrations.

The index tells an agent whether a capability exists at all. A tool renamed in
the server and not here is worse than no index — it sends the agent looking for
something that is gone.

    python3 scripts/build-tool-index.py [path-to-brain-mcp]

Reads `src/server/tools/*.ts` from the brain-mcp checkout (default: a sibling
directory) and writes `skills/brain-memory/references/tool-index.md`. Prints
the total and the per-skill counts that the README's skills table quotes.

This is a CROSS-REPO generator, but this repo's CI can prove the index is
current against the installed `@brain-db/mcp` package; re-run this generator
when the server's surface changes. Internal consistency is checked in
`test/skills.test.ts`.
"""

import pathlib
import re
import sys

# Which skill explains the work each group of tools belongs to.
SKILL_FOR = {
    "memory": "brain-memory",
    "cognitive": "brain-memory",
    "entities": "brain-entities",
    "graph": "brain-entities",
    "knowledge": "brain-knowledge",
    "schema": "brain-schema",
    "identity": "brain-workspace",
    "workspace": "brain-workspace",
    "query": "brain-workspace",
}

# Presentation order: the common loop first, the specialised surface after.
ORDER = [
    "memory", "cognitive", "entities", "graph",
    "knowledge", "schema", "identity", "workspace", "query",
]

TITLE = {
    "memory": "Store and retrieve",
    "cognitive": "Reason over what is held",
    "entities": "Entities",
    "graph": "Graph edges",
    "knowledge": "Statements and relations",
    "schema": "Schema",
    "identity": "Identity and capability",
    "workspace": "Sessions and spaces",
    "query": "Query diagnostics",
}

# What brain-db does on a created space where the server's description says
# nothing about it. A tool whose description carries its own "Refused on a
# created space" note uses that note instead of this one.
SPACE_NOTES = {
    "encode_vector": "Refused on a created space (`ENCODE_VECTOR_DIRECT is not supported on an exact space`).",
    "delete_session": "Refused on a created space (`SESSION_DELETE is not supported on an exact space`).",
    "delete_space": "Refused on a created space (`SPACE_DELETE is not supported on an exact space`); nothing is deleted.",
    "recall": "On a created space it ranks memories by similarity with nothing superseded unless the server reports it, and `scope: \"namespace\"` is refused (`recall requires exactly one space`).",
    "statement_history": "On a created space a chain grows only where the server reports supersession.",
    "create_statement": "On a created space `evidence` must name 1-8 active memory ids.",
    "resolve_entity": "On a created space `allow_create` is refused (`ENTITY_RESOLVE is not supported on an exact space`).",
    "reason": "On a created space it reads the namespace store, not the space.",
    "plan": "On a created space it reads the namespace store, not the space.",
    "materialize_directives": "On a created space it reads the namespace store, not the space.",
    "list_spaces": "Lists the namespace store's spaces, not the spaces created with `create_space`.",
    "trace_query": "On a created space it traces the namespace store, not the space.",
}

REFUSAL = "Refused on a created space"

HEADER = """# Every Brain tool, by job

**Generated** by `scripts/build-tool-index.py` from the server's own
`registerTool` calls. Do not hand-edit.

This is for deciding **whether a capability exists**, not for learning how to
use one. Each group names the skill that explains the work it belongs to, and
that skill is where the judgement lives. A note on a created space says what
brain-db refuses or reads elsewhere there.
"""

ESCAPES = {"n": " ", "t": " ", "r": " "}


class ParseError(Exception):
    pass


def skip_trivia(src: str, i: int) -> int:
    """Skip whitespace and `//` / `/* */` comments."""
    while i < len(src):
        if src[i].isspace():
            i += 1
        elif src.startswith("//", i):
            i = src.index("\n", i) if "\n" in src[i:] else len(src)
        elif src.startswith("/*", i):
            i = src.index("*/", i) + 2
        else:
            break
    return i


def read_literal(src: str, i: int) -> tuple[str, int]:
    """One `'…'`, `"…"` or `` `…` `` literal starting at `i`; returns (text, end)."""
    quote = src[i]
    out, i = [], i + 1
    while i < len(src):
        c = src[i]
        if c == "\\":
            nxt = src[i + 1]
            out.append(ESCAPES.get(nxt, nxt))
            i += 2
        elif c == quote:
            return "".join(out), i + 1
        elif quote == "`" and src.startswith("${", i):
            raise ParseError("template interpolation in a description")
        else:
            out.append(c)
            i += 1
    raise ParseError("unterminated string literal")


def constants_in(source: str) -> dict[str, int]:
    """Where each top-level `const NAME =` string expression starts."""
    return {m.group(1): m.end() for m in re.finditer(r"^const\s+([A-Za-z_]\w*)\s*=\s*", source, re.M)}


def read_concat(src: str, i: int, consts: dict[str, int], depth: int = 0) -> str:
    """A `+`-joined expression of string literals and same-file constants."""
    parts = []
    while True:
        i = skip_trivia(src, i)
        if i < len(src) and src[i] in "'\"`":
            text, i = read_literal(src, i)
            parts.append(text)
        else:
            m = re.match(r"[A-Za-z_]\w*", src[i:])
            if not m or m.group(0) not in consts or depth > 4:
                raise ParseError(f"unsupported description term at: {src[i:i + 40]!r}")
            parts.append(read_concat(src, consts[m.group(0)], consts, depth + 1))
            i += m.end()
        i = skip_trivia(src, i)
        if i < len(src) and src[i] == "+":
            i += 1
            continue
        return "".join(parts)


def first_sentence(text: str) -> str:
    return text.split(". ")[0].rstrip(".") + "."


def refusal_note(text: str) -> str:
    """The server's own "Refused on a created space …" sentence, whole."""
    at = text.find(REFUSAL)
    if at < 0:
        return ""
    rest = text[at:]
    end = re.search(r"\.(\s|$)", rest)
    return rest[: end.start() + 1] if end else rest


def tools_in(source: str, filename: str) -> list[tuple[str, str]]:
    """Every `(name, index line)` registered in one tools file."""
    consts = constants_in(source)
    starts = [(m.group(1), m.end()) for m in re.finditer(r"registerTool\(\s*[\"']([a-z_0-9]+)[\"']", source)]
    out = []
    for n, (name, start) in enumerate(starts):
        stop = starts[n + 1][1] if n + 1 < len(starts) else len(source)
        m = re.compile(r"\bdescription:\s*").search(source, start, stop)
        if not m:
            raise ParseError(f"{filename}: {name} has no description")
        try:
            text = read_concat(source, m.end(), consts)
        except ParseError as err:
            raise ParseError(f"{filename}: {name}: {err}") from err
        text = re.sub(r"\s+", " ", text).strip()
        # First sentence: the index is for deciding, not for using.
        line = first_sentence(text)
        note = refusal_note(text) or SPACE_NOTES.get(name, "")
        if note and note not in line:
            line = f"{line} {note}"
        out.append((name, line))
    return out


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent.parent
    server = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here.parent / "brain-mcp"
    tools_dir = server / "src/server/tools"
    if not tools_dir.is_dir():
        print(f"no tools directory at {tools_dir}", file=sys.stderr)
        print("pass the path to a brain-mcp checkout as the first argument", file=sys.stderr)
        return 1

    groups, total = [], 0
    for domain in ORDER:
        path = tools_dir / f"{domain}.ts"
        if not path.exists():
            print(f"missing {path.name}; the server's layout has changed", file=sys.stderr)
            return 1
        try:
            entries = tools_in(path.read_text(), path.name)
        except ParseError as err:
            print(f"cannot read descriptions: {err}", file=sys.stderr)
            return 1
        total += len(entries)
        groups.append((domain, entries))

    # A file this generator does not know about would be silently dropped.
    known = {f"{d}.ts" for d in ORDER}
    extra = sorted(p.name for p in tools_dir.glob("*.ts") if p.name not in known)
    if extra:
        print(f"unmapped tool files: {', '.join(extra)}", file=sys.stderr)
        print("add them to ORDER and SKILL_FOR, or they will be missing from the index",
              file=sys.stderr)
        return 1

    names = {name for _, entries in groups for name, _ in entries}
    unknown = sorted(set(SPACE_NOTES) - names)
    if unknown:
        print(f"SPACE_NOTES names tools the server lacks: {', '.join(unknown)}", file=sys.stderr)
        return 1

    lines = [HEADER, f"\n**{total} tools.**\n"]
    per_skill: dict[str, int] = {}
    for domain, entries in groups:
        skill = SKILL_FOR[domain]
        per_skill[skill] = per_skill.get(skill, 0) + len(entries)
        lines.append(f"\n## {TITLE[domain]} — `{skill}`\n")
        lines += [f"- **`{name}`** — {summary}" for name, summary in entries]
        lines.append("")

    out = here / "skills/brain-memory/references/tool-index.md"
    out.write_text("\n".join(lines) + "\n")
    print(f"{out.relative_to(here)}: {total} tools")
    for skill, count in per_skill.items():
        print(f"  {skill}: {count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
