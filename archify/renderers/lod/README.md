# LOD Canvas

A framework-free canvas that shows a whole system on **one** surface and lets you
zoom into any box **in place**: the box unfolds into its own diagram, at the same
spot, without the camera jumping to a new view. Depth is unbounded and each level
holds whatever it needs — prose, code, metrics, or another graph.

Most graph tools model "drill down" as navigation: clicking a node swaps the
diagram for another diagram, re-layouts, and resets the camera. LOD Canvas keeps
one coordinate space and one camera. A level-`n` node simply renders at
`K^n` world size, so "zooming in far enough" *is* the drill-down.

```js
import { createLodCanvas } from './lod-canvas.js';

const view = createLodCanvas(document.querySelector('#host'), { data });
view.fit();
```

`demo.html` is the runnable reference; serve the package folder so the relative
example path resolves:

```sh
cd archify && python3 -m http.server 8000
# open http://localhost:8000/renderers/lod/demo.html
```

## As an Archify renderer

```sh
cd archify
node bin/archify.mjs render lod examples/likec4.lod.json /tmp/likec4.lod.html
node bin/archify.mjs render lod spec.lod.json out.html --quality showcase
```

The IR is the shared envelope plus a nested tree:

```jsonc
{
  "schema_version": 1,
  "diagram_type": "lod",
  "meta": { "title": "How LikeC4 runs", "hint": "单击卡片看内部" },
  "roots": [ { "id": "parser", "title": "Parsing", "kind": "text",
               "summary": "…", "children": [ /* same shape, any depth */ ],
               "edges": [{ "from": "a", "to": "b", "label": "AST" }] } ],
  "edges": [ /* root level */ ],
  "cross_edges": [ /* skip-layer edges */ ]
}
```

Schema: [`../../schemas/lod.schema.json`](../../schemas/lod.schema.json). Example:
[`../../examples/likec4.lod.json`](../../examples/likec4.lod.json).

Unlike the ten SVG renderers this one does **not** fill `assets/template.html`.
A LOD canvas is a DOM + camera engine, not a static SVG scene, so the renderer
emits its own single-file shell with the engine, stylesheet and data inlined.
Input loading, schema validation, diagnostics and the atomic output write are
still the shared ones (`loadDiagram` / `publishOutputAtomically`).

## Why it works this way

| Decision | Reason |
| --- | --- |
| One canvas, one camera | Expanding must not lose your place. Pressing a card grows it where it stands; `cam` is untouched (asserted in the demo hook below). |
| `K = 0.68` per level | A child level is laid out in the parent's local coordinates scaled by `K`, so the same layout code runs at every depth and a container's box grows to fit its own children. |
| Every level is the same layered DAG | Top-to-bottom layering, rows centred, same router. Content can be heterogeneous because a level is just nodes + labelled edges, not a fixed schema. |
| Expand on click, not on zoom | Auto-expanding on zoom fights the user; clicking keeps "look around" and "go deeper" separate. Shrinking does not collapse what you opened. |
| Text is drawn at screen-pixel size | Label font size is divided by the current world scale, so labels stay readable at any zoom instead of becoming billboards. |

## API

```js
const view = createLodCanvas(host, options);
```

| Option | Default | Meaning |
| --- | --- | --- |
| `data` | — | The LOD document (see below). Omit to load it from `dataBase`. |
| `dataBase` | `''` | URL prefix for split files, e.g. `'system/'` with an `lod.index.json` index. Falls back to `data` when the fetch fails. |
| `indexFile` | `'lod.index.json'` | Index file name inside `dataBase`. |
| `baseURL` | `document.baseURI` | Base for resolving `dataBase` and per-node `file`. |
| `cssHref` | — | URL of the stylesheet to inject. Omitted: nothing is injected, which is what the Archify renderer wants because it inlines the CSS. |
| `chrome` | `true` | Draw the built-in overlay: title bar, depth ruler, scale readout, "fit" and "play" buttons. `false` leaves a bare canvas. |
| `title` / `hint` | from data | Overlay copy. |
| `onActivate` | — | `({ id, title, open }) => void`, fired when a card is clicked. |

| Member | Meaning |
| --- | --- |
| `setData(doc)` | Replace the document and re-fit. |
| `fit(ms?)` | Frame the whole world; `ms` animates. |
| `open(id, open = true)` | Expand/collapse a node by id (only nodes that have children can expand). |
| `collapseAll()` | Close every level that is open. |
| `find(id)` / `screenOf(id)` | Look up a node, or get its host-relative box (`x, y, width, height, open, depth`) for tooltips and overlays. |
| `play()` / `stop()` | Step through the root layer, lighting one card at a time. |
| `camera` / `scale` | Current camera `{x, y, s}`. |
| `resize()` | Re-measure after the host changes size. |
| `destroy()` | Remove DOM, listeners and the animation loop. |

Multiple instances on one page are supported: every DOM id and marker is
namespaced per instance, and styles are scoped under `.lodc-host`.

## Document format

