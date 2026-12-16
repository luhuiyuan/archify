/**
 * graph.yaml + cards/*.md  ->  Archify `lod` document
 *
 * 分工是硬的：
 *   结构（谁是子节点、顺序、边、跨层边、尺寸）只在 graph.yaml 里，YAML 是可
 *   解析格式，写错会直接报错，不靠猜；
 *   内容只在 cards/*.md 里，是纯 CommonMark，交给 marked 渲染成 HTML。
 *
 * 本脚本不解析 Markdown。它只做三件事：读 YAML、把卡片正文喂给 marked、
 * 拼成 Archify 的信封。HTML 全部在构建期生成，产物里没有 md 解析器。
 *
 *   node build-lod-data.mjs examples/likec4 -o ../../examples/likec4.lod.json
 *
 * 依赖 `yaml`（仓库根 devDependency）与 `vendor/marked.esm.js`（MIT，随仓库走）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { marked } from './vendor/marked.esm.js';

const WMIN = 330, WMAX = 520, HFIX = 62;

marked.setOptions({ breaks: false, gfm: true });

const cjkWidth = s => [...s].reduce((w, c) => w + (c.charCodeAt(0) > 127 ? 2 : 1), 0);

/** 估算尺寸：按 md 的纯文本宽度和高度的行数，不读 DOM。 */
function estimate(text) {
  const lines = text.split('\n').filter(l => l.trim());
  const longest = lines.reduce((m, l) => Math.max(m, cjkWidth(l)), 0);
  const w = Math.min(WMAX, Math.max(WMIN, Math.round(longest * 3.4 + 52)));
  return [w, Math.round(HFIX + lines.length * 17)];
}

/** 只用于估尺寸：去掉 md 记号的粗略纯文本，不参与渲染。 */
const plainOf = src => src
  .replace(/```[\s\S]*?```/g, m => m.replace(/```/g, ''))
  .replace(/^\s{0,3}#{1,6}\s+/gm, '')
  .replace(/^\s*[-*+]\s+/gm, '')
  .replace(/^\s*\|.*\|\s*$/gm, m => m.replace(/\|/g, ' '))
  .replace(/[*_`>]/g, '')
  .trim();

function readCard(file) {
  if (!file) return { html: '', text: '' };
  if (!fs.existsSync(file)) throw new Error(`卡片不存在：${file}`);
  const src = fs.readFileSync(file, 'utf8');
  return { html: marked.parse(src), text: plainOf(src) };
}

