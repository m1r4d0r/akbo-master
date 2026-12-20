/* 악보 오려 쓰기 화면: 그림 열기 → 엔진으로 오선·마디줄 찾기 → 가사 읽기 → 가사 대본대로 악보 오리기 → 장 미리보기 → PPTX 받기.
   오리기와 그리기는 cut.js, 가사 읽기는 lyrics.js, PPTX 쓰기는 pptx.js가 한다. 그림은 이 브라우저 밖으로 나가지 않는다.
   가사 칸의 글이 대본이다: 적힌 차례가 부르는 차례이고, 한 줄이 악보 한 줄, 빈 줄이 장을 바꾸는 자리다.
   도구는 줄마다 악보에서 그 줄이 적힌 자리를 찾아 오린다. 틀리게 찾았거나 못 찾은 줄은 원본에서 구간을 잡아 준다. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { OUT_W, OUT_H } = SheetCut;
  // pins: 사람이 잡아 준 구간(줄 이름표 → { from, to }), sel: 고른 줄의 이름표, pick: 구간을 잡는 중에 먼저 누른 글자 자리,
  // cap: 쪽이 많아 뒤쪽을 읽지 않았을 때 그 알림,
  // staff: 오선 크기(1이 가장 큰 것, 가사 글자의 크기는 따라 줄지 않는다), shift: 줄 전체를 위아래로 옮긴 만큼(1080 높이에서의 화소, 아래가 +)
  const st = { reading: null, model: null, lines: 2, lyric: 2, staff: 1, shift: 0, chords: false, edge: true, invert: false, bg: '#ffffff', title: '', text: '', pins: {}, moves: {}, sel: null, pick: null, plan: null, epoch: 0, done: [], list: [], cap: '', R: null, score: null, edits: new Map(), hist: [], nsel: null, keys: [], keyFix: null, keySeen: false, dots: true, multi: [], ins: null, face: 'gothic' };
  const say = t => { $('msg').textContent = t || ''; };
  // 시험 도구가 들여다볼 수 있게(주소에 ?debug가 있을 때만)
  if (/[?&]debug\b/.test(location.search)) self.__akbo = st;
  const FORCE_CUT = /[?&]cut\b/.test(location.search);
  const HINT = '가사 칸의 한 줄이 악보 한 줄, 빈 줄이 장을 바꾸는 자리입니다. 줄을 고르면 원본에 그 구간이 보입니다.';
  const hint = () => st.cap + HINT;
  const HINT_SPAN = '원본에서 이 줄의 밑줄 양 끝 손잡이를 끌어 구간을 고칩니다.';

  /* ---------- 악보 열기 ---------- */
  // 고른 파일들을 연다. PDF이거나 그림이 여러 장이면 쪽들을 이어 붙인 긴 악보 한 장으로 연다
  async function open(files) {
    const list = [...(files || [])].filter(f => f && SheetPages.accepts(f));
    if (!list.length) { say('그림이나 PDF 파일을 골라 주세요.'); return; }
    let img, cap = '', small = false;
    if (SheetPages.isBatch(list)) {
      say('악보를 여는 중입니다.');
      try { img = await SheetPages.read(list, (i, n) => say(`쪽을 펴는 중입니다. ${i}/${n}`)); } catch (e) { say(e.message); return; }
      if (img.capped) cap = `전체 ${img.total}쪽 가운데 앞 ${img.pages}쪽만 읽었습니다. `;
    } else {
      let bmp;
      try { bmp = await createImageBitmap(list[0]); } catch (e) { say('그림을 열지 못했습니다.'); return; }
      // 25만 화소(500×500)보다 작은 그림은 키워서 읽어도 틀릴 수 있어 알린다(검색 결과의 미리보기 그림 등)
      small = bmp.width * bmp.height < SMALL_PX;
      // 아주 큰 사진은 줄여서 읽는다(엔진은 오선 간격을 스스로 맞춘다)
      const k = Math.min(1, 4200 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
      img = ctx.getImageData(0, 0, cv.width, cv.height);
    }
    say('악보를 읽는 중입니다.');
    await new Promise(r => setTimeout(r, 30));
    // 오선·마디줄 자리와 함께 붙임줄도 쓰므로 끝까지 읽는다
    let R;
    try { R = OMR.recognize(img); } catch (e) { say('악보를 읽다가 멈췄습니다.'); return; }
    // 오선 간격이 좁은 작은 그림은 음표 머리·오선·빔이 번져 있으므로 선화용 모델로 2배 키워 다시 읽는다.
    // 키운 그림에서 오선을 덜 찾으면 원본을 쓴다. 조표는 키운 그림에서 못 읽으면 원본에서 읽은 것을 쓴다.
    // 오선 간격이 4픽셀도 안 되어 오선을 아예 못 찾은 아주 작은 그림(손바닥만 한 캡처)은 키운 그림에서 찾고, 그래도 좁으면 한 번 더 키운다
    const tiny = !!R.error && img.width * img.height <= SR_MAX / 4;
    for (let round = 0; round < (tiny ? 2 : 1); round++) {
      if (!R.error && R._A.P.sp0 >= SR_BELOW) break;
      const gpu = await gpuReady();
      if (img.width * img.height > (gpu ? SR_MAX_GPU : SR_MAX)) break;
      const secs = Math.max(5, Math.round(img.width * img.height / 20000));
      say(gpu ? `작은 악보라 또렷하게 키워서 읽습니다(그래픽 가속${gpu === 'fresh' ? ', 처음 한 번 엔진 29MB를 받습니다' : ''}).` : `작은 악보라 또렷하게 키워서 읽습니다. ${secs}초쯤 걸립니다.`);
      // 키우는 동안 가사 글자 인식 모델을 미리 띄워 둔다
      if (self.SheetLyrics && SheetLyrics.warm) SheetLyrics.warm();
      const big = await sharpen(img, (i, n) => say(`작은 악보라 또렷하게 키워서 읽습니다. ${i}/${n}`));
      if (!big) break;
      say('악보를 다시 읽는 중입니다.');
      await new Promise(r => setTimeout(r, 30));
      let R2 = null;
      try { R2 = OMR.recognize(big, R.error ? {} : { keyHint: R.fifths }); } catch (e) { R2 = null; }
      if (R2 && !R2.error && (R.error || R2._A.per.length >= R._A.per.length)) { R = R2; img = big; } else break;
    }
    if (R.error) { say(R.error); return; }
    const model = SheetCut.read(R._A, OMR, R);
    if (!model.bars.length) { say('마디를 찾지 못했습니다.'); return; }
    // 다른 악보를 열면 앞 악보의 제목과 가사는 지운다. 악보를 열기 전에 가사 칸에 붙여 넣은 가사는 그대로 둔다(그 가사대로 장을 만든다)
    if (st.model) { st.title = yebTitle; $('titleIn').value = yebTitle; }
    const keep = st.model ? '' : st.text;
    stopPlay(true);
    st.model = model; st.R = R; st.keyFix = null; st.keySeen = false; st.multi = []; st.edits = new Map(); st.hist = []; st.nsel = null; st.keys = []; st.cap = cap; st.text = keep; st.pins = {}; st.moves = {}; st.sel = null; st.pick = null; $('lyricIn').value = keep;
    drawPage();
    $('empty').hidden = true; $('stage').hidden = false; $('smallNote').hidden = !small;
    replan();
    readLyrics(model);
  }
  // 작은 악보 키우기(upscale.js, waifu2x CUNet 2배): 웹 워커에서 돌린다. 모델이 없거나(아티팩트 판) 워커를 띄울 수 없으면 null
  // 키울 그림의 크기 상한: CPU로는 120만 화소(1분쯤), 그래픽 가속으로는 600만 화소
  const SR_BELOW = 8, SR_MAX = 1200000, SR_MAX_GPU = 6000000, SMALL_PX = 250000;
  // 그래픽 가속(WebGPU)을 쓸 수 있는지: 'cached'(엔진을 받아 둠) | 'fresh'(처음 받음) | null(못 씀)
  async function gpuReady() {
    try {
      if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return null;
      const box = await caches.open('akbo-sr-waifu2x-cunet-1');
      return (await box.match(new URL('ort/ort-wasm-simd-threaded.asyncify.wasm', SR_BASE).href)) ? 'cached' : 'fresh';
    } catch (e) { return navigator.gpu ? 'fresh' : null; }
  }
  const SR_SRC = new URL('upscale.js', location.href).href, SR_BASE = new URL('ocr/', location.href).href;
  function sharpen(img, onProgress) {
    return new Promise(done => {
      let w;
      try { w = new Worker(SR_SRC, { type: 'module' }); } catch (e) { done(null); return; }
      const end = v => { w.terminate(); done(v); };
      w.onerror = e => { e.preventDefault(); end(null); };
      w.onmessage = e => {
        const m = e.data;
        if (m.type === 'ready') { const copy = new Uint8ClampedArray(img.data); w.postMessage({ type: 'run', w: img.width, h: img.height, data: copy }, [copy.buffer]); }
        else if (m.type === 'progress') { if (onProgress && m.n > 1) onProgress(m.i, m.n); }
        else if (m.type === 'done') end(new ImageData(m.data, img.width * 2, img.height * 2));
        else if (m.type === 'error') end(null);
      };
      w.postMessage({ type: 'init', base: SR_BASE });
    });
  }
  // 가사가 있는 마디(가사가 한 마디에도 없는 연주곡이면 모든 마디)
  const sung = model => { const keep = model.bars.map(b => b.lyric); return keep.some(Boolean) ? keep : keep.map(() => true); };

  // 가사 읽기: 다 읽으면 대본의 초안을 짜서 가사 칸에 적는다. 읽지 못하면 원본 가사 그림 그대로 장을 만든다
  async function readLyrics(model) {
    if (!self.SheetLyrics || !model.systems.some(s => s.blobs.some(row => row.some(b => !b.dash)))) return;
    // 붙여 넣은 가사가 있어도 읽는다: 대본의 줄이 악보 어디에 있는지 찾는 데 읽은 글자를 쓴다
    const own = () => (st.text.trim() ? ' 붙여 넣은 가사의 자리를 찾는 데 씁니다.' : '');
    say('악보의 가사를 읽는 중입니다.' + own());
    // 다 읽기 전에는 대본의 줄을 찾지 않는다(읽은 글자 없이 찾으면 모든 줄을 '못 찾음'으로 알리게 된다)
    st.reading = model;
    try {
      await SheetLyrics.read(model, (i, n) => { if (model === st.model) say(`악보의 가사를 읽는 중입니다. ${i}/${n}${own()}`); });
    } catch (e) {
      if (st.reading === model) { st.reading = null; replan(); }
      if (model === st.model) say('가사를 읽지 못했습니다. 읽은 글자가 없으면 가사의 줄을 악보에서 찾을 수 없습니다.');
      return;
    }
    if (st.reading === model) st.reading = null;
    if (model !== st.model) return;
    // 제목 칸이 비어 있으면 악보 위쪽의 제목을 읽어 넣는다(못 읽으면 비워 둔다)
    if (!st.title.trim()) {
      let t = '';
      try { t = await SheetLyrics.title(model); } catch (e) { t = ''; }
      if (model !== st.model) return;
      if (t && !st.title.trim()) { st.title = t; $('titleIn').value = t; }
    }
    // 읽는 동안 가사 칸에 직접 쓴 글이 있으면 그 글을 둔다
    if (!st.text.trim()) { const keep = sung(model); setText(SheetCut.draft(model, { lines: st.lines, lyric: st.lyric, staff: st.staff, keep, repeats: SheetCut.autoRepeats(model, keep), measure, trace: self.__akbo ? (st.trace = {}) : undefined })); }
    else replan();
    // 원본을 오려 붙이게 된 까닭(음표를 다 읽지 못함)이나 다시 그린 결과, 살펴볼 줄 알림은 덮지 않는다
    if (!(st.fallback && !FORCE_CUT) && !(st.plan && st.plan.engraved) && !/찾지 못했|살펴보/.test($('msg').textContent)) say(hint());
  }
  function setText(t) { st.text = t; $('lyricIn').value = t; replan(); }

  function drawPage() {
    const { W, H, g0 } = st.model, cv = $('page');
    cv.width = W; cv.height = H;
    const img = new ImageData(W, H), d = img.data;
    for (let i = 0; i < W * H; i++) { const v = g0[i]; d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
    cv.getContext('2d').putImageData(img, 0, 0);
  }

  /* ---------- 원본 위의 표시 ---------- */
  const pct = (v, total) => (100 * v / total).toFixed(3) + '%';
  // 구간 한 조각이 원본에서 차지하는 세로 범위: 첫 가사 줄의 구간은 오선부터 그 줄까지, 아랫줄의 구간은 그 가사 줄만
  function boxOf(g) {
    const { SP, H } = st.model, s = st.model.systems[g.sys], r = s.rows[g.row];
    if (!r) return [Math.max(0, s.top - 1.6 * SP), Math.min(H, s.bottom + 1.6 * SP)];
    return g.row ? [r[0] - 3, r[1] + 3] : [Math.max(0, s.top - 1.6 * SP), r[1] + 3];
  }
  const chosen = () => (st.plan && st.plan.script ? st.plan.script.find(r => r.key === st.sel) : null);
  function paintMarks() {
    const { W, H, systems } = st.model, box = $('marks'), pl = st.plan;
    box.textContent = '';
    if (!pl.script) return;
    const put = (cls, x, y, w, h) => {
      const el = document.createElement('i');
      el.className = cls;
      el.style.cssText = `left:${pct(x, W)};top:${pct(y, H)};` + (w == null ? '' : `width:${pct(w, W)};`) + (h == null ? '' : `height:${pct(h, H)}`);
      box.append(el);
      return el;
    };
    // 줄마다 구간: 색칠하지 않고 자리만 둔다(살펴볼 줄은 붉은 점선 밑줄). 고른 줄은 양 끝에 손잡이
    for (const r of pl.script) {
      if (!r.ok) continue;
      const on = r.key === st.sel;
      r.span.forEach((g, n) => {
        const [y0, y1] = boxOf(g);
        const el = put('m-ln' + (on ? ' on' : '') + (r.weak ? ' weak' : ''), g.x0, y0, g.x1 - g.x0 + 1, y1 - y0);
        el.dataset.tint = r.slide % 2;
        // 두 군데에서 이어 붙인 줄에는 손잡이를 두지 않는다
        if (!on || r.two) return;
        if (n === 0) put('m-hand', g.x0, y0, null, y1 - y0).dataset.side = 'L';
        if (n === r.span.length - 1) put('m-hand', g.x1, y0, null, y1 - y0).dataset.side = 'R';
      });
    }
    // 줄 나눔: 장에 실제로 들어간 음(다시 그린 장이면 그린 음, 오려 붙인 장이면 오린 구간)을 단마다 모아,
    // 이웃한 두 줄 사이에 세로선을 하나 긋는다(붙어 있으면 그 사이, 벌어져 있으면 뒤 줄이 시작하는 자리).
    // 장이 바뀌는 자리는 굵고 짙게, 같은 장 안에서 줄만 바뀌는 자리는 가늘게, 고른 줄의 양쪽 선은 검게.
    // 단 끝에 어느 장에도 들지 않은 마디가 길게 남으면 앞 줄이 끝나는 자리에도 긋는다
    const SP = st.model.SP;
    const sysOf = top => { let k = 0, bd = Infinity; systems.forEach((s, i) => { const d = Math.abs(s.top - top); if (d < bd) { bd = d; k = i; } }); return k; };
    const chunks = [];
    const add = (sys, xa, xb, p, key) => {
      const c = chunks.find(q => q.sys === sys && q.p === p && q.key === key);
      if (c) { c.xa = Math.min(c.xa, xa); c.xb = Math.max(c.xb, xb); } else chunks.push({ sys, xa, xb, p, key });
    };
    if (pl.engraved && pl.pages) {
      // 장의 i째 줄은 대본에서 그 장에 든 i째 줄이다(장으로 묶을 때 줄의 모양을 다듬어 새로 만드므로 차례로 맞춘다)
      pl.pages.forEach((pg, p) => pg.lines.forEach((L, i) => {
        const r = pl.script.filter(q => q.ok && q.slide === p)[i];
        for (const B of L.bars) for (const q of B.ev) add(sysOf(B.b.top), q.e.x, q.e.x, p, r ? r.key : 'p' + p + '.' + i);
      }));
    } else {
      for (const r of pl.script) if (r.ok) for (const g of r.span) add(g.sys, g.x0, g.x1, r.slide, r.key);
    }
    const sysBox = k => { const s = systems[k], rows = s.rows || []; return [Math.max(0, s.top - 1.6 * SP), rows.length ? rows[rows.length - 1][1] + 4 : s.bottom + 1.6 * SP]; };
    const cut = (x, sys, kind, on) => { const [y0, y1] = sysBox(sys); put('m-cut ' + kind + (on ? ' on' : ''), x, y0, null, y1 - y0); };
    // 고른 줄: 단마다 그 줄의 음이 놓인 자리를 실선 상자로 두른다(가사 칸에서 고른 줄과 같은 색)
    for (const c of chunks) if (c.key === st.sel) { const [y0, y1] = sysBox(c.sys); put('m-box', c.xa - 1.1 * SP, y0, c.xb - c.xa + 2.2 * SP, y1 - y0); }
    for (let k = 0; k < systems.length; k++) {
      const list = chunks.filter(c => c.sys === k).sort((a, b) => a.xa - b.xa);
      if (!list.length) continue;
      const last = list[list.length - 1];
      if (systems[k].xR != null && systems[k].xR - last.xb > 12 * SP) cut(last.xb + 1.2 * SP, k, 'line', last.key === st.sel);
      for (let i = 0; i + 1 < list.length; i++) {
        const a = list[i], b = list[i + 1], kind = a.p !== b.p ? 'slide' : 'line';
        cut(b.xa - a.xb <= 5 * SP ? (a.xb + b.xa) / 2 : b.xa - 1.2 * SP, k, kind, a.key === st.sel || b.key === st.sel);
      }
    }
    // 구간을 잡는 중에 먼저 누른 글자
    if (st.pick) {
      const t = pl.tracks.find(q => q.sys === st.pick.sys && q.row === st.pick.row), r = systems[st.pick.sys].rows[st.pick.row];
      if (t && t.slots[st.pick.i]) put('m-pick', t.slots[st.pick.i].x, r[0] - 3, null, r[1] - r[0] + 6);
    }
    // 틀렸을 수 있는 글자 밑에 줄을 긋는다
    const seen = new Set();
    for (const t of pl.tracks) for (const q of t.slots) {
      if (!q.blob.unsure || seen.has(q.blob)) continue;
      seen.add(q.blob);
      put('m-q', q.blob.a, systems[t.sys].rows[t.row][1] + 2, q.blob.b - q.blob.a + 1, null);
    }
  }

  // 화면의 한 점을 원본 좌표로
  function pointOf(e) {
    const r = $('stage').getBoundingClientRect(), { W, H } = st.model;
    return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
  }
  // 점에서 가장 가까운 가사 줄(오선을 누르면 그 단의 첫 가사 줄)
  function trackAt(pt) {
    const { systems, SP } = st.model;
    let best = null, d = 3 * SP;
    for (const t of st.plan.tracks) {
      const s = systems[t.sys], r = s.rows[t.row], top = t.row ? r[0] : s.top - 1.6 * SP;
      const v = pt.y < top ? top - pt.y : pt.y > r[1] ? pt.y - r[1] : 0;
      if (v < d) { d = v; best = t; }
    }
    return best;
  }
  // 점에서 가장 가까운 글자 자리 { sys, row, i }
  function slotAt(pt) {
    const t = trackAt(pt);
    if (!t) return null;
    let i = 0;
    t.slots.forEach((q, k) => { if (Math.abs(q.x - pt.x) < Math.abs(t.slots[i].x - pt.x)) i = k; });
    return { sys: t.sys, row: t.row, i };
  }
  // 줄의 구간을 사람이 정한다(먼저 오는 쪽이 처음이 되게 맞춘다)
  function pin(key, a, b) {
    if (a.sys > b.sys || (a.sys === b.sys && a.row === b.row && a.i > b.i)) [a, b] = [b, a];
    if (a.sys === b.sys && a.row !== b.row) return;
    st.pins[key] = { from: a, to: b };
    replan();
  }

  // 손잡이 끌기: 고른 줄의 처음이나 끝을 그 가사 줄의 다른 글자로 옮긴다
  let drag = null;
  $('marks').addEventListener('pointerdown', e => {
    const el = e.target.closest('.m-hand'), r = chosen();
    if (!el || !r) return;
    drag = { side: el.dataset.side, key: r.key, moved: false };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  $('marks').addEventListener('pointermove', e => {
    const r = chosen();
    if (!drag || !r || r.key !== drag.key) return;
    const end = drag.side === 'L' ? r.from : r.to, t = st.plan.tracks.find(q => q.sys === end.sys && q.row === end.row), x = pointOf(e).x;
    // 왼쪽 손잡이는 그 오른쪽 첫 글자에서 시작하고, 오른쪽 손잡이는 그 왼쪽 마지막 글자에서 끝난다
    const left = t.slots.filter(q => q.x < x).length, same = r.from.sys === r.to.sys && r.from.row === r.to.row;
    let i = drag.side === 'L' ? Math.min(left, t.slots.length - 1) : Math.max(left - 1, 0);
    if (same) i = drag.side === 'L' ? Math.min(i, r.to.i) : Math.max(i, r.from.i);
    if (i === end.i) return;
    drag.moved = true;
    const at = { sys: end.sys, row: end.row, i };
    st.pins[r.key] = drag.side === 'L' ? { from: at, to: r.to } : { from: r.from, to: at };
    replan();
  });
  const letGo = () => { drag = null; };
  $('marks').addEventListener('pointerup', letGo);
  $('marks').addEventListener('pointercancel', letGo);
  // 원본 누르기: 악보에서 찾지 못한 줄을 고른 때만, 그 줄의 첫 글자와 끝 글자를 차례로 눌러 구간을 잡는다.
  // (찾은 줄의 구간은 가사 칸의 줄 바꿈과 양 끝 손잡이로 고친다. 원본을 누르는 것은 음표를 고르는 데 쓴다)
  $('marks').addEventListener('click', e => {
    if (!st.model || !st.plan.script || e.target.closest('.m-hand')) return;
    const r = chosen();
    if (!r || (r.ok && !st.pick)) return;
    const z = slotAt(pointOf(e));
    if (!z) return;
    if (!st.pick) { st.pick = z; paintMarks(); say('이 줄의 끝 글자를 누르세요.'); return; }
    const a = st.pick;
    st.pick = null;
    pin(st.sel, a, z);
    say(HINT_SPAN);
  });
  /* ---------- 다시 그리기: 읽은 음을 원본 위에 겹쳐 보고 고치기 ---------- */
  // 머리마다 점을 놓는다(파랑 읽은 그대로, 초록 고친 것, 주황 박자가 맞지 않는 마디의 것, 흐린 회색 지운 것). 점이 원본의 머리와 어긋나 있으면 잘못 읽은 음이다.
  // 점을 누르면 그 자리를 키운 창(lens)이 뜬다. 키는 미리 듣기와 같다: ↑↓ 높이, Shift+↑↓ 올림·내림, ←→ 앞뒤 음, 1·2·4·8·6 길이, . 점, T 붙임줄,
  // Delete 지우기(한 번 더 누르면 살리기), Ctrl+Z 되돌리기, Esc 닫기. 점을 위아래로 끌어도 된다. 두 번 누르면 그 음을 처음 읽은 대로 되돌린다
  // 고친 것은 st.edits(음 id → { del, d, tie, h: { 머리 번호: { s, alt } } })에, 되돌리기 이력은 st.hist에 둔다
  const SYL7 = ['도', '레', '미', '파', '솔', '라', '시'], LETTER = ['C', 'D', 'E', 'F', 'G', 'A', 'B'], SEMI7 = [0, 2, 4, 5, 7, 9, 11];
  const mod7 = n => ((n % 7) + 7) % 7;
  const DUR_NAME = { 4: '온음표', 2: '2분음표', 1: '4분음표', 0.5: '8분음표', 0.25: '16분음표', 0.125: '32분음표' };
  const durName = d => { for (const b of [4, 2, 1, 0.5, 0.25, 0.125]) { if (Math.abs(d - b) < 1e-6) return DUR_NAME[b]; if (Math.abs(d - 1.5 * b) < 1e-6) return '점' + DUR_NAME[b]; } return `길이 ${d}`; };
  const accText = a => (a > 0 ? '♯'.repeat(a) : a < 0 ? '♭'.repeat(-a) : '');
  function pitchName(q) {
    if (q.rest) return '쉼표';
    const f = st.score.fifths, tonic = mod7(f * 4), kalt = st.score.kalt[mod7(q.s)];
    const rel = mod7(q.s - tonic), oct = 4 + Math.floor(q.s / 7);
    return `${SYL7[rel]}${accText(q.alt - kalt)} (${LETTER[mod7(q.s)]}${accText(q.alt)}${oct})`;
  }
  let audioCtx = null;
  function tone(q) {
    if (!q || q.rest || q.s == null) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const midi = 60 + SEMI7[mod7(q.s)] + 12 * Math.floor(q.s / 7) + (q.alt || 0), t = audioCtx.currentTime;
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'triangle'; o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 0.5);
    } catch (e) { /* 소리를 낼 수 없는 곳 */ }
  }
  const heads = () => (st.score ? SheetEngrave.heads(st.score) : []);
  const headOf = id => heads().find(q => q.id === id) || null;
  // 원본 위의 음표 점: 엔진이 읽은 음이 있으면 늘 보인다(악보 칸 머리의 '음표 점'으로 끈다)
  const dotsOn = () => !!st.score && st.dots;
  // 고치기: fn(E 그 음의 고친 것)으로 바꾸고, 이력에 남기고, 다시 짠다. 처음 읽은 것과 같아진 음은 지운다
  function edit(q, fn) {
    if (!q) return;
    st.hist.push(JSON.stringify([...st.edits]));
    if (st.hist.length > 300) st.hist.shift();
    const E = JSON.parse(JSON.stringify(st.edits.get(q.ev) || {}));
    fn(E);
    if (E.h) for (const k of Object.keys(E.h)) if (!Object.keys(E.h[k]).length) delete E.h[k];
    if (E.h && !Object.keys(E.h).length) delete E.h;
    if (Object.keys(E).length) st.edits.set(q.ev, E); else st.edits.delete(q.ev);
    replan();
    // 같은 음이 남아 있으면(지운 음도) 고른 채로 두고 소리를 낸다. 쉼표로·음표로 바꾸면 머리의 id가 바뀌므로 같은 음 id로 찾는다
    const now = headOf(q.id) || heads().find(p => p.ev === q.ev);
    if (now) { st.nsel = now.id; tone(now); }
    paintNotes();
  }
  const keep = () => st.hist.push(JSON.stringify([...st.edits])) > 300 && st.hist.shift();
  const headEdit = (E, q) => { E.h = E.h || {}; return (E.h[q.k] = E.h[q.k] || {}); };
  // 읽는 차례의 음(지운 음 빼고, 겹음은 첫 머리 하나로)
  const evOrder = () => { const out = []; let last = null; for (const h of heads()) { if (h.del || h.ev === last) continue; out.push(h); last = h.ev; } return out; };
  // 이음줄: 높이가 다른 다음 음으로 잇는 줄(붙임줄과 같은 표시를 쓰고, 다음 음의 높이가 다르면 이음줄로 그린다)
  const slurNext = q => { if (!q || q.rest || !q.tie) return false; const L = evOrder(), i = L.findIndex(p => p.ev === q.ev), n = L[i + 1]; return !!(n && !n.rest && n.s !== q.s); };
  // 끼워 넣기: 옆 음(at)의 앞이나 뒤에 음표(높이 s)나 쉼표를 길이 d로 넣는다(원본 빈 곳을 오른쪽 클릭해 뜨는 메뉴에서)
  let addSeq = 0;
  function insertAt(at, after, rest, d, s) {
    keep();
    const id = 'n' + Date.now().toString(36) + (addSeq++);
    st.edits.set(id, { add: { at, after, rest, d, s: rest ? null : s } });
    replan();
    paintNotes();
    const now = heads().find(p => p.ev === id);
    if (now) { tone(now); seekTo(now.id); }
    say(`${rest ? '쉼표' : '음표'}를 넣었습니다(${durName(d)}). 점을 누르면 고칠 수 있고, Ctrl+Z로 되돌립니다.`);
  }
  // 여러 음을 한 번에 고친다(되돌리기 한 번에 함께 돌아온다)
  function bulk(ids, fn) {
    keep();
    for (const id of ids) {
      const E = JSON.parse(JSON.stringify(st.edits.get(id) || {}));
      fn(E);
      if (Object.keys(E).length) st.edits.set(id, E); else st.edits.delete(id);
    }
    replan();
  }
  const ops = {
    pitch: (q, d) => edit(q, E => { if (q.rest) return; const H = headEdit(E, q); H.s = q.s + d; delete H.alt; }),
    acc: (q, d) => edit(q, E => { if (q.rest) return; const H = headEdit(E, q); H.s = q.s; H.alt = Math.max(-2, Math.min(2, q.alt + d)); }),
    dur: (q, base) => edit(q, E => { E.d = base; }),
    dot: q => edit(q, E => { const b = [4, 2, 1, 0.5, 0.25, 0.125].find(x => Math.abs(q.d - x) < 1e-6 || Math.abs(q.d - 1.5 * x) < 1e-6) || q.d; E.d = Math.abs(q.d - b) < 1e-6 ? b * 1.5 : b; }),
    tie: q => edit(q, E => { E.tie = !q.tie; }),
    // 끼워 넣은 음은 지우면 없어진다(되돌리기로 살린다)
    del: q => (q.added ? ops.revert(q) : edit(q, E => { E.del = !q.del; })),
    rest: q => edit(q, E => { E.rest = !q.rest; }),
    // 잇기 풀기: 붙임줄은 그 줄만, 이음줄은 이어진 데까지 푼다
    untie: q => {
      if (!slurNext(q)) { edit(q, E => { E.tie = false; }); return; }
      const L = evOrder(), ids = [];
      for (let i = L.findIndex(p => p.ev === q.ev); i >= 0 && i < L.length - 1 && L[i].tie && !L[i + 1].rest && L[i + 1].s !== L[i].s; i++) ids.push(L[i].ev);
      bulk(ids, E => { E.tie = false; });
      paintNotes();
      say('이음줄을 풀었습니다.');
    },
    revert: q => {
      if (!st.edits.has(q.ev)) return;
      keep();
      // 넣은 음을 없애면, 그 음 옆에 기대어 넣은 음들은 없앤 음의 자리를 물려받아 남는다
      const gone = st.edits.get(q.ev).add;
      if (gone) for (const [id, E] of st.edits) if (E.add && E.add.at === q.ev) st.edits.set(id, Object.assign({}, E, { add: Object.assign({}, E.add, { at: gone.at, after: gone.after }) }));
      st.edits.delete(q.ev); replan(); const now = headOf(q.id) || heads().find(p => p.ev === q.ev); st.nsel = now ? now.id : null; if (now) tone(now); paintNotes(); }
  };
  function undoEdit() {
    if (!st.hist.length) return;
    st.edits = new Map(JSON.parse(st.hist.pop()));
    replan(); paintNotes();
  }
  function resetEdits() {
    if (!st.edits.size) return;
    st.hist.push(JSON.stringify([...st.edits]));
    st.edits = new Map();
    replan(); paintNotes();
    say('고친 음을 모두 처음 읽은 대로 되돌렸습니다. Ctrl+Z로 다시 살릴 수 있습니다.');
  }
  function paintNotes() {
    const box = $('notes');
    box.textContent = '';
    $('engReset').hidden = !st.score;
    $('engReset').disabled = !st.edits.size;
    $('tgDots').hidden = !st.score;
    keyBox();
    badBox();
    // 박자가 맞지 않는 마디: 원본 위에 주황 점선 상자(화면 장의 표시와 같은 모양). 둘로 나뉜 마디는 그 조각의 음 자리만
    if (st.score) {
      const { W, H } = st.model;
      for (const sb of st.score.src) for (const p of sb.parts) {
        if (p.ok || sb.top == null || !p.ev.length) continue;
        const sp = (sb.bottom - sb.top) / 4, xs = p.ev.map(e => e.x);
        const x0 = sb.parts.length > 1 ? Math.min(...xs) - 1.2 * sp : sb.x0 + 0.3 * sp, x1 = sb.parts.length > 1 ? Math.max(...xs) + 1.2 * sp : sb.x1 - 0.3 * sp;
        const el = document.createElement('i');
        el.className = 'm-bad';
        el.title = p.n + '째 마디: 박자가 맞지 않습니다';
        el.style.cssText = `left:${pct(x0, W)};top:${pct(sb.top - 1.4 * sp, H)};width:${pct(x1 - x0, W)};height:${pct(6.8 * sp, H)}`;
        box.append(el);
      }
    }
    if (!dotsOn()) { hideLens(); markSlides(); return; }
    const { W, H } = st.model;
    for (const q of heads()) {
      const el = document.createElement('i');
      el.className = 'm-nt' + (q.rest ? ' rest' : '') + (q.del ? ' del' : q.ed ? ' ed' : q.ok ? '' : ' bad') + (q.id === st.nsel ? ' on' : '') + (st.multi.includes(q.id) ? ' pick2' : '');
      el.dataset.id = q.id;
      el.style.cssText = `left:${pct(q.x, W)};top:${pct(q.y, H)};width:${pct(1.5 * q.sp, W)};height:${pct(1.1 * q.sp, H)}`;
      box.append(el);
    }
    showLens();
    markSlides();
    markNow();
  }
  // 고른 음 둘레를 키운 창: 원본 그림과 겹친 점, 음 이름과 길이, 고치는 단추
  // 막(scrim): 고치는 창이나 크게 보기가 떠 있으면 뒤를 덮는다
  const syncScrim = () => { $('scrim').hidden = $('lens').hidden && $('zoom').hidden; };
  function hideLens() { $('lens').hidden = true; syncScrim(); }
  function showLens() {
    const lens = $('lens'), q = st.nsel && headOf(st.nsel);
    if (!q || !dotsOn()) { hideLens(); return; }
    lens.hidden = false; syncScrim();
    const { W, H, g0 } = st.model, sp = q.sp, stage = $('stage');
    const x0 = Math.max(0, Math.round(q.x - 7 * sp)), x1 = Math.min(W - 1, Math.round(q.x + 7 * sp));
    const y0 = Math.max(0, Math.round(q.top - 4.5 * sp)), y1 = Math.min(H - 1, Math.round(q.top + 8.5 * sp));
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    // 폰(아래 판)에서는 그림이 화면 높이의 30%를 넘지 않게 줄여 단추가 한눈에 들게 한다
    const maxW = Math.min(340, innerWidth - 40), maxH = innerWidth <= 700 ? 0.3 * innerHeight : Infinity;
    const k = Math.min(maxW / w, maxH / h), cssW = Math.round(w * k), cssH = Math.round(h * k), dpr = window.devicePixelRatio || 1;
    const cv = lens.querySelector('canvas');
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr); cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
    const src = new ImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g0[(y0 + y) * W + x0 + x], o = (y * w + x) * 4; src.data[o] = src.data[o + 1] = src.data[o + 2] = v; src.data[o + 3] = 255; }
    const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(src, 0, 0);
    const c = cv.getContext('2d');
    c.setTransform(dpr * k, 0, 0, dpr * k, -x0 * dpr * k, -y0 * dpr * k);
    c.imageSmoothingQuality = 'high';
    c.drawImage(tmp, x0, y0);
    // 겹친 점: 고른 음은 굵은 고리와 오선 높이 눈금
    for (const p of heads()) {
      if (p.x < x0 - sp || p.x > x1 + sp || p.y < y0 - sp || p.y > y1 + sp) continue;
      const on = p.id === q.id, col = p.del ? '#868e96' : p.ed ? '#2b8a3e' : p.ok ? '#1c7ed6' : '#e8590c';
      // 원본의 머리가 보이도록 속은 비우고 고리만 그린다(고른 음은 조금 크고 굵게)
      const r = on ? 1.15 : 0.95;
      c.beginPath(); c.ellipse(p.x, p.y, r * 0.8 * sp, r * 0.62 * sp, 0, 0, 7);
      c.lineWidth = (on ? 3 : 1.6) / k; c.strokeStyle = col; c.stroke();
      if (p.del) { c.beginPath(); c.moveTo(p.x - 0.6 * sp, p.y - 0.6 * sp); c.lineTo(p.x + 0.6 * sp, p.y + 0.6 * sp); c.moveTo(p.x + 0.6 * sp, p.y - 0.6 * sp); c.lineTo(p.x - 0.6 * sp, p.y + 0.6 * sp); c.stroke(); }
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    lens.dataset.k = k; lens.dataset.x0 = x0; lens.dataset.y0 = y0;
    const bar = st.score.bars.find(b => b.n === q.n);
    const slur = slurNext(q);
    lens.querySelector('.lens-info').textContent = `${q.n}째 마디 · ${pitchName(q)} · ${durName(q.d)}${q.tie && !q.rest ? (slur ? ' · 이음줄' : ' · 붙임줄') : ''}${q.added ? ' · 넣은 음' : ''}${q.del ? ' · 지운 음' : ''}${bar && !bar.ok ? ' · 박자가 맞지 않는 마디' : ''}`;
    lens.querySelector('[data-op="del"]').textContent = q.del ? '살리기' : '지우기';
    lens.querySelector('[data-op="revert"]').disabled = !st.edits.has(q.ev);
    lens.querySelector('[data-op="rest"]').textContent = q.rest ? '음표로' : '쉼표로';
    const ut = lens.querySelector('[data-op="untie"]');
    ut.hidden = !(q.tie && !q.rest);
    ut.textContent = slur ? '이음줄 풀기' : '붙임줄 풀기';
    for (const b of lens.querySelectorAll('[data-op="up"], [data-op="down"], [data-op="sharp"], [data-op="flat"]')) b.disabled = q.rest;
    for (const b of lens.querySelectorAll('[data-dur]')) b.setAttribute('aria-pressed', String(Math.abs(+b.dataset.dur - q.d) < 1e-6 || Math.abs(1.5 * +b.dataset.dur - q.d) < 1e-6));
    // 창의 자리: 화면에서 그 음의 오선 아래(자리가 모자라면 위), 화면 밖으로 나가지 않게
    const sr = stage.getBoundingClientRect(), sx = sr.width / W, sy = sr.height / H, lw = lens.offsetWidth, lh = lens.offsetHeight;
    const left = Math.max(8, Math.min(innerWidth - lw - 8, sr.left + q.x * sx - lw / 2));
    const below = sr.top + (q.top + 9 * sp) * sy, above = sr.top + (q.top - 5 * sp) * sy - lh;
    lens.style.left = left + 'px';
    lens.style.top = (below + lh <= innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, innerHeight - lh - 8)) + 'px';
  }
  // 읽는 차례로 앞뒤 음을 고른다
  function step(q, d) {
    const all = heads(), i = all.findIndex(p => p.id === q.id), j = Math.max(0, Math.min(all.length - 1, i + d));
    choose(all[j].id, true);
  }
  function choose(id, follow) {
    clearPick2();
    // 장에서 고른 음이면 원본 칸을 그 음이 보이게 먼저 옮긴다(창이 그 음 가까이에 뜨도록)
    if (follow) { const el = $('notes').querySelector(`[data-id="${id}"]`); if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' }); }
    st.nsel = id;
    for (const o of $('notes').children) o.classList.toggle('on', o.dataset.id === id);
    showLens();
    markSlides();
    tone(headOf(id));
    // 멈춰 있을 때 음을 고르면 재생은 그 음에서 시작한다
    seekTo(id);
  }
  // 다시 그린 장 위에 고른 음의 고리를 둔다
  function markSlides() {
    for (const el of document.querySelectorAll('#out .e-sel')) el.remove();
    if (!st.plan || !st.plan.engraved || !st.nsel) return;
    st.list.forEach(p => {
      const q = SheetEngrave.spots(st.score, st.plan, p).find(z => z.id === st.nsel);
      if (!q) return;
      const el = document.createElement('i');
      el.className = 'e-sel';
      el.style.cssText = `left:${100 * q.x / OUT_W}%;top:${100 * q.y / OUT_H}%;width:${100 * 2.2 * q.sp / OUT_W}%;height:${100 * 1.7 * q.sp / OUT_H}%`;
      $('out').children[p].firstChild.append(el);
    });
  }
  // 화면 장을 누르면 크게 본다. 다시 그린 장의 주황 칸을 누르면 그 마디의 첫 음을 고른다
  $('out').addEventListener('click', e => {
    if (e.target.closest('button, .ln')) return;
    const pic = e.target.closest('.pic');
    if (!pic) return;
    const bad = e.target.closest('.bad');
    if (bad && st.plan && st.plan.engraved) { const q = heads().find(z => String(z.n) === bad.dataset.n && !z.del); if (q) choose(q.id, true); return; }
    openZoom([...$('out').children].indexOf(pic.parentNode));
  });
  let zoomP = -1;
  function openZoom(p) {
    const fig = $('out').children[p], src = fig && fig.querySelector('canvas');
    if (!src) return;
    zoomP = p;
    const cv = $('zoomCv');
    cv.width = src.width; cv.height = src.height;
    const c = cv.getContext('2d');
    c.fillStyle = st.bg; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(src, 0, 0);
    $('zoomTitle').textContent = `${p + 1}장 / ${$('out').children.length}장`;
    $('zoom').querySelector('[data-zoom="prev"]').disabled = p === 0;
    $('zoom').querySelector('[data-zoom="next"]').disabled = p >= $('out').children.length - 1;
    $('zoom').hidden = false; syncScrim();
    $('zoom').querySelector('[data-zoom="close"]').focus();
  }
  function closeZoom() { if ($('zoom').hidden) return; $('zoom').hidden = true; syncScrim(); }
  $('zoom').addEventListener('click', e => {
    const b = e.target.closest('[data-zoom]');
    if (b) { const z = b.dataset.zoom; if (z === 'close') closeZoom(); else openZoom(zoomP + (z === 'next' ? 1 : -1)); return; }
    if (e.target !== $('zoomCv')) return;
    // 다시 그린 장이면 누른 자리의 음을 고르고, 아니면 닫는다
    if (st.plan && st.plan.engraved) {
      const r = $('zoomCv').getBoundingClientRect(), x = (e.clientX - r.left) / r.width * OUT_W, y = (e.clientY - r.top) / r.height * OUT_H;
      let best = null, bd = Infinity;
      for (const q of SheetEngrave.spots(st.score, st.plan, zoomP)) { const d = Math.hypot((q.x - x) / q.sp, (q.y - y) / q.sp); if (d < bd) { bd = d; best = q; } }
      if (best && bd <= 2) { closeZoom(); choose(best.id, true); return; }
    }
    closeZoom();
  });
  $('scrim').addEventListener('click', () => { if (!$('zoom').hidden) closeZoom(); else { st.nsel = null; paintNotes(); } });
  addEventListener('resize', () => { if (!$('lens').hidden) showLens(); });

  /* ---------- 두 음 잇기: 창 밖에서 Shift를 누른 채 두 음을 차례로 누른다 ---------- */
  function clearPick2() { st.multi = []; $('linkBar').hidden = true; for (const o of $('notes').children) o.classList.remove('pick2'); }
  function pick2(q) {
    st.multi = st.multi.length === 1 && st.multi[0] !== q.id ? [st.multi[0], q.id] : [q.id];
    for (const o of $('notes').children) o.classList.toggle('pick2', st.multi.includes(o.dataset.id));
    tone(q);
    if (st.multi.length === 2) showLink(); else { $('linkBar').hidden = true; say('이을 끝 음을 Shift를 누른 채 누르세요.'); }
  }
  function linkRange() {
    const A = headOf(st.multi[0]), B = headOf(st.multi[1]);
    if (!A || !B) return null;
    const L = evOrder();
    let i = L.findIndex(p => p.ev === A.ev), j = L.findIndex(p => p.ev === B.ev);
    if (i < 0 || j < 0 || i === j) return null;
    if (i > j) [i, j] = [j, i];
    return { L, i, j, a: L[i], b: L[j] };
  }
  function showLink() {
    const R = linkRange(), bar = $('linkBar');
    if (!R) { bar.hidden = true; return; }
    const { L, i, j, a, b } = R, adj = j === i + 1, same = !a.rest && !b.rest && a.s === b.s;
    bar.querySelector('[data-link="tie"]').disabled = !(adj && same);
    bar.querySelector('[data-link="slur"]').disabled = a.rest || b.rest || (adj && same);
    bar.querySelector('[data-link="off"]').disabled = !L.slice(i, j).some(p => p.tie);
    bar.querySelector('.fb-title').textContent = `${j - i + 1}음 · ${pitchName(a)} → ${pitchName(b)}`;
    bar.hidden = false;
    const el = $('notes').querySelector(`[data-id="${st.multi[1]}"]`), r = el ? el.getBoundingClientRect() : { left: innerWidth / 2, bottom: innerHeight / 2, top: innerHeight / 2 };
    bar.style.left = Math.max(8, Math.min(innerWidth - bar.offsetWidth - 8, r.left - bar.offsetWidth / 2)) + 'px';
    bar.style.top = (r.bottom + 14 + bar.offsetHeight < innerHeight - 8 ? r.bottom + 14 : Math.max(8, r.top - bar.offsetHeight - 14)) + 'px';
  }
  $('linkBar').addEventListener('click', e => {
    const b = e.target.closest('[data-link]'), R = linkRange();
    if (!b) return;
    if (b.dataset.link === 'close' || !R) { clearPick2(); return; }
    const { L, i, j } = R, range = L.slice(i, j);
    if (b.dataset.link === 'tie') { bulk([L[i].ev], E => { E.tie = true; }); say('붙임줄로 이었습니다.'); }
    else if (b.dataset.link === 'slur') { bulk(range.filter(p => !p.rest).map(p => p.ev), E => { E.tie = true; }); say(`${j - i + 1}음을 이음줄로 묶었습니다.`); }
    else { bulk(range.map(p => p.ev), E => { E.tie = false; }); say('이은 줄을 풀었습니다.'); }
    clearPick2(); paintNotes();
  });

  /* ---------- 넣기: 원본의 빈 곳을 오른쪽 클릭(손가락은 길게 누르기)하면 그 자리에 음표·쉼표를 넣는 메뉴가 뜬다 ---------- */
  function openIns(cx, cy) {
    if (!dotsOn()) return;
    const sr = $('stage').getBoundingClientRect(), { W, H } = st.model, x = (cx - sr.left) / sr.width * W, y = (cy - sr.top) / sr.height * H;
    const hs = heads().filter(h => !h.del);
    // 누른 자리에서 오선 가운데가 가장 가까운 단
    let near = null, bd = Infinity;
    for (const h of hs) { const d = Math.abs(h.top + 2 * h.sp - y); if (d < bd) { bd = d; near = h; } }
    if (!near || bd > 6 * near.sp) { say('오선 가까이를 오른쪽 클릭하세요.'); return; }
    // 누른 자리가 든 마디(마디줄 사이)의 음들 가운데에서 자리를 잡는다: 마디 첫머리를 누르면 그 마디의 첫 음 앞에 넣는다(앞 마디 끝이 아니라)
    const bar = st.score.src.find(b => b.top === near.top && x >= b.x0 && x <= b.x1 && b.all.some(e => !e.del));
    const inBar = bar ? new Set(bar.all.map(e => e.id)) : null;
    const row = [], seen = new Set();
    for (const h of hs) if (h.top === near.top && !seen.has(h.ev) && (!inBar || inBar.has(h.ev))) { seen.add(h.ev); row.push(h); }
    row.sort((a, b) => a.x - b.x);
    let k = -1;
    row.forEach((h, i) => { if (h.x < x) k = i; });
    const at = k >= 0 ? row[k] : row[0], after = k >= 0, ref = row.find(h => !h.rest);
    const s = ref ? ref.s + Math.round((ref.y - y) / (ref.sp / 2)) : null;
    st.ins = { at: at.ev, after, s };
    // 넣을 자리 표시(원본 위)
    for (const o of document.querySelectorAll('.ins-caret')) o.remove();
    const nb = row[after ? k + 1 : 0], cxo = after ? (nb ? (at.x + nb.x) / 2 : at.x + 1.6 * at.sp) : at.x - 1.6 * at.sp;
    const caret = document.createElement('i');
    caret.className = 'ins-caret';
    caret.style.cssText = `left:${pct(cxo, W)};top:${pct(near.top - 1.5 * near.sp, H)};height:${pct(7 * near.sp, H)}`;
    $('notes').append(caret);
    const menu = $('insMenu');
    menu.querySelector('.fb-title').textContent = '여기에 넣기' + (s != null ? ` · 음표는 ${pitchName({ rest: false, s, alt: st.score.kalt[mod7(s)] })}` : '');
    menu.hidden = false;
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, cx + 6)) + 'px';
    menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, cy + 6)) + 'px';
    menu.querySelector('button').focus();
  }
  function closeIns() { $('insMenu').hidden = true; for (const o of document.querySelectorAll('.ins-caret')) o.remove(); }
  $('stage').addEventListener('contextmenu', e => { if (!dotsOn()) return; e.preventDefault(); clearPick2(); openIns(e.clientX, e.clientY); });
  // 손가락: 빈 곳을 길게 누르기
  let press = null;
  $('marks').addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !dotsOn()) return;
    const x = e.clientX, y = e.clientY;
    press = { x, y, t: setTimeout(() => { press = null; openIns(x, y); }, 550) };
  });
  const unpress = e => { if (press && (!e || e.type !== 'pointermove' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)) { clearTimeout(press.t); press = null; } };
  for (const ev of ['pointerup', 'pointercancel', 'pointermove']) $('marks').addEventListener(ev, unpress);
  $('insMenu').addEventListener('click', e => {
    const b = e.target.closest('[data-ins]');
    if (!b || !st.ins) return;
    const { at, after, s } = st.ins;
    closeIns();
    insertAt(at, after, b.dataset.ins === 'r', +b.dataset.d, s);
  });
  addEventListener('pointerdown', e => {
    if (!$('insMenu').hidden && !e.target.closest('#insMenu')) closeIns();
    if (!$('linkBar').hidden && !e.target.closest('#linkBar, .m-nt')) clearPick2();
  }, true);
  // Esc: 넣기 메뉴 → 잇기 막대 → 크게 보기 차례로 닫는다(고치는 창은 아래 자판 처리에서 닫는다)
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('insMenu').hidden) closeIns();
    else if (!$('linkBar').hidden) clearPick2();
    else if (!$('zoom').hidden) closeZoom();
    else return;
    e.stopImmediatePropagation();
  }, true);
  // 점 끌기: 원본 위 점이나 창 안의 고른 음을 위아래로 끌면 반 칸마다 한 음씩
  let nd = null;
  function grab(e, q, el, unit) {
    nd = { q, el, unit, y: e.clientY, d: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  // 누른 자리에서 가장 가까운 점(손가락 화면에서는 점 둘레의 누름 영역이 겹친다)
  const nearDot = (x, y) => {
    let best = null, bd = Infinity;
    for (const d of $('notes').children) { const r = d.getBoundingClientRect(), v = (x - r.left - r.width / 2) ** 2 + (y - r.top - r.height / 2) ** 2; if (v < bd) { bd = v; best = d; } }
    return best;
  };
  let tap = null;
  $('notes').addEventListener('pointerup', e => {
    const t = tap; tap = null;
    if (!t || e.pointerType !== 'touch' || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10 || Date.now() - t.t > 600) return;
    if (st.nsel !== t.id) choose(t.id); else showLens();
  });
  $('notes').addEventListener('pointercancel', () => { tap = null; });
  $('notes').addEventListener('pointerdown', e => {
    // 오른쪽 버튼은 넣기 메뉴(contextmenu)에 맡긴다
    if (e.button !== 0) return;
    const el = e.target.closest('.m-nt') && nearDot(e.clientX, e.clientY), q = el && headOf(el.dataset.id);
    if (!q) return;
    if (e.shiftKey) { e.preventDefault(); if (st.nsel) { st.nsel = null; paintNotes(); } pick2(q); return; }
    // 손가락: 점 위에서 시작해도 화면을 굴릴 수 있게, 떼었을 때 거의 움직이지 않았으면 그 음을 고른다(높이는 창에서 바꾼다)
    if (e.pointerType === 'touch') { tap = { id: q.id, x: e.clientX, y: e.clientY, t: Date.now() }; return; }
    if (st.nsel !== q.id) choose(q.id);
    // 화면 화소당 원본 좌표 → 한 음(반 칸)이 몇 화소인지
    grab(e, q, el, q.sp / 2 / (st.model.H / $('page').clientHeight));
  });
  $('lens').querySelector('canvas').addEventListener('pointerdown', e => {
    const lens = $('lens'), k = +lens.dataset.k, r = e.currentTarget.getBoundingClientRect();
    const x = +lens.dataset.x0 + (e.clientX - r.left) / k, y = +lens.dataset.y0 + (e.clientY - r.top) / k;
    // 누른 자리에서 가까운 점을 고른다
    let best = null, bd = Infinity;
    for (const p of heads()) { const d = Math.hypot((p.x - x) / p.sp, (p.y - y) / p.sp); if (d < bd) { bd = d; best = p; } }
    if (!best || bd > 1.5) return;
    if (best.id !== st.nsel) choose(best.id);
    grab(e, best, null, best.sp / 2 * k);
  });
  const nMove = e => {
    if (!nd) return;
    const d = Math.round(-(e.clientY - nd.y) / nd.unit);
    if (d === nd.d || nd.q.rest) return;
    nd.d = d;
    if (nd.el) nd.el.style.transform = `translate(-50%, calc(-50% + ${-d * nd.unit}px))`;
    tone(Object.assign({}, nd.q, { s: nd.q.s + d, alt: st.score.kalt[mod7(nd.q.s + d)] }));
  };
  const nDrop = () => { if (!nd) return; const { q, d } = nd; nd = null; if (d) ops.pitch(q, d); };
  for (const el of [$('notes'), $('lens').querySelector('canvas')]) {
    el.addEventListener('pointermove', nMove);
    el.addEventListener('pointerup', nDrop);
    el.addEventListener('pointercancel', nDrop);
  }
  // 두 번 누르기: 누를 때 점 층이 포인터를 잡으므로 이벤트의 대상은 점이 아닐 수 있다. 고른 음을 되돌린다
  $('notes').addEventListener('dblclick', () => { const q = st.nsel && headOf(st.nsel); if (q) ops.revert(q); });
  $('lens').addEventListener('click', e => {
    const b = e.target.closest('button');
    const q = st.nsel && headOf(st.nsel);
    if (!b || !q) return;
    const op = b.dataset.op;
    if (b.dataset.dur) ops.dur(q, +b.dataset.dur);
    else if (op === 'up') ops.pitch(q, 1);
    else if (op === 'down') ops.pitch(q, -1);
    else if (op === 'sharp') ops.acc(q, 1);
    else if (op === 'flat') ops.acc(q, -1);
    else if (op === 'close') { st.nsel = null; paintNotes(); }
    else if (op === 'prev' || op === 'next') step(q, op === 'next' ? 1 : -1);
    else if (ops[op]) ops[op](q);
  });
  $('engReset').onclick = resetEdits;
  // 조표 고르기: 엔진이 읽은 조표가 틀렸으면(작은 악보에서 #·b이 뭉개져 못 읽은 것) 사람이 고른다. 조표를 따르던 음이 함께 바뀐다
  const KEY_NAMES = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
  // 위 띠의 조표 칩: 악보를 열면 읽은 조표를 보이고, 사람이 한 번 열어 볼 때까지 '맞나요?'를 붙인다.
  // 칩을 누르면 ♭7~♯7 칸이 열리고, 고르면 바로 닫힌다. 조표는 재생과 다시 그리기에 함께 쓴다
  const keyLabel = f => (f ? (f > 0 ? '♯' : '♭') + Math.abs(f) : '없음');
  function keyBox() {
    const chip = $('keyChip');
    chip.hidden = !st.R;
    if (!st.R) return;
    const read = st.R.fifths, cur = st.keyFix != null ? st.keyFix : read;
    $('keyName').textContent = `${keyLabel(cur)} · ${KEY_NAMES[cur + 7]}장조`;
    $('keyAsk').hidden = st.keySeen;
    chip.classList.toggle('asking', !st.keySeen);
    chip.setAttribute('aria-label', `조표 ${keyLabel(cur)}, ${KEY_NAMES[cur + 7]}장조${st.keySeen ? '' : ', 맞는지 확인해 주세요'}`);
    $('keyNote').textContent = (read ? `원본에서 ${read > 0 ? '♯' : '♭'} ${Math.abs(read)}개를 읽었어요.` : '원본에서 조표가 없다고 읽었어요.') + ' 다르면 눌러 바꾸세요.';
    const grid = $('keyGrid');
    if (grid.dataset.read !== String(read)) {
      grid.textContent = '';
      for (let f = -7; f <= 7; f++) {
        const b = document.createElement('button');
        b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.f = String(f);
        b.innerHTML = `<b>${keyLabel(f)}</b><span>${KEY_NAMES[f + 7]}장조</span>` + (f === read ? '<i>읽은 것</i>' : '');
        b.setAttribute('aria-label', `조표 ${keyLabel(f)}, ${KEY_NAMES[f + 7]}장조${f === read ? ', 읽은 것' : ''}`);
        grid.append(b);
      }
      grid.dataset.read = String(read);
    }
    for (const b of grid.children) { const on = +b.dataset.f === cur; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
  }
  function setKey(f) {
    st.keyFix = st.R && f === st.R.fifths ? null : f;
    st.keySeen = true;
    closePops();
    replan();
    say('조표를 ' + (f ? (f > 0 ? '♯' : '♭') + Math.abs(f) + '개' : '없음') + '로 정했습니다. 조표를 따르던 음이 함께 바뀝니다.');
  }
  $('keyGrid').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setKey(+b.dataset.f); });
  // 조표 칸 안에서는 화살표로 옮겨 다닌다
  $('keyGrid').addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 5, ArrowUp: -5 }[e.key];
    if (!d) return;
    e.preventDefault();
    const bs = [...$('keyGrid').children], i = bs.indexOf(document.activeElement), j = Math.max(0, Math.min(bs.length - 1, (i < 0 ? 7 : i) + d));
    bs[j].focus();
  });
  // '고칠 곳': 박자가 맞지 않는 마디. 누를 때마다 다음 마디의 첫 음을 고른다
  const badBars = () => [...new Set(heads().filter(q => !q.ok && !q.del).map(q => q.n))];
  function badBox() {
    const bad = st.score ? badBars() : [];
    $('badBtn').hidden = !bad.length || !st.dots;
    $('badBtn').textContent = `고칠 곳 ${bad.length}`;
    $('tabBad').textContent = bad.length && st.dots ? bad.length : '';
    $('badBtn').title = `박자가 맞지 않는 마디: ${bad.join('·')}. 누르면 차례로 갑니다`;
    $('railBad').textContent = bad.length ? `고칠 곳 ${bad.length}` : '';
  }
  $('badBtn').onclick = () => {
    const bad = badBars();
    if (!bad.length) return;
    const cur = st.nsel && headOf(st.nsel), next = bad.find(n => !cur || n > cur.n) || bad[0];
    const q = heads().find(h => h.n === next && !h.del);
    if (q) choose(q.id, true);
  };
  const DUR_KEY = { Digit1: 4, Digit2: 2, Digit4: 1, Digit8: 0.5, Digit6: 0.25, Digit3: 0.125, Numpad1: 4, Numpad2: 2, Numpad4: 1, Numpad8: 0.5, Numpad6: 0.25, Numpad3: 0.125 };
  addEventListener('keydown', e => {
    if (!dotsOn() || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable || (e.target.closest && e.target.closest('.grip, .pop'))) return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undoEdit(); return; }
    const q = st.nsel && headOf(st.nsel);
    if (!q || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); (e.shiftKey ? ops.acc : ops.pitch)(q, e.code === 'ArrowUp' ? 1 : -1); }
    else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault();
      step(q, e.code === 'ArrowRight' ? 1 : -1);
    }
    else if (DUR_KEY[e.code] && !e.shiftKey) ops.dur(q, DUR_KEY[e.code]);
    else if (e.code === 'Period' || e.code === 'NumpadDecimal') ops.dot(q);
    else if (e.code === 'KeyT') ops.tie(q);
    else if (e.code === 'KeyR' && !e.shiftKey) ops.rest(q);
    else if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); ops.del(q); }
    else if (e.code === 'Escape') { st.nsel = null; paintNotes(); }
  });
  /* ---------- 줄 고르기 ---------- */
  // 줄을 고르면 원본에 그 구간이, 장에서는 그 줄이 드러난다. where: 고른 곳('text' 가사 칸, 'slide' 장)
  function select(key, where) {
    st.sel = key; st.pick = null;
    if (!st.model) return;
    paintMarks(); gutter(); markLines();
    const r = chosen();
    if (!r) return;
    if (!r.ok) { say('이 줄은 악보에서 찾지 못했습니다. 원본에서 이 줄의 첫 글자와 끝 글자를 차례로 누르면 잡힙니다.'); return; }
    say(r.two ? '악보의 두 군데에서 이어 붙인 줄입니다. 따로 고치려면 가사 칸에서 두 줄로 나눠 적으세요.' : r.pinned ? '사람이 잡은 구간입니다. 장 밑의 다시 찾기를 누르면 도구가 찾은 자리로 돌아갑니다.' : r.weak ? '자리가 맞는지 살펴보세요. ' + HINT_SPAN : HINT_SPAN);
    const on = $('marks').querySelector('.m-ln.on');
    if (on) on.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (where === 'text' && $('out').children[r.slide]) $('out').children[r.slide].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function markLines() {
    for (const el of $('out').querySelectorAll('.ln')) el.classList.toggle('sel', el.dataset.key === 'L' + st.sel);
  }
  // 가사 칸 왼쪽 여백: 못 찾은 줄과 살펴볼 줄에 점을 찍고, 고른 줄에 금을 긋는다
  function gutter() {
    const box = $('gut'), ta = $('lyricIn'), cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight), top = parseFloat(cs.paddingTop);
    box.textContent = '';
    if (!st.plan || !st.plan.script) return;
    for (const r of st.plan.script) {
      const cls = (!r.ok ? 'lost' : r.weak ? 'weak' : '') + (r.key === st.sel ? ' on' : '');
      if (!cls.trim()) continue;
      const el = document.createElement('i');
      el.className = cls;
      el.style.top = (top + r.row * lh - ta.scrollTop) + 'px';
      el.style.height = lh + 'px';
      box.append(el);
    }
  }
  $('lyricIn').addEventListener('scroll', gutter);
  // 가사 칸에서 글자를 놓는 곳(커서)이 있는 줄을 고른다
  const caret = () => {
    if (!st.plan || !st.plan.script) return;
    const ta = $('lyricIn'), row = ta.value.slice(0, ta.selectionStart).split('\n').length - 1, r = st.plan.script.find(q => q.row === row);
    if (r && r.key !== st.sel) select(r.key, 'text');
  };
  for (const ev of ['click', 'keyup']) $('lyricIn').addEventListener(ev, caret);

  /* ---------- 장 짜기와 미리보기 ---------- */
  // 가사 글자: 굵은 고딕으로 쓴다. 폭 재기와 그리기에 같은 글꼴을 쓴다
  // 가사 글꼴(톱니 안에서 고른다): 이름 → [글꼴 줄, 굵기]. 고딕이 기본
  const FACES = {
    gothic: ['"Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", "Nanum Gothic", "Noto Sans CJK KR", sans-serif', 700],
    serif: ['"Gowun Batang", "Nanum Myeongjo", "AppleMyungjo", "Batang", serif', 700],
    round: ['"Jua", "Noto Sans KR", "Malgun Gothic", sans-serif', 400],
    dohyeon: ['"Do Hyeon", "Noto Sans KR", "Malgun Gothic", sans-serif', 400]
  };
  let LYRIC_FACE = FACES.gothic[0], LYRIC_W = 700;
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const widths = new Map(), glyphs = new Map();
  function measure(s) {
    let w = widths.get(s);
    if (w === undefined) { pen.font = `${LYRIC_W} 100px ${LYRIC_FACE}`; w = pen.measureText(s).width / 100; widths.set(s, w); }
    return w;
  }
  function glyph(s, px) {
    const key = px + '|' + s;
    let g = glyphs.get(key);
    if (g) return g;
    if (glyphs.size > 600) glyphs.clear();
    const w = Math.max(1, Math.ceil(measure(s) * px) + 4), h = Math.ceil(px * 1.2);
    pen.canvas.width = w; pen.canvas.height = h;
    pen.font = `${LYRIC_W} ${px}px ${LYRIC_FACE}`; pen.textBaseline = 'alphabetic'; pen.textAlign = 'center'; pen.fillStyle = '#000';
    pen.fillText(s, w / 2, Math.round(px * 0.9));
    const d = pen.getImageData(0, 0, w, h).data, alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) alpha[i] = d[i * 4 + 3] / 255;
    g = { alpha, w, h };
    glyphs.set(key, g);
    return g;
  }
  // 글꼴이 늦게 오면 폭을 다시 재어 한 번 더 짠다
  if (document.fonts && document.fonts.load) document.fonts.load(`700 40px ${LYRIC_FACE}`, '가A').then(() => { widths.clear(); glyphs.clear(); replan(); }, () => {});

  // 대본에서 살펴볼 줄을 알린다
  function report() {
    if (st.plan.engraved) {
      const bad = st.plan.bad, total = st.score.bars.length;
      const lost = st.plan.script ? st.plan.script.filter(r => !r.ok).map(r => r.row + 1) : [];
      say(`읽은 음표로 악보를 다시 그렸습니다. 마디 ${total}개 중 ${total - bad.length}개 박자 맞음.` + (bad.length ? ` 주황 칸(${bad.join('·')}) 마디를 살펴보세요.` : '') + ' 원본의 점이나 장의 음을 누르면 고칠 수 있습니다.' + (lost.length ? ` 가사 ${lost.join('·')}번째 줄은 악보에서 찾지 못했습니다.` : ''));
      return;
    }
    if (st.fallback && !FORCE_CUT) {
      const total = st.score.bars.length, ok = total - st.score.bad.length;
      say(`음표를 다 읽지 못해(마디 ${total}개 중 ${ok}개만 박자가 맞음) 장에는 원본 악보를 오려 붙였습니다. 악보 칸의 '고칠 곳'을 고쳐 박자가 맞는 마디가 70%를 넘으면 다시 그린 악보로 바뀝니다.`);
      return;
    }
    const sc = st.plan.script;
    if (!sc) return;
    const lost = sc.filter(r => !r.ok).map(r => r.row + 1), weak = sc.filter(r => r.weak).map(r => r.row + 1), notes = [];
    if (lost.length) notes.push(`가사 ${lost.join('·')}번째 줄을 악보에서 찾지 못했습니다. 그 줄을 고르고 원본에서 첫 글자와 끝 글자를 누르면 잡힙니다.`);
    if (weak.length) notes.push(`가사 ${weak.join('·')}번째 줄은 자리가 맞는지 살펴보세요.`);
    if (notes.length) say(notes.join(' ')); else if (/찾지 못했|살펴보/.test($('msg').textContent)) say(hint());
  }

  // 제목: 첫 장 위쪽 제목 자리에 굵은 명조로 쓴다
  async function titleLayer() {
    const text = st.title.trim();
    if (!text) return null;
    const font = '700 78px "Gowun Batang", "Nanum Myeongjo", "AppleMyungjo", "Batang", serif';
    try { await document.fonts.load(font, text); } catch (e) { /* 글꼴을 못 불러오면 기본 명조로 쓴다 */ }
    const w = OUT_W, h = Math.round(OUT_H * 0.167);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.font = font; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#000';
    ctx.fillText(text, 52, h - 46, w - 104);
    const d = ctx.getImageData(0, 0, w, h).data, alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) alpha[i] = d[i * 4 + 3] / 255;
    return { alpha, w, h, x: 0, y: 0 };
  }

  // 가사 글이 있으면 그 글을 대본으로 짜고, 없으면 원본 가사 그림 그대로 가로에 맞춰 나눈다
  // 가사 글꼴의 글자 받기: 한글 웹 글꼴은 글자 묶음별로 나뉘어 처음 쓸 때 받아진다. 받기 전에 재거나 그리면 그 글자만 대체 글꼴이 되어
  // 장에 그대로 남는다. 가사·제목에 쓰인 글자 가운데 아직 받지 않은 것을 받고, 새로 받은 것이 있으면 폭을 다시 재어 장을 새로 그린다
  const gotChars = new Map();
  function ensureGlyphs() {
    if (!document.fonts || !document.fonts.load) return;
    const key = LYRIC_W + ' ' + LYRIC_FACE, have = gotChars.get(key) || new Set();
    gotChars.set(key, have);
    const need = [...new Set((st.text + st.title).replace(/\s/g, ''))].filter(ch => !have.has(ch));
    if (!need.length) return;
    for (const ch of need) have.add(ch);
    document.fonts.load(`${LYRIC_W} 40px ${LYRIC_FACE}`, need.join('')).then(fs => {
      if (!fs || !fs.length) return;
      widths.clear(); glyphs.clear(); st.keys = [];
      replan();
    }, () => {});
  }
  function replan() {
    if (!st.model) return;
    ensureGlyphs();
    // 엔진이 읽은 음: 원본 위의 점, 재생, 다시 그리기가 함께 쓴다
    st.score = null;
    if (st.R) {
      try {
        st.score = SheetEngrave.build(st.R, st.model, SheetCut);
        // 사람이 고른 조표(작은 악보에서 조표를 못 읽었을 때)
        if (st.keyFix != null) SheetEngrave.setKey(st.score, st.keyFix);
        SheetEngrave.apply(st.score, st.edits);
      } catch (e) { st.score = null; }
    }
    playDirty();
    // 장의 악보는 엔진이 읽은 음표로 새로 그린다(다시 그리기). 음표를 제대로 읽지 못한 악보(박자가 맞는 마디가 70%가 안 되는 것)만
    // 원본을 오려 붙인다. 악보 칸에서 고쳐 박자가 맞아지면 저절로 다시 그린 악보로 바뀐다
    const total = st.score ? st.score.bars.length : 0;
    // 시험용: 주소에 ?cut이 있으면 늘 원본을 오려 붙인다(오려 붙이기 경로를 시험하는 데 쓴다)
    st.fallback = !!st.score && (FORCE_CUT || !total || (total - st.score.bad.length) / total < 0.7);
    if (st.score && !st.fallback) {
      const o = { lines: st.lines, staff: st.staff, lyric: st.lyric, face: LYRIC_FACE, weight: LYRIC_W, measure, titled: !!st.title.trim(), shift: st.shift };
      // 가사 대본이 있으면 잘라 쓰기와 같은 방법으로 줄마다 원본의 구간을 찾고, 그 구간의 음표를 한 줄로 그려 대본 글자를 놓는다
      if (st.text.trim() && !st.reading) o.script = SheetCut.planScript(st.model, { text: st.text, lines: st.lines, lyric: st.lyric, staff: st.staff, chords: st.chords, measure, pins: st.pins });
      st.plan = SheetEngrave.plan(st.score, o);
      if (st.sel && !chosen()) { st.sel = null; st.pick = null; }
      st.plan.titled = !!st.title.trim();
      paintMarks(); gutter(); paintNotes();
      layout();
      return;
    }
    if (st.text.trim() && !st.reading) st.plan = SheetCut.planScript(st.model, { text: st.text, lines: st.lines, lyric: st.lyric, staff: st.staff, chords: st.chords, measure, pins: st.pins });
    else { const keep = sung(st.model); st.plan = SheetCut.plan(st.model, { lines: st.lines, lyric: st.lyric, staff: st.staff, chords: st.chords, keep, repeats: SheetCut.autoRepeats(st.model, keep) }); }
    st.plan.shift = st.shift; st.plan.titled = !!st.title.trim();
    if (st.sel && !chosen()) { st.sel = null; st.pick = null; }
    paintMarks(); gutter(); paintNotes();
    layout();
  }
  // 장 목록을 다시 놓고 그린다
  function layout() {
    const epoch = ++st.epoch, out = $('out'), n = st.plan.slides.length, scripted = !!st.plan.script;
    while (out.children.length > n) out.lastChild.remove();
    while (out.children.length < n) {
      const fig = document.createElement('figure'); fig.className = 'slide';
      const pic = document.createElement('div'); pic.className = 'pic';
      const cv = document.createElement('canvas'); cv.width = OUT_W; cv.height = OUT_H;
      pic.append(cv);
      const cap = document.createElement('figcaption');
      for (const [act, label] of [['up', '위로'], ['down', '아래로'], ['copy', '한 번 더'], ['cut', '빼기'], ['home', '제자리'], ['find', '다시 찾기']]) {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset.act = act; b.textContent = label;
        cap.append(b);
      }
      cap.append(document.createElement('b'));
      fig.append(pic, cap); out.append(fig);
    }
    st.list = st.plan.slides.map((_, i) => i);
    st.list.forEach(p => {
      const cap = out.children[p].lastChild, [up, down, copy, cut] = cap.children;
      cap.lastChild.textContent = p + 1;
      // 장을 옮기고 겹쳐 넣고 빼는 것은 대본의 줄을 옮기는 일이다
      for (const b of [up, down, copy, cut]) b.hidden = !scripted;
      up.disabled = p === 0; down.disabled = p === n - 1;
      grips(p);
    });
    markSlides();
    st.done = new Array(n).fill(false);
    $('count').textContent = n ? `${n}장` : '';
    $('tabOut').textContent = n || '';
    $('save').disabled = $('savePng').disabled = $('saveYeb').disabled = !n;
    // 음표 파일(MusicXML)과 소리(MP3)는 다시 그린 악보(엔진이 읽은 음표)가 있어야 한다
    $('saveXml').disabled = $('saveMp3').disabled = !st.score;
    // 가사 칸 머리: 대본의 줄 수와 악보에서 못 찾은 줄
    const sc = st.plan.script, lost = sc ? sc.filter(r => !r.ok).length : 0;
    $('lyrCount').textContent = sc ? `${sc.length}줄` + (lost ? ` · 못 찾은 줄 ${lost}` : '') : '';
    $('lyrCount').classList.toggle('warn', lost > 0);
    $('tabLyr').textContent = lost ? '!' : '';
    $('tabLyr').classList.toggle('warn', lost > 0);
    progBox();
    if (!n) say(scripted ? '가사의 줄을 악보에서 하나도 찾지 못했습니다.' : '넣을 마디가 없습니다.'); else report();
    paint(epoch);
  }
  // 줄 손잡이: 장 그림 위에 줄마다 놓인 칸. 누르면 그 줄을 고르고, 잡고 끌면 그 줄이 장 안에서 옮겨진다
  function grips(p) {
    const fig = $('out').children[p], pic = fig.firstChild;
    for (const el of pic.querySelectorAll('.ln, .bad')) el.remove();
    // 다시 그린 장: 줄 손잡이 대신 박자가 맞지 않는 마디를 주황 점선 칸으로 보인다(화면에만, 받는 그림에는 없다)
    if (st.plan.engraved) {
      for (const q of st.plan.pages[p].boxes) {
        const el = document.createElement('i');
        el.className = 'bad'; el.dataset.n = q.n; el.title = `${q.n}째 마디: 박자가 맞지 않습니다(누르면 이 마디의 첫 음을 고릅니다)`;
        el.style.cssText = `left:${100 * q.x / OUT_W}%;top:${100 * q.y / OUT_H}%;width:${100 * q.w / OUT_W}%;height:${100 * q.h / OUT_H}%`;
        pic.append(el);
      }
      // 장 옮기기·한 번 더·빼기·다시 찾기는 대본을 고치는 일이라 그대로 쓴다. 줄 끌어 옮기기(제자리)는 없다
      const [up, down, copy, cut, home, find] = fig.lastChild.children;
      for (const b of [up, down, copy, cut]) b.hidden = !st.plan.script;
      home.hidden = true;
      find.hidden = !(st.plan.script && st.plan.slides[p].some(ln => st.pins[ln.key.slice(1)]));
      return;
    }
    const spots = SheetCut.place(st.plan, p, st.moves);
    for (const q of spots) {
      const el = document.createElement('i');
      el.className = 'ln' + (q.key === 'L' + st.sel ? ' sel' : ''); el.dataset.key = q.key;
      el.style.cssText = `left:${100 * q.x / OUT_W}%;top:${100 * q.y / OUT_H}%;width:${100 * q.w / OUT_W}%;height:${100 * q.h / OUT_H}%`;
      pic.append(el);
    }
    // 제자리는 옮긴 줄이 있는 장에만, 다시 찾기는 사람이 구간을 잡은 줄이 있는 장에만 있다
    fig.lastChild.children[4].hidden = !spots.some(q => st.moves[q.key]);
    fig.lastChild.children[5].hidden = !spots.some(q => st.pins[q.key.slice(1)]);
  }
  const draw = (p, title) => st.plan.engraved
    ? SheetCut.compose(SheetEngrave.render(st.score, st.plan, p, { title: p === 0 ? title : null }), { outline: st.edge ? 4 : 0, invert: st.invert })
    : SheetCut.render(st.model, st.plan, p, { chords: st.chords, outline: st.edge ? 4 : 0, invert: st.invert, moves: st.moves, title: p === 0 ? title : null, glyph });
  // 한 장을 다시 그린다
  async function repaint(p) {
    const title = await titleLayer();
    $('out').children[p].querySelector('canvas').getContext('2d').putImageData(new ImageData(draw(p, title), OUT_W, OUT_H), 0, 0);
    grips(p);
  }
  let hold = null;
  $('out').addEventListener('pointerdown', e => {
    const el = e.target.closest('.ln');
    if (!el || !st.plan) return;
    const pic = el.parentNode, k = OUT_W / pic.clientWidth;
    hold = { el, k, x: e.clientX, y: e.clientY, dx: 0, dy: 0, p: [...$('out').children].indexOf(pic.parentNode) };
    // 화면 밖으로 나가지 않는 범위
    hold.lim = [-el.offsetLeft * k, (pic.clientWidth - el.offsetLeft - el.offsetWidth) * k, -el.offsetTop * k, (pic.clientHeight - el.offsetTop - el.offsetHeight) * k];
    el.setPointerCapture(e.pointerId); el.classList.add('on');
    e.preventDefault();
  });
  $('out').addEventListener('pointermove', e => {
    if (!hold) return;
    const h = hold;
    h.dx = Math.max(h.lim[0], Math.min(h.lim[1], (e.clientX - h.x) * h.k));
    h.dy = Math.max(h.lim[2], Math.min(h.lim[3], (e.clientY - h.y) * h.k));
    h.el.style.transform = `translate(${h.dx / h.k}px, ${h.dy / h.k}px)`;
  });
  const drop = () => {
    if (!hold) return;
    const h = hold, key = h.el.dataset.key, was = st.moves[key] || [0, 0];
    hold = null;
    h.el.classList.remove('on');
    // 끌지 않고 누른 줄은 고른다
    if (Math.abs(h.dx) < 2 && Math.abs(h.dy) < 2) { h.el.style.transform = ''; if (st.plan.script) select(key.slice(1), 'slide'); return; }
    st.moves[key] = [Math.round(was[0] + h.dx), Math.round(was[1] + h.dy)];
    repaint(h.p);
  };
  $('out').addEventListener('pointerup', drop);
  $('out').addEventListener('pointercancel', drop);
  // 장이 대본에서 차지하는 줄들(가사 칸의 첫 줄과 끝 줄)
  const rowsOf = p => { const rows = st.plan.script.filter(r => r.slide === p).map(r => r.row); return [Math.min(...rows), Math.max(...rows)]; };
  $('out').addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b || !st.plan) return;
    const p = [...$('out').children].indexOf(b.closest('.slide')), act = b.dataset.act;
    if (act === 'home') {
      for (const ln of st.plan.slides[p]) delete st.moves[ln.key];
      repaint(p);
      return;
    }
    if (!st.plan.script) return;
    if (act === 'find') {
      for (const ln of st.plan.slides[p]) delete st.pins[ln.key.slice(1)];
      st.pick = null;
      replan();
      return;
    }
    // 장을 옮기고 겹쳐 넣고 빼는 것은 대본의 줄 묶음을 옮기고 베끼고 지우는 일이다
    const rows = st.text.split('\n'), paged = rows.some((r, i) => !r.trim() && i > 0 && i < rows.length - 1);
    const swap = q => {                       // q번째 장과 그다음 장을 맞바꾼다
      const [a0, a1] = rowsOf(q), [b0, b1] = rowsOf(q + 1);
      return rows.slice(0, a0).concat(rows.slice(b0, b1 + 1), rows.slice(a1 + 1, b0), rows.slice(a0, a1 + 1), rows.slice(b1 + 1));
    };
    const [r0, r1] = rowsOf(p);
    let next = null;
    if (act === 'up' && p > 0) next = swap(p - 1);
    else if (act === 'down' && p < st.plan.slides.length - 1) next = swap(p);
    else if (act === 'copy') next = rows.slice(0, r1 + 1).concat(paged ? [''] : [], rows.slice(r0, r1 + 1), rows.slice(r1 + 1));
    else if (act === 'cut') {
      const a = paged && r0 > 0 && !rows[r0 - 1].trim() ? r0 - 1 : r0, z = a === r0 && paged && rows[r1 + 1] !== undefined && !rows[r1 + 1].trim() ? r1 + 1 : r1;
      next = rows.slice(0, a).concat(rows.slice(z + 1));
    }
    if (next) setText(next.join('\n'));
  });
  // 다시 그린 장은 지문(SheetEngrave.pageKey와 보기 설정)이 그대로면 다시 그리지 않는다: 음 하나를 고치면 그 음이 든 장만 새로 그린다
  async function paint(epoch) {
    const title = await titleLayer();
    const look = [st.edge, st.invert, st.title.trim()].join('|');
    if (!st.plan.engraved) st.keys = [];
    for (const p of st.list) {
      const key = st.plan.engraved ? SheetEngrave.pageKey(st.plan, p) + '|' + look + (p === 0) : null;
      if (key && st.keys[p] === key) { st.done[p] = true; continue; }
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      if (epoch !== st.epoch) return;
      $('out').children[p].querySelector('canvas').getContext('2d').putImageData(new ImageData(draw(p, title), OUT_W, OUT_H), 0, 0);
      st.keys[p] = key;
      st.done[p] = true;
    }
  }

  /* ---------- 받기: PPTX 또는 PNG ---------- */
  const TYPES = { pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', png: 'image/png', zip: 'application/zip' };
  // kind가 'png'면 장마다 투명 PNG로 받는다(한 장이면 그 그림 하나, 여러 장이면 ZIP 한 개). 아니면 PPTX
  async function save(kind) {
    if (!st.plan || !st.list || !st.list.length) return;
    const epoch = st.epoch, what = kind === 'png' ? 'PNG' : 'PPT';
    const lock = on => { $('save').disabled = $('savePng').disabled = $('saveYeb').disabled = on; };
    lock(true); say(`${what}를 만드는 중입니다.`);
    while (st.done.some(d => !d)) { await new Promise(r => setTimeout(r, 80)); if (epoch !== st.epoch) { lock(false); return; } }
    const pngs = [];
    for (const fig of $('out').children) {
      const blob = await new Promise(r => fig.querySelector('canvas').toBlob(r, 'image/png'));
      pngs.push(new Uint8Array(await blob.arrayBuffer()));
    }
    const base = st.title.trim().replace(/[\\/:*?"<>|]/g, ' ') || '악보';
    try {
      if (kind === 'yeb') toYeb(SheetPPTX.build(pngs, { bg: st.bg === '#000000' ? '000000' : 'FFFFFF' }), base, pngs.length);
      else if (kind !== 'png') await deliver(SheetPPTX.build(pngs, { bg: st.bg === '#000000' ? '000000' : 'FFFFFF' }), base + '.pptx', TYPES.pptx);
      else if (pngs.length === 1) await deliver(pngs[0], base + '.png', TYPES.png);
      else await deliver(SheetPPTX.zip(pngs.map((data, i) => ({ name: `${base} ${String(i + 1).padStart(2, '0')}.png`, data }))), base + ' PNG.zip', TYPES.zip);
      if (kind !== 'yeb') say(`${pngs.length}장을 ${what}로 받았습니다.`);
    } catch (e) {
      say(e && e.code === 'declined' ? '받기를 취소했습니다.' : `${what}를 받지 못했습니다.`);
    }
    lock(false);
  }
  /* ---------- 예배온 연동 ----------
     두 길이 있다.
     1) 예배온 Studio가 ?from=yebaeon 으로 이 페이지를 새 탭에 연 경우: 연 쪽(opener)과 인사를 나눈 뒤에만
        [예배온 문서로 보내기]가 생기고, 제목이 곡 이름으로 채워지고, 광고를 띄우지 않는다(window.AKBO_NO_ADS).
        보내기는 만든 PPTX를 연 쪽에 postMessage로 넘긴다.
     2) 예배온용 주소(/yebaeon → ?to=yebaeon)로 바로 연 경우: [예배온 문서로 보내기]가 늘 보인다(광고는 그대로).
        누르면 예배온을 새 탭으로 열고(?from=akbo), 그 탭이 준비됐다고 알리면 PPTX를 넘긴다. 예배온은 입장한 뒤 가져오기 창을 연다.
        1)의 연 쪽 탭이 닫혔을 때도 이 길로 보낸다.
     어느 쪽이든 예배온이 그것을 PPT 가져오기(악보 용도)로 열고, 받았다고 답한다(yebaeon-got). */
  const YEB_ORIGINS = ['https://yebaeon.grace-jean-p.workers.dev'];
  const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
  let yeb = null, yebTitle = '', yebHome = YEB_ORIGINS[0], yebTab = null;
  (() => {
    const q = new URLSearchParams(location.search), local = q.get('yo');
    const allowed = YEB_ORIGINS.concat(local && LOCAL.test(local) ? [local] : []);
    const viaOpener = q.get('from') === 'yebaeon' && !!window.opener, direct = q.get('to') === 'yebaeon';
    if (!viaOpener && !direct) return;
    if (local && LOCAL.test(local)) yebHome = local;
    if (direct) {
      document.body.classList.add('to-yebaeon');
      $('saveYeb').hidden = false;
      say('예배온 연동 주소입니다. 악보를 올려 다 고친 뒤 내보내기 › 예배온 문서로 보내기를 누르면 예배온이 새 탭으로 열려 가져오기 창에 들어갑니다.');
    }
    addEventListener('message', e => {
      if (!allowed.includes(e.origin) || !e.data || typeof e.data !== 'object') return;
      if (viaOpener && e.source === window.opener) {
        if (e.data.type === 'yebaeon-hello') {
          yeb = { win: e.source, origin: e.origin };
          window.AKBO_NO_ADS = true;
          document.body.classList.add('from-yebaeon');
          $('saveYeb').hidden = false;
          const t = String(e.data.title || '').slice(0, 80);
          if (t) { yebTitle = t; if (!st.title.trim()) { st.title = t; $('titleIn').value = t; if (st.plan) replan(); } }
          say(st.model ? '예배온에서 열었습니다. 다 고친 뒤 내보내기 › 예배온 문서로 보내기를 누르세요.' : '예배온에서 열었습니다. 악보를 올리고, 다 고친 뒤 내보내기 › 예배온 문서로 보내기를 누르세요.');
        } else if (e.data.type === 'yebaeon-got') say('예배온이 받았습니다. 예배온 탭의 가져오기 창에서 확인하고 [문서 추가]를 누르세요.');
      } else if (yebTab && e.source === yebTab.win) {
        if (e.data.type === 'yebaeon-ready') { yebTab.ready = true; yebFlush(); }
        else if (e.data.type === 'yebaeon-got') say('예배온이 받았습니다. 예배온 탭의 가져오기 창에서 확인하고 [문서 추가]를 누르세요.');
      }
    });
    if (viaOpener) for (const o of allowed) { try { window.opener.postMessage({ type: 'akbo-hello' }, o); } catch (e) { /* 다른 곳의 창 */ } }
  })();
  // 2)의 길: 단추를 누르는 순간(팝업 차단에 안 걸리게) 예배온 탭을 연다. 이미 열어 둔 탭이 살아 있으면 그대로 쓴다
  function yebOpenTab() {
    if (yeb && !yeb.win.closed) return true;
    if (yebTab && !yebTab.win.closed && yebTab.ready) { yebTab.msg = null; return true; }
    const url = new URL('/', yebHome);
    url.searchParams.set('from', 'akbo');
    if (LOCAL.test(yebHome)) url.searchParams.set('akbo', location.origin);
    const w = window.open(url.href, 'yebaeon');
    if (!w) { say('예배온 탭을 열지 못했습니다. 브라우저의 팝업 차단을 풀어 주세요.'); return false; }
    yebTab = { win: w, ready: false, msg: null };
    return true;
  }
  function yebFlush() {
    if (!yebTab || !yebTab.ready || !yebTab.msg || yebTab.win.closed) return;
    const m = yebTab.msg; yebTab.msg = null;
    yebTab.win.postMessage(m, yebHome, [m.bytes]);
  }
  function toYeb(bytes, title, n) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), msg = { type: 'akbo-pptx', title, slides: n, bytes: buf };
    if (yeb && !yeb.win.closed) { yeb.win.postMessage(msg, yeb.origin, [buf]); say(`${n}장을 예배온으로 보냈습니다.`); return; }
    if (!yebTab || yebTab.win.closed) { say('예배온 탭이 닫혀 있어 보낼 수 없습니다. 다시 눌러 주세요.'); return; }
    yebTab.msg = msg; yebFlush();
    say(`${n}장을 예배온 탭으로 보냈습니다. 예배온에 입장하면 가져오기 창이 열립니다.`);
  }
  const baseName = () => st.title.trim().replace(/[\\/:*?"<>|]/g, ' ') || '악보';
  // MusicXML: 고친 음표(지운 음은 빼고, 넣은 음은 넣고)를 마디 그대로 적는다. 조표는 고른 조표, 빠르기는 재생 막대의 빠르기
  async function saveXml() {
    if (!st.score || !window.GarakExport) return;
    const sc = st.score, [beats, unit] = sc.meter, bars = sc.src;
    const song = {
      meta: { title: st.title.trim(), fifths: sc.fifths, beats, unit, tempo: P.tempo, first: 1 },
      barLen: sc.L, nBars: bars.length,
      flags: bars.map((b, i) => ({ repStart: !!b.repStart, repEnd: !!b.repEnd, final: !!b.final || i === bars.length - 1, volta: b.ending || 0, voltaStart: !!b.ending && (i === 0 || bars[i - 1].ending !== b.ending) })),
      parts: [{ clef: sc.clef, bars: bars.map(b => {
        const ev = b.all.filter(e => !e.del);
        return { len: ev.reduce((a, e) => a + e.d, 0), notes: ev.map(e => ({ dur: e.d, rest: !!e.rest, tie: !!e.tie, heads: e.rest ? [] : e.heads.map(h => ({ step: h.s, alt: h.alt || 0, acc: h.show != null, midi: midiOf(h) })) })) };
      }) }]
    };
    try { await deliver(new TextEncoder().encode(GarakExport.musicXML(song)), baseName() + '.musicxml', 'application/vnd.recordare.musicxml+xml'); say('MusicXML로 받았습니다. MuseScore 같은 악보 프로그램에서 열 수 있습니다.'); }
    catch (e) { say(e && e.code === 'declined' ? '받기를 취소했습니다.' : 'MusicXML을 받지 못했습니다.'); }
  }
  // 소리 파일: 재생과 같은 소리를 지금 빠르기·옮긴 조로 처음부터 끝까지 적는다(22.05kHz 한 소리길)
  async function renderSong() {
    const list = events();
    if (!list.length) return null;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) { say('이 브라우저에서는 소리 파일을 만들 수 없습니다.'); return null; }
    say('소리 파일을 만드는 중입니다.');
    const rate = 22050, secs = P.total * spb() + 1, ctx = new OAC(1, Math.ceil(secs * rate), rate);
    for (const e of list) {
      if (e.rest || e.lead) continue;
      const vol = 0.16 / Math.sqrt(e.hs.length);
      for (const h of e.hs) voice(midiOf(h) + P.tr, 0.05 + e.beat * spb(), e.len * spb(), vol, ctx);
    }
    const d = (await ctx.startRendering()).getChannelData(0);
    let peak = 0;
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    const gain = peak > 0 ? Math.min(4, 0.9 / peak) : 1, pcm = new Int16Array(d.length);
    for (let i = 0; i < d.length; i++) pcm[i] = Math.max(-1, Math.min(1, d[i] * gain)) * 32767;
    return { pcm, rate, secs };
  }
  async function saveMp3() {
    let bytes, snd;
    try {
      await needLame();
      snd = await renderSong();
      if (!snd) return;
      bytes = mp3Of(snd);
    } catch (e) { say('소리 파일을 만들지 못했습니다.'); return; }
    try { await deliver(bytes, baseName() + '.mp3', 'audio/mpeg'); say(`MP3(${Math.round(snd.secs)}초)를 받았습니다.`); }
    catch (e) { say(e && e.code === 'declined' ? '받기를 취소했습니다.' : '소리 파일을 받지 못했습니다.'); }
  }
  // MP3: lamejs(audio/lame.min.js)로 64kbps 한 소리길. 인코더는 MP3를 고를 때 한 번만 불러온다
  let lameP = null;
  function needLame() {
    if (window.lamejs && window.lamejs.Mp3Encoder) return Promise.resolve();
    return lameP || (lameP = new Promise((ok, no) => {
      const sc = document.createElement('script');
      sc.src = 'audio/lame.min.js';
      sc.onload = () => window.lamejs && window.lamejs.Mp3Encoder ? ok() : no(new Error('lame'));
      sc.onerror = () => { lameP = null; no(new Error('lame')); };
      document.head.append(sc);
    }));
  }
  function mp3Of({ pcm, rate }) {
    const enc = new window.lamejs.Mp3Encoder(1, rate, 64), parts = [];
    for (let i = 0; i < pcm.length; i += 1152) { const c = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (c.length) parts.push(c); }
    const end = enc.flush(); if (end.length) parts.push(end);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  // 파일 건네기: 아티팩트 안에서는 그쪽의 받기 창으로, 그 밖에서는 브라우저 내려받기로
  async function deliver(bytes, name, type) {
    let dl = null;
    if (window.claude && typeof window.claude.use === 'function') { try { dl = await window.claude.use('downloads'); } catch (e) { dl = null; } }
    if (dl) { await dl.save({ filename: name, data: new Blob([bytes], { type }) }); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type }));
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ---------- 조작 ---------- */
  $('openBtn').onclick = () => $('pick').click();
  $('pick').onchange = e => { open(e.target.files); e.target.value = ''; };
  const src = document.querySelector('.sheet');
  addEventListener('dragover', e => { e.preventDefault(); src.classList.add('over'); });
  addEventListener('dragleave', () => src.classList.remove('over'));
  addEventListener('drop', e => { e.preventDefault(); src.classList.remove('over'); open(e.dataTransfer.files); });
  addEventListener('paste', e => {
    if (e.target === $('titleIn') || e.target === $('lyricIn')) return;
    const got = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (got.length) open(got);
  });
  // 바탕색: 흰 바탕에는 검은 악보를, 검은 바탕에는 흰 악보를 그린다
  for (const b of document.querySelectorAll('.swatches button')) b.onclick = () => {
    for (const o of document.querySelectorAll('.swatches button')) o.setAttribute('aria-pressed', String(o === b));
    st.bg = b.dataset.bg; st.invert = st.bg === '#000000';
    $('out').style.setProperty('--bg', st.bg);
    replan();
  };
  // 테두리: 스위치(role=switch)
  $('tgEdge').onclick = () => { st.edge = !st.edge; $('tgEdge').setAttribute('aria-checked', String(st.edge)); replan(); };
  // 가사 글꼴: 고른 것을 기억해 두고, 글꼴은 받은 뒤에 폭을 다시 재어 짠다
  const LOOK = 'akbo-look';
  const segPick = (id, v) => { for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset.v === v)); };
  const saveLook = () => { try { localStorage.setItem(LOOK, JSON.stringify({ face: st.face })); } catch (e) { /* 저장소를 못 쓰는 곳 */ } };
  function setFace(v, quiet) {
    if (!FACES[v]) return;
    st.face = v; [LYRIC_FACE, LYRIC_W] = FACES[v]; segPick('faceSeg', v);
    const go = () => { widths.clear(); glyphs.clear(); replan(); };
    if (document.fonts && document.fonts.load) document.fonts.load(`${LYRIC_W} 40px ${LYRIC_FACE}`, '가나다').then(go, go); else go();
    if (!quiet) saveLook();
  }
  $('faceSeg').onclick = e => { const b = e.target.closest('[data-v]'); if (b) setFace(b.dataset.v); };
  try {
    const L = JSON.parse(localStorage.getItem(LOOK) || '{}');
    if (L.face && L.face !== 'gothic') setFace(L.face, true);
  } catch (e) { /* 저장소를 못 쓰는 곳 */ }
  $('tgDots').onclick = () => { st.dots = !st.dots; $('tgDots').setAttribute('aria-pressed', String(st.dots)); if (!st.dots) st.nsel = null; paintNotes(); };

  /* ---------- 도움말 창: 사용법 · 개인정보 처리방침 ---------- */
  const infoTab = page => {
    for (const t of document.querySelectorAll('[data-info]')) t.setAttribute('aria-selected', String(t.dataset.info === page));
    if (!$('infoFrame').src.endsWith(page)) $('infoFrame').src = page;
  };
  // [구글 이미지에서 찾기]: '제목 악보'로 구글 이미지를 새 탭에 연다. 제목 칸이 비어 있으면 제목을 먼저 묻고, 적은 제목을 제목 칸에도 넣는다
  function findImages(t) {
    window.open('https://www.google.com/search?udm=2&q=' + encodeURIComponent(t + ' 악보'), '_blank', 'noopener');
    say('새 탭에서 악보를 크게 연 뒤 이미지를 복사해 여기에 붙여 넣거나, 저장해서 악보 가져오기로 올리세요.');
  }
  $('findBtn').onclick = () => { const t = st.title.trim(); if (t) { findImages(t); return; } $('findQ').value = ''; $('findDlg').showModal(); };
  $('findForm').onsubmit = e => {
    e.preventDefault();
    const t = $('findQ').value.trim(); if (!t) return;
    $('findDlg').close();
    if (!st.title.trim()) { st.title = t; $('titleIn').value = t; }
    findImages(t);
  };
  $('findCancel').onclick = () => $('findDlg').close();
  $('findDlg').addEventListener('click', e => { if (e.target === $('findDlg')) $('findDlg').close(); });
  $('infoBtn').onclick = () => { closePops(); infoTab(($('infoFrame').src.match(/[^/]+$/) || ['guide.html'])[0]); $('infoDlg').showModal(); };
  for (const t of document.querySelectorAll('[data-info]')) t.onclick = () => infoTab(t.dataset.info);
  $('infoClose').onclick = () => $('infoDlg').close();
  $('infoDlg').addEventListener('click', e => { if (e.target === $('infoDlg')) $('infoDlg').close(); });
  $('infoDlg').addEventListener('close', () => $('infoBtn').focus());

  /* ---------- 떠 있는 칸: 조표 고르기 · 내보내기 · 장 꾸미기 ---------- */
  const POPS = [['keyChip', 'keyPop'], ['tgOut', 'outMenu'], ['tgSetup', 'setup']];
  function closePops(except) {
    for (const [b, p] of POPS) if (p !== except && !$(p).hidden) { $(p).hidden = true; $(b).setAttribute('aria-expanded', 'false'); }
  }
  for (const [b, p] of POPS) $(b).onclick = () => {
    const open = $(p).hidden;
    closePops(p);
    $(p).hidden = !open;
    $(b).setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (p === 'keyPop') {
      st.keySeen = true; keyBox();
      const on = $('keyGrid').querySelector('[aria-checked="true"]');
      if (on) on.focus();
    }
  };
  for (const x of document.querySelectorAll('.pop [data-close]')) x.onclick = () => { const p = x.closest('.pop'); closePops(); const b = POPS.find(q => q[1] === p.id); if (b) $(b[0]).focus(); };
  addEventListener('pointerdown', e => { if (!e.target.closest('.pop-wrap')) closePops(); });
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = POPS.find(([, p]) => !$(p).hidden);
    if (!open) return;
    e.stopImmediatePropagation();
    closePops(); $(open[0]).focus();
  }, true);

  /* ---------- 세 칸: 악보 칸 접기와 칸 너비 ---------- */
  const work = $('work'), COLS = 'akbo-cols';
  const fold = on => {
    work.classList.toggle('folded', on);
    $('unfold').hidden = !on;
    try { localStorage.setItem(COLS + '-fold', on ? '1' : ''); } catch (e) { /* 저장소를 못 쓰는 곳 */ }
    requestAnimationFrame(() => { gutter(); showLens(); });
  };
  $('fold').onclick = () => fold(true);
  $('unfold').onclick = () => fold(false);
  const widths0 = (() => { try { return JSON.parse(localStorage.getItem(COLS) || '{}'); } catch (e) { return {}; } })();
  const setWidth = (name, px) => {
    work.style.setProperty('--w-' + name, Math.round(px) + 'px');
    widths0[name] = Math.round(px);
    try { localStorage.setItem(COLS, JSON.stringify(widths0)); } catch (e) { /* 저장소를 못 쓰는 곳 */ }
  };
  for (const k of ['sheet', 'lyric']) if (widths0[k] > 0) work.style.setProperty('--w-' + k, widths0[k] + 'px');
  try { if (localStorage.getItem(COLS + '-fold')) fold(true); } catch (e) { /* 저장소를 못 쓰는 곳 */ }
  // 손잡이의 왼쪽 칸 너비를 바꾼다. 화면 장 칸은 남은 자리를 다 쓰되 360px보다 좁아지지 않는다
  const colOf = name => document.querySelector(name === 'sheet' ? '.sheet' : '.lyric');
  const clampW = (name, w) => {
    const other = name === 'sheet' ? colOf('lyric').offsetWidth : (work.classList.contains('folded') ? 52 : colOf('sheet').offsetWidth);
    const max = work.clientWidth - 28 - 28 - other - 360;
    return Math.max(name === 'sheet' ? 260 : 220, Math.min(name === 'lyric' ? 560 : 4000, max, w));
  };
  for (const g of document.querySelectorAll('.grip')) {
    const name = g.dataset.grip;
    let drag = null;
    g.addEventListener('pointerdown', e => {
      if (getComputedStyle(g, '::after').display === 'none' || (name === 'sheet' && work.classList.contains('folded'))) return;
      drag = { x: e.clientX, w: colOf(name).offsetWidth };
      g.setPointerCapture(e.pointerId); g.classList.add('on');
    });
    g.addEventListener('pointermove', e => { if (drag) setWidth(name, clampW(name, drag.w + e.clientX - drag.x)); });
    const end = () => { if (!drag) return; drag = null; g.classList.remove('on'); gutter(); showLens(); };
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    g.addEventListener('keydown', e => {
      const d = { ArrowLeft: -24, ArrowRight: 24 }[e.key];
      if (!d) return;
      e.preventDefault();
      setWidth(name, clampW(name, colOf(name).offsetWidth + d));
    });
  }
  addEventListener('resize', () => requestAnimationFrame(gutter));

  /* ---------- 재생: 읽은 음을 그대로 소리 내고, 원본의 점과 화면 장을 따라간다 ---------- */
  // P.ev: 읽는 차례의 음(박 자리 beat, 길이 d, 소리 낼 높이들, 붙임줄로 이어 받는 음은 이어서 울린다), P.pos: 멈춘 자리(박)
  const P = { ev: null, total: 0, pos: 0, on: false, loop: false, tempo: 80, tr: 0, nodes: [], t0: 0, raf: 0, cur: -1, slideOf: null, planRef: null, ranges: [] };
  const midiOf = h => 60 + SEMI7[mod7(h.s)] + 12 * Math.floor(h.s / 7) + (h.alt || 0);
  function playDirty() { P.ev = null; P.planRef = null; }
  function events() {
    if (P.ev) return P.ev;
    const out = [], hs = heads();
    let beat = 0, prev = null, lead = null;
    for (let i = 0; i < hs.length;) {
      const ev = hs[i].ev, g = [];
      while (i < hs.length && hs[i].ev === ev) g.push(hs[i++]);
      const f = g[0];
      if (f.del) continue;
      const e = { beat, d: f.d, rest: !!f.rest, tie: !!f.tie, ids: g.map(q => q.id), hs: f.rest ? [] : g.map(q => ({ s: q.s, alt: q.alt })), n: f.n, x: f.x, top: f.top, len: 0, lead: null };
      if (prev && prev.tie && !prev.rest && !e.rest && lead && e.hs.some(h => prev.hs.some(p => p.s === h.s))) { lead.len += e.d; e.lead = lead; }
      else if (!e.rest) { e.len = e.d; lead = e; }
      out.push(e);
      beat += e.d; prev = e;
    }
    P.ev = out; P.total = beat;
    return out;
  }
  // 음 → 그 음이 놓인 화면 장. 다시 그린 장은 장에 그린 머리로, 오린 장은 그 음의 단과 가로 자리로 찾는다
  function slideMap() {
    if (P.planRef === st.plan && P.slideOf) return P.slideOf;
    const map = new Map(), list = events();
    if (st.plan && st.plan.engraved) {
      for (const p of st.list) for (const z of SheetEngrave.spots(st.score, st.plan, p)) if (!map.has(z.id)) map.set(z.id, p);
    } else if (st.plan && st.model) {
      const sys = st.model.systems, SP = st.model.SP;
      const sysOf = top => { let k = -1, bd = Infinity; sys.forEach((s, i) => { const d = Math.abs(s.top - top); if (d < bd) { bd = d; k = i; } }); return k; };
      for (const e of list) {
        const k = sysOf(e.top);
        const p = st.plan.slides.findIndex(sl => sl.some(ln => (ln.segs || []).some(g => g.sys === k && e.x >= g.x0 - SP && e.x <= g.x1 + SP)));
        if (p >= 0) for (const id of e.ids) map.set(id, p);
      }
    }
    // 장에 들지 않은 음(가사 없는 마디, 줄 끝의 늘인 음)은 앞 음의 장을, 맨 앞이면 뒤 음의 장을 따른다
    const direct = e => { for (const id of e.ids) if (map.has(id)) return map.get(id); return -1; };
    const at = new Map();
    let last = -1;
    for (const e of list) { const p = direct(e); if (p >= 0) last = p; at.set(e, last); }
    let next = -1;
    for (let i = list.length - 1; i >= 0; i--) { const e = list[i], p = direct(e); if (p >= 0) next = p; if (at.get(e) < 0) at.set(e, next); }
    const slideOf = e => (at.has(e) ? at.get(e) : direct(e));
    // 장마다 그 장에 놓인 음의 박 구간
    const ranges = [];
    for (const e of list) { const p = slideOf(e); if (p < 0) continue; const r = ranges[p] || (ranges[p] = [e.beat, e.beat + e.d]); r[0] = Math.min(r[0], e.beat); r[1] = Math.max(r[1], e.beat + e.d); }
    P.slideOf = slideOf; P.ranges = ranges; P.planRef = st.plan;
    return slideOf;
  }
  const spb = () => 60 / P.tempo;
  const nowBeat = () => (P.on && audioCtx ? (audioCtx.currentTime - P.t0) / spb() : P.pos);
  // ctx를 주면(소리 파일로 받을 때의 OfflineAudioContext) 그쪽에 낸다
  function voice(midi, t, dur, vol, ctx) {
    const ac = ctx || audioCtx;
    const o = ac.createOscillator(), o2 = ac.createOscillator(), g = ac.createGain();
    o.type = 'triangle'; o2.type = 'sine';
    o.frequency.value = o2.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    const end = t + Math.max(0.08, dur - 0.03);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(vol * 0.55, t + Math.min(0.25, dur * 0.5));
    g.gain.setValueAtTime(vol * 0.55, Math.max(t + 0.02, end - 0.05));
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    o.connect(g); o2.connect(g); g.connect(ac.destination);
    o.start(t); o2.start(t); o.stop(end + 0.02); o2.stop(end + 0.02);
    if (!ctx) P.nodes.push(o, o2);
  }
  function startPlay(from) {
    const list = events();
    if (!list.length) return;
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { say('이 브라우저에서는 소리를 낼 수 없습니다.'); return; }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    silence();
    if (from >= P.total) from = 0;
    P.t0 = audioCtx.currentTime + 0.08 - from * spb();
    for (const e of list) {
      if (e.rest || e.lead || e.beat + e.len <= from) continue;
      const at = Math.max(from, e.beat), vol = 0.16 / Math.sqrt(e.hs.length);
      for (const h of e.hs) voice(midiOf(h) + P.tr, P.t0 + at * spb(), (e.beat + e.len - at) * spb(), vol);
    }
    P.on = true; P.cur = -1;
    document.body.classList.add('playing');
    $('play').setAttribute('aria-label', '멈춤');
    cancelAnimationFrame(P.raf);
    P.raf = requestAnimationFrame(tick);
  }
  function silence() { for (const o of P.nodes) { try { o.stop(); } catch (e) { /* 이미 멈춘 소리 */ } } P.nodes = []; }
  function stopPlay(reset) {
    if (P.on) P.pos = nowBeat();
    if (reset) P.pos = 0;
    P.on = false;
    silence();
    cancelAnimationFrame(P.raf);
    document.body.classList.remove('playing');
    $('play').setAttribute('aria-label', '재생');
    for (const el of document.querySelectorAll('.m-nt.now')) el.classList.remove('now');
  }
  function tick() {
    if (!P.on) return;
    const b = nowBeat();
    if (b >= P.total) {
      if (P.loop) { startPlay(0); return; }
      stopPlay(true); markNow(); progFill(); return;
    }
    P.pos = b;
    markNow(); progFill();
    P.raf = requestAnimationFrame(tick);
  }
  // 지금 소리 나는 음을 원본의 점과 화면 장에 보인다
  function markNow() {
    if (!st.score) return;
    const list = events(), b = P.pos;
    let i = list.findIndex(e => e.beat + e.d > b);
    if (i < 0) i = list.length - 1;
    const e = list[i];
    for (const el of document.querySelectorAll('.m-nt.now')) el.classList.remove('now');
    if (!e) return;
    if (P.on || P.pos > 0) for (const id of e.ids) { const el = $('notes').querySelector(`[data-id="${id}"]`); if (el) el.classList.add('now'); }
    const p = slideMap()(e);
    const figs = $('out').children;
    for (let k = 0; k < figs.length; k++) figs[k].classList.toggle('playing', k === p && (P.on || P.pos > 0));
    $('pos').textContent = (p >= 0 ? `${p + 1}장 · ` : '') + `${e.n}째 마디`;
    if (P.on && i !== P.cur) {
      P.cur = i;
      const dot = $('notes').querySelector(`[data-id="${e.ids[0]}"]`);
      if (dot) dot.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (p >= 0 && figs[p] && P.lastSlide !== p) { P.lastSlide = p; figs[p].scrollIntoView({ block: 'nearest' }); }
    }
  }
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function progBox() {
    const box = $('prog'), n = st.list ? st.list.length : 0, has = !!(st.score && events().length);
    for (const id of ['play', 'rew', 'loop']) $(id).disabled = !has;
    while (box.children.length > n) box.lastChild.remove();
    while (box.children.length < n) {
      const b = document.createElement('button');
      b.type = 'button';
      b.append(document.createElement('span'));
      box.append(b);
    }
    [...box.children].forEach((b, k) => { b.lastChild.textContent = `${k + 1}장`; b.setAttribute('aria-label', `${k + 1}장부터 듣기`); });
    if (!has) { $('pos').textContent = st.model ? '읽은 음이 없어 들을 수 없습니다' : ''; $('clock').textContent = ''; return; }
    progFill(); markNow();
  }
  function progFill() {
    if (!st.score) return;
    events(); slideMap();
    const b = P.pos;
    [...$('prog').children].forEach((el, k) => {
      const r = P.ranges[k], f = !r ? 0 : Math.max(0, Math.min(1, (b - r[0]) / Math.max(1e-6, r[1] - r[0])));
      el.style.setProperty('--f', (f * 100).toFixed(1) + '%');
      el.classList.toggle('on', !!r && b >= r[0] && b < r[1]);
    });
    $('clock').textContent = `${mmss(b * spb())} / ${mmss(P.total * spb())}`;
  }
  $('prog').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    slideMap();
    const r = P.ranges[[...$('prog').children].indexOf(b)];
    if (!r) return;
    P.pos = r[0];
    if (P.on) startPlay(P.pos); else { progFill(); markNow(); }
  });
  // 멈춰 있을 때 음을 고르면 그 음 자리로 옮긴다
  function seekTo(id) {
    if (P.on) return;
    const e = events().find(q => q.ids.includes(id));
    if (e) { P.pos = e.beat; progFill(); markNow(); }
  }
  $('play').onclick = () => { if (P.on) { stopPlay(false); markNow(); } else startPlay(P.pos); };
  $('rew').onclick = () => { P.pos = 0; P.lastSlide = -1; if (P.on) startPlay(0); else { progFill(); markNow(); } };
  $('loop').onclick = () => { P.loop = !P.loop; $('loop').setAttribute('aria-pressed', String(P.loop)); };
  const retime = fn => { const b = nowBeat(); fn(); if (P.on) startPlay(b); else progFill(); };
  $('tDn').onclick = () => retime(() => { P.tempo = Math.max(40, P.tempo - 4); $('tVal').textContent = P.tempo; });
  $('tUp').onclick = () => retime(() => { P.tempo = Math.min(200, P.tempo + 4); $('tVal').textContent = P.tempo; });
  $('xDn').onclick = () => retime(() => { P.tr = Math.max(-12, P.tr - 1); $('xVal').textContent = (P.tr > 0 ? '+' : '') + P.tr; });
  $('xUp').onclick = () => retime(() => { P.tr = Math.min(12, P.tr + 1); $('xVal').textContent = (P.tr > 0 ? '+' : '') + P.tr; });
  // 폰: 빠르기·조옮김은 접어 두고 요약(♩80 · +2)만 보인다
  const tuneSum = () => { $('tuneSum').textContent = '♩' + P.tempo + (P.tr ? ' · ' + (P.tr > 0 ? '+' : '') + P.tr : ''); };
  for (const id of ['tDn', 'tUp', 'xDn', 'xUp']) $(id).addEventListener('click', tuneSum);
  $('tune').onclick = () => { const on = !$('player').classList.contains('more'); $('player').classList.toggle('more', on); $('tune').setAttribute('aria-expanded', String(on)); };

  /* ---------- 폰: 세 칸을 탭으로 하나씩 ---------- */
  function showTab(t) {
    $('work').dataset.tab = t;
    for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  }
  $('tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); };
  $('tabs').onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const list = [...$('tabs').children], i = list.findIndex(b => b.getAttribute('aria-selected') === 'true');
    const b = list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
    showTab(b.dataset.tab); b.focus();
  };
  // 빈칸(스페이스)으로 재생·멈춤(글을 쓰는 칸과 단추 위에서는 그 일대로)
  addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.repeat || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName) || e.target.isContentEditable) return;
    if ($('play').disabled) return;
    e.preventDefault(); $('play').click();
  });
  // 장당 줄 수를 바꾸면 대본의 장 바꿈(빈 줄)을 그 수마다 다시 놓는다
  const setLines = n => {
    st.lines = Math.max(1, Math.min(4, n)); $('lVal').textContent = st.lines;
    if (st.text.trim()) setText(SheetCut.repage(st.text, st.lines, measure)); else replan();
  };
  $('lDn').onclick = () => setLines(st.lines - 1);
  $('lUp').onclick = () => setLines(st.lines + 1);
  // 슬라이더: 끄는 동안에는 숫자만 바꾸고, 잠깐 멈추면 장을 다시 짠다
  let sliding = 0;
  // 미끄럼대: 기본값(value 속성)이 가운데 눈금이다. 두 번 누르면 기본값으로 돌아간다
  const slider = (id, out, show, set) => {
    const el = $(id), def = +el.defaultValue;
    const go = v => { el.value = v; set(v); $(out).textContent = show(v); clearTimeout(sliding); sliding = setTimeout(replan, 120); };
    el.oninput = () => go(+el.value);
    el.ondblclick = () => go(def);
  };
  slider('sIn', 'sVal', v => v + '%', v => { st.staff = v / 100; });
  slider('fIn', 'fVal', v => v.toFixed(1), v => { st.lyric = v; });
  slider('yIn', 'yVal', v => (v > 0 ? '+' : '') + v, v => { st.shift = v; });
  let typing = 0;
  $('titleIn').oninput = e => { st.title = e.target.value; clearTimeout(typing); typing = setTimeout(replan, 350); };
  $('lyricIn').oninput = e => { st.text = e.target.value; clearTimeout(typing); typing = setTimeout(() => { replan(); caret(); }, 200); };
  $('save').onclick = () => { closePops(); save('pptx'); };
  $('saveYeb').onclick = () => { closePops(); if (yebOpenTab()) save('yeb'); };
  $('savePng').onclick = () => { closePops(); save('png'); };
  $('saveXml').onclick = () => { closePops(); saveXml(); };
  $('saveMp3').onclick = () => { closePops(); saveMp3(); };
})();