```jsonc
{
  "schema": "lod-canvas/1",
  "title": "How LikeC4 runs",
  "roots": [
    {
      "id": "parser",
      "title": "Parsing",
      "kind": "text",            // text | code | metrics
      "summary": "one line under the title",
      "w": 240, "h": 86,         // optional; estimated from content otherwise
      "lines": ["…", "…"],       // kind: text
      "body": "…", "lang": "ts", // kind: code
      "rows": [["latency", 42]], // kind: metrics
      "children": [ /* same shape, any depth */ ],
      "file": "parser.json",     // optional: children live in this file, loaded on first expand
      "edges": [{ "from": "parser", "to": "model", "label": "AST" }]
    }
  ],
  "edges": [ /* root-layer edges; duplicated here so the router sees them all */ ],
  "crossEdges": [ /* edges that skip layers, drawn on top in cyan */ ]
}
```

Rules the renderer relies on:

- `edges[].from` / `to` are ids **inside the same container**; the layout of a
  level never needs to know about the level above.
- Keeping an edge list at the document root is what lets the router compute
  lanes for the root layer; per-node `edges` are merged into it.
- `file` turns a node into a lazy container: the canvas renders the summary card
  and fetches the payload only when you first click it. This is what keeps a
  500-node system from being one giant JSON.

## Authoring source: a Markdown tree

`build-lod-data.mjs` compiles a plain Markdown directory tree into the document
above. One directory = one node, one file = one concept card:

```
doc/
├── _index.md              title + root order + root edges + cross edges
├── parser/
│   ├── _index.md          "# Parsing" / "> summary" / "## 边" / "## 尺寸"
│   ├── tokens.md          leaf concept card
│   └── ast.md
└── ...
```

It is deliberately standard Markdown, no front-matter and no custom syntax, so an
LLM can generate or edit one small file at a time:

```md
# Parsing

> Turn text into something a program can reason about.

## 边
- parser -> model : AST
- parser -> lsp : AST reused by the language server

## 尺寸
| 名字 | 宽 | 高 |
| --- | --- | --- |
| tokens | 150 | 92 |
```

- `# Heading` → card title, `> quote` → summary (`⚠` prefix marks a warning card).
- A list body → `kind: "text"`, a fenced block → `kind: "code"`, a table → `kind: "metrics"`.
- `## 顺序` orders children, `## 边` holds this layer's edges, `## 尺寸` pins sizes,
  `## 跨层边` (root only) holds long edges across containers.

```sh
node build-lod-data.mjs doc -o lod.json
node build-lod-data.mjs doc -o build/lod.json --split build/system   # one file per level
node build-lod-data.mjs doc -o lod.json --output lod.html --hint "单击卡片看内部" --quality showcase
```

Two shapes, one rule — **a node with children is a directory with `_index.md`,
a pure concept card is a single `.md` file**:

```
parser/_index.md      -> a container: title, ## 顺序, ## 边
parser/tokens.md      -> a leaf card: title, summary, and a list / code block / table
```

`--output` / `--hint` / `--quality` fill `meta.output` / `meta.hint` /
`meta.quality_profile`; `meta.output` is what `archify deliver` uses to derive a
portable POSIX-relative path.

`examples/likec4-doc/` is the full 53-node example (inside this folder);
`../../examples/likec4.lod.json` is its compiled output, which is what the
renderer consumes.

## How far the Archify plumbing reaches

| Command | State |
| --- | --- |
| `archify render lod in.json out.html` | works |
| `archify validate lod in.json` | works — canvas family, 9 artifact checks |
| `archify deliver lod in.json out.html` | works — writes the `.delivery.json` sidecar |
| `archify finalize lod in.json out.html` | works — validate → deliver → check → browser-check all pass |
| `archify preview lod in.json` | works — live re-render on save |
| `archify doctor` | `[ok] lod renderer, schema, and example` |
| `archify export-svg lod` | not applicable — a canvas has no SVG scene to export |
| Viewer chrome (fit/export/radar/route, theme, `locales/`) | not wired; the canvas ships its own overlay |
| `compare` / `delta`, `recipes/scenarios.mjs`, `guide` | not wired, so `archify guide` will not suggest `lod` |

The artifact is a second *family* next to the SVG one rather than a variant of it.
`render-lod.mjs` marks the page with `data-archify-artifact="canvas"`;
`renderers/lod/check.mjs` claims that marker inside
`scripts/check-render-output.mjs` before the SVG checks run, and returns the same
receipt shape (`ok / family / artifact / checks / diagnostics / composition`), so
every downstream gate keeps working unchanged. The nine checks worth knowing:

| Check | What it proves |
| --- | --- |
| `canvas_root` | the empty host `<div id="lod-root">` is there |
| `canvas_data` / `canvas_diagram_type` | the embedded data parses and is a `lod` document |
| `canvas_roots` | at least one root node |
| `canvas_unique_ids` | no duplicate node ids anywhere in the tree |
| `canvas_edge_endpoints` | every edge, at every depth, names a node that exists |
| `canvas_engine` | `createLodCanvas` is inlined |
| `canvas_self_contained` | no remote script/style/image — the file opens offline |
| `canvas_title` | a non-empty `<title>` |

Because the artifact carries `data-quality-profile`, `validate` rejects a
`showcase` deliverable that produced warnings, exactly like the SVG types.

## Limits

- Text is rendered as plain lines; inline Markdown is not interpreted.
- Layout is a layered DAG — cycles between siblings will not layer sensibly.
- Cross-layer edges are routed on a fixed outer channel; with many of them the
  bundles can crowd.
- No keyboard navigation or accessibility tree yet.
