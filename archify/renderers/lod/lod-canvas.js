/* ════════════════════════════════════════════════════════════════════════
   LOD Canvas —— 一张画布上的可下钻结构图（框架无关）
   ------------------------------------------------------------------------
   一条规则：每深一层，世界尺寸缩 K 倍。每一层都是同一套有向图：
   节点 + 带标签的边，从上往下分层排布。某个节点展开时，它自己就在
   原位长成下一张图，镜头不动。

     import { createLodCanvas } from './lod-canvas.js'
     const view = createLodCanvas(document.querySelector('#host'), { data })
     view.fit()

   数据格式见 README.md 与 examples/。
   ════════════════════════════════════════════════════════════════════════ */

// 样式表按需注入：只有显式给了 cssHref 才会插 <link>，方便渲染器把 CSS
// 直接内联进产物（也避免产物里留下一个指向外部文件的引用）。
let cssLink = null;
function ensureCSS(href){
  if (!href || cssLink || document.querySelector('link[data-lod-canvas]')) return;
  cssLink = document.createElement('link');
  cssLink.rel = 'stylesheet';
  cssLink.href = href;
  cssLink.setAttribute('data-lod-canvas', '');
  document.head.appendChild(cssLink);
}

let SEQ = 0;
const ESC = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function createLodCanvas(host, options = {}){
  if (!host) throw new Error('createLodCanvas: 需要一个宿主元素');
  if (options.css !== false) ensureCSS(options.cssHref);

  const UID = 'lod' + (++SEQ) + '_';
  const root = host;
  root.classList.add('lodc-host');

  root.innerHTML = `
    <div class="lodc-stage">
      <div class="lodc-world">
        <svg class="lodc-wires"></svg>
        <svg class="lodc-xwires"><defs>
          <marker id="${UID}arwX" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4" markerHeight="4"
            orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#0ea5e9"/></marker>
        </defs><g class="lodc-xg"></g></svg>
      </div>
      ${options.chrome === false ? '' : `
      <div class="lodc-topbar">
        <span class="lodc-name"></span>
        <span class="lodc-hint"></span>
        <span class="lodc-src"></span>
        <span class="lodc-crumb"></span>
      </div>
      <div class="lodc-ruler"></div>
      <div class="lodc-hud">
        <div>scale <b class="lodc-hs">—</b></div>
        <div class="lodc-bar"><span></span></div>
      </div>
      <button class="lodc-btn lodc-reset" type="button">全景</button>
      <button class="lodc-btn lodc-play" type="button">▶ 播放流程</button>`}
    </div>`;

  const q = sel => root.querySelector(sel);
  const stage = q('.lodc-stage');
  const els = {
    stage,
    world: q('.lodc-world'),
    wires: q('.lodc-wires'),
    xwires: q('.lodc-xwires'),
    xg: q('.lodc-xg'),
    topbar: q('.lodc-topbar'),
    name: q('.lodc-name'),
    hintEl: q('.lodc-hint'),
    srcEl: q('.lodc-src'),
    crumb: q('.lodc-crumb'),
    ruler: q('.lodc-ruler'),
    hud: q('.lodc-hud'),
    hs: q('.lodc-hs'),
    hb: q('.lodc-bar > span'),
    reset: q('.lodc-reset'),
    play: q('.lodc-play'),
  };
  // chrome 关闭时给几个哑元素，省掉满屏的判空
  ['crumb','ruler','hs','hb','reset','play','name','hintEl','srcEl'].forEach(k=>{
    if (!els[k]) els[k] = document.createElement('span');
  });
  if (options.title != null && els.name) els.name.textContent = options.title;
  if (options.hint != null && els.hintEl) els.hintEl.innerHTML = options.hint;

  const VW = () => stage.clientWidth  || root.clientWidth  || 1024;
  const VH = () => stage.clientHeight || root.clientHeight || 768;

  const uidHTML = h => String(h)
    .replace(/#arw/g, '#' + UID + 'arw')
    .replace(/id="arw/g, 'id="' + UID + 'arw');

  /* 窗口级监听集中登记，destroy 时一次性摘掉 */
  const bound = [];
  const win = (type, fn, opts) => { addEventListener(type, fn, opts); bound.push([type, fn, opts]); };

  let destroyed = false;
  const pendingOpen = [];

const K = 0.68;
const WMIN = 330, WMAX = 520;
const PAD = 14, LY = 52, LX = 62, LANE = 46;
const W0 = 252, H0 = 86;

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const lerp=(a,b,t)=>a+(b-a)*t;
const sstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};

/* ── LikeC4 的调色板：元素实色填充 + 同色描边 + 浅色文字 ── */
const PAL = {
  blue:  {fill:'#3b82f6', stroke:'#2563eb', hi:'#eff6ff', lo:'#bfdbfe'},
  sky:   {fill:'#0284c7', stroke:'#0369a1', hi:'#f0f9ff', lo:'#b6ecf7'},
  green: {fill:'#428a4f', stroke:'#2d5d39', hi:'#f8fafc', lo:'#c2f0c2'},
  indigo:{fill:'#6366f1', stroke:'#4f46e5', hi:'#eef2ff', lo:'#c7d2fe'},
  amber: {fill:'#A35829', stroke:'#7E451D', hi:'#FFE0C2', lo:'#f9b27c'},
  slate: {fill:'#64748b', stroke:'#475569', hi:'#f8fafc', lo:'#cbd5e1'},
};
const HUES = ['blue','sky','green','indigo'];

/* 容器按 id 稳定取色；叶子统一 slate（C4 里组件就是灰的）；warn 用琥珀 */
function ensurePal(n){
  if (n._pal) return;
  if (n.warn) n._pal = 'amber';
  else if (!(n.kids.length || n._file)) n._pal = 'slate';
  else {
    let h = 7;
    for (const ch of n.id) h = (h*31 + ch.charCodeAt(0)) % 9973;
    n._pal = HUES[h % HUES.length];
  }
  const p = PAL[n._pal];
  n._el.style.setProperty('--c-fill', p.fill);
  n._el.style.setProperty('--c-stroke', p.stroke);
  n._el.style.setProperty('--c-hi', p.hi);
  n._el.style.setProperty('--c-lo', p.lo);
}

/* 两个十六进制颜色之间插值：t=0 取 a，t=1 取 b */
function mixHex(a, b, t){
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
  const g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
  const bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return `rgb(${r},${g},${bl})`;
}

/* 关系标签：LikeC4 那种深色胶囊 + 浅灰字 */
const EDGE_INK = '#8D8D8D', PILL_BG = '#18191B', PILL_INK = '#C9C9C9';
const CROSS_INK = '#0ea5e9', CROSS_BG = '#082f49', CROSS_INK_TX = '#d4f2ff';

function pill(cx, cy, text, fs, bg, ink, op){
  let w = 0;
  for (const ch of text) w += (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 1 : 0.56) * fs;
  const padX = fs * 0.5, h = fs * 1.62;
  return `<g opacity="${op}">`
    + `<rect x="${(cx - w/2 - padX).toFixed(2)}" y="${(cy - h/2).toFixed(2)}"`
    + ` width="${(w + padX*2).toFixed(2)}" height="${h.toFixed(2)}" rx="${(fs*0.28).toFixed(2)}" fill="${bg}"/>`
    + `<text x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" text-anchor="middle"`
    + ` dominant-baseline="central" fill="${ink}" font-size="${fs}"`
    + ` font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${text}</text></g>`;
}

/* ─────────── 文档数据 ───────────
   正本拆成 system/ 下的一堆 json：index 只记"有哪些根"，
   每个根自己的内部在它自己的文件里，展开时才去取。
   取不到（比如离线单个 html）就退回页面里内联的那一份。 */
let ROOT_EDGES = [], ALL_EDGES = [];
let XE = [];
const DATA_BASE = options.dataBase || '';
const BASE_URL = options.baseURL || document.baseURI;

let INLINE_CHUNKS = null;
function inlineChunks(){
  if (INLINE_CHUNKS) return INLINE_CHUNKS;
  const el = typeof document !== 'undefined' && document.getElementById('lod-inline-data');
  if (!el) return null;
  try { INLINE_CHUNKS = JSON.parse(el.textContent).chunks || null; } catch {}
  return INLINE_CHUNKS;
}
async function getJSON(url){
  const emb = inlineChunks();
  if (emb) {
    let key = typeof url === 'string' ? url : String(url);
    if (emb[key] == null) {
      let path = key;
      try { path = new URL(key, typeof location !== 'undefined' ? location.href : 'http://x/').pathname; } catch {}
      key = Object.keys(emb).find(k => path === k || path.endsWith('/' + k));
    }
    if (key && emb[key] != null) return typeof emb[key] === 'string' ? JSON.parse(emb[key]) : emb[key];
  }
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(url + ' → ' + r.status);
  return r.json();
}

/* 索引也可以从文件读：{ dataBase: 'system/', indexFile: 'lod.index.json' } */
async function loadIndex(){
  if (!options.dataBase) return Object.assign({}, options.data, { source: 'inline' });
  try {
    const idx = await getJSON(new URL(DATA_BASE + (options.indexFile || 'lod.index.json'), BASE_URL));
    if (!idx || !idx.roots) throw new Error('bad index');
    return Object.assign({}, idx, { source: 'files' });
  } catch (e) {
    return Object.assign({}, options.data || { roots: [] }, { source: 'inline' });
  }
}

/* ─────────── 建 DOM ─────────── */
let ROOTS = [];

function nodeOf(spec, lv, parent){
  const n = {
    id: spec.id || ('n' + Math.random().toString(36).slice(2, 7)),
    t: spec.title || spec.id, s: spec.summary || '',
    kind: spec.kind, warn: spec.warn,
    w0: spec.w || W0, h0: spec.h || H0,
    edges: spec.edges || [], kids: [],
    _lv: lv, _k: Math.pow(K, lv), _d: 0, _open: false, _p: parent || null,
    _file: spec.file || spec.md || null,
    _md: !!spec.md, _count: spec.n || 0,
  };
  if (spec.html) { n.kind = 'md'; n.html = spec.html; n._mdLoaded = true; }
  if (spec.kind === 'code')    n.code  = spec.body || '';
  if (spec.kind === 'text')    n.lines = spec.lines || (spec.body ? String(spec.body).split('\n') : []);
  if (spec.kind === 'metrics') n.rows  = spec.rows || [];
  n._dwF = n.w0; n._dhF = n.h0; n._sw = n.w0; n._sh = n.h0;

  const wrap = document.createElement('div');
  wrap.className = 'n l' + lv;
  wrap.style.transform = lv === 0 ? 'none' : `scale(${K})`;
  n._el = wrap;
  return n;
}

function leafDOM(n){
  const d = document.createElement('div');
  d.className = 'lf' + (n.warn ? ' warn' : '');
  let h = `<div class="lt">${n.t}</div>`;
  if (n.s) h += `<div class="lsum">${n.s}</div>`;
  // md 正文是构建期用 marked 渲染好的 HTML，点击后才 fetch 回来放进 .md。
  if (n.html != null) h += `<div class="md">${n.html}</div>`;
  if (n.kind === 'code') h += `<pre>${String(n.code || '').replace(/&/g,'&amp;').replace(/</g,'&lt;')}</pre>`;
  if (n.kind === 'text') h += `<div class="tx">${(n.lines||[]).join('<br>')}</div>`;
  if (n.kind === 'metrics') h += (n.rows||[]).map(([k,v])=>
      `<div class="mt">${k}<i style="--w:${Math.min(100,v)}%"></i><em>${v}</em></div>`).join('');
  d.innerHTML = h;
  return d;
}

/* 卡面与正文的像素尺寸都由浏览器实测，数据文件里不存 w/h。
   测量必须放进已在文档里的宿主：节点刚 mount 时还可能处于游离状态，
   游离元素的 offsetWidth/offsetHeight 恒为 0。 */
let MEASURE_HOST = null;
function measureHost(){
  if (!MEASURE_HOST || !MEASURE_HOST.isConnected){
    MEASURE_HOST = document.createElement('div');
    MEASURE_HOST.className = 'lodc-host';
    MEASURE_HOST.setAttribute('aria-hidden', 'true');
    MEASURE_HOST.style.cssText = 'position:fixed!important;left:-99999px!important;top:0!important;width:0!important;height:0!important;overflow:visible!important;visibility:hidden!important;pointer-events:none!important;';
    document.body.appendChild(MEASURE_HOST);
  }
  return MEASURE_HOST;
}
function sizeLeafFromDOM(n){
  const lf = n._lf; if (!lf) return;
  const probe = lf.cloneNode(true);
  probe.style.cssText = 'position:absolute;left:0;top:0;inset:auto;box-sizing:border-box;width:max-content;height:auto;visibility:hidden;pointer-events:none;box-shadow:none;';
  const md = probe.querySelector('.md');
  if (md) md.style.display = 'none';
  measureHost().appendChild(probe);
  // 卡面实际宽度就是 wrap 宽度（border-box 外框），所以按外框量。
  const fw = clamp(Math.ceil(probe.getBoundingClientRect().width), 110, 320);
  // 以最终夹取后的宽度再量一次高度：长摘要会折行，必须按实际折行算。
  // 留 2px 余量，避免亚像素宽度差导致实际卡片多折一行被裁。
  probe.style.width = Math.max(60, fw - 2) + 'px';
  const fh = Math.max(34, Math.ceil(probe.getBoundingClientRect().height));
  if (md && n._mdLoaded){
    md.style.display = '';
    probe.style.width = 'max-content';
    const natW = probe.offsetWidth;
    const w = clamp(Math.round(natW), 180, 340);
    probe.style.width = Math.max(120, w - 2) + 'px';
    n._fullW = w;
    n._fullH = Math.max(fh, Math.ceil(probe.getBoundingClientRect().height));
  }
  probe.remove();
  n.w0 = fw; n.h0 = fh;
  n._dwF = n._mdLoaded ? (n._fullW || fw) : fw;
  n._dhF = n._mdLoaded ? (n._fullH || fh) : fh;
  if (!n._mdLoaded) { n._sw = fw; n._sh = fh; }
}

function mountLeaf(n){
  const lf = leafDOM(n);
  n._el.appendChild(lf);
  n._lf = lf;
  n._lfSum = lf.querySelector('.lsum');
  n._lfMd = lf.querySelector('.md');
  sizeLeafFromDOM(n);
  dirty = true;
}

function mountBox(n){
  const box = document.createElement('div');
  box.className = 'box';
  const meta = n._file && !n._count ? '单击展开' : `${n._count || n.kids.length} 个节点 · 单击展开`;
  box.innerHTML = `<div class="hd"><span class="t">${n.t}</span><span class="b">L${n._lv}</span></div>
      ${n.s?`<div class="sum">${n.s}</div>`:''}
      <svg class="wires"><g class="own"></g></svg>
      <div class="kids"></div>
      <svg class="xwires"><g class="xg"></g></svg>
      <div class="meta">${meta}</div>`;
  n._el.appendChild(box);
  n._box = box;
  n._kids = box.querySelector('.kids');
  n._sum = box.querySelector('.sum');
  n._hd = box.querySelector('.hd');
  n._meta = box.querySelector('.meta');
  n._title = box.querySelector('.hd .t');
  n._badge = box.querySelector('.hd .b');
  n._wires = box.querySelector('.wires');
  n._wiresG = n._wires.querySelector('g.own');
  n._xwires = box.querySelector('.xwires');
  n._xg = box.querySelector('.xwires > g');
  n.kids.forEach(k => n._kids.appendChild(k._el));
}

function mount(n){
  ensurePal(n);
  if (n.kids.length || (n._file && !n._md)) mountBox(n); else mountLeaf(n);
}

function build(spec, lv, parent){
  const n = nodeOf(spec, lv, parent);
  if (spec.children && spec.children.length)
    n.kids = spec.children.map(c => { const k = build(c, lv+1, n); return k; });
  mount(n);
  return n;
}

/* 空壳节点取回内部之后，就地换成真正的容器 */
function hydrate(n, spec){
  n.t = spec.title || n.t;
  if (spec.summary !== undefined) n.s = spec.summary;
  n.warn = spec.warn;
  if (spec.html) { n.kind = 'md'; n.html = spec.html; n._mdLoaded = true; }
  if (spec.kind === 'code')    n.code  = spec.body || '';
  if (spec.kind === 'text')    n.lines = spec.lines || [];
  if (spec.kind === 'metrics') n.rows  = spec.rows || [];
  n.edges = spec.edges || [];
  n._file = null;
  n.kids = (spec.children || []).map(c => build(c, n._lv+1, n));
  n._pal = null;
  n._el.innerHTML = '';
  mount(n);
  n._d = 0;                 // 和别处一样从折叠态长出来
  dirty = true;
}

/* 首次点击才去取内容：流程卡取下一层，md 卡取正文 */
function fillLeafMd(n, chunk){
  n.html = chunk.html || '';
  n.kind = 'md';
  n._mdLoaded = true;
  n._el.innerHTML = '';
  mountLeaf(n);                     // mountLeaf 实测卡面与正文尺寸
  n._d = 0;                         // 和容器一样从卡面长到正文
}

let pendingFly = null;
async function activate(n){
  if (n._md){
    if (n._loading) return;
    if (!n._mdLoaded){
      n._loading = true;
      try {
        const doc = await getJSON(new URL(DATA_BASE + n._file, BASE_URL));
        fillLeafMd(n, doc);
        n._open = true;
        if (options.onActivate) options.onActivate({ id:n.id, title:n.t, open:true });
      } catch (e) {
        n._mdFail = true;
        if (n._lf) n._lf.classList.add('fail');
      }
      n._loading = false;
      dirty = true;
      return;
    }
    if (options.onActivate) options.onActivate({ id:n.id, title:n.t, open:!n._open });
    n._open = !n._open;
    dirty = true;
    return;
  }
  if (n._file && !n.kids.length){
    if (n._loading) return;
    n._loading = true;
    if (n._meta) n._meta.textContent = '载入中…';
    try {
      const doc = await getJSON(new URL(DATA_BASE + n._file, BASE_URL));
      hydrate(n, doc);
      n._open = true;
    } catch (e) {
      if (n._meta) n._meta.textContent = '载入失败 · ' + n._file;
    }
    n._loading = false;
    dirty = true;
    return;
  }
  if (!n.kids.length) return;              // 没有内容的空叶子
  if (options.onActivate) options.onActivate({ id:n.id, title:n.t, open:!n._open });
  n._open = !n._open;
  dirty = true;                     // 展开就在原地长，镜头不动
}

/* ─────────── 排布：把 kids 排成上→下的分层图 ─────────── */
function arrange(n){
  const idx = new Map();
  n.kids.forEach((k,i)=> idx.set(k.id || k.t, i));   // 用 id，别用标题

  const L = n.kids.map(()=>0);
  const E = [];
  (n.edges || []).forEach(e=>{
    const a = Array.isArray(e) ? e[0] : e.from;
    const b = Array.isArray(e) ? e[1] : e.to;
    const t = Array.isArray(e) ? (e[2]||'') : (e.label||'');
    if (idx.has(a) && idx.has(b) && a !== b) E.push([idx.get(a), idx.get(b), t]);
  });
  for (let it = 0; it < n.kids.length; it++){
    let ch = false;
    E.forEach(([a,b])=>{ if (L[b] < L[a] + 1){ L[b] = L[a] + 1; ch = true; } });
    if (!ch) break;
  }

  // 分层改成上下：一层一行，行内从左往右排
  const rows = [];
  n.kids.forEach((k,i)=>{ (rows[L[i]] || (rows[L[i]] = [])).push(k); });

  // 子节点自带 scale(K)，所以它在父空间里只占 design*K；根层（虚拟根）例外
  const r = (n._lv === undefined) ? 1 : K;
  n._r = r;
  let y = 0, maxW = 0;
  // 先量每行多宽，再按最宽的一行居中对齐，整张图才不是斜的
  const rowW = rows.map(row => row.reduce((a,k)=> a + k._sw*r, 0) + LX*(row.length-1));
  const widest = Math.max(...rowW.map(w=>w||0));
  rows.forEach((row, ri)=>{
    const rh = Math.max(...row.map(k=>k._sh * r));
    let x = Math.max(0, (widest - rowW[ri]) / 2);
    row.forEach(k=>{
      k._row = ri;
      k._kx = x;
      k._ky = y + (rh - k._sh*r)/2;
      x += k._sw*r + LX;
    });
    maxW = Math.max(maxW, x - LX);
    y += rh + LY;
  });

  // 跨层的边（跳过中间行）走右侧通道，不然会从中间那排卡片身上切过去
  const skip = E.some(([a,b]) => L[b] > L[a] + 1);
  n._lane = skip ? LANE : 0;
  n._cw = maxW + n._lane * 2;          // 左右各留一条通道
  if (n._lane){
    // 内容整体右移一个通道宽，通道才真的在内容外侧
    n.kids.forEach(k=>{ k._kx += n._lane; });
  }
  n._laneL = PAD + n._lane * 0.5;
  n._laneR = PAD + n._lane + maxW + n._lane * 0.5;
  n._ch = Math.max(0, y - LY);
  n._E = E.map(([a,b,t])=>({ a:n.kids[a], b:n.kids[b], t }));
}

function dOf(n){
  return sstep(WMIN, WMAX, n.w0 * n._k * cam.s);
}

function measure(n){
  const d = n._d || 0;
  if (!n.kids || !n.kids.length){
    if (n._mdLoaded){
      n._dwF = n._fullW || n.w0;
      n._dhF = n._fullH || n.h0;
      n._sw = lerp(n.w0, n._dwF, d);
      n._sh = lerp(n.h0, n._dhF, d);
    } else {
      n._sw = n._dwF = n.w0; n._sh = n._dhF = n.h0;
    }
    return { w:n._sw, h:n._sh };
  }
  n.kids.forEach(measure);
  arrange(n);

  const headH = 30 + (n.s ? 16 : 0);
  n._dwF = Math.max(n.w0, n._cw + PAD*2);
  n._dhF = Math.max(n.h0, headH + n._ch + PAD);
  n._sw = lerp(n.w0, n._dwF, d);
  n._sh = lerp(n.h0, n._dhF, d);
  return { w:n._sw, h:n._sh };
}

function place(n, x, y, w, h, ox, oy, pk, reveal){
  const e = n._el;
  e.style.left = x + 'px'; e.style.top = y + 'px';
  e.style.width = w + 'px'; e.style.height = h + 'px';
  const rv = (reveal === undefined) ? 1 : reveal;
  if (n._rv !== rv){
    n._rv = rv;
    e.style.opacity = rv.toFixed(3);
    /* 注意：这一层的 scale(K) 不能丢，否则子层按设计尺寸铺开就会互相压盖 */
    const k0 = (n._lv === undefined || n._lv === 0) ? 1 : K;
    const dy = rv > 0.999 ? '' : ` translateY(${((1 - rv) * -9).toFixed(2)}px)`;
    e.style.transform = (k0 === 1 ? '' : `scale(${k0})`) + dy;
  }
  n._dw = w; n._dh = h; n._x = x; n._y = y;
  const K0 = (pk === undefined) ? 1 : pk;    // 偏移量在父空间里，父空间 → 世界 = 父的 k
  n._wx = (ox||0) + x * K0;
  n._wy = (oy||0) + y * K0;
  n._ww = w * n._k;
  n._wh = h * n._k;
  n._pk = K0;

  const d = n._d || 0;

  /* 折叠时是一张实色元素卡（LikeC4 的 element），展开后变成淡色容器（compound） */
  if (n._box && n._pal){
    const P = PAL[n._pal];
    const a = lerp(1, 0.11, d);                 // 填充在白色上的浓度
    n._box.style.background = mixHex('#ffffff', P.fill, a);
    n._box.style.borderColor = P.stroke;
    if (n._title) n._title.style.color = mixHex(P.hi, P.stroke, d);
    if (n._badge) n._badge.style.color = mixHex(P.hi, P.stroke, d);
    if (n._sum){
      n._sum.style.color = mixHex(P.hi, '#52525b', d);
      n._sum.style.opacity = clamp(1 - d*2.4, 0, 1).toFixed(3);
    }
    if (n._meta){
      n._meta.style.color = mixHex(P.hi, P.stroke, d);
      n._meta.style.opacity = (clamp(1 - d*3, 0, 1) * 0.72).toFixed(3);
    }
  }

  if (!n.kids || !n.kids.length){
    if (n._lf){
      if (n._lfSum) n._lfSum.style.opacity = clamp(1 - d*2.4, 0, 1).toFixed(3);
      if (n._lfMd){
        n._lfMd.style.opacity = clamp((d - 0.12) * 2.2, 0, 1).toFixed(3);
      }
    }
    return;
  }

  const wo = clamp((d-0.3)*2.0, 0, 1).toFixed(3);
  n._wires.style.opacity = wo;
  if (n._xwires) n._xwires.style.opacity = wo;
  if (n._sum) n._sum.style.opacity = clamp(1 - d*2.4, 0, 1).toFixed(3);
  if (n._meta) n._meta.style.opacity = clamp(1 - d*3, 0, 1).toFixed(3);
  if (n._hd){
    const sc = 1 - (1 - K*1.03) * d;              // 标题跟着缩，和内部同量级
    n._hd.style.transform = `scale(${sc.toFixed(3)})`;
    n._hd.style.transformOrigin = '0 0';
    n._hd.style.opacity = (1 - 0.3*d).toFixed(3);
  }

  const top = lerp(32, 30*K + (n.s ? 16*K : 0) + 8, d);
  n._top = top;
  n.kids.forEach((k,i)=>{
    const p = clamp((d - 0.08 - i*0.045) / 0.42, 0, 1);   // 依次冒出来
    place(k, PAD + k._kx, top + k._ky, k._sw, k._sh, n._wx, n._wy, n._k, clamp(rv * p, 0, 1));
  });
  drawWires(n, top);
}

/* 一条边的路径：相邻行用贝塞尔，跨行绕外侧通道（左右各一条） */
function edgePath(ax, ay, bx, by, rowGap, lane, oa, ob){
  if (rowGap <= 1 || !lane){
    const dd = (by - ay) * 0.5;
    return `M${ax} ${ay} C${ax} ${ay+dd} ${bx} ${by-dd} ${bx} ${by}`;
  }
  const y1 = ay + (oa || 20), y2 = by - (ob || 20);
  const dir = lane > ax ? 1 : -1, r = 10;
  return `M${ax} ${ay}
    L${ax} ${y1-r}
    Q${ax} ${y1} ${ax+dir*r} ${y1}
    L${lane-dir*r} ${y1}
    Q${lane} ${y1} ${lane} ${y1+r}
    L${lane} ${y2-r}
    Q${lane} ${y2} ${lane-dir*r} ${y2}
    L${bx+dir*r} ${y2}
    Q${bx} ${y2} ${bx} ${y2+r}
    L${bx} ${by}`;
}

/* 三次贝塞尔上的一点，用来放标签，避开同一张卡出来的其它标签 */
function bez(p0, p1, p2, p3, t){
  const u = 1 - t;
  return u*u*u*p0 + 3*u*u*t*p1 + 3*u*t*t*p2 + t*t*t*p3;
}

function drawWires(n, top){
  // 标签按屏幕像素恒定，不然一放大就变成巨字
  const fs = (10 / (n._k * cam.s)).toFixed(2);
  const lo = clamp((cam.s - 0.34)/0.26, 0, 1).toFixed(2);
  const dOpen = n._d || 0;
  let s = '', liL = 0, liR = 0, ei = 0;
  const midX = PAD + (n._cw - n._lane*2)/2;
  n._E.forEach(({a,b,t})=>{
    const ax = PAD + a._kx + a._sw*n._r/2, ay = top + a._ky + a._sh*n._r;
    const bx = PAD + b._kx + b._sw*n._r/2, by = top + b._ky;
    const sk = (b._row||0) - (a._row||0) > 1;
    const left = ax < midX;
    let lane = 0, idx = 0;
    if (sk && n._lane){
      idx = left ? (liL++) : (liR++);
      lane = left ? n._laneL + idx*9 : n._laneR - idx*9;
    }
    const oa = 16 + (idx % 3) * 9, ob = 16 + ((idx + 1) % 3) * 9;
    const gp = clamp((dOpen - 0.28)/0.55, 0, 1);            // 线随时间生长
    const dpath = edgePath(ax, ay, bx, by, (b._row||0) - (a._row||0), lane, oa, ob);
    s += `<path d="${dpath}" pathLength="100" stroke-dasharray="100"
      stroke-dashoffset="${(100*(1-gp)).toFixed(1)}"
      ${gp > 0.92 ? 'marker-end="url(#arw)"' : ''}/>`;
    if (gp > 0.55){
      const ink = n._pal ? PAL[n._pal].stroke : '#0ea5e9';
      s += `<path d="${dpath}" style="stroke:${ink};stroke-width:1.8;stroke-linecap:round"
        opacity="${((gp-0.55)/0.45*0.9).toFixed(2)}" ${flowDash(n._k*cam.s)}/>`;
    }
    if (t){
      let tx, ty;
      if (lane){ tx = lane; ty = (ay + by)/2; }
      else {
        const dd = (by-ay)*0.5, tt = (ei++ % 2) ? 0.62 : 0.38;
        tx = bez(ax, ax, bx, bx, tt); ty = bez(ay, ay+dd, by-dd, by, tt);
      }
      s += pill(tx, ty, t, 9/(n._k*cam.s), PILL_BG, PILL_INK, lo);
    }
  });
  n._wiresG.innerHTML = uidHTML(s);
}

/* ─────────── 根层：同一套分层排布 ─────────── */
function layout(){
  const root = { kids:ROOTS, edges:ROOT_EDGES, _k:1 };
  ROOTS.forEach(measure);
  arrange(root);
  ROOTS.forEach(k=>{ k._p = root; place(k, PAD + k._kx, 40 + k._ky, k._sw, k._sh, 0, 0, 1); });

  const W = root._cw + PAD*2, H = root._ch + 80;
  world.style.width = W + 'px';
  world.style.height = H + 'px';
  wires.style.width = W; wires.style.height = H;
  const xw = els.xwires;
  xw.style.width = W + 'px'; xw.style.height = H + 'px';
  world.appendChild(xw);          // 永远压在卡片上面
  ROOTNODE = root;
  root._wx = 0; root._wy = 0; root._ww = W; root._wh = H; root._k = 1;
  drawRootWires(root);
  renderCross();
}

/* 流动虚线的节奏：周期 19 世界像素，1 秒走一格 */
function flowDash(z){                 // z = 当前这一层的世界→屏幕倍率，虚线按屏幕像素走
  const u = 1 / (z || 1);
  const dash = 5*u, gap = 9*u, per = dash + gap;
  const ph = ((performance.now()/1000) % 1) * per;
  return `stroke-dasharray="${dash.toFixed(2)} ${gap.toFixed(2)}" stroke-dashoffset="${(-ph).toFixed(2)}"`;
}

function drawRootWires(root){
  const fs = (10 / cam.s).toFixed(2);
  const lo = clamp((cam.s - 0.34)/0.26, 0, 1).toFixed(2);
  let s = '', liL = 0, liR = 0, ei = 0;
  const midX = PAD + (root._cw - root._lane*2)/2;
  root._E.forEach(({a,b,t})=>{
    const ax = PAD + a._kx + a._dw/2, ay = 40 + a._ky + a._dh;
    const bx = PAD + b._kx + b._dw/2, by = 40 + b._ky;
    const sk = (b._row||0) - (a._row||0) > 1;
    const left = ax < midX;
    let lane = 0, idx = 0;
    if (sk && root._lane){
      idx = left ? (liL++) : (liR++);
      lane = left ? root._laneL + idx*9 : root._laneR - idx*9;
    }
    const oa = 16 + (idx % 3) * 9, ob = 16 + ((idx + 1) % 3) * 9;
    const dpath = edgePath(ax, ay, bx, by, (b._row||0) - (a._row||0), lane, oa, ob);
    const hot = PLAY && (PLAY.cur === b.id || PLAY.cur === a.id);
    s += `<path d="${dpath}" marker-end="url(#arwR)"${hot
      ? ' style="stroke:#3b82f6;stroke-width:2.2"' : ''}/>`;
    // 流动的虚线：表示"这一步流向下一步"
    const ink = a._pal ? PAL[a._pal].stroke : '#0ea5e9';
    s += `<path d="${dpath}" style="stroke:${ink};stroke-width:1.9;stroke-linecap:round"
      ${flowDash(cam.s)} opacity="0.9"/>`;
    if (t){
      let tx, ty;
      if (lane){ tx = lane; ty = (ay + by)/2; }
      else {
        const dd = (by-ay)*0.5, tt = (ei++ % 2) ? 0.62 : 0.38;
        tx = bez(ax, ax, bx, bx, tt); ty = bez(ay, ay+dd, by-dd, by, tt);
      }
      s += pill(tx, ty, t, 9/cam.s, PILL_BG, PILL_INK, lo);
    }
  });
  wires.innerHTML = uidHTML(`<defs>
    <marker id="arw" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4" markerHeight="4"
      orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#8D8D8D"/></marker>
    <marker id="arwR" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4" markerHeight="4"
      orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#8D8D8D"/></marker>
  </defs><g class="lodc-rw">${s}</g>`);
}


/* ═══════════════ 跨层连线：隧道式 ═══════════════
   一条边如果两端不在同一张图里，就按层拆成几段：
   外层容器里画"到它的边框"，它的边框上开个端口，
   再在容器内部画"端口 → 里面那个节点"，一层层传下去。
   折叠时端点自动退到容器的边框上，展开时跟着里面走。 */
/* 跨层边：由文档的 crossEdges 提供，具体值在 boot 里填 */
let ROOTNODE = null;

function resolvePath(pth){
  const parts = String(pth).split('/').map(x=>x.trim());
  let cur = ROOTS.find(r=>r.id === parts[0]);
  for (let i=1; i<parts.length && cur; i++)
    cur = (cur.kids||[]).find(k=>k.id === parts[i]);
  return cur || null;
}

/* 这个节点现在"实际看得见"的代表：一路往下钻，遇到没展开的容器就停 */
function shown(n){
  const path = [];
  for (let x = n; x && x !== ROOTNODE && x._el; x = x._p) path.unshift(x);
  let cur = path[0];
  for (let i=1; i<path.length; i++){
    if (cur._d > 0.5 && cur.kids && cur.kids.length) cur = path[i];
    else break;
  }
  return cur;
}
function isAnc(a,b){ for (let x=b._p; x; x=x._p) if (x===a) return true; return false; }
function lca(a,b){
  const A = new Set();
  for (let x=a; x && x!==ROOTNODE; x=x._p) A.add(x);
  for (let x=b; x && x!==ROOTNODE; x=x._p) if (A.has(x)) return x;
  return ROOTNODE;
}
function childOnPath(c,t){ let x=t; while (x && x._p && x._p!==c) x=x._p; return (x && x._p===c)? x : null; }
function toL(c, wx, wy){ return { x:(wx-c._wx)/c._k, y:(wy-c._wy)/c._k }; }

function pushSeg(out, c, w1, w2, deco){
  const a = toL(c, w1.x, w1.y), b = toL(c, w2.x, w2.y);
  const o = { c, x1:a.x, y1:a.y, x2:b.x, y2:b.y };
  if (deco) Object.assign(o, deco);
  out.push(o);
}

/* 容器边框上的一个点：x 贴在 border 上，y 取对齐对象的高度，且不越出容器 */
function port(c, side, xWorld){
  const x = Math.min(Math.max(xWorld, c._wx + 8), c._wx + c._ww - 8);
  return { x, y: side === 'b' ? c._wy + c._wh - 0.5 : c._wy + 0.5 };
}

/* 一条跨层边 = 一条完整的路径：从 A 现在看得见的那张卡，连到 B 现在看得见的那张卡。
   不再拆成"进入容器的一段 + 容器内的一段"，避免容器展开后各段对不上。 */
function collect(A, B, out, tag){
  const s = shown(A), t = shown(B);
  if (!s || !t || s === t) return;

  const sy0 = s._wy, sy1 = s._wy + s._wh;
  const ty0 = t._wy, ty1 = t._wy + t._wh;
  const scy = (sy0 + sy1)/2, tcy = (ty0 + ty1)/2, scx = s._wx + s._ww/2, tcx = t._wx + t._ww/2;

  // 同一排：左右相对着连；不同排：都从右边框出，绕右侧通道
  const overlapping = Math.min(sy1, ty1) - Math.max(sy0, ty0) > Math.min(s._wh, t._wh) * 0.4;

  let x1, y1, x2, y2, d;
  if (overlapping && Math.abs(scx - tcx) > 8){
    // 同一排并排：直连
    const rightward = tcx > scx;
    x1 = rightward ? s._wx + s._ww : s._wx;
    x2 = rightward ? t._wx : t._wx + t._ww;
    y1 = scy; y2 = tcy;
    const dx = (x2 - x1) * 0.5;
    d = `M${x1} ${y1} C${x1+dx} ${y1} ${x2-dx} ${y2} ${x2} ${y2}`;
  } else {
    // 上下错开：从右边框走外弧
    const allR = Math.max(s._wx + s._ww, t._wx + t._ww);
    const bulge = allR + 34 + (out.length % 3) * 16;
    x1 = s._wx + s._ww; y1 = scy;
    x2 = t._wx + t._ww; y2 = tcy;
    d = `M${x1} ${y1} C${bulge} ${y1} ${bulge} ${y2} ${x2} ${y2}`;
  }

  // 根层坐标即世界坐标
  const lx = d.indexOf('C') >= 0 && !overlapping
    ? (parseFloat(d.split('C')[1]) * 0.75 + (x1 + x2) * 0.125)
    : (x1 + x2)/2 + 6;
  out.push({ c: ROOTNODE, x1, y1, x2, y2, d, label:true, tag, cap:true,
             start: !overlapping ? false : true,
             lx: overlapping ? lx : lx, ly: (y1 + y2)/2 + 15 });
}

let lastCrossKey = '';
function renderCross(){
  const segs = [];
  XE.forEach(({ from, to, label })=>{
    const A = resolvePath(from), B = resolvePath(to);
    if (!A || !B) return;
    collect(A, B, segs, label);
  });

  // 全清
  const clear = (n)=>{ if (n._xg) n._xg.innerHTML=''; (n.kids||[]).forEach(clear); };
  ROOTS.forEach(clear);
  const gx = els.xg;
  if (gx) gx.innerHTML = '';

  let labelDone = false;
  segs.forEach(sg=>{
    const c = sg.c;
    const host = (c === ROOTNODE) ? gx : (c._xg || null);
    if (!host) return;
    let d = sg.d;
    if (!d){
      const dx = (sg.x2 - sg.x1) * 0.5;
      d = `M${sg.x1} ${sg.y1} C${sg.x1+dx} ${sg.y1} ${sg.x2-dx} ${sg.y2} ${sg.x2} ${sg.y2}`;
    }
    let html = `<path class="lodc-xline" d="${d}" marker-end="url(#${UID}arwX)"/>`;
    if (sg.label && sg.tag){
      const fs = (10 / (c._k * cam.s)).toFixed(2);
      const lx2 = (sg.lx !== undefined) ? sg.lx : (sg.x1 + sg.x2) / 2;
      const ly2 = (sg.ly !== undefined) ? sg.ly
                : (sg.y1 + sg.y2) / 2 + (sg.bel ? 13 : -4);
      const lo2 = clamp((cam.s - 0.34)/0.26, 0, 1).toFixed(2);
      html += pill(lx2, ly2, sg.tag, fs, CROSS_BG, CROSS_INK_TX, lo2);
    }
    if (sg.port === 'in' || sg.cap){
      const r0 = (2.2 / (c._k * cam.s)).toFixed(2);
      html += `<circle class="xdot" cx="${sg.x1}" cy="${sg.y1}" r="${r0}"/>`;
      html += `<circle class="xdot" cx="${sg.x2}" cy="${sg.y2}" r="${r0}"/>`;
    }
    host.insertAdjacentHTML('beforeend', html);
  });
}

/* ─────────── 相机 ─────────── */
const cam = { s:1, x:0, y:0 };
const world = els.world, wires = els.wires;
let dirty = true;

function zoomAt(cx, cy, f){
  const ns = clamp(cam.s * f, 0.2, 10);
  const k = ns / cam.s;
  cam.x = cx - (cx - cam.x)*k;
  cam.y = cy - (cy - cam.y)*k;
  cam.s = ns; dirty = true;
}

stage.addEventListener('wheel', e=>{
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0017));
}, { passive:false });

