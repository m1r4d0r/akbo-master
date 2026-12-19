/* 음표로 다시 그리기(시험): 엔진이 읽은 음표(omr.js recognize의 결과)와 악보에서 읽은 가사(cut.js 모델의 가사 덩이)로
   장을 새로 그린다. 원본 그림을 늘이지 않으므로 가사가 음표마다 맞고, 늘인 자리의 찌꺼기도 없다.
   대신 잘못 읽은 음은 그대로 틀린 음으로 그려지므로, 박자가 맞지 않는 마디를 따로 알린다(bad).
   build → plan → render 차례로 쓴다. 그리는 것은 캔버스이므로 브라우저에서만 돈다. */
(function (root) {
  'use strict';
  const OUT_W = 1920, OUT_H = 1080, TITLE_TOP = 196, TOP = 60, BOTTOM = 60, MX = 64;
  // 음자리표 모양(app.js와 같은 것, 오선 간격 10 기준)
  const CLEF_D = 'M12 53C12 48 19 47 20 53C21 59 14 63 9 60C3 56 3 46 9 38C14 31 21 24 20 13C19.5 6 15 4 14 11C13 18 15 40 17 64C18 71 11 74 8 69';
  const FCLEF_D = 'M6 12C6 4 21 1 22 12C23 24 12 33 2 38';
  const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6], FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];
  const KEY_SHARP = [10, 7, 11, 8, 5, 9, 6], KEY_FLAT = [6, 9, 5, 8, 4, 7, 3];
  const EPS = 1e-6;
  const mod7 = n => ((n % 7) + 7) % 7;

  function keyAlter(f) {
    const alt = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < Math.abs(f); i++) { if (f > 0) alt[SHARP_ORDER[i]] = 1; else alt[FLAT_ORDER[i]] = -1; }
    return alt;
  }
  // 길이(4분음표 = 1)를 음표 모양으로: 기본 길이와 점 수. 그릴 수 없는 길이면 null
  function shape(d) {
    for (const base of [4, 2, 1, 0.5, 0.25, 0.125]) for (const [dots, m] of [[0, 1], [1, 1.5], [2, 1.75]]) if (Math.abs(base * m - d) < EPS) return { base, dots };
    return null;
  }

  // 글자 자리(xs)를 음표 자리(os)에 차례를 지키며 짝짓는다. 음표를 건너뛰는 것(한 글자를 여러 음에 늘여 부름)은 싸고,
  // 글자를 버리는 것은 비싸다. 돌려주는 것: 글자마다 짝지은 음표의 번호(못 지으면 -1)
  // pen: 음표마다 짝지을 때 더하는 벌점(붙임줄로 이어 받는 음처럼 글자가 잘 오지 않는 음)
  function align(xs, os, SP, pen) {
    const n = xs.length, m = os.length, INF = 1e9;
    const C = [], B = [];
    for (let i = 0; i <= n; i++) { C.push(new Float64Array(m + 1).fill(INF)); B.push(new Int8Array(m + 1)); }
    C[0][0] = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const c = C[i][j];
      if (c >= INF) continue;
      if (i < n && j < m) { const v = c + Math.min(6, Math.abs(xs[i] - os[j]) / SP) + (pen ? pen[j] : 0); if (v < C[i + 1][j + 1]) { C[i + 1][j + 1] = v; B[i + 1][j + 1] = 1; } }
      if (j < m) { const v = c + 0.4; if (v < C[i][j + 1]) { C[i][j + 1] = v; B[i][j + 1] = 2; } }
      if (i < n) { const v = c + 4; if (v < C[i + 1][j]) { C[i + 1][j] = v; B[i + 1][j] = 3; } }
    }
    const pick = new Array(n).fill(-1);
    for (let i = n, j = m; i > 0 || j > 0;) {
      const b = B[i][j];
      if (b === 1) { pick[i - 1] = j - 1; i--; j--; } else if (b === 2) j--; else i--;
    }
    return pick;
  }

  /* ---------- 1. 읽은 결과를 그릴 악보로 ---------- */
  // R: OMR.recognize의 결과, model: SheetCut.read의 모델(가사를 읽은 뒤면 글자도 쓴다), Cut: SheetCut
  function build(R, model, Cut) {
    const SP = model.SP, [beats, unit] = R.meter, L = beats * 4 / unit;
    const systems = model.systems, kalt = keyAlter(R.fifths);
    const sysOf = y => { let best = 0, d = Infinity; systems.forEach((s, i) => { const v = Math.abs(y - (s.top + s.bottom) / 2); if (v < d) { d = v; best = i; } }); return best; };
    const part = R.parts[0];
    const lines = systems.map((_, si) => ({ sys: si, bars: [], rows: 0 }));
    const all = [];
    // 원본에서 코드 이름 같은 글자로 가린 자리(model.text)에 머리가 모두 놓인 음은 글자를 음으로 잘못 읽은 것이다(「C²」의 2 따위).
    // 처음부터 지운 음으로 두고(del0), 사람이 되살릴 수 있게 원본 위에는 흐리게 보인다
    const onText = (x, y) => { const xi = Math.round(x), yi = Math.round(y); return !!(model.text && xi >= 0 && yi >= 0 && xi < model.W && yi < model.H && model.text[yi * model.W + xi]); };
    part.bars.forEach((bar, bi) => {
      if (bar.absent || !bar._at || !bar.ev.length) return;
      const ev = bar.ev.map((e, i) => {
        const raw = (bar._events && bar._events[i]) || {};
        // 머리마다 원본에서의 자리(hx, hy)와 처음 읽은 높이(s0, alt0)를 둔다: 원본 위에 겹쳐 그리고 사람이 고친 것을 되돌리는 데 쓴다
        const raws = raw.heads || [];
        const heads = e.rest ? [] : (e.chord || [{ s: e.s, alt: e.alt }]).map((h, k) => { const r = raws.find(q => q.step === h.s) || raws[k] || {}; return { id: (bi + 1) + ':' + i + ':' + k, k, s: h.s, alt: h.alt || 0, s0: h.s, alt0: h.alt || 0, hx: r.x != null ? r.x : (raw.x || 0), hy: r.y, show: null }; });
        const del0 = heads.length > 0 && heads.every(h => h.hy != null && onText(h.hx, h.hy));
        return { id: (bi + 1) + ':' + i, rest: !!e.rest, rest0: !!e.rest, heads, heads0: heads, d: e.d, d0: e.d, base: null, dots: 0, tie: !!e.tie, tie0: !!e.tie, del: del0, del0, tiedIn: !!raw.tiedIn, x: raw.x != null ? raw.x : 0, lyr: [], beam: null };
      });
      // 곡 중간에 박자가 바뀐 마디(timeSig)부터는 그 박자로 센다(L: 한 마디의 박 수)
      const bL = bar.L || L, meter = Math.abs(bL - L) < EPS ? R.meter : Number.isInteger(bL) && unit !== 8 ? [bL, 4] : [Math.round(bL * 2), 8];
      const b = { n: bi + 1, all: ev, ev, parts: [], sum: bar.sum, L: bL, meter, timeSig: !!bar.timeSig, repStart: !!bar.repStart, repEnd: !!bar.repEnd, final: !!bar.final, ending: bar.ending || 0, off: 0, ok: true, x0: bar._at.x0, x1: bar._at.x1, top: bar._at.top, bottom: bar._at.bottom };
      lines[sysOf((bar._at.top + bar._at.bottom) / 2)].bars.push(b);
      all.push(b);
    });
    const score = { SP, kalt, meter: R.meter, L, fifths: R.fifths, clef: part.clef || 'G', lines: lines.filter(l => l.bars.length), src: all, bars: [], bad: [] };
    derive(score);

    // 가사: 단마다 가사 줄(1절·2절)의 글자 자리를 그 단의 음표(붙임줄로 이어 받는 음은 빼고)에 짝짓는다
    for (const t of Cut.tracksOf(model)) {
      const ln = lines[t.sys], on = [];
      for (const b of ln.bars) for (const e of b.ev) if (!e.rest) on.push(e);
      on.sort((a, b) => a.x - b.x);
      const pick = align(t.slots.map(q => q.x), on.map(e => e.x), SP, on.map(e => (e.tiedIn ? 1 : 0)));
      pick.forEach((j, i) => { if (j >= 0) on[j].lyr[t.row] = t.slots[i].ch || ''; });
      // 짝을 못 지은 글자(음표보다 글자가 많은 자리)는 버리지 않고 가까운 쪽 이웃 글자에 붙인다
      pick.forEach((j, i) => {
        if (j >= 0 || !t.slots[i].ch) return;
        let a = i - 1, b = i + 1;
        while (a >= 0 && pick[a] < 0) a--;
        while (b < pick.length && pick[b] < 0) b++;
        const x = t.slots[i].x, da = a >= 0 ? x - t.slots[a].x : Infinity, db = b < pick.length ? t.slots[b].x - x : Infinity;
        if (da === Infinity && db === Infinity) return;
        if (da <= db) { const e = on[pick[a]]; e.lyr[t.row] = (e.lyr[t.row] || '') + t.slots[i].ch; }
        else { const e = on[pick[b]]; e.lyr[t.row] = t.slots[i].ch + (e.lyr[t.row] || ''); }
      });
      ln.rows = Math.max(ln.rows, t.row + 1);
    }
    return score;
  }

  // 지우지 않은 음들로 그릴 마디(score.bars)를 짜고, 마디의 합·박자 검사·박 자리·임시표·빔을 다시 낸다(처음 짤 때와 사람이 고친 뒤).
  // 엔진이 읽은 마디(score.src)마다 parts가 그 마디를 그릴 마디들이다. 마디줄을 놓쳐 여러 마디가 한 마디로 붙은 것(합이 한 마디보다 긴 것)은
  // 앞에서부터 한 마디가 찰 때마다 나눈다(음 하나가 경계를 넘으면 나누지 않는다)
  function derive(score) {
    const unit = score.meter[1], all = [];
    for (const sb of score.src) {
      const L = sb.L || score.L;
      const ev = sb.all.filter(e => !e.del);
      for (const e of ev) { const sh = shape(e.d); e.base = sh ? sh.base : null; e.dots = sh ? sh.dots : 0; e.beam = null; }
      sb.ev = ev;
      const sum = ev.reduce((a, e) => a + e.d, 0);
      let pieces = [ev];
      if (sum > L + EPS && ev.every(e => e.base)) {
        let cur = [], t = 0;
        pieces = [];
        for (const e of ev) {
          cur.push(e); t += e.d;
          if (Math.abs(t - L) < EPS) { pieces.push(cur); cur = []; t = 0; } else if (t > L + EPS) { pieces = null; break; }
        }
        if (pieces && cur.length) pieces.push(cur);
        if (!pieces || pieces.length < 2) pieces = [ev];
      }
      sb.parts = pieces.map((list, k) => ({
        n: k ? sb.n + '-' + (k + 1) : sb.n, src: sb, ev: list, sum: list.reduce((a, e) => a + e.d, 0), split: pieces.length > 1,
        repStart: k === 0 && sb.repStart, repEnd: k === pieces.length - 1 && sb.repEnd, final: k === pieces.length - 1 && sb.final, ending: sb.ending,
        off: 0, ok: true, x0: sb.x0, x1: sb.x1, top: sb.top, bottom: sb.bottom, L, meter: sb.meter || score.meter, timeSig: k === 0 && !!sb.timeSig
      }));
      all.push(...sb.parts);
    }
    score.bars = all;
    // 붙임줄로 이어 받는 음: 바로 앞 음(마디를 넘어서도)에 붙임줄이 있고 같은 높이의 머리가 있는 음. 그리는 붙임줄과 가사 자리가 늘 맞게 여기서 다시 낸다
    let prev = null;
    for (const b of all) for (const e of b.ev) {
      e.tiedIn = !!(prev && prev.tie && !prev.rest && !e.rest && e.heads.some(h => prev.heads.some(p => p.s === h.s)));
      prev = e;
    }
    // 박자 검사: 마디의 길이 합이 박자와 같아야 한다. 못갖춘마디(첫 마디·끝 마디)와, 단 끝에서 둘로 나뉜 마디(두 조각의 합이 한 마디)는 괜찮다
    const full = b => Math.abs(b.sum - b.L) < EPS;
    all.forEach((b, i) => {
      const prev = all[i - 1], next = all[i + 1], L = b.L;
      const pair = (prev && !full(prev) && Math.abs(prev.sum + b.sum - L) < EPS) || (next && !full(next) && Math.abs(next.sum + b.sum - L) < EPS);
      const edge = (i === 0 || i === all.length - 1 || b.repEnd) && b.sum < L + EPS;
      b.ok = b.ev.length > 0 && b.ev.every(e => e.base) && (full(b) || pair || edge);
      // 박을 셀 자리: 못갖춘마디와 나뉜 마디의 뒤 조각은 마디 중간에서 시작한다
      b.off = 0;
      if (!full(b) && b.sum < L) b.off = prev && !full(prev) && Math.abs(prev.sum + b.sum - L) < EPS ? prev.sum : i === 0 ? L - b.sum : 0;
    });
    accidentals(all, score.kalt);
    // 빔: 한 박 안에서 이어지는 8분음표보다 짧은 음들
    const beat = unit === 8 ? 1.5 : unit === 2 ? 2 : 1;
    for (const b of all) {
      let t = b.off, cur = null;
      for (const e of b.ev) {
        const k = Math.floor((t + EPS) / beat), end = t + e.d;
        const can = !e.rest && e.base && e.base <= 0.5 && Math.floor((end - EPS) / beat) === k;
        if (can && cur && cur.k === k) cur.list.push(e);
        else { if (cur && cur.list.length > 1) for (const q of cur.list) q.beam = cur; cur = can ? { k, list: [e] } : null; }
        t = end;
      }
      if (cur && cur.list.length > 1) for (const q of cur.list) q.beam = cur;
    }
    score.bad = all.filter(b => !b.ok).map(b => b.n);
  }

  // 임시표: 조표와 그 마디에서 앞서 나온 같은 자리의 음을 보고, 달라질 때만 적는다
  function accidentals(bars, kalt) {
    for (const b of bars) {
      const now = new Map();
      for (const e of b.ev) for (const h of e.heads) {
        const cur = now.has(h.s) ? now.get(h.s) : kalt[mod7(h.s)];
        h.show = h.alt !== cur && !e.tiedIn ? h.alt : null;
        now.set(h.s, h.alt);
      }
    }
  }

  // 사람이 고친 것(edits: 음 id → { del 지움, d 길이, tie 붙임줄, rest 쉼표로·음표로, h: { 머리 번호: { s 높이, alt 올림·내림 } } })을 처음 읽은 것 위에 입힌다.
  // 높이만 옮긴 머리는 조표대로의 음으로 본다(alt를 따로 주지 않았으면).
  // 끼워 넣은 음은 { add: { at 옆 음의 id, after 뒤에 넣었는지, rest, d, s } }로 적고, 그 음의 id로 같은 방법으로 고친다.
  // 끼워 넣은 음 옆에 또 넣을 수 있도록 적힌 차례대로 넣는다
  const midStep = score => topStep(score.clef) - 4;
  function apply(score, edits) {
    // 끼워 넣기: 늘 처음 짠 악보(build)에 입히므로 앞서 넣은 음은 없다고 보고 넣는다
    for (const b of score.src) b.all = b.all.filter(e => !e.added);
    if (edits) for (const [id, E] of edits) {
      if (!E || !E.add) continue;
      const A = E.add, b = score.src.find(sb => sb.all.some(e => e.id === A.at));
      if (!b) continue;
      const i = b.all.findIndex(e => e.id === A.at), at = b.all[i], nb = b.all[A.after ? i + 1 : i - 1];
      const sp = (b.bottom - b.top) / 4;
      const x = nb ? (at.x + nb.x) / 2 : at.x + (A.after ? 1.6 : -1.6) * sp;
      const s = A.s != null ? A.s : midStep(score), alt = score.kalt[mod7(s)];
      const heads0 = [{ id: id + ':0', k: 0, s, alt, s0: s, alt0: alt, hx: x, hy: null, show: null }];
      const e = { id, rest: !!A.rest, rest0: !!A.rest, heads: heads0, heads0, d: A.d, d0: A.d, base: null, dots: 0, tie: false, tie0: false, del: false, del0: false, tiedIn: false, x, lyr: [], beam: null, added: true };
      b.all.splice(A.after ? i + 1 : i, 0, e);
    }
    // 같은 틈에 넣은 음들은 원본 위에서 겹치지 않게 그 틈(앞뒤 원래 음 사이, 없으면 마디 끝까지)에 고르게 놓는다
    for (const b of score.src) {
      const list = b.all;
      for (let i = 0; i < list.length;) {
        if (!list[i].added) { i++; continue; }
        let j = i;
        while (j < list.length && list[j].added) j++;
        const sp = (b.bottom - b.top) / 4;
        const left = i > 0 ? list[i - 1].x : Math.min(b.x0 + sp, list[j] ? list[j].x - 2 * sp : b.x0 + sp);
        const right = j < list.length ? list[j].x : Math.max(b.x1 - sp, left + 2 * sp);
        for (let q = i; q < j; q++) {
          const x = left + (right - left) * (q - i + 1) / (j - i + 1);
          list[q].x = x;
          for (const h of list[q].heads0) h.hx = x;
        }
        i = j;
      }
    }
    for (const b of score.src) for (const e of b.all) {
      const E = (edits && edits.get(e.id)) || {};
      e.del = E.del != null ? E.del : e.del0;
      e.d = E.d != null ? E.d : e.d0;
      e.tie = E.tie != null ? E.tie : e.tie0;
      // 쉼표로·음표로: 쉼표였던 것을 음표로 바꾸면 오선 가운데 줄의 음 하나로 시작한다
      e.rest = E.rest != null ? E.rest : e.rest0;
      if (e.rest) e.heads = [];
      else {
        if (!e.heads0.length) { const s = midStep(score), alt = score.kalt[mod7(s)]; e.heads0 = [{ id: e.id + ':0', k: 0, s, alt, s0: s, alt0: alt, hx: e.x, hy: null, show: null }]; }
        e.heads = e.heads0;
      }
      if (e.rest) e.tie = false;
      for (const h of e.heads) {
        const H = E.h && E.h[h.k];
        if (!H) { h.s = h.s0; h.alt = h.alt0; continue; }
        h.s = H.s != null ? H.s : h.s0;
        h.alt = H.alt != null ? H.alt : H.s != null && H.s !== h.s0 ? score.kalt[mod7(h.s)] : h.alt0;
      }
    }
    derive(score);
  }
  // 조표를 바꾼다(작은 악보에서 조표를 못 읽었을 때 사람이 고른다). 앞 조표대로였던 음(임시표 없이 읽은 음)은 새 조표를 따르고,
  // 원본에 임시표가 붙어 앞 조표와 달랐던 음은 그대로 둔다. 처음 읽은 값(alt0)을 바꾸므로 고친 음(edits)은 apply로 다시 입힌다
  function setKey(score, f) {
    if (f === score.fifths) return;
    const old = score.kalt, now = keyAlter(f);
    for (const b of score.src) for (const e of b.all) for (const h of e.heads) {
      if (h.alt0 === old[mod7(h.s0)]) h.alt0 = now[mod7(h.s0)];
      h.alt = h.alt0;
    }
    score.fifths = f; score.kalt = now;
    derive(score);
  }
  // 고친 것이 처음 읽은 것과 달라졌는지
  const edited = e => !!e.added || e.rest !== e.rest0 || e.del !== e.del0 || e.d !== e.d0 || e.tie !== e.tie0 || e.heads.some(h => h.s !== h.s0 || h.alt !== h.alt0);

  // 원본 위에 겹쳐 그릴 머리들(읽는 차례대로): { id, ev 음 id, x, y 원본 좌표, sp 그 오선의 간격, s 지금 높이, alt, d 길이, tie, rest,
  // del 지운 음, ed 고친 음, added 끼워 넣은 음, ok 마디의 박자가 맞는지, n 마디 번호 }. 쉼표는 오선 가운데에 하나로 둔다
  function heads(score) {
    const top = topStep(score.clef), out = [];
    for (const b of score.src) {
      if (b.top == null) continue;
      const sp = (b.bottom - b.top) / 4, partOf = new Map();
      for (const p of b.parts) for (const e of p.ev) partOf.set(e, p);
      for (const e of b.all) {
        const p = partOf.get(e) || b.parts[0] || b;
        const base = { ev: e.id, sp, d: e.d, tie: e.tie, rest: e.rest, del: e.del, ed: edited(e), ok: p.ok, n: p.n, top: b.top, added: !!e.added };
        if (e.rest) { out.push(Object.assign({ id: e.id + ':r', x: e.x, y: b.top + 2 * sp, s: null, alt: 0 }, base)); continue; }
        for (const h of e.heads) out.push(Object.assign({ id: h.id, k: h.k, x: h.hx, y: b.top + (top - h.s) / 2 * sp, s: h.s, s0: h.s0, alt: h.alt }, base));
      }
    }
    return out;
  }

  /* ---------- 2. 장 짜기 ---------- */
  let pen = null;
  const penCtx = () => {
    if (!pen) { const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(8, 8) : document.createElement('canvas'); pen = cv.getContext('2d'); }
    return pen;
  };
  const FACE = '"Gowun Batang", "Nanum Myeongjo", "AppleMyungjo", "Batang", serif';
  // 글의 폭(글자 크기 1 기준)
  function measureWith(face) {
    const memo = new Map();
    return s => {
      let w = memo.get(s);
      if (w == null) { const c = penCtx(); c.font = `700 100px ${face}`; w = c.measureText(s).width / 100; memo.set(s, w); }
      return w;
    };
  }
  // 음의 오선 위 높이: 윗줄에서 아래로 몇 칸(오선 간격 단위)인가
  const topStep = clef => (clef === 'F' ? -2 : 10);

  // 음표의 가사: 대본 줄이면 그 줄의 것(같은 음표를 1절·2절 줄이 함께 쓴다), 아니면 악보에서 읽어 음표에 붙여 둔 것
  const lyricsOf = (ln, e) => (ln.lyr ? ln.lyr.get(e) || [] : e.lyr);
  // 줄 하나의 가로 짜임(모두 오선 간격 단위). 줄은 { frags 마디 조각들({ b 마디, ev 그 가운데 넣을 음, start 마디 처음부터인지, end 마디 끝까지인지 }),
  // rows 가사 줄 수, first 박자표를 적는 곡의 첫 줄인지, lyr 줄의 가사(음 → 줄마다 글) }
  function measureLine(score, ln, F, width) {
    const fifths = Math.abs(score.fifths), top = topStep(score.clef), first = ln.first;
    // 조표는 곡의 첫 줄(첫 장의 첫 줄)에만 적는다. 둘째 줄부터는 음자리표만
    const prefix = 0.8 + 2.6 + (fifths && first ? 0.4 + 0.95 * fifths : 0) + (first ? 2.4 : 0.6);
    let fixed = prefix, flex = 0;
    // 마디 폭은 가사와 음표 수를 따른다: 글자가 달린 음은 글자 폭만큼(글자가 글처럼 붙어 보이게), 낱말이 바뀌는 자리만 반 글자쯤 띄운다.
    // 글자 없이 늘여 부르는 음·쉼표는 좁게(길이가 길어도 조금만 넓게). 가사 있는 줄은 장 너비에 맞춰 늘이지 않는다(plan).
    // 가사가 없는 줄(연주 줄)은 음 길이대로 둔다. 줄 끝에 붙인 긴 음 마디(ln.tail)는 음표 하나 자리만 주고 늘이지 않는다
    const sung = ln.frags.some(g => g.ev.some(e => lyricsOf(ln, e).some(Boolean)));
    let seenLyr = false;
    const bars = ln.frags.map(({ b, ev: list, start, end }) => {
      const sig = start && b.timeSig && !(first && b === ln.frags[0].b);
      const tailOnly = ln.tail && list.every(e => ln.tail.has(e));
      const lead = start ? (tailOnly ? 0.6 : 1.2) + (b.repStart ? 1.2 : 0) + (sig ? 2.6 : 0) : 0.6, tail = end ? 0.5 + (b.repEnd ? 1.3 : b.final ? 0.6 : 0) : 0.6;
      const ev = list.map(e => {
        const acc = e.heads.some(h => h.show != null) ? 1.2 : 0;
        const lyr = lyricsOf(ln, e).some(Boolean);
        if (ln.tail && ln.tail.has(e)) { const w = 1.9 + e.dots * 0.7; fixed += acc + w; return { e, acc, w, fixed: true }; }
        const dd = Math.sqrt(Math.min(e.d, 4));
        const nat = !sung ? 1.25 + 2.1 * dd : lyr ? 1.3 + 0.7 * dd : 1.45 + 0.6 * dd;
        let need = 1.6 + e.dots * 0.6;
        for (const s of lyricsOf(ln, e)) if (s) need = Math.max(need, width(s) * F + 0.12);
        // 낱말 첫 글자 앞의 띄어쓰기(줄의 첫 글자는 빼고)
        const pre = lyr && seenLyr && ln.spc && ln.spc.has(e) ? 0.38 * F : 0;
        if (lyr) seenLyr = true;
        const w = Math.max(nat, need);
        fixed += acc + pre; flex += w;
        return { e, acc, w, pre };
      });
      fixed += lead + tail;
      return { b, lead, tail, ev, start, end, sig };
    });
    // 위아래로 차지하는 높이(윗줄에서 위로 above, 아랫줄에서 아래로 below)
    let hi = 0, lo = 4;
    for (const g of ln.frags) for (const e of g.ev) {
      if (e.rest) continue;
      const ys = e.heads.map(h => (top - h.s) / 2), up = stemUp(e, score.clef);
      const y0 = Math.min(...ys), y1 = Math.max(...ys);
      hi = Math.min(hi, y0 - 0.6, e.base < 4 && up ? y0 - 3.5 : 0);
      lo = Math.max(lo, y1 + 0.6, e.base < 4 && !up ? y1 + 3.5 : 4);
    }
    const above = Math.max(ln.frags.some(g => g.b.ending) ? 3.4 : 2.2, -hi + 0.4), below = Math.max(1.4, lo - 4 + 0.6);
    return { ln, first, prefix, fixed, flex, bars, sung, above, below, rows: ln.rows, height: above + 4 + below + ln.rows * F * 1.32 };
  }
  // 기둥 방향: 머리들이 가운데 줄(세 번째 줄)보다 아래면 위로
  function stemUp(e, clef) {
    if (e.beam && e.beam.up != null) return e.beam.up;
    const mid = topStep(clef) - 4, avg = e.heads.reduce((a, h) => a + h.s, 0) / e.heads.length;
    return avg < mid;
  }

  // opt: lines 장당 줄 수, staff 오선 크기(1이 가장 큼), lyric 가사 크기, face 가사 글꼴, titled 첫 장에 제목이 있는지, shift 위아래로 옮길 만큼
  function plan(score, opt) {
    opt = opt || {};
    const per = Math.max(1, Math.min(4, opt.lines || 2)), F = 1.5 * (opt.lyric || 1.6), width = opt.measure || measureWith(opt.face || FACE);
    // 빔의 기둥 방향은 무리 전체로 정한다
    for (const b of score.bars) for (const e of b.ev) if (e.beam && e.beam.up == null) {
      const hs = e.beam.list.flatMap(q => q.heads.map(h => h.s)), mid = topStep(score.clef) - 4;
      e.beam.up = hs.reduce((a, s) => a + s, 0) / hs.length < mid;
    }
    let groups;
    if (opt.script) groups = scriptLines(score, opt.script);
    else {
      const all = score.lines.map((l, i) => ({ frags: l.bars.flatMap(sb => sb.parts).map(b => ({ b, ev: b.ev, start: true, end: true })), rows: l.rows, first: i === 0, lyr: null }));
      groups = [];
      for (let i = 0; i < all.length; i += per) groups.push(all.slice(i, i + per));
    }
    const pages = groups.map(g => g.map(ln => measureLine(score, ln, F, width)));
    // 오선 간격(화소): 모든 장이 같은 크기가 되도록, 가장 빡빡한 장과 줄에 맞춘다
    const GAP = 1.8, availW = OUT_W - 2 * MX;
    let sp = 40 * (opt.staff || 1);
    pages.forEach((pg, p) => {
      const availH = OUT_H - (p === 0 && opt.titled ? TITLE_TOP : TOP) - BOTTOM;
      const h = pg.reduce((a, l) => a + l.height, 0) + GAP * (pg.length - 1);
      sp = Math.min(sp, availH / h);
      for (const l of pg) sp = Math.min(sp, availW / (l.fixed + l.flex));
    });
    const out = pages.map((pg, p) => {
      const top0 = p === 0 && opt.titled ? TITLE_TOP : TOP, availH = OUT_H - top0 - BOTTOM;
      const used = (pg.reduce((a, l) => a + l.height, 0) + GAP * (pg.length - 1)) * sp;
      let y = top0 + Math.max(0, (availH - used) / 2) + (opt.shift || 0);
      const boxes = [];
      const placed = pg.map((l, li) => {
        // 가사 있는 줄은 글자 폭대로 두고 늘이지 않는다. 가사 없는 줄(연주 줄)만 남는 가로를 음 사이에 나눠 준다(너무 많이는 아니게)
        const k = l.sung ? 1 : Math.max(1, Math.min(1.9, (availW / sp - l.fixed) / l.flex));
        // 장 안의 줄은 첫 줄을 왼쪽, 다음 줄을 오른쪽에 번갈아 붙인다(줄이 하나뿐인 장은 왼쪽)
        const lineW = (l.fixed + l.flex * k) * sp, left = li % 2 ? Math.max(MX, OUT_W - MX - lineW) : MX;
        const y0 = y + l.above * sp;
        let x = left + l.prefix * sp;
        const bars = l.bars.map(B => {
          const x0 = x;
          x += B.lead * sp;
          const ev = B.ev.map(E => { x += (E.acc + (E.pre || 0)) * sp; const hx = x + 0.65 * sp; x += E.w * (E.fixed ? 1 : k) * sp; return { e: E.e, hx, tail: !!E.fixed }; });
          x += B.tail * sp;
          if (!B.b.ok) boxes.push({ n: B.b.n, x: x0, y: y0 - 1.6 * sp, w: x - x0, h: 7.2 * sp });
          return { b: B.b, x0, x1: x, ev, start: B.start, end: B.end, sig: B.sig };
        });
        const row0 = y0 + (4 + l.below) * sp;
        y += (l.height + GAP) * sp;
        return { src: l, y0, x0: left, x1: x, bars, rowY: r => row0 + (r + 0.86) * F * 1.32 * sp, first: l.first };
      });
      return { lines: placed, boxes, key: 'E' + p };
    });
    const pl = { engraved: true, sp, F, face: opt.face || FACE, weight: opt.weight || 700, style: opt.style || null, pages: out, slides: out.map(pg => pg.lines.map((ln, i) => ({ key: pg.key + '.' + i }))), bad: score.bad };
    // 대본대로 짠 것이면 잘라 쓰기의 대본 정보(줄마다 찾은 자리, 장 번호)를 그대로 넘긴다: 원본 위 구간 표시와 줄 고르기·장 옮기기에 쓴다
    if (opt.script) Object.assign(pl, { slides: opt.script.slides, script: opt.script.script, tracks: opt.script.tracks });
    return pl;
  }

  // 잘라 쓰기의 대본 짜임(SheetCut.planScript)에서 줄마다 원본 구간(segs)에 든 음들을 모아 줄을 만들고,
  // 대본 글자(tokens, 원본에서 짝지은 음표 자리 x)를 그 구간의 음표에 차례를 지키며 놓는다
  function scriptLines(score, cp) {
    const bySys = new Map(score.lines.map(l => [l.sys, l])), firstEv = score.bars[0] && score.bars[0].ev[0];
    const out = cp.slides.map(sl => sl.map(cl => {
      const frags = [], lyr = new Map(), spc = new Set();
      cl.segs.forEach((g, gi) => {
        const line = bySys.get(g.sys);
        if (!line) return;
        const seg = [];
        for (const b of line.bars.flatMap(sb => sb.parts)) {
          const ev = b.ev.filter(e => e.x >= g.x0 - 1 && e.x <= g.x1 + 1);
          if (!ev.length) continue;
          frags.push({ b, ev, start: ev[0] === b.ev[0], end: ev[ev.length - 1] === b.ev[b.ev.length - 1] });
          seg.push(...ev);
        }
        // 붙임줄로 이어 받는 음도 후보로 둔다(벌점 1): 이음줄을 붙임줄로 읽은 곳에서 글자 자리가 그 음과 딱 맞으면 그 음에 놓는다
        const on = seg.filter(e => !e.rest), toks = [];
        // 대본 글자 단위가 여러 글자면(한 덩이로 읽힌 '리하' 따위) 한 글자씩 나눠 둘레의 음표에 놓이게 한다. 한글이 아닌 것은 앞 글자에 붙인다
        for (const t of cl.tokens) {
          if (t.seg !== gi || t.dash || !t.s || !t.s.trim()) continue;
          const parts = [];
          for (const ch of t.s) { if (/[가-힣]/.test(ch) || !parts.length) parts.push(ch); else parts[parts.length - 1] += ch; }
          parts.forEach((p, j) => toks.push({ s: p, sp: !!t.sp && j === 0, x: t.x + (j - (parts.length - 1) / 2) * 1.2 * score.SP }));
        }
        const pick = align(toks.map(t => t.x), on.map(e => e.x), score.SP, on.map(e => (e.tiedIn ? 1 : 0)));
        pick.forEach((j, i) => { if (j < 0) return; if (toks[i].sp && !lyr.has(on[j])) spc.add(on[j]); lyr.set(on[j], [(lyr.get(on[j]) || [''])[0] + toks[i].s]); });
        // 짝을 못 지은 글자는 앞 글자(없으면 뒤 글자)에 붙인다
        pick.forEach((j, i) => {
          if (j >= 0) return;
          let a = i - 1, b = i + 1;
          while (a >= 0 && pick[a] < 0) a--;
          while (b < pick.length && pick[b] < 0) b++;
          if (a >= 0) { const e = on[pick[a]]; lyr.set(e, [lyr.get(e)[0] + toks[i].s]); }
          else if (b < pick.length) { const e = on[pick[b]]; lyr.set(e, [toks[i].s + lyr.get(e)[0]]); }
        });
      });
      return { frags, rows: 1, lyr, spc, first: frags.length > 0 && frags[0].ev[0] === firstEv };
    }));
    // 줄 끝 글자 뒤의 가사 없는 음(길게 끄는 음, 쉼표: 예수 만물의 주—)은 어느 줄에도 들지 않아 빠진다.
    // 같은 단에서 다음 줄의 음이 나오기 전까지(두 마디까지)를 그 줄 끝에 붙이고, 음표 하나 들어갈 자리만 준다(ln.tail)
    const seq = new Map(score.lines.map(l => [l.sys, l.bars.flatMap(sb => sb.parts).flatMap(b => b.ev.map(e => ({ b, e })))]));
    const where = new Map();
    for (const [sys, list] of seq) list.forEach((q, i) => where.set(q.e, { sys, i }));
    // 줄 첫머리에서 앞 줄의 끝 음을 붙임줄로 이어 받는 음(주님의 뜻— 이 다음 단 첫 마디로 넘어간 것)은 앞 줄 끝으로 옮긴다
    const flat = out.flat();
    flat.forEach((ln, i) => {
      const prev = flat[i - 1], g = ln.frags[0];
      if (!prev || !g) return;
      const pg = prev.frags[prev.frags.length - 1], last = pg && pg.ev[pg.ev.length - 1];
      if (!last) return;
      // 단을 넘는 붙임줄은 엔진이 놓치기도 한다: 앞 줄이 앞 단의 끝 음에서 끝나고, 이 줄이 가사 없는 음 → 쉼표 → 가사로 시작하면 그 음도 이어 받는 음으로 본다
      const sysEnd = (() => { const l = score.lines.find(q => q.bars.some(sb => sb.parts.includes(pg.b))); const evs = l ? l.bars.flatMap(sb => sb.parts).flatMap(b => b.ev) : []; return evs[evs.length - 1] === last; })();
      const sung = e => (ln.lyr.get(e) || []).some(Boolean);
      let k = 0;
      while (k < g.ev.length && !g.ev[k].rest && !sung(g.ev[k])) k++;
      // 가사 없는 음은 앞 글자를 늘여 부르는 음이다(나가오니— 의 시): 앞 줄의 끝 음 바로 다음 음이면(같은 단, 또는 앞 단 끝 → 이 단 처음) 앞 줄로 보낸다
      const wa = where.get(last), wb = where.get(g.ev[0]);
      const adjacent = !!(wa && wb && ((wa.sys === wb.sys && wb.i === wa.i + 1) || (sysEnd && wb.i === 0)));
      const held = k > 0 && ln.frags.some(f => f.ev.some(sung)) && (adjacent || (k < g.ev.length && g.ev[k].rest && sysEnd));
      if (!last.tie && !held) return;
      const move = [];
      while (g.ev.length && !g.ev[0].rest && !sung(g.ev[0]) && (g.ev[0].tiedIn || held)) move.push(g.ev.shift());
      if (!move.length) return;
      if (!g.ev.length) ln.frags.shift(); else g.start = false;
      prev.frags.push({ b: g.b, ev: move, start: move[0] === g.b.ev[0], end: move[move.length - 1] === g.b.ev[g.b.ev.length - 1] });
      prev.moved = (prev.moved || []).concat(move);
    });
    const used = new Set();
    for (const sl of out) for (const ln of sl) for (const g of ln.frags) for (const e of g.ev) used.add(e);
    for (const sl of out) for (const ln of sl) {
      ln.tail = new Set(ln.moved || []);
      const g = ln.frags[ln.frags.length - 1], last = g && g.ev[g.ev.length - 1], at = last && where.get(last);
      if (!at) continue;
      const list = seq.get(at.sys), bars = new Set();
      for (let k = at.i + 1; k < list.length && !used.has(list[k].e); k++) {
        const { b, e } = list[k];
        if (b !== g.b) bars.add(b);
        if (bars.size > 2) break;
        let fr = ln.frags[ln.frags.length - 1];
        if (fr.b !== b) { fr = { b, ev: [], start: e === b.ev[0], end: false }; ln.frags.push(fr); }
        fr.ev.push(e); fr.end = e === b.ev[b.ev.length - 1];
        ln.tail.add(e); used.add(e);
      }
    }
    return out;
  }

  // 장의 지문: 그리는 것이 같으면 같은 글. 음 하나를 고쳤을 때 달라진 장만 다시 그리는 데 쓴다
  function pageKey(pl, p) {
    const pg = pl.pages[p];
    if (!pg) return '';
    let k = pl.sp.toFixed(3) + '|' + pl.F + '|' + pl.face + '|' + pl.weight + '|' + JSON.stringify(pl.style || '');
    for (const L of pg.lines) {
      k += '#' + L.y0.toFixed(1) + (L.first ? 'f' : '') + L.src.rows;
      for (const B of L.bars) {
        k += '|' + B.b.n + (B.start ? 's' : '') + (B.end ? 'e' : '') + B.x1.toFixed(1) + (B.b.repStart ? 'R' : '') + (B.sig ? 'T' + B.b.meter : '') + (B.b.repEnd ? 'r' : '') + (B.b.final ? 'F' : '') + B.b.ending;
        for (const q of B.ev) {
          const e = q.e;
          k += ',' + e.id + ':' + q.hx.toFixed(1) + ':' + e.d + (e.rest ? 'r' : '') + (e.tie ? '~' : '') + (e.beam ? (e.beam.up ? 'u' : 'd') + e.beam.list.length : '') + ':' + e.heads.map(h => h.s + '/' + h.alt + '/' + (h.show == null ? '' : h.show)).join('+') + ':' + lyricsOf(L.src.ln, e).join('/');
        }
      }
    }
    return k;
  }

  // p번째 장에 그린 머리들의 자리(1920×1080 좌표): { id(SheetEngrave.heads와 같은 id), x, y, sp }. 장 위를 눌러 음을 고르는 데 쓴다
  function spots(score, pl, p) {
    const pg = pl.pages[p], top = topStep(score.clef), sp = pl.sp, out = [];
    if (!pg) return out;
    for (const L of pg.lines) for (const B of L.bars) for (const q of B.ev) {
      const e = q.e;
      if (e.rest) { out.push({ id: e.id + ':r', x: q.hx, y: L.y0 + 2 * sp, sp }); continue; }
      for (const h of e.heads) out.push({ id: h.id, x: q.hx, y: L.y0 + (top - h.s) / 2 * sp, sp });
    }
    return out;
  }

  /* ---------- 3. 그리기 ---------- */
  // 한 장을 그려 잉크의 짙기(0~1, 1920×1080)를 돌려준다. 바탕색·테두리는 SheetCut.compose가 입힌다
  // 그리는 모양(plan의 style: { notes: 'normal'|'bold'|'round', rest: 'std'|'old' }). 그릴 때마다 정한다
  let STY = { bold: 1, head: 1, round: false, oldRest: false };
  const styleOf = st => ({ bold: st && st.notes === 'bold' ? 1.55 : 1, head: st && st.notes === 'bold' ? 1.1 : 1, round: !!(st && st.notes === 'round'), oldRest: !!(st && st.rest === 'old') });
  function render(score, pl, index, opt) {
    opt = opt || {};
    STY = styleOf(pl.style);
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(OUT_W, OUT_H) : Object.assign(document.createElement('canvas'), { width: OUT_W, height: OUT_H });
    const c = cv.getContext('2d', { willReadFrequently: true });
    c.fillStyle = c.strokeStyle = '#000';
    const pg = pl.pages[index], sp = pl.sp, top = topStep(score.clef);
    if (pg) for (const L of pg.lines) drawLine(c, score, pl, L, sp, top);
    const d = c.getImageData(0, 0, OUT_W, OUT_H).data, A = new Float32Array(OUT_W * OUT_H);
    for (let i = 0; i < A.length; i++) A[i] = d[i * 4 + 3] / 255;
    const t = opt.title;
    if (t) for (let j = 0; j < t.h; j++) for (let i = 0; i < t.w; i++) {
      const ox = t.x + i, oy = t.y + j;
      if (ox < 0 || ox >= OUT_W || oy < 0 || oy >= OUT_H) continue;
      const o = oy * OUT_W + ox, a = t.alpha[j * t.w + i];
      if (a > A[o]) A[o] = a;
    }
    return A;
  }

  function drawLine(c, score, pl, L, sp, top) {
    const y0 = L.y0, Y = s => y0 + (top - s) / 2 * sp;
    const xEnd = L.x1;
    // 음표(흰 머리의 속은 지우므로 오선보다 먼저 그린다)
    const all = L.bars.flatMap(B => B.ev);
    // 이음줄: 높이가 다른 음으로 이어지는 호가 잇달아 있으면(엔진은 이웃한 두 음씩 잇는다고 적는다) 첫 음에서 끝 음까지 한 호로 그린다
    const slurs = [];
    const nextDiff = k => { const a = all[k] && all[k].e, b = all[k + 1] && all[k + 1].e; return !!(a && b && a.tie && !a.rest && !b.rest && b.heads.length && !b.heads.some(h => a.heads.some(p => p.s === h.s))); };
    for (let i = 0; i < all.length; i++) {
      if (!nextDiff(i)) continue;
      let j = i + 1;
      while (nextDiff(j)) j++;
      for (let k = i; k < j; k++) all[k].slurred = true;
      slurs.push([i, j]); i = j - 1;
    }
    all.forEach((q, i) => drawEvent(c, score, q, all, i, sp, Y, y0, xEnd));
    for (const [i, j] of slurs) {
      const a = all[i], b = all[j], up = stemUp(a.e, score.clef), side = up ? 1 : -1;
      const pick = e => (up ? Math.min : Math.max)(...e.heads.map(h => h.s));
      const ya = Y(pick(a.e)) + side * 0.75 * sp, yb = Y(pick(b.e)) + side * 0.75 * sp;
      const x0 = a.hx + 0.2 * sp, x1 = Math.max(x0 + sp, b.hx + 0.2 * sp);
      // 가운데 음들의 머리에 걸리지 않게 바깥쪽 끝을 잡는다
      let ex = up ? Math.max(ya, yb) : Math.min(ya, yb);
      for (let k = i + 1; k < j; k++) for (const h of all[k].e.heads) ex = up ? Math.max(ex, Y(h.s) + 0.9 * sp) : Math.min(ex, Y(h.s) - 0.9 * sp);
      const h = Math.min(1.6, 0.3 + (x1 - x0) / sp * 0.05) * sp, cy = ex + side * h;
      c.beginPath(); c.moveTo(x0, ya);
      c.bezierCurveTo(x0 + (x1 - x0) * 0.2, cy, x1 - (x1 - x0) * 0.2, cy, x1, yb);
      c.bezierCurveTo(x1 - (x1 - x0) * 0.2, cy - side * 0.22 * sp, x0 + (x1 - x0) * 0.2, cy - side * 0.22 * sp, x0, ya);
      c.fill();
    }
    // 빔
    const seen = new Set();
    for (const q of all) if (q.e.beam && !seen.has(q.e.beam)) { seen.add(q.e.beam); drawBeam(c, q.e.beam, all, sp, Y, top); }
    // 오선
    c.lineWidth = Math.max(1.2, 0.11 * sp * (STY.bold > 1 ? 1.3 : 1));
    for (let k = 0; k < 5; k++) { const y = Math.round(y0 + k * sp) + 0.5; c.beginPath(); c.moveTo(L.x0, y); c.lineTo(xEnd, y); c.stroke(); }
    // 음자리표·조표·박자표
    let x = L.x0 + 0.8 * sp;
    c.save();
    if (score.clef === 'F') {
      c.translate(x, y0); c.scale(sp / 10, sp / 10); c.lineWidth = 3.4; c.lineCap = 'round'; c.stroke(new Path2D(FCLEF_D));
      c.beginPath(); c.arc(6, 12, 3.2, 0, 7); c.arc(27, 5, 2, 0, 7); c.fill(); c.beginPath(); c.arc(27, 15, 2, 0, 7); c.fill();
    } else {
      c.translate(x - 0.2 * sp, y0 - 2 * sp); c.scale(sp / 10, sp / 10); c.lineWidth = 2.6; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke(new Path2D(CLEF_D));
      c.beginPath(); c.arc(9.5, 68, 2.6, 0, 7); c.fill();
    }
    c.restore();
    x += 2.6 * sp;
    const f = L.first ? score.fifths : 0, shift = score.clef === 'F' ? -14 : 0;
    if (f) { x += 0.4 * sp; for (let i = 0; i < Math.abs(f); i++) { const s = (f > 0 ? KEY_SHARP : KEY_FLAT)[i] + shift; drawAcc(c, x + (i + 0.5) * 0.95 * sp, Y(s), f > 0 ? 1 : -1, sp); } x += 0.95 * Math.abs(f) * sp; }
    if (L.first) {
      c.font = `700 ${2.3 * sp}px Georgia, "Times New Roman", serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
      const tx = x + 1.2 * sp;
      const m = (L.bars[0] && L.bars[0].b.meter) || score.meter;
      c.fillText(String(m[0]), tx, y0 + 1.05 * sp); c.fillText(String(m[1]), tx, y0 + 3.05 * sp);
    }
    // 마디줄·도돌이·괄호
    L.bars.forEach((B, bi) => {
      const b = B.b;
      if (b.repStart && B.start) { thick(c, B.x0 + 0.1 * sp, y0, sp); thin(c, B.x0 + 0.75 * sp, y0, sp); dots(c, B.x0 + 1.25 * sp, y0, sp); }
      // 곡 중간에 바뀐 박자표
      if (B.sig) {
        c.font = `700 ${2.3 * sp}px Georgia, "Times New Roman", serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
        const tx = B.x0 + (b.repStart ? 2.4 : 0.6) * sp + 1.3 * sp;
        c.fillText(String(b.meter[0]), tx, y0 + 1.05 * sp); c.fillText(String(b.meter[1]), tx, y0 + 3.05 * sp);
      }
      const xb = B.x1;
      if (!B.end) { /* 마디 중간에서 줄이 끝난다: 오선만 끊는다 */ }
      else if (b.repEnd) { dots(c, xb - 1.3 * sp, y0, sp); thin(c, xb - 0.8 * sp, y0, sp); thick(c, xb - 0.2 * sp, y0, sp); }
      else if (b.final && bi === L.bars.length - 1 && B === L.bars[L.bars.length - 1] && b === score.bars[score.bars.length - 1]) { thin(c, xb - 0.8 * sp, y0, sp); thick(c, xb - 0.2 * sp, y0, sp); }
      else thin(c, xb - 0.06 * sp, y0, sp);
      if (b.ending && (bi === 0 || L.bars[bi - 1].b.ending !== b.ending)) {
        let e = bi; while (e + 1 < L.bars.length && L.bars[e + 1].b.ending === b.ending) e++;
        const yv = y0 - 2.6 * sp, x0 = B.x0 + 0.2 * sp, x1 = L.bars[e].x1 - 0.4 * sp;
        c.lineWidth = 0.12 * sp; c.beginPath(); c.moveTo(x0, yv + 1.6 * sp); c.lineTo(x0, yv); c.lineTo(x1, yv); if (b.ending === 1) c.lineTo(x1, yv + 1.6 * sp); c.stroke();
        c.font = `700 ${1.3 * sp}px Georgia, serif`; c.textAlign = 'left'; c.textBaseline = 'top'; c.fillText(b.ending + '.', x0 + 0.35 * sp, yv + 0.25 * sp);
      }
    });
    // 가사
    c.font = `${pl.weight || 700} ${pl.F * sp}px ${pl.face}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    for (let r = 0; r < L.src.rows; r++) {
      const ln = L.src.ln;
      const y = L.rowY(r);
      let sung = false;
      for (const q of all) {
        const e = q.e;
        // 쉼표를 지나면 앞 글자를 늘여 부를 수 없다(쉼표 뒤의 못갖춘 음에는 줄표를 두지 않는다)
        if (e.rest) { sung = false; continue; }
        const s = lyricsOf(ln, e)[r];
        // 붙임줄로 이어 받는 음은 글자를 짝지어 둔 때만 쓴다(줄표도 두지 않는다)
        if (e.tiedIn && !s) continue;
        if (s) { c.fillText(s, q.hx, y); sung = true; }
        // 앞 글자를 늘여 부르는 음: 짧은 줄표(줄 끝에 좁게 붙인 긴 음 마디에는 두지 않는다)
        else if (sung && !q.tail) { const fs = pl.F * sp; c.fillRect(q.hx - 0.28 * fs, y - 0.36 * fs, 0.56 * fs, Math.max(2, 0.07 * fs)); }
      }
    }
  }
  const thin = (c, x, y0, sp) => c.fillRect(x - 0.07 * sp, y0, 0.14 * sp, 4 * sp);
  const thick = (c, x, y0, sp) => c.fillRect(x - 0.25 * sp, y0, 0.5 * sp, 4 * sp);
  const dots = (c, x, y0, sp) => { for (const k of [1.5, 2.5]) { c.beginPath(); c.arc(x, y0 + k * sp, 0.22 * sp, 0, 7); c.fill(); } };

  // 올림표(1)·내림표(-1)·제자리표(0) 따위
  function drawAcc(c, x, y, a, sp) {
    c.save(); c.translate(x, y); c.scale(sp, sp);
    if (a === 1 || a === 2) {
      c.fillRect(-0.28, -1.25, 0.11, 2.6); c.fillRect(0.17, -1.4, 0.11, 2.6);
      for (const dy of [-0.38, 0.42]) { c.beginPath(); c.moveTo(-0.55, dy + 0.12); c.lineTo(0.55, dy - 0.2); c.lineTo(0.55, dy + 0.05); c.lineTo(-0.55, dy + 0.37); c.fill(); }
    } else if (a < 0) {
      c.fillRect(-0.36, -1.8, 0.12, 2.3);
      c.beginPath(); c.moveTo(-0.3, 0.5); c.bezierCurveTo(0.65, -0.05, 0.55, -0.95, -0.3, -0.25); c.lineTo(-0.3, -0.05); c.bezierCurveTo(0.3, -0.55, 0.35, 0.05, -0.3, 0.32); c.fill();
    } else {
      c.fillRect(-0.3, -1.3, 0.11, 1.9); c.fillRect(0.2, -0.6, 0.11, 1.9);
      for (const dy of [-0.35, 0.35]) { c.beginPath(); c.moveTo(-0.3, dy + 0.05); c.lineTo(0.31, dy - 0.15); c.lineTo(0.31, dy + 0.08); c.lineTo(-0.3, dy + 0.28); c.fill(); }
    }
    c.restore();
  }

  function drawHead(c, x, y, sp, hollow, whole) {
    c.save(); c.translate(x, y); c.rotate(whole || STY.round ? 0 : -0.35);
    // 둥근 머리: 기울이지 않고 덜 납작하게
    const rx = (whole ? 0.8 : STY.round ? 0.56 : 0.64) * sp * STY.head, ry = (STY.round && !whole ? 0.5 : 0.44) * sp * STY.head;
    c.beginPath(); c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); c.fill();
    if (hollow) {
      c.globalCompositeOperation = 'destination-out';
      c.beginPath();
      if (whole) c.ellipse(0, 0, rx * 0.48, ry * 0.68, 1.0, 0, Math.PI * 2); else c.ellipse(0, 0, rx * 0.8, ry * 0.45, 0, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }

  function drawEvent(c, score, q, all, i, sp, Y, y0, xEnd) {
    const e = q.e, x = q.hx;
    if (!e.base) {
      // 그릴 수 없는 길이: 물음표만 둔다
      c.font = `700 ${2 * sp}px Georgia, serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', x, y0 + 2 * sp);
      return;
    }
    if (e.rest) { drawRest(c, x, y0, e, sp); return; }
    const top = topStep(score.clef), up = stemUp(e, score.clef);
    const hollow = e.base >= 2, whole = e.base >= 4;
    const ss = e.heads.map(h => h.s).sort((a, b) => a - b);
    // 덧줄
    c.fillStyle = '#000';
    const lw = Math.max(1.2, 0.12 * sp * STY.bold);
    for (const s of [ss[0], ss[ss.length - 1]]) {
      if (s <= top - 10) for (let k = top - 10; k >= s; k -= 2) c.fillRect(x - 1.05 * sp, Y(k) - lw / 2, 2.1 * sp, lw);
      if (s >= top + 2) for (let k = top + 2; k <= s; k += 2) c.fillRect(x - 1.05 * sp, Y(k) - lw / 2, 2.1 * sp, lw);
    }
    // 2도로 붙은 머리는 기둥 건너편으로 비켜 놓는다(위로 올린 기둥이면 위 머리를 오른쪽, 내린 기둥이면 아래 머리를 왼쪽)
    const side = new Map();
    for (let k = 1; k < ss.length; k++) if (ss[k] - ss[k - 1] === 1 && !side.get(up ? ss[k - 1] : ss[k])) side.set(up ? ss[k] : ss[k - 1], true);
    for (const h of e.heads) {
      const y = Y(h.s), x = q.hx + (side.get(h.s) ? (up ? 1.2 : -1.2) * sp : 0);
      drawHead(c, x, y, sp, hollow, whole);
      if (h.show != null) drawAcc(c, x - 1.55 * sp, y, h.show, sp);
      for (let k = 0; k < e.dots; k++) {
        const onLine = (((top - h.s) % 2) + 2) % 2 === 0;
        c.beginPath(); c.arc(x + (1.15 + 0.55 * k) * sp, onLine ? y - 0.5 * sp : y, 0.2 * sp, 0, 7); c.fill();
      }
    }
    // 기둥과 깃발(빔에 묶인 음의 기둥은 빔을 그릴 때 긋는다)
    if (!whole && !e.beam) {
      const yHi = Y(ss[ss.length - 1]), yLo = Y(ss[0]);
      const sx = up ? x + 0.58 * sp : x - 0.58 * sp;
      let ye = up ? yHi - 3.4 * sp : yLo + 3.4 * sp;
      const mid = y0 + 2 * sp;
      if (up && ye > mid) ye = mid; if (!up && ye < mid) ye = mid;
      c.fillRect(sx - 0.06 * sp * STY.bold, Math.min(ye, up ? yLo : yHi), 0.12 * sp * STY.bold, Math.abs((up ? yLo : yHi) - ye));
      const n = e.base === 0.5 ? 1 : e.base === 0.25 ? 2 : e.base === 0.125 ? 3 : 0;
      for (let k = 0; k < n; k++) drawFlag(c, sx, ye + (up ? 1 : -1) * k * 0.8 * sp, up, sp);
    }
    // 붙임줄: 다음 음까지(줄 끝이면 줄 끝까지)
    // 이음줄로 묶어 drawLine에서 한 호로 그린 음은 건너뛴다
    if (e.tie && !q.slurred) {
      const nx = all[i + 1] ? all[i + 1].hx - 0.75 * sp : xEnd - 0.2 * sp, side = up ? 1 : -1;
      // 높이가 다른 다음 음까지 잇는 것은 이음줄: 끝을 다음 음의 머리 높이에 맞춰 비스듬히 그린다
      const nq = all[i + 1] && all[i + 1].e;
      if (nq && !nq.rest && nq.heads.length && !nq.heads.some(h => ss.includes(h.s))) {
        const sa = up ? Math.min(...ss) : Math.max(...ss), sb = up ? Math.min(...nq.heads.map(h => h.s)) : Math.max(...nq.heads.map(h => h.s));
        const x0 = x + 0.4 * sp, x1 = Math.max(x0 + sp, all[i + 1].hx - 0.4 * sp), ya = Y(sa) + side * 0.75 * sp, yb = Y(sb) + side * 0.75 * sp;
        const h = Math.min(1.3, 0.35 + (x1 - x0) / sp * 0.08) * sp, ex = up ? Math.max(ya, yb) : Math.min(ya, yb);
        c.beginPath(); c.moveTo(x0, ya);
        c.bezierCurveTo(x0 + (x1 - x0) * 0.25, ex + side * h, x1 - (x1 - x0) * 0.25, ex + side * h, x1, yb);
        c.bezierCurveTo(x1 - (x1 - x0) * 0.25, ex + side * (h - 0.22 * sp), x0 + (x1 - x0) * 0.25, ex + side * (h - 0.22 * sp), x0, ya);
        c.fill();
        return;
      }
      for (const s of ss) {
        const y = Y(s) + side * 0.65 * sp, x0 = x + 0.75 * sp, x1 = Math.max(x0 + sp, nx), h = Math.min(1.1, 0.25 + (x1 - x0) / sp * 0.08) * sp;
        c.beginPath(); c.moveTo(x0, y);
        c.bezierCurveTo(x0 + (x1 - x0) * 0.25, y + side * h, x1 - (x1 - x0) * 0.25, y + side * h, x1, y);
        c.bezierCurveTo(x1 - (x1 - x0) * 0.25, y + side * (h - 0.22 * sp), x0 + (x1 - x0) * 0.25, y + side * (h - 0.22 * sp), x0, y);
        c.fill();
      }
    }
  }
  function drawFlag(c, sx, ye, up, sp) {
    const k = up ? 1 : -1;
    c.beginPath(); c.moveTo(sx, ye);
    c.bezierCurveTo(sx + 0.1 * sp, ye + k * 0.9 * sp, sx + 1.25 * sp, ye + k * 1.3 * sp, sx + 0.85 * sp, ye + k * 2.9 * sp);
    c.bezierCurveTo(sx + 1.0 * sp, ye + k * 1.7 * sp, sx + 0.25 * sp, ye + k * 1.45 * sp, sx, ye + k * 1.25 * sp);
    c.fill();
  }
  function drawRest(c, x, y0, e, sp) {
    const m = y0 + 2 * sp;
    c.save(); c.translate(x, m); c.scale(sp, sp); c.lineCap = 'round'; c.lineJoin = 'round';
    if (e.base >= 4) c.fillRect(-0.6, -1, 1.2, 0.5);
    else if (e.base >= 2) c.fillRect(-0.6, -0.5, 1.2, 0.5);
    else if (e.base >= 1 && STY.oldRest) {
      // 옛 모양 4분쉼표: 8분쉼표를 좌우로 뒤집은 꼴(옛 찬송가 악보)
      c.scale(-1, 1); c.lineWidth = 0.15 * STY.bold;
      c.beginPath(); c.moveTo(0.45, -0.75); c.lineTo(-0.15, 1.25); c.stroke();
      c.beginPath(); c.arc(-0.3, -0.7, 0.26, 0, 7); c.fill();
      c.beginPath(); c.moveTo(-0.3, -0.55); c.quadraticCurveTo(0.1, -0.4, 0.45, -0.78); c.stroke();
      c.scale(-1, 1);
    }
    else if (e.base >= 1) {
      c.lineWidth = 0.3 * STY.bold; c.beginPath(); c.moveTo(-0.25, -1.5); c.lineTo(0.4, -0.65); c.lineTo(-0.25, 0.15); c.lineTo(0.4, 0.95); c.quadraticCurveTo(-0.45, 0.65, -0.05, 1.5); c.stroke();
    } else {
      const n = e.base === 0.5 ? 1 : e.base === 0.25 ? 2 : 3;
      c.lineWidth = 0.13 * STY.bold;
      c.beginPath(); c.moveTo(0.45 + 0.0, -0.75); c.lineTo(-0.15 - 0.35 * (n - 1), 1.25 + 0.0); c.stroke();
      for (let k = 0; k < n; k++) {
        const dx = -0.35 * k, dy = 0.95 * k;
        c.beginPath(); c.arc(-0.3 + dx, -0.7 + dy, 0.24, 0, 7); c.fill();
        c.beginPath(); c.moveTo(-0.3 + dx, -0.55 + dy); c.quadraticCurveTo(0.1 + dx, -0.4 + dy, 0.45 + dx, -0.78 + dy); c.stroke();
      }
    }
    for (let k = 0; k < e.dots; k++) { c.beginPath(); c.arc(1.0 + 0.5 * k, -0.5, 0.2, 0, 7); c.fill(); }
    c.restore();
  }
  // 빔: 첫 음과 끝 음의 기둥 끝을 잇되 기울기를 누르고, 모든 기둥이 넉넉히 길게 올린다(내린다)
  function drawBeam(c, beam, all, sp, Y, top) {
    const qs = beam.list.map(e => all.find(q => q.e === e)).filter(Boolean);
    if (qs.length < 2) return;
    const up = beam.up, k = up ? -1 : 1;
    const sxOf = q => q.hx + (up ? 0.58 : -0.58) * sp;
    const tipOf = q => { const ss = q.e.heads.map(h => Y(h.s)); return up ? Math.min(...ss) : Math.max(...ss); };
    const rootOf = q => { const ss = q.e.heads.map(h => Y(h.s)); return up ? Math.max(...ss) : Math.min(...ss); };
    const a = qs[0], z = qs[qs.length - 1], xa = sxOf(a), xz = sxOf(z);
    let ya = tipOf(a) + k * 3.3 * sp, yz = tipOf(z) + k * 3.3 * sp;
    const slope = Math.max(-0.5 * sp, Math.min(0.5 * sp, (yz - ya) * 0.5));
    const lineAt = (x, base) => base + slope * (x - xa) / Math.max(1, xz - xa);
    // 가장 짧은 기둥도 2.6칸은 되게 빔 전체를 옮긴다
    let base = (ya + yz) / 2 - slope / 2;
    for (const q of qs) { const need = tipOf(q) + k * 2.6 * sp, at = lineAt(sxOf(q), base); if (up ? at > need : at < need) base += need - at; }
    const mid = Y(top - 4);
    for (const q of qs) { const at = lineAt(sxOf(q), base); if (up ? at > mid : at < mid) { base += mid - at; } }
    const T = 0.48 * sp, G = 0.75 * sp;
    for (const q of qs) {
      const sx = sxOf(q), ye = lineAt(sx, base), yr = rootOf(q);
      c.fillRect(sx - 0.06 * sp * STY.bold, Math.min(ye, yr), 0.12 * sp * STY.bold, Math.abs(yr - ye));
    }
    const levels = q => (q.e.base === 0.5 ? 1 : q.e.base === 0.25 ? 2 : 3);
    const bar = (x0, x1, lv) => {
      const off = -k * lv * G;
      c.beginPath();
      c.moveTo(x0 - 0.06 * sp, lineAt(x0, base) + off); c.lineTo(x1 + 0.06 * sp, lineAt(x1, base) + off);
      c.lineTo(x1 + 0.06 * sp, lineAt(x1, base) + off - k * T); c.lineTo(x0 - 0.06 * sp, lineAt(x0, base) + off - k * T);
      c.fill();
    };
    bar(xa, xz, 0);
    for (let lv = 1; lv < 3; lv++) {
      for (let i = 0; i < qs.length; i++) {
        if (levels(qs[i]) <= lv) continue;
        let j = i;
        while (j + 1 < qs.length && levels(qs[j + 1]) > lv) j++;
        if (j > i) bar(sxOf(qs[i]), sxOf(qs[j]), lv);
        else { const sx = sxOf(qs[i]), dir = i === 0 ? 1 : -1; bar(Math.min(sx, sx + dir * 1.1 * sp), Math.max(sx, sx + dir * 1.1 * sp), lv); }
        i = j;
      }
    }
  }

  const SheetEngrave = { build, plan, render, apply, setKey, heads, spots, pageKey, shape, align };
  if (typeof module !== 'undefined' && module.exports) module.exports = SheetEngrave;
  else root.SheetEngrave = SheetEngrave;
})(typeof self !== 'undefined' ? self : this);
