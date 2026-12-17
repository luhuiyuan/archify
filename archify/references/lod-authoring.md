# LOD authoring (folder source → candidate.json)

`lod` is authored as a **folder of small text files**, not as one JSON file.
Do not hand-write `candidate.json` for `lod`, and do not write pixel sizes
(`w`/`h`) or rendered HTML: the compiler renders Markdown and the browser
measures card sizes.

## Layout

```
.archify/lod-<slug>-<timestamp>/src/
├── index.lod            the root layer
├── <id>.md              card <id> is prose (pure CommonMark, rendered by marked)
└── <id>/index.lod       card <id> is another layer (same format, recursive)
```

A card is either `<id>.md` or `<id>/index.lod`, never both. Every entry must
be declared in its layer's `index.lod`; undeclared files fail the compile.

## `index.lod` syntax

One record per line, fields separated by `|`. No indentation, quotes, or
braces. Blank lines and `#` comments are ignored.

```
title | 一次下单请求怎么走完                  # root only
hint  | 悬停亮起 · 单击卡片看它内部怎么做      # root only
node  | gateway | 网关 | 所有流量从这里进来   # node | id | title | summary?
warn  | retry                                # mark a warning card
edge  | gateway -> order | 路由过去          # endpoints must be nodes in this layer
cross | model -> mcp | 工具直接读模型        # root only; full path from the root
```

Rules the compiler enforces (with `file:line`):

- `id` is `[A-Za-z0-9_-]+` and unique within its layer.
- `edge` endpoints must be declared in the same layer.
- `cross` endpoints are `/`-separated paths from the root (e.g. `model/elements`).
- A layer should describe a flow: usually 2–6 cards, linked top-to-bottom.
  Each card's summary is one short line; the depth lives in the card's `.md`
  or its nested `index.lod`.

## Build and deliver

```bash
# 1. compile the folder into the IR candidate (fails loudly on format errors)
node <skill>/renderers/lod/build-lod-data.mjs .archify/lod-<slug>-<ts>/src \
  -o .archify/lod-<slug>-<ts>/candidate.json \
  --output <slug>.html --quality showcase --hint "单击卡片看内部"

# 2. deliver through the normal gate
node <skill>/bin/archify.mjs finalize lod .archify/lod-<slug>-<ts>/candidate.json <slug>.html --quality showcase --json
```

`--output` must be a portable relative path; `--quality` matches
`meta.quality_profile`. The finalize artifact is one self-contained HTML with
the same in-place drill-down interaction. Reference source:
`renderers/lod/examples/likec4/`.
