#!/usr/bin/env node
/**
 * Markdown 目录树 → LOD 数据（lod-canvas 的输入格式）
 *
 * 正本是纯标准 Markdown，一个目录 = 一个节点，一个 md = 一张卡：
 *
 *     doc/
 *     ├── _index.md            整个图的标题 + 根顺序 + 根层边 + 跨层边
 *     ├── text/
 *     │   ├── _index.md        节点「你写的文本」：标题 / 摘要 / 本层边 / 本层尺寸
 *     │   ├── c4.md            叶子概念卡：标题 + 摘要 + 正文
 *     │   └── model.md
 *     └── ...
 *
 * 不引入任何自定义语法：
 *     # 标题          _index.md 的一级标题 = 这张卡的标题
 *     > 摘要          紧跟标题的引用块；以 ⚠ 开头表示这张卡要提醒
 *     正文            列表 = 文字卡，围栏块 = 代码卡，表格 = 指标卡
 *     ## 顺序         （可选）子节点顺序，有序列表写同目录的名字
 *     ## 边           （可选）本层谁指向谁：- a -> b : 标签
 *     ## 尺寸         （可选）子节点尺寸：| 名字 | 宽 | 高 |
 *     ## 跨层边       （只写在根 _index.md）跨容器的长边，写完整路径
 *
 * id = 目录路径（根下的目录名；叶子文件 = 文件名去掉 .md）
 *
 * 用法：
 *     node build-lod-data.mjs <doc 目录> [-o lod.json] [--split <输出目录>]
 */

import fs from 'node:fs';
import path from 'node:path';

const INDEX_NAME = '_index.md';
const EDGE_RE = /^[-*]\s+(\S+)\s*->\s*(\S+)\s*(?::\s*(.*))?$/;

const readText = p =>
  fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/** 标题 / 摘要 / 其余正文 */
function parseHead(src) {
  const lines = src.split('\n');
  let i = 0;
  let title = null;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && lines[i].startsWith('# ')) {
    title = lines[i].slice(2).trim();
    i++;
  }

  let j = i;
  while (j < lines.length && !lines[j].trim()) j++;
  const quote = [];
  while (j < lines.length && lines[j].trimStart().startsWith('>')) {
    quote.push(lines[j].replace(/^\s*>\s?/, ''));
    j++;
  }
  let summary = quote.map(q => q.trim()).join(' ').trim();
  const warn = summary.startsWith('⚠');
  if (warn) summary = summary.replace(/^⚠\s*/, '');
  return { title, summary, warn, body: lines.slice(j).join('\n').trim() };
}

/** 按 ## 切小节；'_' 是第一个 ## 之前的正文 */
function sections(src) {
  const out = {};
  let cur = '_';
  let buf = [];
  for (const line of src.split('\n')) {
    const m = /^##\s+(.+)$/.exec(line);
    if (m) {
      out[cur] = buf.join('\n');
      cur = m[1].trim();
      buf = [];
    } else {
      buf.push(line);
    }
  }
  out[cur] = buf.join('\n');
  return out;
}

function inferKind(body) {
  if (/^\s*```/m.test(body)) return 'code';
  if (/^\s*\|.*\|\s*$/m.test(body)) return 'metrics';
  return 'text';
}

function parseBody(kind, body) {
  if (kind === 'code') {
    let lines = body.split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    let lang = '';
    if (lines.length && lines[0].trim().startsWith('```')) {
      lang = lines[0].trim().replace(/^`+/, '').trim();
      lines = lines.slice(1);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length && lines[lines.length - 1].trim().startsWith('```')) lines.pop();
    return { body: lines.join('\n'), lang: lang || null };
  }

  if (kind === 'metrics') {
    const rows = [];
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line.startsWith('|')) continue;
      const cells = line.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      if (!cells.length) continue;
      if (/^[-: ]*$/.test(cells.join(''))) continue;
      if (['id', '指标', '名称'].includes(cells[0])) continue;
      const val = cells[1] ?? '';
      rows.push([cells[0], /^\d+$/.test(val) ? Number(val) : val]);
    }
    return { rows };
  }

  const lines = [];
  for (const raw of body.split('\n')) {
    let s = raw.trim();
    if (!s) continue;
    s = s.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '');
    lines.push(s);
  }
  return { lines };
}

const cjkWidth = s =>
  [...s].reduce((w, c) => w + (c.charCodeAt(0) > 127 ? 2 : 1), 0);

/** 没写尺寸时按内容估一个：宽看最长一行，高看行数 */
function estimate(n) {
  let w = 252;
  let h = 86;
  if (n.kind === 'code') {
    const lines = (n.body || '').split('\n');
    w = Math.max(...lines.map(l => l.length), 12) * 7.2 + 28;
    h = lines.length * 16 + 44;
  } else if (n.kind === 'metrics') {
    const rows = n.rows || [];
    w = 200;
    h = 40 + rows.length * 22;
  } else if (n.kind === 'text') {
    const lines = n.lines || [];
    w = Math.max(...lines.map(cjkWidth), 8) * 6.6 + 28;
    h = 36 + lines.length * 20;
  }
  if (n.children && n.children.length) {
    w = 240;
    h = 86; // 容器统一宽，排起来整齐
  } else if (n.summary) {
    w = Math.max(w, 220);
    h = Math.max(h, 72);
  }
  return [
    Math.round(Math.min(360, Math.max(150, w))),
    Math.round(Math.min(240, Math.max(72, h))),
  ];
}