let drag = null;
stage.addEventListener('pointerdown', e=>{
  drag = { x:e.clientX, y:e.clientY, cx:cam.x, cy:cam.y, moved:0 };
  stage.classList.add('drag');
});
let hovNode = null;
win('pointermove', e=>{
  if (!drag){
    const wx = (e.clientX - cam.x)/cam.s, wy = (e.clientY - cam.y)/cam.s;
    const hit = pickNode(wx, wy);
    const want = (hit && (hit.kids.length || hit._file)) ? hit : null;
    if (want !== hovNode){
      if (hovNode && hovNode._el) hovNode._el.classList.remove('hov');
      if (want && want._el) want._el.classList.add('hov');
      hovNode = want;
    }
    return;
  }
  drag.moved += Math.abs(e.clientX-drag.x)+Math.abs(e.clientY-drag.y);
  cam.x = drag.cx + (e.clientX-drag.x);
  cam.y = drag.cy + (e.clientY-drag.y);
  dirty = true;
});
win('pointerup', e=>{
  drag = null; stage.classList.remove('drag');
});

/* 单击卡片展开／收起（拖动不算点击）；悬停高亮由 pointermove 负责 */
let downPt = null;
stage.addEventListener('pointerdown', e=>{ downPt = { x:e.clientX, y:e.clientY }; });
stage.addEventListener('pointerup', e=>{
  if (!downPt) return;
  const moved = Math.abs(e.clientX-downPt.x) + Math.abs(e.clientY-downPt.y);
  downPt = null;
  if (moved > 6) return;
  const wx = (e.clientX - cam.x)/cam.s, wy = (e.clientY - cam.y)/cam.s;
  const hit = pickNode(wx, wy);
  if (!hit) return;
  activate(hit);
});

