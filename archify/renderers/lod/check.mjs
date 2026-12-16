/**
 * Canvas artifact checks for the `lod` renderer.
 *
 * The shared checker in `scripts/check-render-output.mjs` verifies an SVG
 * scene: exactly one `<svg>`, a viewBox, drawn geometry per authored node. A
 * LOD canvas has none of that — it ships data plus a DOM engine — so it is a
 * separate artifact family with its own checks, dispatched the same way the
 * Explainers are.
 */

const MARKER = /data-archify-artifact\s*=\s*["']?canvas["']?/i;

export function isCanvasArtifact(html) {
  return MARKER.test(html);
}

const extractData = html => {
  const m = /const __lodData = (\{[\s\S]*?\});\n/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1].replace(/<\\\//g, '</'));
  } catch {
    return null;
  }
};

/** Every id in the tree, parents as well as leaves, in document order. */
function collectIds(roots, out = []) {
  for (const node of roots || []) {
    out.push(node.id);
    collectIds(node.children, out);
  }
  return out;
}

function collectEdges(roots, out = []) {
  for (const node of roots || []) {
    for (const edge of node.edges || []) out.push({ ...edge, scope: node.id });
    collectEdges(node.children, out);
  }
  return out;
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

  const data = extractData(html);
  check('canvas_data', Boolean(data), ['the embedded diagram data must parse as JSON']);
  check('canvas_diagram_type', data?.diagram_type === 'lod' || data?.schema === 'lod-canvas/1',
    [`embedded data must be a lod document (found ${JSON.stringify(data?.diagram_type ?? data?.schema ?? null)})`]);

  const profile = /data-quality-profile\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] || 'standard';

  const roots = data?.roots || [];
  check('canvas_roots', roots.length > 0, ['a lod document needs at least one root node']);

  const ids = collectIds(roots);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  check('canvas_unique_ids', duplicates.length === 0,
    duplicates.length ? [`duplicate node ids: ${[...new Set(duplicates)].join(', ')}`] : []);

  // 每一层都是一个独立坐标系：边只在本层的兄弟之间连，跨容器要写 cross_edges。
  const dangling = [];
  const checkLevel = (scope, children, edges) => {
    const local = new Set(children.map(child => child.id.split('/').pop()));
    for (const edge of edges || []) {
      for (const end of [edge.from, edge.to]) {
        if (!local.has(end)) dangling.push(`${scope || '/'}: ${edge.from} -> ${edge.to} names a missing node`);
      }
    }
    children.forEach(child => checkLevel(child.id, child.children || [], child.edges || []));
  };
  checkLevel('/', roots, data?.edges || []);
  for (const edge of data?.cross_edges || []) {
    for (const end of [edge.from, edge.to]) {
      if (!ids.includes(end)) dangling.push(`cross_edges: ${edge.from} -> ${edge.to} names a missing node`);
    }
  }
  check('canvas_edge_endpoints', dangling.length === 0, dangling);

  const edgeCount = collectEdges(roots).length + (data?.edges?.length || 0) + (data?.cross_edges?.length || 0);
  check('canvas_engine', /function createLodCanvas\(/.test(html),
    ['the canvas engine must be inlined into the page']);

  check('canvas_self_contained', !/<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']https?:/i.test(html),
    ['the artifact must not load remote scripts, styles or images']);

  check('canvas_title', /<title>[^<]*\S[^<]*<\/title>/.test(html),
    ['the page needs a non-empty <title>']);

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
      metrics: { nodes: ids.length, edges: edgeCount, roots: roots.length },
    },
  };
}