const parseEdges = text =>
  text.split('\n').flatMap(line => {
    const m = EDGE_RE.exec(line.trim());
    return m ? [{ from: m[1], to: m[2], label: (m[3] || '').trim() }] : [];
  });

function parseSizes(text) {
  const sizes = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    if (cells.length < 3) continue;
    if (/^[-: ]*$/.test(cells.join(''))) continue;
    if (['名字', 'id', '子节点'].includes(cells[0])) continue;
    const w = Number(cells[1]);
    const h = Number(cells[2]);
    if (Number.isFinite(w) && Number.isFinite(h)) sizes[cells[0]] = [w, h];
  }
  return sizes;
}

const parseOrder = text =>
  text.split('\n').flatMap(line => {
    const m = /^\s*\d+\.\s+(\S+)\s*$/.exec(line);
    return m ? [m[1]] : [];
  });

/** 走一遍 doc 树，每个有 _index.md 的目录 = 一个节点 */
function scan(srcDir) {
  const nodes = {};
  const errors = [];
  const shared = { title: '未命名', order: [], cross: [], edges: [] };

  const relOf = d => {
    const rel = path.relative(srcDir, d).split(path.sep).join('/');
    return rel === '.' ? '' : rel;
  };
  const full = (nid, k) => (nid ? nid + '/' : '') + k;

  const visit = dir => {
    const nid = relOf(dir);
    const src = readText(path.join(dir, INDEX_NAME));
    const head = parseHead(src);
    const secs = sections(src);
    const sec = name => {
      for (const [k, v] of Object.entries(secs)) if (k.trim() === name) return v;
      return '';
    };

    const isRoot = nid === '';
    const plain = head.body.split(/^##\s/m)[0].trim();
    const kind = inferKind(plain);
    const parsed = parseBody(kind, plain);

    const kids = [];
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        if (fs.existsSync(path.join(p, INDEX_NAME))) {
          kids.push(name);
          visit(p);
        } else {
          errors.push(`${relOf(p)}: 目录里缺 ${INDEX_NAME}`);
        }
      } else if (name.endsWith('.md') && name !== INDEX_NAME) {
        const stem = name.slice(0, -3);
        kids.push(stem);
        const leaf = parseHead(readText(p));
        const kkind = inferKind(leaf.body);
        nodes[full(nid, stem)] = {
          id: full(nid, stem),
          title: leaf.title,
          summary: leaf.summary,
          warn: leaf.warn,
          kind: kkind,
          children: [],
          ...parseBody(kkind, leaf.body),
        };
      }
    }

    const order = parseOrder(sec('顺序'));
    if (order.length) {
      const a = [...order].sort().join(',');
      const b = [...kids].sort().join(',');
      if (a !== b) {
        errors.push(`${nid || '/'}：## 顺序 和实际文件对不上（写了 ${order}，实际 ${kids}）`);
      }
    }
    const ordered = order.length ? [...order, ...kids.filter(k => !order.includes(k))] : kids;

    if (isRoot) {
      shared.title = head.title || shared.title;
      shared.order = ordered.map(k => full(nid, k));
      shared.edges = parseEdges(sec('边'));
      shared.cross = parseEdges(sec('跨层边'));
      return;
    }

    nodes[nid] = {
      id: nid,
      title: head.title,
      summary: head.summary,
      warn: head.warn,
      kind,
      children: ordered.map(k => full(nid, k)),
      ...parsed,
      _sizes: parseSizes(sec('尺寸')),
      _edges: parseEdges(sec('边')).map(e => ({
        from: full(nid, e.from),
        to: full(nid, e.to),
        label: e.label,
      })),
    };
  };

  if (!fs.existsSync(path.join(srcDir, INDEX_NAME))) {
    throw new Error(`找不到 ${path.join(srcDir, INDEX_NAME)}`);
  }
  visit(srcDir);
  return { nodes, shared, errors };
}

