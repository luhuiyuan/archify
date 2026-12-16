import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDiagram, publishOutputAtomically } from '../shared/cli.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * LOD Canvas renderer.
 *
 * Output is a folder pair: `<out>.html` (shell: engine + styles, no diagram
 * data) plus `<out>.data/` (lod.index.json + one chunk per card). The page
 * fetches a card's chunk only when that card is clicked — a container fetches
 * its next layer, a leaf fetches its markdown body. Nothing is inlined, so
 * there is no single-file offline variant.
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

/* 折叠态卡面尺寸：标题 + 摘要一行。展开后的 Markdown 尺寸由编译器放在 IR 的 w/h 里。 */
const isWide = ch => ch.charCodeAt(0) > 0x2e7f;
const textPx = (s, px) => [...String(s || '')].reduce((w, c) => w + (isWide(c) ? px : px * 0.56), 0);
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));
function faceSize(title, summary) {
  const tw = textPx(title, 12) + 26;
  const sw = summary ? textPx(summary, 10.5) + 22 : 0;
  return [clamp(150, 320, Math.round(Math.max(tw, sw, 120))), summary ? 74 : 52];
}

/**
 * Split the IR into on-demand chunks.
 *  - lod.index.json: root layer (faces + root edges + cross edges)
 *  - <id path>.json : a flow chunk `{children, edges}` for containers,
 *                     or a markdown chunk `{html, w, h}` for leaf cards.
 */
export function lodDataFiles(diagram) {
  const files = {};
  const face = (node, prefix) => {
    const nodePath = prefix ? `${prefix}/${node.id}` : node.id;
    const [fw, fh] = faceSize(node.title, node.summary);
    const out = { id: node.id, title: node.title, w: fw, h: fh };
    if (node.summary) out.summary = node.summary;
    if (node.warn) out.warn = true;
    if (node.children && node.children.length) {
      const rel = `${nodePath}.json`;
      out.file = rel;
      out.n = node.children.length;
      files[rel] = JSON.stringify({
        children: node.children.map(child => face(child, nodePath)),
        edges: node.edges || [],
      });
    } else if (typeof node.html === 'string') {
      const rel = `${nodePath}.json`;
      out.md = rel;
      files[rel] = JSON.stringify({ html: node.html, w: node.w, h: node.h });
    }
    return out;
  };

  const index = {
    diagram_type: 'lod',
    quality_profile: diagram.meta?.quality_profile || 'standard',
    title: diagram.meta.title,
    hint: diagram.meta.hint || diagram.meta.subtitle || '',
    roots: diagram.roots.map(node => face(node, '')),
    edges: diagram.edges || [],
    crossEdges: diagram.cross_edges || [],
  };
  files['lod.index.json'] = JSON.stringify(index);
  return files;
}

/** 内联打包（仅 deliver 用）：把索引与所有 chunk 一起塞进页面。 */
export function inlineLodBundle(diagram) {
  const chunks = lodDataFiles(diagram);
  return { index: JSON.parse(chunks['lod.index.json']), chunks };
}

export function compileLod(diagram, { componentDir = here, version = null, dataBase = './lod.data/', inline = false } = {}) {
  const css = fs.readFileSync(path.join(componentDir, 'lod-canvas.css'), 'utf8');
  const js = componentScript(fs.readFileSync(path.join(componentDir, 'lod-canvas.js'), 'utf8'));
  const title = ESC(diagram.meta.title);
  const inlineTag = inline
    ? `<meta name="archify-lod-inline" content="1">\n<script type="application/json" id="lod-inline-data">${JSON.stringify(inlineLodBundle(diagram)).replace(/<\//g, '<\\/')}</script>`
    : `<meta name="archify-lod-data" content="${ESC(dataBase)}">`;
  const boot = inline
    ? `  data: JSON.parse(document.getElementById('lod-inline-data').textContent),
  css: false,`
    : `  dataBase: ${JSON.stringify(dataBase)},
  indexFile: 'lod.index.json',
  css: false,`;

  return `<!DOCTYPE html>
<html lang="${ESC(diagram.meta.locale || 'zh-CN')}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="generator" content="archify${version ? ` ${ESC(version)}` : ''}">
<meta name="archify-artifact" content="canvas">
${inlineTag}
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
const __lodView = createLodCanvas(document.getElementById('lod-root'), {
${boot}
});
window.lod = __lodView;
</script>
</body>
</html>
`;
}

function dataDirFor(outPath) {
  const base = path.basename(outPath).replace(/\.html?$/i, '');
  return path.join(path.dirname(outPath), `${base}.data`);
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

  if (process.env.ARCHIFY_LOD_INLINE === '1') {
    publishOutputAtomically(outPath, compileLod(diagram, { version, inline: true }));
    console.log(`${outPath}  (inline)`);
    return;
  }
  const dataDir = dataDirFor(outPath);
  const dataBase = `./${path.basename(dataDir)}/`;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const files = lodDataFiles(diagram);
  for (const [rel, body] of Object.entries(files)) {
    const target = path.join(dataDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  publishOutputAtomically(outPath, compileLod(diagram, { version, dataBase }));
  console.log(`${outPath}  (+${Object.keys(files).length} 个按需数据文件 → ${path.basename(dataDir)}/)`);
}

main();