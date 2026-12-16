/**
 * 行式源目录  ->  Archify `lod` 文档（编译期 IR）
 *
 * 源目录的形状（目录即拓扑）：
 *
 *   graph/
 *     index.lod          这一层的流程：title / node / edge / cross
 *     <id>.md            卡片 <id> 的内容：纯 CommonMark，由 marked 渲染
 *     <id>/index.lod     卡片 <id> 的内容：又一张流程（同样的行式格式）
 *
 * index.lod 每行一条记录，字段用 `|` 隔开，没有缩进、引号、大括号：
 *
 *   title | 一次下单请求怎么走完        （只在根文件）
 *   hint  | 悬停亮起 · 单击卡片看内部    （只在根文件）
 *   node  | gateway | 网关 | 所有流量从这里进来
 *   node  | notify  | 通知
 *   warn  | retry
 *   edge  | gateway -> order | 路由过去
 *   cross | gateway -> notify | 兜底重试  （只在根文件，写完整路径）
 *
 * 编译器是严格的行解析：关键词白名单、字段数、端点是否存在、有没有同名
 * 卡片既带 md 又带子目录——全部直接报错并给出行号，不猜。
 * Markdown 正文交给 vendor/marked.esm.js 渲染，这里只有一句 marked.parse()。
 */
import fs from 'node:fs';
import path from 'node:path';
import { marked } from './vendor/marked.esm.js';

const ID_RE = /^[A-Za-z0-9_-]+$/;
const MAX_WIDTH = 340;      // md 卡片的正文宽度上限（设计像素）
const W0 = 252, H0 = 86;    // 引擎里的默认卡片尺寸，作估算兜底

marked.setOptions({ breaks: false, gfm: true });

/* ─────────── 尺寸估算（不读 DOM） ─────────── */
const isWide = ch => ch.charCodeAt(0) > 0x2e7f;
const textPx = (s, px) => [...String(s)].reduce((w, c) => w + (isWide(c) ? px : px * 0.56), 0);
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));

/** 折叠态卡面：标题 + 摘要 */
function faceSize(title, summary) {
  const tw = textPx(title || '', 12) + 26;
  const sw = summary ? textPx(summary, 10.5) + 22 : 0;
  return [clamp(150, 320, Math.round(Math.max(tw, sw, 120))), summary ? 74 : 52];
}

