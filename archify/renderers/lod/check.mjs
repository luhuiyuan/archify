/**
 * Canvas artifact checks for the `lod` renderer.
 *
 * A LOD artifact is a shell page plus a data directory: the shell inlines the
 * engine and CSS, while the diagram's layers live in `*.data/lod.index.json`
 * and one chunk per card, fetched on demand. The shared checker in
 * `scripts/check-render-output.mjs` verifies an SVG scene, so this canvas
 * family is claimed before those checks run and returns the same receipt shape.
 */
import fs from 'node:fs';
import path from 'node:path';

const MARKER = /data-archify-artifact\s*=\s*["']?canvas["']?/i;
const metaContent = (html, name) => {
  const m = new RegExp(`<meta\\s+name=["']${name}["']\\s+content=["']([^"']+)["']`, 'i').exec(html);
  return m ? m[1] : null;
};

export function isCanvasArtifact(html) {
  return MARKER.test(html);
}

/** Load `lod.index.json` and every chunk it points to, validating each layer. */
function walkData(loadChunk, index) {
  const nodes = [];
  const problems = [];
  let edges = 0;

  const readChunk = (rel, what) => {
    let chunk = null;
    try { chunk = loadChunk(rel); } catch {}
    if (!chunk) problems.push(`chunk referenced as ${what} is missing or not JSON: ${rel}`);
    return chunk;
  };

  const walkLayer = (children, prefix, layerEdges, scope) => {
    const local = new Set();
    for (const child of children || []) {
      if (!child || typeof child.id !== 'string') {
        problems.push(`${scope || '/'}: a node has no string id`);
        continue;
      }
      if (local.has(child.id)) problems.push(`${scope || '/'}: duplicate id "${child.id}" in the same layer`);
      local.add(child.id);
      const nodePath = prefix ? `${prefix}/${child.id}` : child.id;
      nodes.push({ ...child, path: nodePath });
      if (child.file) {
        const chunk = readChunk(child.file, `${nodePath} flow`);
        if (chunk) walkLayer(chunk.children, nodePath, chunk.edges, nodePath);
      }
      if (child.md) {
        const chunk = readChunk(child.md, `${nodePath} markdown`);
        if (chunk && typeof chunk.html !== 'string') {
          problems.push(`${nodePath}: markdown chunk has no html string`);
        }
      }
    }
    for (const edge of layerEdges || []) {
      edges += 1;
      for (const end of [edge.from, edge.to]) {
        if (!local.has(end)) problems.push(`${scope || '/'}: edge ${edge.from} -> ${edge.to} names a node that is not in this layer`);
      }
    }
  };

  walkLayer(index.roots, '', index.edges, '');
  const paths = new Set(nodes.map(n => n.path));
  for (const edge of index.crossEdges || []) {
    edges += 1;
    for (const end of [edge.from, edge.to]) {
      if (!paths.has(end)) problems.push(`crossEdges: ${edge.from} -> ${edge.to} names a missing path`);
    }
  }
  return { nodes, problems, edges };
}

export function checkCanvasHtml(html, { file = '<memory>', artifact } = {}) {
  const checks = [];
  const diagnostics = [];
  const check = (name, ok, details = []) => {
    checks.push({ name, ok, details });
    if (!ok) {
      diagnostics.push({
        code: `artifact/${name.replaceAll('_', '-')}`,
        severity: 'error',
        message: details[0] || name,
        subject: { input: file, component: 'canvas' },
        evidence: { check: name },
        supportedFixes: [],
      });
    }
  };

  check('canvas_root', /<div id="lod-root"><\/div>/.test(html),
    ['the page must contain the empty canvas host <div id="lod-root"></div>']);
  check('canvas_engine', /function createLodCanvas\(/.test(html),
    ['the canvas engine must be inlined into the page']);
  check('canvas_self_contained', !/<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']https?:/i.test(html),
    ['the shell must not load remote scripts, styles or images']);
  check('canvas_title', /<title>[^<]*\S[^<]*<\/title>/.test(html),
    ['the page needs a non-empty <title>']);

  // 数据目录写在 <meta name="archify-lod-data"> 里；deliver 的内联包走 #lod-inline-data。
  const dataBase = metaContent(html, 'archify-lod-data');
  const inlineM = /<script type="application\/json" id="lod-inline-data">([\s\S]*?)<\/script>/.exec(html);
  const indexFile = 'lod.index.json';
  let index = null;
  let loadChunk = null;
  let tree = { nodes: [], problems: [], edges: 0 };
  if (inlineM) {
    try {
      const bundle = JSON.parse(inlineM[1].replace(/<\\\//g, '</'));
      index = bundle.index;
      loadChunk = rel => { const v = bundle.chunks[rel]; return typeof v === 'string' ? JSON.parse(v) : v; };
      check('canvas_data', Boolean(index && index.roots), []);
      if (!index || !index.roots) check('canvas_data', false, ['the inline bundle has no index']);
    } catch (e) {
      check('canvas_data', false, [`cannot parse the inline bundle: ${e.message}`]);
    }
  } else if (!dataBase) {
    check('canvas_data', false, ['the page must configure a dataBase directory to fetch layers from']);
  } else if (!fs.existsSync(file)) {
    check('canvas_data', false, [`cannot resolve the data directory: artifact file ${file} is not on disk`]);
  } else {
    const dataDir = path.resolve(path.dirname(file), dataBase);
    try {
      index = JSON.parse(fs.readFileSync(path.join(dataDir, indexFile), 'utf8'));
      loadChunk = rel => JSON.parse(fs.readFileSync(path.resolve(dataDir, rel), 'utf8'));
      check('canvas_data', true);
    } catch (e) {
      check('canvas_data', false, [`cannot read ${path.join(dataBase, indexFile)}: ${e.message}`]);
    }
  }

  check('canvas_diagram_type', index?.diagram_type === 'lod',
    [`the root index must declare diagram_type "lod" (found ${JSON.stringify(index?.diagram_type ?? null)})`]);
  const roots = index?.roots || [];
  check('canvas_roots', roots.length > 0, ['a lod document needs at least one root node']);

  let profile = 'standard';
  if (index && loadChunk) {
    tree = walkData(loadChunk, index);
    profile = index.quality_profile || /data-quality-profile\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] || 'standard';
  }
  const paths = tree.nodes.map(n => n.path);
  const duplicates = [...new Set(paths.filter((p, i) => paths.indexOf(p) !== i))];
  const structureProblems = [
    ...duplicates.map(p => `duplicate node path: ${p}`),
    ...tree.problems.filter(p => !p.includes('edge') && !p.startsWith('crossEdges')),
  ];
  check('canvas_unique_ids', structureProblems.length === 0, structureProblems);
  const edgeProblems = tree.problems.filter(p => p.includes('edge') || p.startsWith('crossEdges'));
  check('canvas_edge_endpoints', edgeProblems.length === 0, edgeProblems);

  const errors = checks.filter(c => !c.ok).length;
  return {
    ok: errors === 0,
    file,
    family: 'canvas',
    artifact,
    checks,
    diagnostics,
    composition: {
      schemaVersion: 1,
      profile,
      status: errors ? 'fail' : 'pass',
      summary: { errors, warnings: 0 },
      issues: diagnostics,
      metrics: { nodes: paths.length, edges: tree.edges, roots: roots.length },
    },
  };
}