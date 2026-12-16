import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDiagram, publishOutputAtomically } from '../shared/cli.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * LOD Canvas renderer.
 *
 * Unlike the SVG renderers this one does not fill `assets/template.html`: the
 * canvas is a DOM + camera engine, not a static SVG scene, so it ships its own
 * shell (engine, stylesheet and data inlined, single self-contained file).
 * Input loading, schema validation, diagnostics and the atomic output write are
 * still the shared ones.
 */

const ESC = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Component source, turned from a module into an inline script body. */
function componentScript(source) {
  return source
    .replace(/^export function createLodCanvas/m, 'function createLodCanvas')
    .replace(/^export default createLodCanvas;\s*$/m, '')
    .replace(/^export\s+/gm, '');
}

/** The renderer owns the document shape the engine consumes. */
export function toDocument(diagram) {
  return {
    schema: 'lod-canvas/1',
    title: diagram.meta.title,
    hint: diagram.meta.hint,
    roots: diagram.roots,
    edges: diagram.edges || [],
    crossEdges: diagram.cross_edges || [],
  };
}

export function compileLod(diagram, { componentDir = here, version = null } = {}) {
  const css = fs.readFileSync(path.join(componentDir, 'lod-canvas.css'), 'utf8');
  const js = componentScript(fs.readFileSync(path.join(componentDir, 'lod-canvas.js'), 'utf8'));
  const doc = toDocument(diagram);
  const title = ESC(diagram.meta.title);
  const subtitle = diagram.meta.subtitle ? ESC(diagram.meta.subtitle) : '';

  // Close-tag hardening: the data and the engine are inert text until the
  // module at the end runs, so a literal "</script" would end the block early.
  const data = JSON.stringify(doc).replace(/<\//g, '<\\/');

  return `<!DOCTYPE html>
<html lang="${ESC(diagram.meta.locale || 'en')}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="generator" content="archify${version ? ` ${ESC(version)}` : ''}">
<meta name="archify-artifact" content="canvas">
<title>${title}</title>
<style>
${css}
html,body{margin:0;height:100%;overflow:hidden;background:#fff}
#lod-root{position:fixed;inset:0}
</style>
</head>
<body data-archify-artifact="canvas" data-quality-profile="${ESC(diagram.meta?.quality_profile || 'standard')}">
<div id="lod-root"></div>
<script type="module">
${js}
const __lodData = ${data};
const __lodView = createLodCanvas(document.getElementById('lod-root'), {
  data: __lodData,
  css: false,
  title: ${JSON.stringify(diagram.meta.title)},
  hint: ${JSON.stringify(diagram.meta.hint || subtitle)},
});
window.lod = __lodView;
</script>
</body>
</html>
`;
}

function main() {
  const { diagram, outPath } = loadDiagram({
    rendererDir: here,
    diagramType: 'lod',
    defaultExample: 'likec4.lod.json',
  });
  let version = null;
  try {
    version = JSON.parse(fs.readFileSync(path.resolve(here, '../../package.json'), 'utf8')).version;
  } catch {}
  publishOutputAtomically(outPath, compileLod(diagram, { version }));
  console.log(outPath);
}

main();