function buildTree(nodes, shared, metaExtra = {}) {
  const { order, cross, title, edges: rootEdges } = shared;
  const errors = [];

  // 尺寸写在父层，回填到子节点
  for (const [nid, n] of Object.entries(nodes)) {
    for (const [cid, size] of Object.entries(n._sizes || {})) {
      const child = nid ? `${nid}/${cid}` : cid;
      if (nodes[child]) {
        [nodes[child].w, nodes[child].h] = size;
      } else {
        errors.push(`${nid || '/'}：## 尺寸 里的 ${cid} 不是这一层的节点`);
      }
    }
  }

  // 边：指向的节点必须存在
  const allEdges = [...rootEdges];
  for (const [nid, n] of Object.entries(nodes)) {
    for (const e of n._edges || []) {
      allEdges.push(e);
      for (const side of ['from', 'to']) {
        if (!nodes[e[side]]) errors.push(`${nid}：边 ${e.from} -> ${e.to} 的 ${side} 不存在`);
      }
    }
  }
  for (const e of cross) {
    for (const side of ['from', 'to']) {
      if (!nodes[e[side]]) errors.push(`/：跨层边 ${e.from} -> ${e.to} 的 ${side} 不存在`);
    }
  }
  for (const r of order) if (!nodes[r]) errors.push(`/：## 顺序 里的 ${r} 不存在`);
  for (const [nid, n] of Object.entries(nodes)) {
    if (!n.title) errors.push(`${nid}: 缺标题（_index.md 第一行写 # 标题）`);
  }

  const build = nid => {
    const n = nodes[nid];
    const o = { id: nid, title: n.title, kind: n.kind };
    if (n.summary) o.summary = n.summary;
    if (!n.w || !n.h) {
      const [ew, eh] = estimate(n);
      o.w = n.w || ew;
      o.h = n.h || eh;
    } else {
      o.w = n.w;
      o.h = n.h;
    }
    if (n.warn) o.warn = true;
    if (n.lang) o.lang = n.lang;
    for (const k of ['body', 'lines', 'rows']) if (n[k] && n[k].length) o[k] = n[k];
    if (n.children && n.children.length) o.children = n.children.map(build);
    return o;
  };

  const bySource = {};
  for (const e of allEdges) (bySource[e.from] ||= []).push(e);

  const attach = o => {
    if (bySource[o.id]) o.edges = bySource[o.id];
    (o.children || []).forEach(attach);
  };

  const roots = order.map(build);
  roots.forEach(attach);
  return {
    data: {
      schema_version: 1,
      diagram_type: 'lod',
      meta: { title, ...metaExtra },
      roots,
      edges: allEdges,
      cross_edges: cross,
    },
    errors,
    count: Object.keys(nodes).length,
  };
}

/** 深度 0/1 且有孩子的节点，内部单存一份（大图拆成小文件） */
function split(node, depth, out) {
  const kids = node.children;
  if (depth <= 1 && kids && kids.length) {
    const stub = {};
    for (const k of ['id', 'title', 'summary', 'w', 'h']) if (k in node) stub[k] = node[k];
    stub.file = node.id + '.json';
    const sub = { ...node };
    delete sub.children;
    sub.children = kids.map(c => split(c, depth + 1, out));
    out[node.id + '.json'] = sub;
    return stub;
  }
  if (kids && kids.length) return { ...node, children: kids.map(c => split(c, depth + 1, out)) };
  return node;
}

function main(argv) {
  const args = argv.slice(2);
  const srcDir = args.find(a => !a.startsWith('-')) || 'doc';
  const oIdx = args.indexOf('-o');
  const outFile = oIdx >= 0 ? args[oIdx + 1] : 'lod.json';
  const sIdx = args.indexOf('--split');
  const splitDir = sIdx >= 0 ? args[sIdx + 1] : null;

  const flag = name => {
    const i = args.indexOf('--' + name);
    return i >= 0 ? args[i + 1] : null;
  };

  const { nodes, shared, errors: scanErrors } = scan(path.resolve(srcDir));
  // meta 里除标题外的交付字段：输出文件名会被 deliver 用来判断是不是可移植路径。
  const metaExtra = {};
  const output = flag('output') ?? path.basename(outFile).replace(/\.json$/, '.html');
  if (output) metaExtra.output = output;
  if (flag('hint')) metaExtra.hint = flag('hint');
  if (flag('quality')) metaExtra.quality_profile = flag('quality');
  const { data, errors, count } = buildTree(nodes, shared, metaExtra);
  const all = [...scanErrors, ...errors];
  if (all.length) {
    console.error('✗ 校验没过：\n  ' + all.join('\n  '));
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2) + '\n');

  let fileCount = 1;
  if (splitDir) {
    fs.rmSync(splitDir, { recursive: true, force: true });
    fs.mkdirSync(splitDir, { recursive: true });
    const files = {};
    const index = {
      schema: 'lod-canvas/1',
      title: data.meta.title,
      roots: data.roots.map(r => split(r, 0, files)),
      edges: data.edges,
      crossEdges: data.cross_edges,
    };
    fs.writeFileSync(path.join(splitDir, 'lod.index.json'), JSON.stringify(index, null, 2) + '\n');
    for (const [name, sub] of Object.entries(files)) {
      fs.mkdirSync(path.join(splitDir, path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(splitDir, name), JSON.stringify(sub, null, 2) + '\n');
    }
    fileCount = Object.keys(files).length + 1;
  }

  const kb = (Buffer.byteLength(JSON.stringify(data)) / 1024).toFixed(1);
  console.log(`✓ ${count} 个节点 · ${fileCount} 个文件 · ${kb} KB · ${outFile}`);
}

main(process.argv);