function pickNode(wx, wy){
  let found = null;
  const walk = (n)=>{
    const x = n._wx, y = n._wy, w = n._ww, h = n._wh;
    if (wx < x || wx > x+w || wy < y || wy > y+h) return;
    found = n;
    if (n.kids && n._d > 0.6) n.kids.forEach(walk);
  };
  ROOTS.forEach(walk);
  return found;
}

/* 展开时把镜头对准这张卡 */
function flyNode(n){
  // 展开后按"整块摊开的尺寸"取景，别一下扎太深
  const dw = (n._dwF || n.w0) * n._k, dh = (n._dhF || n.h0) * n._k;
  const fit = Math.min(VW()*0.82/dw, VH()*0.78/dh);
  const target = clamp(Math.min(fit, WMAX*1.9/(n.w0*n._k)), 0.2, 3.2);
  // 用"摊开后的尺寸"算中心：点下去那一刻它还是折叠的
  const cxw = n._wx + dw/2, cyw = n._wy + dh/2;
  tweenTo(target, VW()/2 - cxw*target, VH()/2 - cyw*target);
}

function worldBox(n){
  return { x:n._wx, y:n._wy, w:n._ww, h:n._wh };
}

function flyTo(sx, sy){
  const wx = (sx - cam.x)/cam.s, wy = (sy - cam.y)/cam.s;
  const inside = b => wx>=b.x && wx<=b.x+b.w && wy>=b.y && wy<=b.y+b.h;

  // 只认"已经摊开、你真正看得见"的那一层容器，否则会一下跳到最深处
  let hit = null, box = null;
  const pick = (n)=>{
    const b = worldBox(n);
    if (!inside(b)) return null;
    if (n.kids && n.kids.length && n._d > 0.6){
      for (const k of n.kids){
        const r = pick(k);
        if (r) return r;
      }
    }
    return (n.kids && n.kids.length) ? { n, b } : null;
  };
  for (const r of ROOTS){
    const res = pick(r);
    if (res){ hit = res.n; box = res.b; break; }
  }
  if (!hit) return;

  const target = clamp(WMAX*1.08 / (hit.w0 * hit._k), 0.2, 10);
  tweenTo(target, sx - (box.x + box.w/2)*target, sy - (box.y + box.h/2)*target);
}