function main(argv) {
  const args = argv.slice(2);
  const positional = args.filter((a, i) => !a.startsWith('-') && !(args[i - 1] || '').startsWith('-'));
  const srcDir = positional[0] || 'examples/likec4';
  const flag = name => {
    const i = args.indexOf('--' + name);
    return i >= 0 ? args[i + 1] : null;
  };
  const oIdx = args.indexOf('-o');
  const outFile = (oIdx >= 0 ? args[oIdx + 1] : null) || 'lod.json';
  const splitDir = flag('split');

  const graphFile = path.join(srcDir, 'graph.yaml');
  if (!fs.existsSync(graphFile)) {
    console.error(`✗ 找不到 ${graphFile}`);
    process.exit(1);
  }
  const graph = parseYaml(fs.readFileSync(graphFile, 'utf8'));
  const errors = [];
  const seen = new Set();

  const normalizeEdge = (e, where) => {
    if (!e || !e.from || !e.to) throw new Error(`${where}：边缺 from/to`);
    return { from: String(e.from), to: String(e.to), ...(e.label ? { label: String(e.label) } : {}) };
  };

  const walk = (spec, parentId) => {
    if (!spec || typeof spec !== 'object') throw new Error('节点必须是对象');
    const local = String(spec.id ?? '').trim();
    if (!local) throw new Error(`${parentId || '/'}：节点缺 id`);
    if (/[\s/]/.test(local)) throw new Error(`${local}：id 不能带空格或斜杠`);
    const id = parentId ? parentId + '/' + local : local;
    if (seen.has(id)) throw new Error(`${id}：id 重复`);
    seen.add(id);

    const card = readCard(spec.card ? path.resolve(srcDir, spec.card) : null);
    const size = Array.isArray(spec.size) && spec.size.length === 2
      ? spec.size.map(Number)
      : estimate(card.text || spec.summary || spec.title || '');

    const node = {
      id,
      title: spec.title || local,
      ...(spec.summary ? { summary: String(spec.summary) } : {}),
      ...(spec.warn ? { warn: true } : {}),
      kind: 'md',
      html: card.html,
      w: size[0], h: size[1],
      children: (spec.nodes || []).map(child => walk(child, id)),
      edges: (spec.edges || []).map(e => normalizeEdge(e, id)),
    };
    return node;
  };

  const roots = (graph.nodes || []).map(n => walk(n, ''));
  const rootEdges = (graph.edges || []).map(e => normalizeEdge(e, '/'));

  // 边的两端必须在本层；跨容器要写 cross_edges，用完整路径。
  const checkScope = (id, children, edges) => {
    const local = new Set(children.map(c => c.id.split('/').pop()));
    for (const e of edges) {
      for (const end of [e.from, e.to]) {
        if (!local.has(end)) errors.push(`${id || '/'}：边 ${e.from} -> ${e.to} 里的 ${end} 不是这一层的节点`);
      }
    }
    children.forEach(c => checkScope(c.id, c.children, c.edges));
  };
  checkScope('', roots, rootEdges);

  const allIds = new Set();
  const collect = n => { allIds.add(n.id); n.children.forEach(collect); };
  roots.forEach(collect);
  const cross = (graph.cross_edges || []).map(e => normalizeEdge(e, 'cross_edges'));
  for (const e of cross) {
    for (const end of [e.from, e.to]) {
      if (!allIds.has(end)) errors.push(`cross_edges：${e.from} -> ${e.to} 里的 ${end} 不在图上（要写完整路径）`);
    }
  }

  if (errors.length) {
    console.error('✗ 校验没过：\n  ' + errors.join('\n  '));
    process.exit(1);
  }

  const data = {
    schema_version: 1,
    diagram_type: 'lod',
    meta: {
      title: graph.title || '未命名',
      ...(flag('output') || graph.output ? { output: flag('output') || graph.output } : {}),
      ...(flag('hint') || graph.hint ? { hint: flag('hint') || graph.hint } : {}),
      ...(flag('quality') || graph.quality ? { quality_profile: flag('quality') || graph.quality } : {}),
    },
    roots,
    edges: rootEdges,
    cross_edges: cross,
  };

  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2) + '\n');

  let count = 0;
  const tally = n => { count++; n.children.forEach(tally); };
  data.roots.forEach(tally);

  let fileCount = 1;
  if (splitDir) {
    fs.rmSync(splitDir, { recursive: true, force: true });
    fs.mkdirSync(splitDir, { recursive: true });
    const files = {};
    const split = (node, depth) => {
      if (depth <= 1 && node.children.length) {
        const name = node.id.replace(/\//g, '__') + '.json';
        files[name] = { id: node.id, title: node.title, nodes: node.children };
        return { ...node, children: [], file: name };
      }
      return { ...node, children: node.children.map(k => split(k, depth + 1)) };
    };
    const index = { ...data, roots: data.roots.map(r => split(r, 0)) };
    fs.writeFileSync(path.join(splitDir, 'lod.index.json'), JSON.stringify(index, null, 2) + '\n');
    for (const [name, sub] of Object.entries(files)) {
      const target = path.join(splitDir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(sub, null, 2) + '\n');
    }
    fileCount = Object.keys(files).length + 1;
  }

  const kb = (Buffer.byteLength(JSON.stringify(data)) / 1024).toFixed(1);
  console.log(`✓ ${count} 个节点 · ${fileCount} 个文件 · ${kb} KB · ${outFile}`);
}

main(process.argv);