/** Markdown 卡片展开后的整块尺寸：按正文字符数与折行粗估 */
function mdSize(src) {
  const plain = src
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '')
    .replace(/[|*_`>]/g, '')
    .trim();
  let widest = 0, height = 34;
  for (const raw of plain.split('\n')) {
    const line = raw.trim();
    if (!line) { height += 4; continue; }
    const px = textPx(line, 9.8);
    widest = Math.max(widest, Math.min(px, MAX_WIDTH - 20));
    const wraps = Math.max(1, Math.ceil(px / (MAX_WIDTH - 20)));
    height += wraps * 15.4;
  }
  return [clamp(180, MAX_WIDTH, Math.round(widest + 26)), clamp(72, 400, Math.round(height + 8))];
}

/* ─────────── index.lod 行解析 ─────────── */
function parseLodFile(file, isRoot, errors) {
  const layer = { title: null, hint: null, nodes: [], edges: [], cross: [] };
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const where = (i) => `${path.relative(process.cwd(), file)}:${i + 1}`;

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cols = line.split('|').map(s => s.trim());
    const kw = cols[0];
    const need = (min, max = min) => {
      if (cols.length < min + 1 || cols.length > max + 1) {
        errors.push(`${where(i)}: "${kw}" 需要 ${min}${max !== min ? '~' + max : ''} 个字段，收到 ${cols.length - 1} 个 — ${line}`);
        return false;
      }
      return true;
    };

    if (kw === 'title') {
      if (!need(1) || !isRoot) { if (!isRoot) errors.push(`${where(i)}: title 只能写在根 index.lod`); return; }
      layer.title = cols[1];
    } else if (kw === 'hint') {
      if (!need(1) || !isRoot) { if (!isRoot) errors.push(`${where(i)}: hint 只能写在根 index.lod`); return; }
      layer.hint = cols[1];
    } else if (kw === 'node') {
      if (!need(2, 3)) return;
      const [, id, title, summary] = cols;
      if (!ID_RE.test(id)) { errors.push(`${where(i)}: id "${id}" 只能用字母、数字、- 和 _`); return; }
      layer.nodes.push({ id, title, ...(summary ? { summary } : {}), _line: where(i) });
    } else if (kw === 'warn') {
      if (!need(1)) return;
      layer.warnIds = layer.warnIds || new Set();
      layer.warnIds.add(cols[1]);
    } else if (kw === 'edge') {
      if (!need(1, 2)) return;
      const m = /^(\S+)\s*->\s*(\S+)$/.exec(cols[1]);
      if (!m) { errors.push(`${where(i)}: edge 的端点要写成 a -> b`); return; }
      layer.edges.push({ from: m[1], to: m[2], ...(cols[2] ? { label: cols[2] } : {}), _line: where(i) });
    } else if (kw === 'cross') {
      if (!isRoot) { errors.push(`${where(i)}: cross 只能写在根 index.lod`); return; }
      if (!need(1, 2)) return;
      const m = /^(\S+)\s*->\s*(\S+)$/.exec(cols[1]);
      if (!m) { errors.push(`${where(i)}: cross 的端点要写成 a -> b`); return; }
      layer.cross.push({ from: m[1], to: m[2], ...(cols[2] ? { label: cols[2] } : {}), _line: where(i) });
    } else {
      errors.push(`${where(i)}: 不认识的关键词 "${kw}"（可用：title / hint / node / warn / edge / cross）`);
    }
  });

  // 同一层内校验：id 唯一、边端点在本层、warn 指向存在的卡
  const ids = new Set();
  for (const n of layer.nodes) {
    if (ids.has(n.id)) errors.push(`${n._line}: id "${n.id}" 在本层重复`);
    ids.add(n.id);
  }
  for (const e of layer.edges) {
    for (const end of [e.from, e.to]) {
      if (!ids.has(end)) errors.push(`${e._line}: 边 ${e.from} -> ${e.to} 里的 "${end}" 不是本层的卡（本层有：${[...ids].join(', ')}）`);
    }
  }
  for (const id of layer.warnIds || []) {
    if (!ids.has(id)) errors.push(`${path.relative(process.cwd(), file)}: warn 里的 "${id}" 不在这一层`);
  }
  for (const n of layer.nodes) if (layer.warnIds?.has(n.id)) n.warn = true;
  return layer;
}

/* ─────────── 把源目录编译成 IR ─────────── */
function compileSource(srcDir) {
  const errors = [];
  const indexFile = path.join(srcDir, 'index.lod');
  if (!fs.existsSync(indexFile)) throw new Error(`找不到 ${indexFile}`);

  const buildLayer = (dir, isRoot) => {
    const file = path.join(dir, 'index.lod');
    const layer = parseLodFile(file, isRoot, errors);
    const children = [];
    const declared = new Set();

    for (const rec of layer.nodes) {
      declared.add(rec.id + '.md');
      declared.add(rec.id);
      const mdFile = path.join(dir, rec.id + '.md');
      const subDir = path.join(dir, rec.id);
      const flowFile = path.join(subDir, 'index.lod');
      const hasMd = fs.existsSync(mdFile);
      const hasFlow = fs.existsSync(flowFile);

      if (hasMd && hasFlow) {
        errors.push(`${rec._line}: "${rec.id}" 同时有 ${rec.id}.md 和 ${rec.id}/index.lod，一张卡只能是一种内容`);
        continue;
      }

      const node = { id: rec.id, title: rec.title };
      if (rec.summary) node.summary = rec.summary;
      if (rec.warn) node.warn = true;

      if (hasMd) {
        const src = fs.readFileSync(mdFile, 'utf8');
        const [w, h] = mdSize(src);
        node.kind = 'md';
        node.html = marked.parse(src);
        node.w = w; node.h = h;
      } else if (hasFlow) {
        const [w, h] = faceSize(rec.title, rec.summary || '');
        node.w = w; node.h = h;
        const inner = buildLayer(subDir, false);
        node.children = inner.children;
        node.edges = inner.edges;
      } else {
        const [w, h] = faceSize(rec.title, rec.summary || '');
        node.w = w; node.h = h;
      }
      children.push(node);
    }

    // 目录里多出来的文件/目录 = 没在 index.lod 声明的孤儿
    for (const name of fs.readdirSync(dir)) {
      if (name === 'index.lod' || name.startsWith('.')) continue;
      if (name.endsWith('.md') && !declared.has(name)) {
        errors.push(`${path.join(path.relative(process.cwd(), dir), name)}: 没有对应的 node 记录（是否忘了写 node | ${name.slice(0, -3)} | ...）`);
        continue;
      }
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        if (!declared.has(name)) {
          errors.push(`${path.join(path.relative(process.cwd(), dir), name)}/: 没有对应的 node 记录`);
        } else if (!fs.existsSync(path.join(full, 'index.lod'))) {
          errors.push(`${path.join(path.relative(process.cwd(), dir), name)}/: 目录里缺 index.lod`);
        }
      }
    }

    return { children, edges: layer.edges.map(({ _line, ...e }) => e), title: layer.title, hint: layer.hint, cross: layer.cross };
  };

  const root = buildLayer(srcDir, true);
  if (!root.title) errors.push(`${path.relative(process.cwd(), indexFile)}: 缺 title | ... 记录`);

  // 把每个节点按路径登记，顺便查跨层边与重复路径
  const byPath = new Map();
  const register = (nodes, prefix) => {
    for (const n of nodes) {
      const p = prefix ? prefix + '/' + n.id : n.id;
      if (byPath.has(p)) errors.push(`节点路径重复：${p}`);
      byPath.set(p, n);
      if (n.children) register(n.children, p);
    }
  };
  register(root.children, '');
  for (const e of root.cross) {
    for (const end of [e.from, e.to]) {
      if (!byPath.has(end)) errors.push(`cross: ${e.from} -> ${e.to} 里的 "${end}" 不是一条从根出发的完整路径`);
    }
  }

  return {
    data: {
      schema_version: 1,
      diagram_type: 'lod',
      meta: {
        title: root.title || path.basename(srcDir),
        hint: root.hint || undefined,
      },
      roots: root.children,
      edges: root.edges,
      cross_edges: root.cross.map(({ _line, ...e }) => e),
    },
    errors,
  };
}

function main(argv) {
  const args = argv.slice(2);
  const flag = name => {
    const i = args.indexOf('--' + name);
    return i >= 0 ? args[i + 1] : null;
  };
  const oIdx = args.indexOf('-o');
  const positional = args.filter((a, i) => !a.startsWith('-') && !(args[i - 1] || '').startsWith('-'));
  const srcDir = positional[0] || 'examples/likec4';
  const outFile = (oIdx >= 0 ? args[oIdx + 1] : null) || 'lod.json';

  const { data, errors } = compileSource(path.resolve(srcDir));
  if (flag('quality') || flag('output') || flag('hint')) {
    if (flag('quality')) data.meta.quality_profile = flag('quality');
    if (flag('output')) data.meta.output = flag('output');
    if (flag('hint')) data.meta.hint = flag('hint');
  }
  if (errors.length) {
    console.error(`✗ 校验没过（${errors.length} 条）：\n  ` + errors.join('\n  '));
    process.exit(1);
  }

  // undefined 字段不落盘
  const clean = JSON.parse(JSON.stringify(data));
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(clean, null, 2) + '\n');

  let count = 0, mdCount = 0, flowCount = 0;
  const tally = (ns) => {
    for (const n of ns) {
      count++;
      if (n.children) { flowCount++; tally(n.children); } else if (n.html != null) mdCount++;
    }
  };
  tally(clean.roots);
  const kb = (Buffer.byteLength(JSON.stringify(clean)) / 1024).toFixed(1);
  console.log(`✓ ${count} 个节点（${flowCount} 个流程卡 · ${mdCount} 个 md 卡）· ${kb} KB · ${outFile}`);
}

main(process.argv);