let anim = null;
function tweenTo(s1, x1, y1){
  const s0=cam.s, x0=cam.x, y0=cam.y, t0=performance.now(), dur=520;
  if (anim) cancelAnimationFrame(anim);
  const step = ()=>{
    const p = clamp((performance.now()-t0)/dur, 0, 1);
    const e = 1 - Math.pow(1-p, 3);
    cam.s = lerp(s0,s1,e); cam.x = lerp(x0,x1,e); cam.y = lerp(y0,y1,e);
    dirty = true;
    if (p < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

/* ─────────── 流程演示：按排好的顺序一步步点亮 ─────────── */
let PLAY = null;
const playBtn = els.play;

function startPlay(){
  if (PLAY){ stopPlay(); return; }
  const seq = [...ROOTS].sort((a,b)=> (a._ky - b._ky) || (a._kx - b._kx));
  PLAY = { seq, i:-1, cur:null };
  playBtn.textContent = '■ 停止';
  const step = ()=>{
    if (!PLAY) return;
    if (PLAY.i >= 0 && PLAY.seq[PLAY.i]) PLAY.seq[PLAY.i]._el.classList.remove('play');
    PLAY.i = (PLAY.i + 1) % PLAY.seq.length;
    const n = PLAY.seq[PLAY.i];
    n._el.classList.add('play');
    PLAY.cur = n.id; dirty = true;
    const cx = n._wx + n._ww/2, cy = n._wy + n._wh/2;
    tweenTo(cam.s, VW()/2 - cx*cam.s, VH()*0.46 - cy*cam.s);
  };
  step();
  PLAY.timer = setInterval(step, 900);
}

function stopPlay(){
  if (!PLAY) return;
  clearInterval(PLAY.timer);
  PLAY.seq.forEach(n=> n._el.classList.remove('play'));
  PLAY = null; playBtn.textContent = '▶ 播放流程'; dirty = true;
}

playBtn.onclick = startPlay;

els.reset.onclick = ()=>fit(420);

function fit(ms){
  cam.s = 1; cam.x = 0; cam.y = 0;
  world.style.transform = 'translate(0px,0px) scale(1)';
  layout();
  const w = parseFloat(world.style.width), h = parseFloat(world.style.height);
  const mx = Math.min(120, VW()*0.08), my = Math.min(180, VH()*0.14);
  const s = Math.min((VW()-mx*2)/w, (VH()-my*2)/h, 1.25);
  const x = (VW() - w*s)/2, y = (VH() - h*s)/2 + 18;
  if (ms) tweenTo(s, x, y); else { cam.s=s; cam.x=x; cam.y=y; dirty=true; }
}

/* ─────────── 循环 ─────────── */
const hs = els.hs, hb = els.hb, crumb = els.crumb, ruler = els.ruler;
for (let i=0;i<5;i++){ const d=document.createElement('div'); d.textContent='L'+i; ruler.appendChild(d); }

/* 只重画连线，让流动虚线跑起来（约 25fps，不动布局） */
let lastFlow = 0;
function flowWires(now){
  if (now - lastFlow < 40) return;
  lastFlow = now;
  const walk = (n)=>{
    if (n.kids && n.kids.length && n._d > 0.6 && n._wiresG && n._wiresG.childNodes.length){
      drawWires(n, n._top);
    }
    (n.kids||[]).forEach(walk);
  };
  ROOTS.forEach(walk);
  if (ROOTNODE && wires.querySelector('g')) drawRootWires(ROOTNODE);
}

let lastDeep = -1, lastCrumb = null;
function tickDetail(){
  let moving = false;
  const DUR = 460;
  const step = (n)=>{
    const target = n._open ? 1 : 0;
    if (n._animTo !== target){            // 目标变了：从当前值重新起步
      n._animTo = target;
      n._animFrom = n._d || 0;
      n._animT0 = performance.now();
      n._moving = (n._animFrom !== target);
    }
    if (n._moving){
      const p = clamp((performance.now() - n._animT0) / DUR, 0, 1);
      const e = p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p + 2, 3)/2;   // easeInOutCubic
      n._d = n._animFrom + (target - n._animFrom) * e;
      if (p >= 1){ n._d = target; n._moving = false; }
      moving = true;
    }
    (n.kids||[]).forEach(step);
  };
  ROOTS.forEach(step);
  return moving;
}

function autoCollapse(){
  let changed = false;
  const walk = (n)=>{
    if (n._open && n._d > 0.98 && n.w0 * n._k * cam.s < 150){
      n._open = false; changed = true;
    }
    (n.kids||[]).forEach(walk);
  };
  ROOTS.forEach(walk);
  if (changed) dirty = true;
}

function frame(now){
  if (destroyed) return;
  if (tickDetail()) dirty = true;
  if (dirty){ layout(); dirty=false; }
  else flowWires(now || performance.now());
  if (pendingFly){ const p = pendingFly; pendingFly = null; flyNode(p); }
  world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.s})`;
  stage.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
  stage.style.backgroundSize = `${22*cam.s}px ${22*cam.s}px`;

  let deep = 0;
  const walk = (n)=>{
    if (n._d > 0.55 && n.kids && n.kids.length) deep = Math.max(deep, n._lv+1);
    (n.kids||[]).forEach(walk);
  };
  ROOTS.forEach(walk);

  const cx2 = VW()/2, cy2 = VH()/2;
  let best = null, bestD = 1e9;
  const probe = (n)=>{
    const b = worldBox(n);
    if (n._d > 0.55 && n.kids && n.kids.length){
      const sx = (b.x + b.w/2)*cam.s + cam.x, sy = (b.y + b.h/2)*cam.s + cam.y;
      const d2 = (sx-cx2)**2 + (sy-cy2)**2;
      if (d2 < bestD){ bestD = d2; best = n; }
    }
    (n.kids||[]).forEach(probe);
  };
  ROOTS.forEach(probe);
  const chain = [];
  for (let n = best; n; n = n._p) chain.unshift(n.t);
  const key = chain.join('›');
  if (key !== lastCrumb){
    crumb.innerHTML = chain.length
      ? chain.map((t,i)=> i===chain.length-1 ? `<b>${t}</b>` : t)
          .join('<span class="sep">›</span>') : '';
    lastCrumb = key;
  }

  hs.textContent = cam.s.toFixed(2);
  hb.style.width = (clamp((cam.s-0.4)/3.2,0,1)*100) + '%';
  if (deep !== lastDeep){
    [...ruler.children].forEach((el,i)=> el.classList.toggle('on', i===deep));
    lastDeep = deep;
  }
}

addEventListener('resize', ()=>dirty=true);

  /* ─────────── 装载 / 对外 API ─────────── */
  function bootData(data){
    data = data || { roots: [] };
    ALL_EDGES = data.edges || [];
    ROOT_EDGES = data.edges || [];
    XE = data.crossEdges || [];
    if (data.title != null && els.name) els.name.textContent = data.title;
    if (els.hintEl && data.hint != null) els.hintEl.innerHTML = data.hint;
    ROOTS = (data.roots || []).map(sp => build(sp, 0, null));
    ROOTS.forEach(n => world.appendChild(n._el));
    if (els.srcEl) els.srcEl.textContent = data.source === 'files' ? '按需加载 · 点击卡片取数据' : '';
    // 首帧的度量会随字体/布局再收敛一次，下一帧再取一次景就稳了
    fit(0);
    requestAnimationFrame(() => { fit(0); });
    last = performance.now();
    requestAnimationFrame(loop);
  }

  function loop(now){
    if (destroyed) return;
    frame(now);
    requestAnimationFrame(loop);
  }

  function walkAll(fn){ const w = n => { fn(n); (n.kids||[]).forEach(w); }; ROOTS.forEach(w); }

  const api = {
    el: stage,
    host: root,
    setData(data){ bootData(data); return api; },
    fit(ms){ fit(ms || 0); return api; },
    open(id, open = true){
      let hit = false;
      walkAll(n => { if (n.id === id && n.kids.length) { n._open = open; hit = true; } });
      if (!hit) pendingOpen.push([id, open]);      // 数据还没到，先记下
      dirty = true;
      return api;
    },
    collapseAll(){ walkAll(n => { n._open = false; }); dirty = true; return api; },
    find(id){ let hit = null; walkAll(n => { if (n.id === id) hit = n; }); return hit; },
    play(){ startPlay(); return api; },
    stop(){ stopPlay(); return api; },
    resize(){ dirty = true; return api; },
    destroy(){
      destroyed = true;
      stopPlay();
      bound.forEach(([t, f, o]) => removeEventListener(t, f, o));
      bound.length = 0;
      root.innerHTML = '';
    },
    get scale(){ return cam.s; },
    get camera(){ return { x:cam.x, y:cam.y, s:cam.s }; },
    /* 某个节点在宿主里的屏幕坐标 + 尺寸，嵌入方做浮层/tooltip 时用得上 */
    screenOf(id){
      const n = api.find(id);
      if (!n) return null;
      const r = stage.getBoundingClientRect();
      return {
        x: r.left + n._wx*cam.s + cam.x,
        y: r.top  + n._wy*cam.s + cam.y,
        width: n._ww*cam.s, height: n._wh*cam.s,
        open: n._open, depth: n._d,
      };
    },
  };

  let last = 0;

  if (options.dataBase) loadIndex().then(bootData);   // 分文件优先，取不到再退回 data
  else if (options.data) bootData(options.data.roots ? options.data : options.data.index);

  return api;
}

export default createLodCanvas;
