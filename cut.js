/* 악보 오려 쓰기: 엔진(omr.js)이 찾은 오선·마디줄 자리로 악보 그림을 오려 16:9 화면 장으로 다시 앉힌다.
   음높이·길이 인식 결과는 쓰지 않는다. 화면에 나가는 악보는 원본 그림 그대로이고, 가사는 새로 쓴 글자로 넣는다.
   브라우저에서는 전역 SheetCut, Node에서는 require('./cut.js'). DOM을 쓰지 않는다.

   read(A, OMR, score) 엔진의 analyze 결과에서 단(오선)·마디·가사 줄·가사 글자 자리·오선 위 글자를 읽는다.
                  score(recognize 결과)를 주면 붙임줄로 이어 받는 음표의 자리도 읽는다
   draft(model,o) 읽어 낸 가사 글자(덩이마다 blob.text)로 가사 대본의 초안을 짠다. 줄은 구절 끝에서 나눈다
   planScript(model, o) 가사 대본대로 짠다: 대본의 줄마다 악보에서 그 줄이 적힌 자리를 찾아 오리고, 대본의 글자를 새로 써 넣는다
   plan(model, o) 가사 글 없이 넣을 마디들을 가로에 맞춰 줄과 장으로 짠다(원본 가사 그림 그대로). 초안을 짤 때도 쓴다
   place(...)     장 안에서 줄마다 놓이는 자리를 돌려준다(사람이 옮긴 만큼을 더해서)
   render(...)    장 하나를 1920×1080 RGBA(투명 바탕, 검은 획과 흰 테두리 또는 그 반대)로 그린다

   줄의 모양 규칙
    - 음자리표와 조표는 장마다 첫 줄에만 둔다(첫 줄이 단 중간에서 시작하면 그 단의 것을 앞에 붙인다)
    - 줄이 마디 경계에서 바뀌면 윗줄 끝과 아랫줄 처음을 모두 세로줄로 닫는다
    - 줄이 마디 중간에서 바뀌면 오선만 끊는다 */
(function (root) {
  'use strict';

  const OUT_W = 1920, OUT_H = 1080;
  const CONTENT_TOP = 196;      // 악보가 시작하는 높이. 그 위(높이의 16.7%)는 제목 자리
  const MARGIN_X = 44, MARGIN_BOTTOM = 70;
  const MAX_SCALE = 3.4;        // 엔진 좌표(오선 간격 16) 기준 최대 확대

  /* ---------- 1. 악보 구조 읽기 ---------- */

  // 가로 범위 [x0,x1]에서 줄마다 잉크가 있는지(skip에 표시된 화소는 없는 것으로 친다)
  function rowsWithInk(bin, W, y0, y1, x0, x1, skip) {
    const out = new Uint8Array(Math.max(0, y1 - y0 + 1));
    for (let y = y0; y <= y1; y++) {
      const o = y * W;
      for (let x = x0; x <= x1; x++) if (bin[o + x] && !(skip && skip[o + x])) { out[y - y0] = 1; break; }
    }
    return out;
  }
  // 잉크가 있는 줄 묶음(빈 줄이 minGap개 이상이면 갈라진다)
  function clusters(has, y0, minGap) {
    const out = [];
    let a = -1, gap = 0;
    for (let i = 0; i <= has.length; i++) {
      const on = i < has.length && has[i];
      if (on) { if (a < 0) a = i; gap = 0; }
      else if (a >= 0 && (++gap >= minGap || i === has.length)) { out.push([y0 + a, y0 + i - gap]); a = -1; gap = 0; }
    }
    return out;
  }
  // 글자 한 자의 폭: 덩이 너비들이 그 폭의 정수 배에 가장 잘 맞는 값
  function glyphPitch(widths, rowH) {
    let best = 0.87 * rowH, cost = Infinity;
    if (widths.length < 4) return best;
    for (let em = 0.6 * rowH; em <= 1.2 * rowH; em += 0.5) {
      let c = 0;
      for (const w of widths) { const u = (w + 0.1 * em) / em; c += Math.abs(u - Math.max(1, Math.round(u))); }
      if (c < cost - 1e-9) { cost = c; best = em; }
    }
    return best;
  }

  function read(A, OMR, score) {
    const SP = OMR.SP, { W, H } = A, bin = A.P.bin, g0 = A.P.g0;
    const per = A.per.slice().sort((a, b) => a.st.top - b.st.top);
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const minGap = Math.max(2, Math.round(0.3 * SP));

    // 밝기 기준: 가장 짙은 잉크(하위 1%)와 바탕(60%)
    const hist = new Uint32Array(256);
    for (let i = 0; i < g0.length; i += 3) hist[g0[i]]++;
    const total = Math.ceil(g0.length / 3);
    let acc = 0, black = 0, white = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { black = v; break; } }
    acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.6) { white = v; break; } }

    const cc = OMR.components(bin, W, H, 0, 0, W - 1, H - 1);
    // 떠 있는 덩어리가 호(붙임줄·이음줄)이거나 음표인지
    const isArc = c => { const w = c.x1 - c.x0 + 1; return w >= 1.3 * SP && c.area / w <= 0.4 * SP && c.y1 - c.y0 + 1 <= 1.6 * SP; };
    const isNote = (c, S) => {
      // 덧줄 없이 오선 밖에 뜬 음표(엔진이 가사 글자의 동그라미·세로획을 음표로 본 것)는 빼고 본다
      const stems = (S.stems || []).filter(m => !m.ghost), wholes = (S.wholes || []).filter(w => !w.ghost);
      return stems.some(m => m.v.x >= c.x0 - 2 && m.v.x <= c.x1 + 2 && m.v.y1 >= c.y0 && m.v.y0 <= c.y1)
        || stems.some(m => m.heads.some(hd => hd.x >= c.x0 - 2 && hd.x <= c.x1 + 2 && hd.y >= c.y0 - 2 && hd.y <= c.y1 + 2))
        || wholes.some(wn => wn.x >= c.x0 - 2 && wn.x <= c.x1 + 2 && wn.y >= c.y0 - 2 && wn.y <= c.y1 + 2);
    };

    // 아래쪽: 오선 밑에서 글자일 수 있는 잉크만 골라 줄 묶음을 찾는다. 오선에 이어진 덩어리(낮은 음표와 그 기둥),
    // 음표·호·긴 줄(다음 단의 도돌이 묶음표)은 글자가 아니다. 낮은 음표가 가사 높이까지 내려와도 가사 줄이 따로 잡힌다
    const note = new Uint8Array(W * H);           // 가사 줄 높이에 걸친, 글자가 아닌 잉크
    const lower = per.map((S, i) => {
      const st = S.st, next = per[i + 1];
      const x0 = clamp(Math.round(st.xL - 0.5 * SP), 0, W - 1), x1 = clamp(Math.round(st.xR + 0.5 * SP), 0, W - 1);
      const top = Math.round(st.top), bottom = Math.round(st.bottom);
      const dnLimit = clamp(Math.round(next ? next.st.top - 0.5 * SP : bottom + 13 * SP), 0, H - 1);
      const kinds = new Map();                    // 덩어리마다 0 음표 쪽, 1 글자, 2 호(글자의 가로획일 수도 있다)
      const kindOf = id => {
        let k = kinds.get(id);
        if (k === undefined) {
          const c = cc.comps[id], w = c.x1 - c.x0 + 1;
          k = c.y0 <= bottom + 0.2 * SP || (next && c.y1 >= next.st.top - 0.2 * SP) || isNote(c, S) || (next && isNote(c, next))
            || (w >= 5 * SP && c.area / w <= 0.4 * SP) ? 0 : isArc(c) ? 2 : 1;
          kinds.set(id, k);
        }
        return k;
      };
      // 음표 쪽 덩어리라도 아래로 내린 기둥의 끝보다 한참 아래까지 늘어진 잉크는, 기둥이나 깃발 끝에 닿은 가사 글자다.
      // 그 덩어리의 기둥 끝 조금 아래(tailOf)부터는 글자로 센다. 그런 덩어리가 아니면 Infinity
      const tails = new Map();
      const tailOf = id => {
        let t = tails.get(id);
        if (t === undefined) {
          const c = cc.comps[id];
          t = Infinity;
          if (c.y0 <= bottom + 0.2 * SP && c.y1 > bottom + 2 * SP) {
            let e = -1;
            // 아래로 내린 기둥만 본다(머리가 기둥 위쪽 끝에 있는 것). 위로 올린 기둥의 낮은 음표는 머리와 붙임줄이 가사 줄까지 내려와도 음표다
            for (const m of S.stems || []) if (m.v.x >= c.x0 - 2 && m.v.x <= c.x1 + 2 && m.v.y0 <= c.y1 && m.v.y1 >= c.y0 && m.heads.length && m.heads.every(hd => hd.y < m.v.y1 - SP)) e = Math.max(e, m.v.y1);
            // 기둥 끝 아래의 잉크가 글자만 해야 한다(너비 한 칸·높이 두 칸 남짓 넘게). 기둥이나 깃발의 끝 토막은 그대로 음표 쪽이다
            const cut = Math.ceil(e + 0.4 * SP);
            // 이음목(기둥 끝에서 글자 머리로 넘어가는 줄)은 가늘다. 빔이나 깃발 끝이 넓게 걸친 것은 글자가 아니다
            if (e >= 0 && c.y1 - cut >= 2.2 * SP) {
              let xa = Infinity, xb = -1, neck = 0;
              for (let y = cut; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (cc.lab[y * W + x] === id) { if (x < xa) xa = x; if (x > xb) xb = x; if (y < cut + 2) neck++; }
              if (xb - xa + 1 >= SP && neck <= SP) t = cut - 1;
            }
          }
          tails.set(id, t);
        }
        return t;
      };
      // 줄마다 글자 잉크가 있는 칸 수(가로를 4칸 폭으로 나눈 칸)
      const win = 4 * SP, wide = new Uint8Array(dnLimit - bottom + 1), seen = new Uint8Array(Math.ceil((x1 - x0 + 1) / win)), arcs = new Set();
      for (let y = bottom; y <= dnLimit; y++) {
        const o = y * W;
        seen.fill(0);
        for (let x = x0; x <= x1; x++) {
          const id = cc.lab[o + x];
          if (!id) continue;
          const k = kindOf(id);
          if (k === 1 || (k === 0 && y > tailOf(id))) { const b = Math.floor((x - x0) / win); if (!seen[b]) { seen[b] = 1; wide[y - bottom]++; } }
          else if (k === 0) note[o + x] = 1; else arcs.add(id);
        }
      }
      const any = clusters(rowsWithInk(bin, W, bottom, dnLimit, x0, x1), bottom, minGap);
      return { S, st, top, bottom, x0, x1, dnLimit, wide, arcs, any, kindOf, tailOf, found: clusters(wide, bottom, minGap) };
    });
    // 가사 한 줄의 높이(어림): 글자 줄답게 생긴 묶음 높이의 가운데 값
    const tall = [];
    for (const q of lower) for (const c of q.found) { const h = c[1] - c[0] + 1; if (h >= 1.5 * SP && h <= 3.5 * SP) tall.push(h); }
    tall.sort((a, b) => a - b);
    const rowGuess = tall.length ? tall[tall.length >> 1] : 2.5 * SP;

    // 그 묶음 가운데 오선 밑으로 고르게 이어지는 줄들이 가사다(1절·2절이 줄마다).
    // 멀리 떨어진 줄(다음 단의 코드 이름, 쪽 아래 글)은 가사가 아니다
    const systems = lower.map((q, i) => {
      const { S, st, top, bottom, x0, x1, dnLimit, wide } = q, next = per[i + 1];
      const letters = y => { const o = y * W; for (let x = x0; x <= x1; x++) { const id = cc.lab[o + x]; if (id && !note[o + x] && (q.kindOf(id) === 1 || (q.kindOf(id) === 0 && y > q.tailOf(id)))) return true; } return false; };
      // 두 줄이 옆에 적힌 글(가사 줄 사이 높이의 지시문) 때문에 한 묶음이 됐으면, 가운데쯤에서 글자가 드문 줄들을 찾아 가른다.
      // 그 줄들의 한가운데를 가로지르는 덩어리는 가사가 아니므로 지운다
      const found = [];
      for (const c of q.found) {
        const h = c[1] - c[0] + 1, n = h >= 1.7 * rowGuess ? Math.max(2, Math.round(h / (1.15 * rowGuess))) : 1;
        let a = c[0], peak = 0;
        for (let y = c[0]; y <= c[1]; y++) peak = Math.max(peak, wide[y - bottom]);
        const sparse = y => wide[y - bottom] <= 0.4 * peak;
        for (let k = 1; k < n; k++) {
          const mid = Math.round(c[0] + k * h / n), reach = Math.round(0.35 * rowGuess);
          let at = -1;
          for (let d = 0; d <= reach && at < 0; d++) for (const y of [mid - d, mid + d]) if (y > a && y < c[1] && sparse(y)) { at = y; break; }
          if (at < 0) continue;
          // 틈은 거의 빈 행까지만 넓힌다: 짧은 2절 줄(로 돌아 와서)은 글자가 성겨도 줄이다
          // (마지막 단 밑은 주석·저작권 글이 붙기 쉬워 예전대로 성긴 행을 모두 틈으로 본다)
          // 가르는 자리 둘레에 완전히 빈 행이 두 줄 이어진 곳이 있을 때만 그렇게 한다(글자가 커서 두 줄 높이로 보이는 한 줄은 예전대로)
          const near0 = y => wide[y - bottom] <= Math.max(1, 0.1 * peak);
          let gapRow = false;
          for (let y = Math.max(a + 1, mid - reach); y < Math.min(c[1] - 1, mid + reach) && !gapRow; y++) gapRow = wide[y - bottom] === 0 && wide[y + 1 - bottom] === 0;
          const empty = y => !next || !gapRow || near0(y);
          let lo = at, hi = at;
          while (lo - 1 > a && sparse(lo - 1) && (empty(lo - 1) || lo - 1 >= mid)) lo--;
          while (hi + 1 < c[1] && sparse(hi + 1) && (empty(hi + 1) || hi + 1 <= mid)) hi++;
          const gone = new Set(), touch = new Set(), half = (lo + hi) / 2;
          for (let y = lo; y <= hi; y++) for (let x = x0; x <= x1; x++) {
            const id = cc.lab[y * W + x];
            if (!id || touch.has(id) || q.kindOf(id) !== 1) continue;
            touch.add(id);
            if (cc.comps[id].y0 <= half - 2 && cc.comps[id].y1 >= half + 2) gone.add(id);
          }
          // 그런 덩어리 곁에서 이 줄들에 닿은 것(같은 글의 괄호 같은 조각)도 함께 지운다
          const spans = [...gone].map(id => cc.comps[id]);
          for (const id of touch) { const m = cc.comps[id], cx = (m.x0 + m.x1) / 2; if (spans.some(g => cx >= g.x0 - rowGuess && cx <= g.x1 + rowGuess)) gone.add(id); }
          for (const id of gone) { const m = cc.comps[id]; for (let y = m.y0; y <= m.y1; y++) for (let x = m.x0; x <= m.x1; x++) if (cc.lab[y * W + x] === id) note[y * W + x] = 1; }
          let e = lo - 1, b = hi + 1;
          while (e + 1 <= hi && letters(e + 1)) e++;
          while (b - 1 > e && letters(b - 1)) b--;
          found.push([a, e]); a = b;
        }
        found.push([a, c[1]]);
      }
      const first = found.find(c => c[1] - c[0] + 1 >= Math.max(1.2 * SP, 0.7 * rowGuess));
      const staffBottom = q.any.length ? (first ? Math.min(first[0] - 1, q.any[0][1]) : q.any[0][1]) : bottom;
      const rows = [];
      let end = staffBottom;
      for (const c of found) {
        if (next && next.st.top - c[1] <= 2 * SP) break;                // 다음 단의 오선 바로 위(코드 이름, 묶음표 숫자)
        if (!rows.length && c[1] - c[0] + 1 < Math.max(1.2 * SP, 0.7 * rowGuess)) continue;   // 가사 줄이 되기에는 낮은 것(조각, 'Fine' 같은 작은 글)
        if (c[0] - end > (rows.length ? 2.2 : 6) * SP) break;
        // 첫 가사 줄보다 훨씬 낮은 줄은 다음 절이 아니라 작은 글이다(맨 밑의 저작권 글, 덧붙인 풀이)
        if (rows.length && c[1] - c[0] + 1 < 0.6 * (rows[0][1] - rows[0][0] + 1)) break;
        rows.push(c.slice()); end = c[1];
      }
      if (next && rows.length) {
        const head = found.find(c => next.st.top - c[1] <= 2 * SP), nextTop = head ? head[0] : next.st.top;
        const last = rows[rows.length - 1], prev = rows[rows.length - 2], h = last[1] - last[0] + 1;
        const nearNext = nextTop - last[1] <= 3.3 * SP && h <= 2.8 * SP;
        // 윗줄에 바짝 붙은 같은 높이의 줄은 다음 절의 가사다
        const stacked = prev && last[0] - prev[1] <= SP && Math.abs(h - (prev[1] - prev[0] + 1)) <= 0.25 * h;
        if (nearNext && !stacked && (prev || last[0] - staffBottom > nextTop - last[1])) rows.pop();
      }
      // 호: 가사 줄 안에 든 짧은 것은 글자의 가로획이나 붙임표이므로 제 줄에 넣고, 나머지(붙임줄)는 가사 줄에 걸쳐도 글자로 치지 않는다
      for (const id of q.arcs) {
        const c = cc.comps[id], cy = (c.y0 + c.y1) / 2;
        const k = c.x1 - c.x0 + 1 <= 1.2 * rowGuess ? rows.findIndex(r => cy >= r[0] && cy <= r[1]) : -1;
        if (k < 0) { for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (cc.lab[y * W + x] === id) note[y * W + x] = 1; continue; }
        const r = rows[k];
        r[0] = Math.max(Math.min(r[0], c.y0), k ? rows[k - 1][1] + 1 : staffBottom + 1);
        r[1] = Math.min(Math.max(r[1], c.y1), k + 1 < rows.length ? rows[k + 1][0] - 1 : dnLimit);
      }
      // 붙임줄·이음줄이 글자 머리에 닿으면 그 글자가 오선에 이어진 덩어리에 묻혀 음표 쪽으로 지워진다(갈—때의 때).
      // 가사 줄 높이에서 윗부분을 빼고 덩어리를 다시 나누어, 음표 쪽으로 친 잉크 가운데 글자만 한 덩어리를 되살린다(기둥처럼 가는 것, 음표에 걸린 것은 빼고)
      for (const r of rows) {
        const h = r[1] - r[0] + 1, ya = r[0] + Math.round(0.2 * h);
        let marked = false;
        for (let y = ya; y <= r[1] && !marked; y++) for (let x = x0; x <= x1; x++) if (note[y * W + x] && bin[y * W + x]) { marked = true; break; }
        if (!marked) continue;
        const sub = OMR.components(bin, W, H, x0, ya, x1, r[1]);
        for (const c of sub.comps.slice(1)) {
          if (c.h < 0.4 * h || c.w <= 0.3 * SP || c.w > 1.6 * rowGuess || isNote(c, S) || (next && isNote(c, next))) continue;
          let hit = false;
          for (let y = c.y0; y <= c.y1 && !hit; y++) for (let x = c.x0; x <= c.x1; x++) if (sub.lab[y * W + x] === c.id && note[y * W + x]) { hit = true; break; }
          if (!hit) continue;
          for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (sub.lab[y * W + x] === c.id) note[y * W + x] = 0;
          for (let y = r[0]; y < ya; y++) for (let x = c.x0; x <= c.x1; x++) note[y * W + x] = 0;
        }
      }
      return { S, st, top, bottom, staffBottom, rows, xL: x0, xR: x1 };
    });

    // 위쪽: 오선과 이어지지 않고 떠 있는 덩어리 가운데 음표(덧줄 위의 음)·호가 아닌 것은 글자다(코드 이름, 마디 번호 등)
    // text: 코드 이름을 끄면 가리는 글자. mark: 그 가운데 언제나 지우는 것(글 상자, 도돌이 묶음표)
    const text = new Uint8Array(W * H), mark = new Uint8Array(W * H);
    systems.forEach((s, i) => {
      const prev = systems[i - 1];
      const upLimit = clamp(prev ? (prev.rows.length ? prev.rows[prev.rows.length - 1][1] : prev.staffBottom) + 2 : Math.round(s.top - 7 * SP), 0, H - 1);
      const ids = new Set();
      for (let y = upLimit; y < s.top; y++) { const o = y * W; for (let x = s.xL; x <= s.xR; x++) if (cc.lab[o + x]) ids.add(cc.lab[o + x]); }
      const chordBoxes = [];
      for (const id of ids) {
        const c = cc.comps[id];
        if (c.y1 >= s.top - 0.2 * SP || c.y0 < upLimit) continue;                       // 오선에 닿았거나 구역 밖
        if (isArc(c) || isNote(c, s.S)) continue;
        for (let y = c.y0; y <= c.y1; y++) { const o = y * W; for (let x = c.x0; x <= c.x1; x++) if (cc.lab[o + x] === id) text[o + x] = 1; }
        // 오선 가까이의 글자 줄이 코드 이름이다(제목·작곡자는 더 멀다)
        if (s.top - c.y1 <= 4.6 * SP) chordBoxes.push([c.x0, c.x1, c.y0]);
      }
      // 오선 위의 가늘고 긴 가로줄들. 둘이 위아래로 마주 보면 글 상자('절·후렴' 표시의 네모)이므로 그 안을 지운다(줄을 다시 짜면 자리가 맞지 않는다)
      // 가늘다의 기준은 오선 줄의 굵기에 견준다(작은 그림을 키우면 줄이 모두 굵어진다)
      const widths = [];
      for (let x = s.xL + Math.round(4 * SP); x < s.xR; x += Math.round(3 * SP)) {
        let n = 0;
        for (let y = s.top; y >= 0 && bin[y * W + x]; y--) n++;
        for (let y = s.top + 1; y < H && bin[y * W + x]; y++) n++;
        if (n && n < SP) widths.push(n);
      }
      widths.sort((p, q) => p - q);
      const lines = [], minLen = 2.5 * SP, thick = Math.max(Math.ceil(0.3 * SP), Math.round(1.6 * (widths[widths.length >> 1] || 0)));
      const fine = (y, a, b) => {
        let ok = 0, all = 0;
        for (let x = a; x <= b; x += 3) {
          let n = 1;
          for (let q = y - 1; q >= 0 && bin[q * W + x]; q--) n++;
          for (let q = y + 1; q < H && bin[q * W + x]; q++) n++;
          all++; if (n <= thick) ok++;
        }
        return ok >= 0.7 * all;
      };
      for (let y = upLimit; y < s.top - 0.5 * SP; y++) {
        let a = -1;
        for (let x = s.xL; x <= s.xR + 1; x++) {
          const on = x <= s.xR && bin[y * W + x];
          if (on) { if (a < 0) a = x; continue; }
          if (a >= 0 && x - a >= minLen && fine(y, a, x - 1)) {
            // 기울거나 거친 그림에서는 한 줄이 몇 줄에 걸쳐 토막으로 잡히므로, 가까운 높이에서 가로로 겹치면 같은 줄로 본다
            const b = x - 1, old = lines.find(l => y - l.y1 <= 0.25 * SP && l.a <= b && l.b >= a);
            if (old) { old.y1 = y; old.a = Math.min(old.a, a); old.b = Math.max(old.b, b); } else lines.push({ y0: y, y1: y, a, b });
          }
          a = -1;
        }
      }
      for (let i = 0; i < lines.length; i++) for (let j = lines.length - 1; j > i; j--) {
        const t = lines[i], u = lines[j];
        if (u.y0 - t.y1 > 0.25 * SP || t.y0 - u.y1 > 0.25 * SP || u.a > t.b || u.b < t.a) continue;
        t.a = Math.min(t.a, u.a); t.b = Math.max(t.b, u.b); t.y0 = Math.min(t.y0, u.y0); t.y1 = Math.max(t.y1, u.y1);
        lines.splice(j, 1); j = lines.length;
      }
      for (const t of lines) for (const u of lines) {
        const gap = u.y0 - t.y1, both = Math.min(t.b, u.b) - Math.max(t.a, u.a) + 1;
        if (gap < 1.2 * SP || gap > 4 * SP || both < 0.8 * Math.min(t.b - t.a + 1, u.b - u.a + 1)) continue;
        const xa = Math.max(s.xL, Math.round(Math.min(t.a, u.a) - 0.5 * SP)), xb = Math.min(s.xR, Math.round(Math.max(t.b, u.b) + 0.5 * SP));
        for (let y = t.y0 - 1; y <= u.y1 + 1; y++) for (let x = xa; x <= xb; x++) if (bin[y * W + x]) text[y * W + x] = mark[y * W + x] = 1;
        t.box = u.box = true;
      }
      // 네모의 변이 아닌 긴 가로줄은 도돌이 묶음표(1. 2.)의 줄일 수 있다
      s.volta = lines.filter(l => !l.box && l.b - l.a + 1 >= 3 * SP);
      s.upLimit = upLimit; s.chordBoxes = chordBoxes; s.hasChords = chordBoxes.length > 0;
    });

    // 첫 가사 줄에서 글자가 있는 열과 쉼표 자리: 가사를 받지 않았을 때 줄을 가사가 끊기는 곳에서 나누는 데 쓴다
    for (const s of systems) {
      s.lyrCol = null;
      if (s.rows.length) {
        s.lyrCol = new Uint8Array(s.xR - s.xL + 1);
        for (let y = s.rows[0][0]; y <= s.rows[0][1]; y++) { const o = y * W; for (let x = s.xL; x <= s.xR; x++) if (bin[o + x] && !note[o + x]) s.lyrCol[x - s.xL] = 1; }
      }
      s.rests = (s.S.rests || []).map(r => [r.c.x0, r.c.x1]);
    }

    // 가사 글자 자리: 가사 줄마다 가까이 붙은 잉크를 한 덩이로 묶고, 덩이 너비로 글자 수를 센다.
    // 낮고 짧은 덩이(붙임표, 늘임표)는 글자가 아니다
    const heights = [];
    for (const s of systems) for (const r of s.rows) heights.push(r[1] - r[0] + 1);
    heights.sort((a, b) => a - b);
    const rowH = heights.length ? heights[heights.length >> 1] : 2.6 * SP;
    const join = Math.max(2, Math.round(0.2 * rowH)), widths = [];
    for (const s of systems) {
      s.blobs = s.rows.map(r => {
        const cols = [];                          // 열마다 잉크의 위아래 끝
        for (let x = s.xL; x <= s.xR; x++) {
          let y0 = -1, y1 = -1;
          for (let y = r[0]; y <= r[1]; y++) if (bin[y * W + x] && !note[y * W + x]) { if (y0 < 0) y0 = y; y1 = y; }
          cols.push(y0 < 0 ? null : [y0, y1]);
        }
        const grow = (a, b) => { const g = { a, b, y0: Infinity, y1: -1 }; for (let x = a; x <= b; x++) { const c = cols[x - s.xL]; if (c) { g.y0 = Math.min(g.y0, c[0]); g.y1 = Math.max(g.y1, c[1]); } } return g; };
        const joined = [];
        let cur = null;
        for (let x = s.xL; x <= s.xR; x++) {
          if (!cols[x - s.xL]) continue;
          if (cur && x - cur.b <= join) cur.b = x; else { cur = { a: x, b: x }; joined.push(cur); }
        }
        // 글자에 바짝 붙은 붙임표는 떼어 낸다: 덩이 안에서 낮은 잉크만 끊김 없이 길게 이어지는 부분(글자 사이에 낀 것도)
        const out = [], low = 0.3 * rowH;
        for (const j of joined) {
          const dashes = [];
          // 붙임표: 두께와 높이가 고른 낮은 가로획이 끊김 없이 이어지고, 줄 가운데 높이에 있다(ㄴ의 바닥 획이나 ㄱ의 윗획은 높이가 고르지 않거나 줄의 아래위에 있다)
          const flat = Math.max(2, 0.07 * rowH), slim = 0.22 * rowH, tall = r[1] - r[0] + 1;
          for (let x = j.a; x <= j.b; x++) {
            const c = cols[x - s.xL];
            if (!c || c[1] - c[0] + 1 > slim) continue;
            let t0 = c[0], t1 = c[0], b0 = c[1], b1 = c[1], end = x;
            for (let q = x + 1; q <= j.b; q++) {
              const d = cols[q - s.xL];
              if (!d || d[1] - d[0] + 1 > slim || Math.max(t1, d[0]) - Math.min(t0, d[0]) > flat || Math.max(b1, d[1]) - Math.min(b0, d[1]) > flat) break;
              t0 = Math.min(t0, d[0]); t1 = Math.max(t1, d[0]); b0 = Math.min(b0, d[1]); b1 = Math.max(b1, d[1]); end = q;
            }
            const mid = (t0 + b1) / 2 - r[0];
            // 반 길이 토막도 씨앗으로 둔다(조금 기운 붙임표는 고른 정도가 끊겨 두 토막이 된다). 아래에서 이어 붙인 뒤 길이를 다시 잰다
            if (end - x + 1 >= 0.5 * low && mid >= 0.36 * tall && mid <= 0.6 * tall) dashes.push([x, end]);
            x = end;
          }
          // 흐린 작은 그림의 붙임표는 두께가 고르지 않아(가운데가 잘록하거나 끝이 가늘다) 위에서 한 토막만 잡힌다.
          // 잡은 토막 양옆으로, 붙임표만큼 얇고 그 높이 띠 안에 든 열을 이어 붙인다. 그보다 두꺼운 열(글자의 획, ㅏ의 짧은 가로획)에서 멈춘다
          dashes.forEach((d, k) => {
            let t0 = Infinity, b1 = -1;
            const hs = [];
            for (let x = d[0]; x <= d[1]; x++) { const c = cols[x - s.xL]; t0 = Math.min(t0, c[0]); b1 = Math.max(b1, c[1]); hs.push(c[1] - c[0] + 1); }
            hs.sort((p, q) => p - q);
            const thick = hs[hs.length >> 1] + 1;
            const fits = x => { const c = cols[x - s.xL]; return !!c && c[1] - c[0] + 1 <= thick && c[0] >= t0 - flat && c[1] <= b1 + flat; };
            const lo = k ? dashes[k - 1][1] + 1 : j.a, hi = k + 1 < dashes.length ? dashes[k + 1][0] - 1 : j.b;
            while (d[0] - 1 >= lo && fits(d[0] - 1)) d[0]--;
            while (d[1] + 1 <= hi && fits(d[1] + 1)) d[1]++;
          });
          for (let k = dashes.length - 1; k > 0; k--) if (dashes[k][0] <= dashes[k - 1][1] + 1) { dashes[k - 1][1] = Math.max(dashes[k - 1][1], dashes[k][1]); dashes.splice(k, 1); }
          for (let k = dashes.length - 1; k >= 0; k--) if (dashes[k][1] - dashes[k][0] + 1 < low) dashes.splice(k, 1);
          // 붙임표 바로 뒤에 글자 하나가 못 되는 좁은 조각이 틈 없이 붙어 있으면 붙임표가 아니라 글자의 획이다
          // (나·니에서 ㄴ의 바닥 획 뒤에 세로 모음이 붙은 꼴). 그런 것은 떼어 내지 않는다. 다만 획이 되기에 낮은 조각(붙임표의 가는 끝)은 붙임표에 넣는다
          for (let k = dashes.length - 1; k >= 0; k--) {
            const stop = k + 1 < dashes.length ? dashes[k + 1][0] - 1 : j.b, from = dashes[k][1] + 1;
            let to = stop;
            while (to >= from && !cols[to - s.xL]) to--;
            if (!(from <= to && cols[from - s.xL] && to - from + 1 < 0.5 * rowH)) continue;
            let y0 = Infinity, y1 = -1;
            for (let x = from; x <= to; x++) { const c = cols[x - s.xL]; if (c) { y0 = Math.min(y0, c[0]); y1 = Math.max(y1, c[1]); } }
            if (y1 - y0 + 1 >= 0.3 * tall) dashes.splice(k, 1); else dashes[k][1] = to;
          }
          const whole = dashes.length === 1 && dashes[0][0] === j.a && dashes[0][1] === j.b;
          let a = j.a;
          for (const d of whole ? [] : dashes) {
            let e = d[0] - 1;
            while (e >= a && !cols[e - s.xL]) e--;
            if (e - a + 1 >= 0.4 * rowH) out.push(grow(a, e)); else if (e >= a) { d[0] = a; }
            out.push(grow(d[0], d[1]));
            a = d[1] + 1;
            while (a <= j.b && !cols[a - s.xL]) a++;
          }
          if (a <= j.b) {
            const p = out[out.length - 1];
            if (!whole && dashes.length && j.b - a + 1 < 0.4 * rowH && p) { p.b = j.b; const g = grow(p.a, p.b); p.y0 = g.y0; p.y1 = g.y1; } else out.push(grow(a, j.b));
          }
        }
        for (const b of out) {
          const w = b.b - b.a + 1, h = b.y1 - b.y0 + 1;
          b.dash = h <= 0.3 * rowH && w <= 2 * rowH;
          if (!b.dash) widths.push(w);
        }
        return out;
      });
    }
    const em = glyphPitch(widths, rowH);
    for (const s of systems) s.blobs = s.blobs.map(row => {
      // 획 사이가 벌어져 둘로 갈린 한 글자(둘을 합쳐도 한 글자 폭인 가까운 덩이)는 다시 합친다
      const out = [];
      for (const b of row) {
        const p = out[out.length - 1];
        if (p && !p.dash && !b.dash && b.a - p.b - 1 <= 0.3 * em && b.b - p.a + 1 <= 1.1 * em) { p.b = b.b; p.y0 = Math.min(p.y0, b.y0); p.y1 = Math.max(p.y1, b.y1); } else out.push(b);
      }
      for (const b of out) b.n = b.dash ? 0 : Math.max(1, Math.round((b.b - b.a + 1 + 0.1 * em) / em));
      // 이 줄에서 덩이 사이가 보통 얼마나 벌어지는지(가운데 값): 글자를 음표마다 띄어 적은 악보는 넓다
      const gaps = out.slice(1).map((b, i) => b.a - out[i].b - 1).sort((a, b) => a - b);
      out.gap = gaps.length ? gaps[gaps.length >> 1] : 0;
      return out;
    });

    // 음자리표·조표가 차지하는 자리(pre)와 그 뒤 음악이 시작하는 자리(start, 박자표가 있으면 그 뒤)
    for (const s of systems) {
      const S = s.S, left = clamp(Math.round(s.st.xL - 0.4 * SP), 0, W - 1);
      const start = clamp(Math.round(S.xStart || s.st.xL), left + 1, W - 1);
      let end = Math.max(S.clefRight || s.st.xL, S.keyEnd || 0);
      for (const a of S.keyAccs || []) if (a.x1 > end) end = a.x1;
      const key = Math.round(end);
      end = Math.round(end + 0.3 * SP);
      const digits = (S.digits || []).map(d => d.c.x0);
      if (digits.length) end = Math.min(end, Math.min(...digits) - 2);
      // 음악은 조표가 끝난 뒤에 시작한다(엔진이 시작 자리를 조표 안쪽으로 잡는 악보가 있다)
      s.pre = [left, Math.max(left + 1, end)]; s.start = Math.max(start, Math.min(W - 1, key + 1));
    }

    // 마디 칸: 마디줄 사이. 도돌이 시작 줄은 뒤 마디에 붙인다.
    //  endOwn: 마디 끝의 제 마디줄 오른쪽 끝(없으면 -1), startOwn: 마디 처음에 제 마디줄(도돌이 시작)이 있으면 그 왼쪽 끝,
    //  repEnd: 마디가 도돌이 끝 줄로 끝나는지, repStart: 마디가 도돌이 시작 줄로 시작하는지
    const bars = [], thin = [];
    systems.forEach((s, si) => {
      const st = s.st;
      const bl = s.S.barlines.slice().sort((a, b) => a.x - b.x);
      for (const b of bl) if (!b.thick) thin.push(b.xb - b.xa + 1);
      const cuts = bl.map(b => (b.repStart && !b.repEnd
        ? { x: Math.round(b.xa - 3), endOwn: -1, nextOwn: Math.round(b.xa), rep: false, from: true }
        : { x: Math.round(b.xb + 3), endOwn: Math.round(b.xb), nextOwn: -1, rep: !!b.repEnd, from: !!b.repStart }));
      cuts.push({ x: Math.round(st.xR + 0.4 * SP), endOwn: -1, nextOwn: -1 });
      let left = clamp(Math.round(st.xL - 0.4 * SP), 0, W - 1), startOwn = -1, repStart = false;
      for (const c of cuts) {
        const right = clamp(c.x, 0, W - 1);
        if (right - left >= 1.6 * SP) {
          const has = s.rows.map(r => { let ink = 0; for (let y = r[0]; y <= r[1]; y++) { const o = y * W; for (let x = left; x <= right; x++) ink += bin[o + x]; } return ink >= 0.2 * SP * SP; });
          // 글자가 있는 가사 줄 수(붙임표만 있는 줄은 세지 않는다)
          const syl = s.blobs.map(row => row.some(b => !b.dash && (b.a + b.b) / 2 >= left && (b.a + b.b) / 2 <= right));
          bars.push({ sys: si, x0: left, x1: right, rows: has, syl, lyric: has.some(Boolean), endOwn: Math.min(c.endOwn, right), startOwn, repEnd: !!c.rep, repStart });
          left = right + 1; startOwn = c.nextOwn; repStart = !!c.from;
        } else if (c.from) repStart = true;
      }
    });
    // 도돌이: 끝 줄(:|)마다 돌아갈 마디 s(가장 가까운 시작 줄 |:, 없으면 앞 도돌이의 다음 마디나 곡의 처음)와
    // 1번 묶음표가 시작하는 마디 f(없으면 null)를 적는다. 묶음표(줄, 갈고리, 숫자)는 차례를 읽는 데만 쓰고 그림에서는 지운다(mark)
    const reps = [], spent = new Set();
    const wipe = (s, l) => {
      const put = (x, y) => { if (x >= 0 && x < W && y >= 0 && y < H && bin[y * W + x]) mark[y * W + x] = text[y * W + x] = 1; };
      // 줄은 흐린 가장자리까지(잉크로 치지 않은 옅은 화소도) 지운다
      for (let y = Math.max(0, l.y0 - 3); y <= l.y1 + 3; y++) for (let x = Math.max(0, l.a - 3); x <= Math.min(W - 1, l.b + 3); x++) mark[y * W + x] = text[y * W + x] = 1;
      // 양 끝에서 오선 쪽으로 내려오는 갈고리
      for (const end of [l.a, l.b]) for (let x = end - 3; x <= end + 3; x++) for (let y = l.y1 + 1; y < s.top - 1 && bin[y * W + x]; y++) put(x, y);
      // 줄과 한 덩어리인 것(갈고리, 갈고리에 닿은 숫자)은 왼쪽 끝 가까이와 오른쪽 끝에서만 지운다(더 오른쪽은 코드 이름일 수 있다)
      const free = c => c.y1 < s.top - 0.2 * SP, own = new Set();
      for (let y = l.y0; y <= l.y1; y++) for (let x = l.a; x <= l.b; x++) { const id = cc.lab[y * W + x]; if (id && free(cc.comps[id])) own.add(id); }
      for (const id of own) {
        const c = cc.comps[id];
        for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (cc.lab[y * W + x] === id && (x <= l.a + 1.6 * SP || x >= l.b - 0.4 * SP)) put(x, y);
      }
      // 줄 왼쪽 끝 밑의 숫자와 점
      const near = new Set();
      for (let y = l.y0; y <= Math.min(s.top - 1, l.y1 + 2.6 * SP); y++) for (let x = Math.max(0, l.a - SP); x <= l.a + 2.4 * SP; x++) { const id = cc.lab[y * W + Math.round(x)]; if (id && !own.has(id)) near.add(id); }
      const small = [...near].map(id => cc.comps[id]).filter(c => free(c) && c.x0 >= l.a - SP && c.x1 - c.x0 + 1 <= 1.8 * SP && c.y1 - c.y0 + 1 <= 2 * SP);
      const digit = small.filter(c => c.y1 - c.y0 + 1 >= 0.7 * SP && c.x0 <= l.a + 1.5 * SP).sort((p, q) => p.x0 - q.x0)[0];
      // 숫자의 나머지 조각과 점: 숫자 바로 곁까지만(그 오른쪽은 코드 이름이다)
      const rest = digit ? small.filter(c => c !== digit && c.x0 >= digit.x0 - 2 && c.x1 <= digit.x1 + 0.9 * SP) : [];
      for (const c of [digit].concat(rest)) if (c) for (let y = c.y0 - 1; y <= c.y1 + 1; y++) for (let x = c.x0 - 1; x <= c.x1 + 1; x++) if (x >= 0 && x < W) mark[y * W + x] = text[y * W + x] = 1;
    };
    let back = 0;
    bars.forEach((bar, e) => {
      if (bar.repStart) back = e;
      if (!bar.repEnd) return;
      const s = systems[bar.sys], X = bar.endOwn >= 0 ? bar.endOwn : bar.x1, next = systems[bar.sys + 1];
      const one = s.volta.filter(l => !spent.has(l) && l.a < X - 1.5 * SP && l.b <= X + SP).sort((p, q) => q.a - p.a)[0];
      let two = s.volta.find(l => l !== one && l.a >= X - SP && l.a <= X + 2.5 * SP);
      if (!two && next && bars[e + 1] && bars[e + 1].sys === bar.sys + 1 && bar === bars.filter(q => q.sys === bar.sys).pop()) two = next.volta.find(l => l.a <= next.start + 2.5 * SP);
      let f = null;
      if (one) { const k = bars.findIndex((q, i) => i >= back && i <= e && q.sys === bar.sys && q.x0 <= one.a + SP && q.x1 >= one.a + SP); if (k >= 0) f = k; }
      if (one) { wipe(s, one); spent.add(one); }
      if (two) { wipe(s.volta.includes(two) ? s : next, two); spent.add(two); }
      reps.push({ s: back, e, f });
      back = e + 1;
    });
    // 도돌이 끝 줄을 읽지 못한 곳의 묶음표도 지운다: 왼쪽 끝에서 아래로 갈고리가 내려오는 긴 가로줄
    for (const s of systems) for (const l of s.volta) {
      if (spent.has(l)) continue;
      let deep = 0;
      for (let y = l.y1 + 1; y < s.top && deep < SP; y++) { let on = false; for (let x = l.a - 3; x <= l.a + 3 && !on; x++) on = x >= 0 && !!bin[y * W + x]; if (!on) break; deep++; }
      if (deep >= 0.5 * SP) { wipe(s, l); spent.add(l); }
    }

    // 음표 자리(단마다, 왼쪽부터): 줄을 음표 사이에서 바꾸는 데 쓴다. tied: 붙임줄로 앞 음에서 이어 받는 음.
    // held는 그 이어 받는 음들의 자리로, 새로 쓰는 가사에서 그 밑에 붙임표를 넣는다
    // heads는 머리 하나하나의 가로 자리(겹음의 머리도 모두)로, 줄을 늘일 때 머리가 있는 열을 가려내는 데 쓴다
    for (const s of systems) { s.notes = []; s.held = []; s.heads = []; }
    for (const part of (score && score.parts) || []) for (const bar of part.bars) for (const e of bar._events || []) {
      if (e.type !== 'note' || !e.heads || !e.heads.length) continue;
      const h = e.heads[0];
      let best = null, d = Infinity;
      for (const s of systems) { const v = Math.abs(h.y - (s.top + s.bottom) / 2); if (v < d) { d = v; best = s; } }
      if (!best || d > 6 * SP) continue;
      best.notes.push({ x: Math.round(h.x), tied: !!e.tiedIn });
      for (const q of e.heads) best.heads.push(Math.round(q.x));
      if (e.tiedIn) best.held.push(Math.round(h.x));
    }
    for (const s of systems) s.notes.sort((a, b) => a.x - b.x);
    // 부르는 시간(첫 성부의 음·쉼표: 가로 자리와 길이, 4분음표 = 1): 가사의 줄을 노래가 쉬어 가는 자리(긴 음, 쉼표)에서 나누는 데 쓴다
    for (const s of systems) s.time = [];
    const first = score && score.parts && score.parts[0];
    if (first) for (const bar of first.bars) (bar._events || []).forEach((e, i) => {
      const y = e.type === 'rest' ? e.y : e.heads && e.heads.length ? e.heads[0].y : null, d = bar.ev && bar.ev[i] ? bar.ev[i].d : null;
      if (y == null || !d) return;
      let best = null, dd = Infinity;
      for (const s of systems) { const v = Math.abs(y - (s.top + s.bottom) / 2); if (v < dd) { dd = v; best = s; } }
      if (best && dd <= 6 * SP) best.time.push({ x: Math.round(e.x), d, rest: e.type === 'rest' });
    });
    for (const s of systems) s.time.sort((a, b) => a.x - b.x);
    thin.sort((a, b) => a - b);
    const barW = Math.max(2, thin.length ? thin[thin.length >> 1] : Math.round(0.18 * SP));
    // 오선을 걷어 낸 짙기 그림(bare, 0~255): 장을 그릴 때 기호는 여기서 가져오고 오선은 새로 긋는다.
    // 먼저 오선만 있는 잉크(wire)를 가린다. 굵거나 구불구불한 오선은 지우고도 부스러기가 남으므로, 줄의 띠 안에서 기호의 잉크가
    // 이어진 가로 구간마다 띠 밖으로 나가는 자리(문)를 찾아, 문이 없는 짧은 구간과 맨 바깥 문을 지나 옆으로 삐져나온 끝도 오선으로 친다
    const wire = new Uint8Array(W * H), psym = A.P.sym;
    for (let i = 0; i < wire.length; i++) if (bin[i] && !psym[i]) wire[i] = 1;
    for (const S of per) {
      const band = Math.ceil(S.st.t / 2) + 2, xa = Math.max(1, Math.round(S.st.xL) - 4), xb = Math.min(W - 2, Math.round(S.st.xR) + 4);
      for (const ly of S.st.lines) {
        const ya = Math.round(ly) - band, yb = Math.round(ly) + band;
        if (ya < 1 || yb > H - 2) continue;
        const has = x => { for (let y = ya; y <= yb; y++) if (psym[y * W + x]) return true; return false; };
        const gate = x => { for (let d = -1; d <= 1; d++) if (psym[(ya - 1) * W + x + d] || psym[(yb + 1) * W + x + d]) return true; return false; };
        const clear = (a, b) => { for (let x = a; x <= b; x++) for (let y = ya; y <= yb; y++) if (psym[y * W + x]) wire[y * W + x] = 1; };
        for (let x = xa; x <= xb; x++) {
          if (!has(x)) continue;
          let e = x, ga = -1, gb = -1;
          while (e + 1 <= xb && has(e + 1)) e++;
          for (let q = x; q <= e; q++) if (gate(q)) { if (ga < 0) ga = q; gb = q; }
          if (ga < 0) { if (e - x + 1 < 2 * SP) clear(x, e); }
          else { clear(x, ga - 3); clear(gb + 3, e); }
          x = e;
        }
      }
    }
    // 기호가 오선과 만나는 열에서는 오선의 번짐이 기호의 번짐에 더해져 접점이 뭉개진다. 그 열의 오선이 얼마나 짙은지를
    // 양옆의 오선만 있는 열에서 가져와 짙기에서 덜어 내고(잉크가 겹치면 밝기가 곱해진다), 오선의 한가운데처럼 기호가
    // 가려져 알 수 없는 줄은 그 위아래의 값으로 잇는다
    const span0 = Math.max(1, white - black), bare = new Uint8Array(W * H);
    const d0 = i => { const v = (white - g0[i]) / span0; return v < 0 ? 0 : v > 1 ? 1 : v; };
    for (let i = 0; i < bare.length; i++) bare[i] = wire[i] ? 0 : Math.round(d0(i) * 255);
    const CORE = 0.6, NEAR = 3, FAR = 6 * SP;
    for (const S of per) {
      const R = Math.ceil(S.st.t / 2) + 3, xa = Math.max(NEAR, Math.round(S.st.xL) - 4), xb = Math.min(W - 1 - NEAR, Math.round(S.st.xR) + 4), n = 2 * R + 1;
      for (const ly of S.st.lines) {
        const ya = Math.round(ly) - R, yb = Math.round(ly) + R;
        if (ya < 3 || yb > H - 4) continue;
        // 기호의 잉크가 지나는 열과, 그런 열에서 넉넉히 떨어져 오선만 있는 열
        const symCol = new Uint8Array(W), alone = new Uint8Array(W);
        for (let x = xa - NEAR; x <= xb + NEAR; x++) for (let y = ya - 2; y <= yb + 2; y++) { const i = y * W + x; if (psym[i] && wire[i] !== 1) { symCol[x] = 1; break; } }
        for (let x = xa; x <= xb; x++) { let on = 1; for (let d = -NEAR; d <= NEAR && on; d++) if (symCol[x + d]) on = 0; alone[x] = on; }
        // 오선만 있는 열은 띠를 통째로 비운다
        let any = 0;
        const mean = new Float32Array(n);
        for (let x = xa; x <= xb; x++) if (alone[x]) { any++; for (let k = 0; k < n; k++) { const i = (ya + k) * W + x; mean[k] += d0(i); bare[i] = 0; } }
        if (!any) continue;
        for (let k = 0; k < n; k++) mean[k] /= any;
        const side = (x, step, out) => {
          let q = x + step, far = 0;
          while (q >= xa && q <= xb && !alone[q] && far < FAR) { q += step; far++; }
          if (q < xa || q > xb || !alone[q]) return false;
          let m = 0;
          out.fill(0);
          for (let t = 0; t < 3 && q >= xa && q <= xb && alone[q]; t++, q += step) { m++; for (let k = 0; k < n; k++) out[k] += d0((ya + k) * W + q); }
          for (let k = 0; k < n; k++) out[k] /= m;
          return Math.abs(q - x);
        };
        const L = new Float32Array(n), Rt = new Float32Array(n), line = new Float32Array(n), v = new Float32Array(n);
        for (let x = xa; x <= xb; x++) {
          if (alone[x]) continue;
          const dl = side(x, -1, L), dr = side(x, 1, Rt);
          for (let k = 0; k < n; k++) line[k] = dl && dr ? (L[k] * dr + Rt[k] * dl) / (dl + dr) : dl ? L[k] : dr ? Rt[k] : mean[k];
          for (let k = 0; k < n; k++) {
            const i = (ya + k) * W + x;
            if (line[k] >= CORE) { v[k] = -1; continue; }
            const t = wire[i] === 1 ? 0 : 1 - (1 - d0(i)) / (1 - line[k]);
            v[k] = t < 0 ? 0 : t > 1 ? 1 : t;
          }
          for (let k = 0; k < n; k++) {
            if (v[k] >= 0) continue;
            let e = k;
            while (e + 1 < n && v[e + 1] < 0) e++;
            const a = k > 0 ? v[k - 1] : d0((ya - 1) * W + x), b = e + 1 < n ? v[e + 1] : d0((yb + 1) * W + x);
            for (let q = k; q <= e; q++) v[q] = a + (b - a) * (q - k + 1) / (e - k + 2);
            k = e;
          }
          // 띠를 위에서 아래까지 꿰뚫는 획(기둥·마디줄·머리의 가운데)은 띠 밖에서의 짙기를 지킨다(흐린 스캔에서 기둥이 가늘어지지 않게)
          let through = true;
          for (let y = ya - 1; y <= yb + 1 && through; y++) { const i = y * W + x; if (!psym[i] || wire[i] === 1) through = false; }
          if (through) {
            const a = d0((ya - 1) * W + x), b = d0((yb + 1) * W + x);
            for (let k = 0; k < n; k++) v[k] = Math.max(v[k], Math.min(d0((ya + k) * W + x), a + (b - a) * (k + 1) / (n + 1)));
          }
          for (let k = 0; k < n; k++) bare[(ya + k) * W + x] = Math.round(v[k] * 255);
        }
      }
    }
    return { W, H, SP, g0, bin, sym: psym, bare, text, mark, reps, black, white, systems, bars, em, rowH, barW };
  }

  /* ---------- 2. 넣을 마디를 이어진 토막으로 ---------- */

  // 마디마다 가사 줄 수(붙임표만 있는 마디는 앞 마디를 따른다)를 세어, 같은 단에서 줄 수가 같은 마디들을 한 묶음으로
  function runsOf(model, keep, breaks, split, from, to) {
    const { bars } = model;
    const count = i => bars[i].rows.reduce((n, on, q) => (on ? q + 1 : n), 0);
    const subs = [];
    let cur = null, prevN = 1;
    for (let i = from; i <= to; i++) {
      const b = bars[i];
      if (!keep[i]) { cur = null; continue; }
      let n = split ? Math.max(1, count(i)) : 1;
      if (split && cur && cur.sys === b.sys && n < prevN && !b.syl[0]) n = prevN;
      if (!cur || cur.sys !== b.sys || cur.n !== n) { cur = { sys: b.sys, bars: [], n }; subs.push(cur); }
      cur.bars.push(i); prevN = n;
      if (breaks.has(i)) cur = null;
    }
    return subs;
  }

  // 가사 차례: 넣을 마디를 처음부터 끝까지 한 번 지나가면서(가사가 여러 줄인 곳은 첫 줄), 다시 넣을 구간을 제자리에 끼운다.
  //  repeats: [{ id, from, to, verse, at }] 다시 넣을 구간(마디 번호 from~to). at번 마디까지 지난 다음에 끼우고, at이 없으면 곡의 맨 뒤에 둔다.
  //           가사가 여러 줄인 곳에서는 verse번째 줄을 쓰고, verse를 주지 않으면 그 마디가 앞에서 나온 횟수만큼 아랫줄을 쓴다(줄이 모자라면 마지막 줄)
  //  토막: 같은 단에서 이어진 마디들을 한 줄의 가사로 읽는 구간 { sys, bars, x0, x1, verse, n, rep, lane }
  //        rep: 다시 넣은 구간의 id(처음 한 번은 0), lane: 원본 위에서 막대와 띠를 놓을 칸(0은 오선과 첫 가사 줄, 1부터는 그 아래)
  //  link[k]: k번째 토막과 다음 토막이 악보에서 바로 이어지는지
  function stretchesOf(model, keep, breaks, split, repeats) {
    const { bars } = model, out = [], used = new Uint8Array(bars.length), last = bars.length - 1;
    const pass = (from, to, id, verse, back) => {
      const subs = runsOf(model, keep, breaks, split, from, to);
      for (const u of subs) {
        const v = !split ? -1 : u.n < 2 ? 0 : Math.min(u.n - 1, verse != null ? verse : used[u.bars[0]]);
        out.push({ sys: u.sys, bars: u.bars, x0: bars[u.bars[0]].x0, x1: bars[u.bars[u.bars.length - 1]].x1, verse: v, n: u.n, rep: id, lane: 0 });
      }
      // 도돌이표로 되돌아가는 첫 토막: 앞 토막이 도돌이 끝 마디(back)에서 끝나면 노래는 그대로 이어진다(빛을 닮 | 아 갈 때)
      if (back != null && subs.length && subs[0].bars.every((i, q) => q || keep.slice(from, i).every(on => !on))) out[out.length - subs.length].back = back;
      for (const u of subs) for (const i of u.bars) used[i]++;
    };
    const where = r => (r.at == null ? last : Math.max(0, Math.min(last, r.at)));
    const order = (repeats || []).map((r, i) => [r, i]).sort((p, q) => where(p[0]) - where(q[0]) || p[1] - q[1]).map(p => p[0]);
    let pos = 0;
    for (const r of order) {
      const at = where(r), a = Math.max(0, Math.min(r.from, r.to)), b = Math.min(last, Math.max(r.from, r.to));
      if (at >= pos) { pass(pos, at, 0, 0); pos = at + 1; }
      if (a <= b) pass(a, b, r.id, r.verse, r.at != null && at < last ? at : null);
    }
    if (pos <= last) pass(pos, last, 0, 0);
    // 다시 넣은 토막의 칸: 같은 단에서 가로로 겹치는 앞선 토막과 다른 칸 가운데 가장 위
    out.forEach((t, k) => {
      if (!t.rep) return;
      const taken = new Set();
      for (let q = 0; q < k; q++) { const u = out[q]; if (u.rep && u.sys === t.sys && u.x0 <= t.x1 && u.x1 >= t.x0) taken.add(u.lane); }
      t.lane = 1;
      while (taken.has(t.lane)) t.lane++;
    });
    const link = out.map((a, k) => {
      const b = out[k + 1];
      if (!b) return false;
      const last = a.bars[a.bars.length - 1];
      // 단 끝이나 처음의 좁은 빈 마디(줄 끝에 미리 적은 박자표·조표 따위)는 건너뛰어 이어 본다
      let next = last + 1;
      while (next < b.bars[0] && !keep[next] && (bars[next].sys === a.sys || bars[next].sys === b.sys) && bars[next].x1 - bars[next].x0 < 4 * model.SP) next++;
      if (b.back != null && b.back === last && !breaks.has(last)) return true;
      return b.bars[0] === next && !breaks.has(last) && (a.verse === b.verse || a.n === 1 || b.n === 1);
    });
    return { list: out, link };
  }
  // 처음에 넣어 둘 구간.
  //  도돌이표 사이(가사가 한 줄이어도)는 끝 줄 바로 뒤에 한 번 더 지나간다. 1번 묶음표의 마디는 두 번째에 지나가지 않고, 그 뒤는 2번 묶음표로 이어진다.
  //  도돌이표 없이 가사만 두 줄 이상인 구간은 둘째 줄부터 한 번씩(2절, 3절…) 곡의 맨 뒤에 둔다
  function autoRepeats(model, keep) {
    const { bars, reps } = model, out = [], inRep = i => reps.some(r => i >= r.s && i <= r.e);
    const rowsAt = i => bars[i].rows.reduce((n, on, q) => (on ? q + 1 : n), 0);
    for (const r of reps) {
      const to = r.f != null ? r.f - 1 : r.e;
      // 가사 있는 마디가 절반이 안 되는 도돌이는 연주 구간이므로 펼치지 않는다
      let n = 0, sung = 0;
      for (let i = r.s; i <= to; i++) if (keep[i]) { n = Math.max(n, 1, rowsAt(i)); sung++; }
      if (2 * sung < to - r.s + 1) continue;
      for (let k = 1; k < Math.max(2, n); k++) out.push({ id: 'r' + k + ':' + r.s + ':' + r.e, from: r.s, to, at: r.e, auto: true });
    }
    const subs = runsOf(model, keep, new Set(), true, 0, bars.length - 1), tail = [];
    for (let i = 0; i < subs.length;) {
      const n = subs[i].n;
      let j = i + 1;
      while (n > 1 && j < subs.length && subs[j].n === n) j++;
      const first = subs[i].bars[0], end = subs[j - 1].bars[subs[j - 1].bars.length - 1];
      if (!inRep(first) && !inRep(end)) for (let v = 1; v < n; v++) tail.push({ id: 'v' + v + ':' + first, from: first, to: end, verse: v, auto: true });
      i = j;
    }
    return out.concat(tail.sort((a, b) => a.verse - b.verse));
  }

  /* ---------- 3. 받은 가사를 악보에 맞추기 ---------- */

  // 찬양 가사에 흔한 낱말(줄을 그 가운데서 나누지 않는다). 긴 것부터
  const WORDS = '할렐루야 하나님 예수님 십자가 아버지 어린양 호산나 아름다운 언제나 영원히 선하심 놀라운 위대한 거룩한 주님 예수 모든 영광 사랑 은혜 찬양 성령 거룩 능력 마음 영원 세상 생명 구원 보혈 경배 아멘 이름 소망 믿음 평화 평강 기쁨 감사 영혼 나라 보좌 임재 진리 자유 축복 약속 승리 부활 하늘 기도 말씀 진실 어둠 우리 당신 오직 높이 노래 예배 성전 교회 제단 불꽃 생수 보물 호흡 만물 만왕 임하'.split(' ');
  // □(읽지 못한 글자)도 한 글자 자리다
  const isWide = ch => /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿＀-￯\u25a1]/.test(ch);
  const isWord = ch => /[0-9A-Za-zÀ-ɏ'’]/.test(ch);
  const charEm = ch => (isWide(ch) ? 1 : 'iljtfrI1\'’'.includes(ch) ? 0.32 : 'mwMW'.includes(ch) ? 0.86 : /[A-Z]/.test(ch) ? 0.66 : 0.55);

  // 가사 글을 줄과 글자 낱개로. 한글은 한 자씩, 로마자는 낱말씩 한 낱개다. 붙임표는 제 낱개, 다른 문장 부호는 앞 낱개에 붙는다.
  //  u: 원본 가사와 견줄 때의 길이(한글 한 자 = 1), w: 그릴 때의 폭(글자 크기의 배수), sp: 앞에 띄어쓰기가 있는지
  // 줄 바꿈은 화면의 줄을, 빈 줄은 장을 나눈다. page: 그 줄 앞에 빈 줄이 있었는지(새 장의 첫 줄)
  function parseLyrics(text, measure) {
    const out = [];
    let blank = false;
    String(text || '').split(/\r?\n/).forEach((raw, row) => {
      const toks = [];
      let sp = false, cur = null;
      for (const ch of raw) {
        if (/\s/.test(ch)) { sp = toks.length > 0; cur = null; continue; }
        if (isWide(ch)) { cur = null; toks.push({ s: ch, u: 1, sp }); }
        else if (isWord(ch)) { if (cur && !sp) { cur.s += ch; cur.u += charEm(ch); } else { cur = { s: ch, u: charEm(ch), sp }; toks.push(cur); } }
        else if (/[-–—~]/.test(ch)) { cur = null; toks.push({ s: ch, u: 0, sp, dash: true }); }
        else {
          const last = toks[toks.length - 1];
          cur = null;
          if (last && !sp && !last.dash) last.s += ch; else toks.push({ s: ch, u: 0, sp });
        }
        sp = false;
      }
      for (const t of toks) t.w = measure ? measure(t.s) : [...t.s].reduce((m, ch) => m + (isWide(ch) || isWord(ch) ? charEm(ch) : 0.4), 0);
      const units = toks.reduce((m, t) => m + t.u, 0);
      if (units > 0) { out.push({ row, tokens: toks, units, n: Math.max(1, Math.round(units)), page: blank && out.length > 0 }); blank = false; }
      else if (!raw.trim()) blank = true;
    });
    return out;
  }

  // 넣을 토막들의 가사 글자 자리를 읽는 차례로 늘어놓는다.
  //  slots[c]: c번째 글자 자리(k 토막 번호, x 가운데, w 폭, blob 원본 덩이, q 덩이 안에서 몇째 글자, row 그 가사 줄의 덩이들)
  //  range[k]: k번째 토막의 글자 자리 범위, pen[c]: c번째 자리 앞에서 줄을 바꿀 때의 값(낮을수록 줄 바꾸기 좋은 자리)
  function sequence(model, sx) {
    const { systems, bars, SP } = model, { list, link } = sx;
    const slots = [], range = [];
    list.forEach((t, k) => {
      const s = systems[t.sys], a = slots.length;
      if (s.blobs.length) {
        const ri = Math.min(Math.max(t.verse, 0), s.blobs.length - 1), row = s.blobs[ri];
        for (const b of row) {
          const c = (b.a + b.b) / 2;
          if (b.dash || b.skip || c < t.x0 || c > t.x1) continue;
          // 한글로 읽힌 덩이는 읽은 글자 수만큼 자리를 나눈다(폭으로 어림한 글자 수보다 낫다)
          const g = [...(b.text || '')], n = g.length && g.every(ch => isWide(ch) || ch === '\u25a1') ? g.length : b.n, w = (b.b - b.a + 1) / n;
          for (let q = 0; q < n; q++) slots.push({ k, sys: t.sys, ri, x: b.a + (q + 0.5) * w, w, blob: b, q, n, row, rep: t.rep, lane: t.lane });
        }
      }
      range.push([a, slots.length]);
    });
    const N = slots.length;
    const hasRest = (s, a, b) => s.rests.some(q => q[1] >= a && q[0] <= b);
    const barIn = (t, a, b) => t.bars.slice(0, -1).some(i => bars[i].x1 >= a && bars[i].x1 <= b);
    const pen = new Float32Array(N + 1);
    // 단 s에서 가로 a(앞 글자) 둘레의 음부터 b(다음 글자) 둘레의 음 앞까지의 길이 합(박). 읽은 길이가 없으면 0
    // 글자 자리와 음표 머리는 한 칸쯤 어긋날 수 있으므로, 앞 글자에 가장 가까운 음(쉼표가 아닌)부터 다음 글자에 가장 가까운 음 앞까지 더한다
    const nearOn = (tl, x) => { let k = -1, d = 1.6 * SP; tl.forEach((q, i) => { if (!q.rest && Math.abs(q.x - x) < d) { d = Math.abs(q.x - x); k = i; } }); return k; };
    const longHold = (s, a, b, end) => {
      const tl = (s.time || []).filter(q => end == null || q.x < end), i = nearOn(tl, a);
      if (i < 0) return 0;
      let j = b === Infinity ? tl.length : nearOn(tl, b);
      if (j < 0) j = tl.findIndex(q => q.x >= b - 0.6 * SP);
      if (j < 0) j = tl.length;
      let sum = 0;
      for (let k = i; k < j; k++) sum += tl[k].d;
      return sum;
    };
    // 글자로 본 끊는 자리: 앞 글자가 말을 맺거나 잇는 어미이고 다음 글자가 조사가 아니면 낱말이 끝난 자리다
    const chOf = t => [...(t.blob.text || '')][t.q] || '';
    // 앞말에 붙는 글자: 조사 는·를·을·께·의·에는 늘, 이·은은 받침 있는 글자 뒤에서, 어미 서·요는 아·어·여·해 뒤에서(~아서, ~해요)
    const coda = ch => { const u = ch.charCodeAt(0) - 0xac00; return u >= 0 && u < 11172 && u % 28 > 0; };
    const particle = (L, R) => { const r = chOf(R), l = chOf(L); return /^[는를을께의에]$/.test(r) || (/^[이은아]$/.test(r) && coda(l)) || (/^[서요]$/.test(r) && /^[아어여해와워]$/.test(l)); };
    // 쉼표 뒤라도 줄을 시작할 수 없는 글자(이·은·아는 이 땅, 은혜, 아버지처럼 낱말의 첫 글자일 수 있어 뺀다)
    const bound = (L, R) => particle(L, R) && !/^[이은아]$/.test(chOf(R));
    const wordEnd = (L, R) => /[면고며서니죠네요]/.test(chOf(L)) && !particle(L, R);
    // 찬양 가사에 흔한 낱말은 그 가운데서 끊지 않는다(모 | 든, 하나 | 님, 영 | 광). 읽은 글자들을 이어 붙여 줄 끝 자리가 낱말 안에 드는지 본다
    const flat = slots.map(chOf), inWord = new Uint8Array(N + 1);
    for (let c = 0; c < N; c++) for (const w of WORDS) {
      if (c + w.length > N) continue;
      let ok = true;
      for (let i = 0; i < w.length && ok; i++) ok = flat[c + i] === w[i];
      if (ok) for (let i = 1; i < w.length; i++) inWord[c + i] = 1;
    }
    // 뒷말을 꾸미는 말 뒤(귀한 | 보물, 모든 | 것, 오신 | 주, 불타는 | 사랑)와 매인 이름씨 앞(되신 | 것, 나갈 | 때)은 낱말 덩어리 가운데다.
    // ~한·~운·~든은 늘, ~신은 당신·자신이 아니면, ~는은 움직씨 줄기 뒤(타는, 부르는, 하시는, 있는)일 때. 너는·우리는 같은 '은/는'은 끊어도 된다
    const modifier = c => {
      const L = slots[c - 1], R = slots[c], l = chOf(L), r = chOf(R), p = c > 1 && slots[c - 2].k === L.k ? chOf(slots[c - 2]) : '';
      if (r === '것' || (/^[때수]$/.test(r) && coda(l) && (l.charCodeAt(0) - 0xac00) % 28 === 8)) return true;
      // 줄기 하·시·되·십 뒤는 늘 어미다(정죄하 | 지, 하시 | 네, 되 | 시며, 왕이십 | 니다). 높임 신은 앞 줄기에 붙는다(되 | 신, 오 | 신)
      // 어미 ~소서는 앞 줄기에 붙는다(이루 | 소서, 받으 | 소서)
      if (r === '소' && c + 1 < N && chOf(slots[c + 1]) === '서') return true;
      if (/^[하시되십]$/.test(l) || (r === '신' && /^[되하오주가보우이]$/.test(l))) return true;
      return /^[한운든]$/.test(l) || (l === '신' && !/^[당자]$/.test(p)) || (l === '는' && /^[타르하시있없되추]$/.test(p));
    };
    // 구절 사이로 볼 만큼 넓은 틈: 그 줄의 보통 틈의 세 배는 되어야 한다
    const far = row => Math.max(2.6 * SP, 3 * row.gap);
    // 단 s에서 가로 x의 음부터, 앞 글자(가로 from)가 든 마디의 끝까지 부르는 길이(박). x가 다음 마디면 0
    const barTail = (s, t, x, from) => {
      const bi = t.bars.find(i => bars[i].x0 <= from && bars[i].x1 >= from);
      if (bi == null || x - 0.6 * SP >= bars[bi].x1) return 0;
      return (s.time || []).filter(q => q.x >= x - 0.6 * SP && q.x < bars[bi].x1).reduce((a, q) => a + q.d, 0);
    };
    for (let c = 1; c < N; c++) {
      const L = slots[c - 1], R = slots[c];
      if (L.k !== R.k) {
        let joined = true;
        for (let k = L.k; k < R.k; k++) joined = joined && link[k];
        // 이어지는 토막 사이(단이 바뀌는 곳, 절 수가 바뀌는 곳): 앞 토막의 끝이나 뒤 토막의 처음에 가사가 넓게 비면 구절이 끝난 자리다
        const tl = list[L.k], tr = list[R.k];
        const after = Math.max(...[L.blob].concat(L.row.filter(d => d.a > L.blob.b && d.a <= tl.x1)).map((d, i, all) => (i + 1 < all.length ? all[i + 1].a : tl.x1) - d.b - 1));
        // 뒤 토막이 붙임표로 시작하고 그 바로 뒤에 글자가 오면 낱말이 단을 넘어 이어지는 자리다
        const from = Math.max(tr.x0, tr.x0 <= systems[tr.sys].pre[0] ? systems[tr.sys].start : tr.x0);
        const dash = R.row.filter(d => d.dash && d.a >= from && d.b < R.blob.a).pop(), lead = dash && R.blob.a - dash.b - 1 <= 1.2 * model.em;
        const before = lead ? 0 : R.blob.a - from;
        pen[c] = !joined || after >= far(L.row) || before >= far(R.row) ? 0 : lead ? 0.9 : 0.3;
        // 이어지는 단 사이라도 앞 단 끝 글자의 음이 짧으면(1.5박 미만, 다음 구절을 여는 못갖춘 음 따위) 구절 중간이다
        if (joined && pen[c] < 0.6) {
          const ls = systems[L.sys], sung = longHold(ls, L.x, Infinity, tr.back != null ? tl.x1 : null), rs = systems[R.sys], rest = (rs.time || []).some(q => q.rest && q.x < R.x);
          if ((ls.time || []).length && sung > 0 && sung < 1.5 && !rest) pen[c] = 0.6;
          // 앞 단 끝 글자를 길게(1.5박 이상) 부르고 다음 단이 짧은 음으로 시작하면 구절 끝이다
          else if (sung >= 1.5 && longHold(rs, R.x, c + 1 < N && slots[c + 1].k === R.k ? slots[c + 1].x : Infinity) < 1.5) pen[c] = Math.min(pen[c], 0.1);
        }
        // 토막이 바뀌어도 조사·붙는 어미로 줄을 시작하지 않는다(물 | 에서, 닮 | 아)
        if (joined && particle(L, R)) pen[c] = Math.max(pen[c], 1.2);
        continue;
      }
      // 한 덩이로 읽힌 글자들 사이: 이어 쓴 낱말 안이 보통이지만, 글자 인식이 띄어 쓴 낱말을 붙여 읽은 곳일 수 있다.
      // 이음 어미(~면, ~고, ~며 …) 뒤는 그 가운데 끊어도 되는 자리다
      // 덩이 안의 글자 자리는 고르게 나눈 어림이라 부르는 길이는 약하게만 본다(1박 이상 부른 음 뒤)
      if (L.blob === R.blob) {
        const s = systems[list[L.k].sys], sung = longHold(s, L.x, R.x);
        pen[c] = Math.max(modifier(c) ? 1.2 : 0.8, 1.6 - (wordEnd(L, R) ? 0.6 : 0) - (sung >= 1 ? 0.6 : 0));
        continue;
      }
      // 두 글자 사이에서 가장 넓게 빈 칸(붙임표가 놓인 틈은 구절 사이가 아니다)
      const t = list[L.k], s = systems[t.sys];
      let a = L.blob.b + 1, b = a - 1, from = a;
      for (const d of L.row) {
        if (d.a <= L.blob.b || d.a > R.blob.a) continue;
        if (d.a - from > b - a + 1) { a = from; b = d.a - 1; }
        from = d.b + 1;
      }
      const w = b - a + 1, held = L.row.some(d => d.dash && d.a > L.blob.b && d.b < R.blob.a);
      pen[c] = w >= far(L.row) || (w >= 1.5 * SP && hasRest(s, a, b)) ? 0 : barIn(t, L.blob.b + 1 - 0.5 * SP, R.blob.a - 1 + 0.5 * SP) ? 0.3 : w >= Math.max(1.2 * SP, 1.5 * L.row.gap) ? 0.6 : 1.2;
      // 붙임표로 이어진 틈은 낱말 중간(늘어지는 음)일 때가 많다
      if (held && pen[c] > 0) pen[c] = Math.max(pen[c], 0.9);
      // 앞 글자의 음부터 다음 글자의 음 앞까지 부르는 길이가 점4분음표(1.5박) 이상이거나 사이에 쉼표가 있으면 노래가 쉬어 가는 자리다
      // 거꾸로, 가사가 넓게 비었어도 앞 글자의 음이 짧고(1.5박 미만) 사이에 쉼표가 없으면 구절 중간이다(마디줄·못갖춘마디 앞의 빈자리)
      const sung = longHold(s, L.x, R.x), rest = (s.time || []).some(q => q.rest && q.x > L.x && q.x < R.x);
      // 1박을 부르는 음 뒤는 글자가 붙어 있어도 쉬어 갈 수 있는 자리(0.4~0.5), 그보다 짧을수록 구절 중간이다(점8분 0.6, 더 짧으면 0.8).
      // 붙임표로 늘인 음 뒤는 낱말 중간이다
      // 붙임표로 늘였어도 1박 넘게 부른 음 뒤는 쉬어 갈 수 있다(위에— 주님의).
      // 긴 음 다음 글자도 길게 부르면(영— 광—) 구절은 그 다음 글자까지다: 두 긴 음 사이보다 뒤 긴 음 다음이 낫다
      const next = rest ? 0 : longHold(s, R.x, c + 1 < N && slots[c + 1].k === R.k ? slots[c + 1].x : Infinity);
      // 긴 음 뒤에 같은 마디에서 2박 넘게 더 부르면 마디 가운데의 긴 음이다(성령의 불— 타는 교회): 구절 끝은 보통 마디 끝이나 못갖춘 음 앞이다
      const tail = barTail(s, t, R.x, L.x);
      // 조사·붙는 어미로 줄을 시작하지 않는다(앞 음이 길어도). 쉼표가 있으면 예외
      if (bound(L, R)) pen[c] = Math.max(pen[c], 1.2);
      // 꾸미는 말·줄기 뒤는 쉼표가 있어도 낱말 덩어리 가운데다(부족한 (쉼) 나를). 길게(1.5박 이상) 부르면 줄이 넘칠 때 끊을 만한 자리로 남긴다(주를 위한— 성령의)
      else if (modifier(c)) pen[c] = Math.max(rest ? 0 : pen[c], sung >= 1.5 ? 0.7 : 1.2);
      else if (rest) pen[c] = 0;
      else if (particle(L, R)) pen[c] = Math.max(pen[c], 1.2);
      else if (sung >= 2 && next < 1.5 && tail < 2) pen[c] = 0;
      else if (sung >= 1.5 && next < 1.5) pen[c] = tail < 2 ? 0.15 : 0.4;
      else if (sung >= 1.5) pen[c] = Math.max(pen[c], 0.8);
      else if (sung >= 1) pen[c] = Math.min(Math.max(pen[c], 0.4), 0.5);
      else if (sung > 0) pen[c] = Math.max(pen[c], sung >= 0.75 ? 0.6 : 0.8, held ? 0.9 : 0);
      // 이음 어미 뒤(다하여서 | 주 이름)는 조금 더 끊기 좋은 자리다
      if (wordEnd(L, R) && pen[c] > 0.2) pen[c] = Math.max(0.2, pen[c] - 0.3);
    }
    // 흔한 낱말 가운데는 끊지 않는다(같은 줄로 이어지는 곳만)
    for (let c = 1; c < N; c++) if (inWord[c] && pen[c] < 1.2) pen[c] = 1.2;
    return { slots, range, pen };
  }

  // 받은 가사의 줄마다 악보의 어느 구간인지 정한다.
  // 글자 자리를 받은 줄의 글자 수만큼씩 끊되 가사가 넓게 빈 곳·마디줄·단이 바뀌는 곳을 먼저 고른다.
  // 그래서 글자 수가 한두 자 어긋나도 줄 끝은 구절이 끝나는 자리에 놓인다
  function fit(model, sx, seq, lyr) {
    const { systems, bars, SP, sym, text, W } = model, { list, link } = sx, { slots, range, pen } = seq;
    const N = slots.length, m = lyr.length;
    if (!N || !m) return null;
    const INF = 1e9, f = [], from = [];
    for (let k = 0; k <= m; k++) { f.push(new Float64Array(N + 1).fill(INF)); from.push(new Int32Array(N + 1).fill(-1)); }
    f[0][0] = 0;
    for (let k = 1; k <= m; k++) {
      const n = lyr[k - 1].n, slack = Math.max(3, Math.ceil(0.5 * n));
      for (let c = k; c <= N; c++) {
        for (let p = Math.max(k - 1, c - n - slack); p <= c - 1 && p <= c - (n - slack); p++) {
          if (f[k - 1][p] >= INF) continue;
          const v = f[k - 1][p] + Math.abs(c - p - n) + pen[c];
          if (v < f[k][c]) { f[k][c] = v; from[k][c] = p; }
        }
      }
    }
    // 가사를 끝까지 받았으면 악보 끝까지 맞추고, 앞부분만 받았으면 받은 데까지만 맞춘다
    const typed = lyr.reduce((s, l) => s + l.n, 0);
    let used = m, end = -1;
    if (typed >= 0.85 * N) for (let k = m; k >= 1 && end < 0; k--) if (f[k][N] < INF) { used = k; end = N; }
    for (let k = m; k >= 1 && end < 0; k--) {
      let best = INF;
      for (let c = k; c <= N; c++) if (f[k][c] < best) { best = f[k][c]; end = c; }
      if (end >= 0) used = k;
    }
    if (end < 0) return null;
    const ends = new Int32Array(used + 1);
    for (let k = used, c = end; k >= 1; k--) { ends[k] = c; c = from[k][c]; }

    // 글자 자리마다 줄 번호, 받은 글자마다 놓일 자리
    const lineOf = new Int32Array(N).fill(-1);
    for (let k = 1; k <= used; k++) for (let c = ends[k - 1]; c < ends[k]; c++) lineOf[c] = k - 1;
    const info = [];
    for (let k = 0; k < used; k++) {
      const p = ends[k], n = ends[k + 1] - p, L = lyr[k];
      info.push({ row: L.row, typed: L.n, found: n, from: p, to: p + n, page: L.page });
      let cum = 0;
      for (const tk of L.tokens) {
        // 글자 자리 가운데들을 잇는 선 위에서 제 차례에 해당하는 곳
        const u = (cum + tk.u / 2) / L.units * n - 0.5;
        cum += tk.u;
        const i = Math.max(0, Math.min(n - 1, Math.floor(u))), fr = u - i, A = slots[p + i], B = i + 1 < n ? slots[p + i + 1] : null;
        if (fr <= 0 || !B) { tk.k = A.k; tk.x = A.x + fr * A.w; }
        else if (B.k === A.k) { tk.k = A.k; tk.x = A.x + fr * (B.x - A.x); }
        else if (fr < 0.5) { tk.k = A.k; tk.x = A.x + fr * A.w; }
        else { tk.k = B.k; tk.x = B.x - (1 - fr) * B.w; }
      }
    }

    // 글자 자리마다 제 음표를 짝짓는다: 토막 안에서 글자와 (이어 받는 음이 아닌) 음표를 왼쪽부터 차례를 지키며,
    // 가로 자리가 가장 가깝게 맞도록. 가사가 음표 바로 밑에 놓이지 않은 악보에서도 차례는 맞는다
    const noteOf = new Array(N).fill(null);
    list.forEach((t, k) => {
      const [s0, s1] = range[k], n = s1 - s0;
      const on = systems[t.sys].notes.filter(q => !q.tied && q.x >= t.x0 && q.x <= t.x1), m = on.length;
      if (!n || m < n) return;
      const INF2 = 1e15, cost = [], pick = [];
      for (let i = 0; i < n; i++) {
        cost.push(new Float64Array(m).fill(INF2)); pick.push(new Int32Array(m).fill(-1));
        let best = INF2, arg = -1;
        for (let j = i; j < m; j++) {
          if (i && j > 0 && cost[i - 1][j - 1] < best) { best = cost[i - 1][j - 1]; arg = j - 1; }
          if (i && arg < 0) continue;
          cost[i][j] = Math.abs(slots[s0 + i].x - on[j].x) + (i ? best : 0); pick[i][j] = arg;
        }
      }
      let j = -1, best = INF2;
      for (let q = n - 1; q < m; q++) if (cost[n - 1][q] < best) { best = cost[n - 1][q]; j = q; }
      for (let i = n - 1; i >= 0 && j >= 0; i--) { noteOf[s0 + i] = on[j]; j = pick[i][j]; }
    });

    // 같은 토막 안에서 줄이 바뀌는 자리는 음표 기준으로 정한다.
    // 윗줄은 제 마지막 음표(붙임줄로 다음 마디까지 이어지면 그 이어 받는 음까지)에서 끝난다:
    // 그 음표와 아랫줄 첫 음표 사이에 마디줄이 있으면 마디줄에서, 없으면 그 음표 바로 뒤(쉼표 앞)의 빈칸에서 자른다
    const symFree = (s, x) => {
      for (let y = s.upLimit; y <= s.staffBottom; y++) { const o = y * W + x; if (sym[o] && !text[o]) return false; }
      return true;
    };
    const widest = (s, lo, hi) => {
      let best = null, run = null;
      for (let x = lo; x <= hi + 1; x++) {
        if (x <= hi && symFree(s, x)) { if (run) run[1] = x; else run = [x, x]; }
        else if (run) { if (!best || run[1] - run[0] > best[1] - best[0]) best = run; run = null; }
      }
      return best ? (best[0] + best[1]) >> 1 : -1;
    };
    const cutX = (c) => {
      const L = slots[c - 1], R = slots[c], t = list[L.k], s = systems[t.sys];
      const next = noteOf[c], from = noteOf[c - 1];
      if (next) {
        // 아랫줄 첫 음표 바로 앞의 음표(윗줄의 마지막 음표)
        let last = null;
        for (const q of s.notes) if (q.x < next.x && q.x >= (from ? from.x : t.x0) && (!last || q.x > last.x)) last = q;
        if (last) {
          const line = t.bars.slice(0, -1).map(i => bars[i].x1).find(x => x > last.x && x < next.x);
          if (line !== undefined) return line;
          const rest = s.rests.find(q => q[0] > last.x && q[0] < next.x);
          const lo = Math.round(last.x + 0.6 * SP), hi = Math.round((rest ? rest[0] : next.x - 0.6 * SP) - 1);
          const x = widest(s, lo, hi);
          if (x >= 0) return x;
          // 두 음표가 바짝 붙어 빈칸이 없으면(꼬리와 덧줄이 맞닿은 곳) 잉크가 가장 적은 열에서 자른다
          let thin = -1, least = Infinity;
          for (let q = lo; q <= hi; q++) {
            let ink = 0;
            for (let y = s.upLimit; y <= s.staffBottom; y++) { const o = y * W + q; if (sym[o] && !text[o]) ink++; }
            if (ink < least) { least = ink; thin = q; }
          }
          if (thin >= 0) return thin;
        }
      }
      // 음표를 짝짓지 못한 곳: 가사 틈에 놓인 마디줄, 없으면 가장 넓은 빈칸
      const a = L.blob === R.blob ? Math.round((L.x + R.x) / 2) : L.blob.b + 1, b = L.blob === R.blob ? a : R.blob.a - 1;
      const lines = t.bars.slice(0, -1).map(i => bars[i].x1).filter(x => x >= a - 0.5 * SP && x <= b + 0.5 * SP);
      if (lines.length) return lines[lines.length - 1];
      const lo = Math.max(t.x0 + 1, Math.round(a - 0.3 * SP)), hi = Math.min(t.x1 - 1, Math.round(b + 0.3 * SP));
      const x = widest(s, lo, hi);
      return x >= 0 ? x : Math.max(lo, Math.min(hi, (a + b) >> 1));
    };
    // 토막을 줄이 바뀌는 자리에서 갈라 조각으로. tag: 받은 가사의 줄 번호(받지 않은 구간은 -1)
    const parts = [];
    list.forEach((t, k) => {
      const [s0, s1] = range[k];
      let x = t.x0;
      for (let i = s0 + 1; i < s1; i++) {
        if (lineOf[i] === lineOf[i - 1]) continue;
        const cx = Math.max(x + 1, Math.min(t.x1 - 1, cutX(i)));
        parts.push({ k, x0: x, x1: cx, tag: lineOf[i - 1] });
        x = cx + 1;
      }
      parts.push({ k, x0: x, x1: t.x1, tag: s1 > s0 ? lineOf[s1 - 1] : null });
    });
    // 가사가 없는 토막은 이어진 앞 줄(없으면 뒷줄)에 붙인다
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i], q = parts[i - 1];
      if (p.tag === null && q && q.k === p.k - 1 && link[q.k] && q.tag !== null && q.tag >= 0) p.tag = q.tag;
    }
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i], q = parts[i + 1];
      if (p.tag === null) p.tag = q && q.k === p.k + 1 && link[p.k] && q.tag !== null && q.tag >= 0 ? q.tag : -1;
    }
    return { parts, info, used, extra: m - used, rest: end < N };
  }

  /* ---------- 4. 줄의 모양 ---------- */

  // 줄의 처음과 끝을 다듬는다: 음자리표·조표는 장의 첫 줄에만, 마디 경계에서 바뀐 줄은 양쪽을 세로줄로 닫는다
  function dress(model, ln, first) {
    const { systems, bars, SP } = model;
    ln.barL = ln.barR = false;
    // 줄 안에서 단이 바뀌는 자리에서는 뒤 단의 음자리표를 뺀다
    for (let i = 1; i < ln.segs.length; i++) {
      const g = ln.segs[i], sy = systems[g.sys], p = ln.segs[i - 1];
      if (g.x0 > sy.pre[0]) continue;
      g.x0 = Math.min(sy.start, g.x1);
      const end = bars.find(q => q.sys === p.sys && q.x1 === p.x1);
      if (end && end.endOwn >= 0) p.x1 = Math.max(p.x0, end.endOwn);
    }
    const a = ln.segs[0], s = systems[a.sys], atStart = a.x0 <= s.pre[0];
    const own = (lo, hi) => { const b = bars.find(q => q.sys === a.sys && q.startOwn >= lo && q.startOwn <= hi); return b ? b.startOwn : -1; };
    const bar0 = bars.find(q => q.sys === a.sys && q.x0 === a.x0);
    if (first) {
      if (!atStart) {
        if (bar0 && bar0.startOwn >= 0) a.x0 = bar0.startOwn;
        ln.segs.unshift({ sys: a.sys, x0: s.pre[0], x1: s.pre[1], verse: a.verse, fixed: true });
        if (ln.tokens) for (const t of ln.tokens) t.seg++;
      }
    } else if (atStart) {
      const x = own(s.start, s.start + SP);
      a.x0 = Math.min(x >= 0 ? x : s.start, a.x1);
      ln.barL = x < 0;
    } else if (bar0) {
      if (bar0.startOwn >= 0) a.x0 = bar0.startOwn; else ln.barL = true;
    }
    const z = ln.segs[ln.segs.length - 1];
    const bar1 = bars.find(q => q.sys === z.sys && q.x1 === z.x1);
    if (bar1) { if (bar1.endOwn >= 0) z.x1 = Math.max(z.x0, bar1.endOwn); else ln.barR = true; }
  }

  // 줄 하나를 화면에 놓을 모양으로 짠다.
  //  세로: 오선 부분(up 위, dn 아래) + 그 밑의 가사
  //  가로: 음표가 없는 자리(오선만 지나는 열)는 늘이거나 줄일 수 있다. 가사 글자마다 제 크기만큼 자리를 주고, 남는 빈칸은 줄인다
  //  ln.segs: 이어 붙일 원본 구간들, ln.tokens: 새로 쓸 가사 글자(없으면 원본 가사 그림을 쓴다)
  function shapeLine(model, ln, o) {
    const { systems, SP, bin, sym, text, mark, W, H, em, barW } = model;
    const pad = Math.round(0.25 * SP), hide = o.chords ? mark : text, f = Math.max(1, o.lyric || 1);
    let up = 0, dn = 0;
    for (const g of ln.segs) {
      const s = systems[g.sys];
      // 위: 오선에 이어진 잉크(높은 음표·호)까지. 코드 이름을 넣으면 이 구간 위의 글자까지
      let ya = s.top;
      const hu = rowsWithInk(bin, W, s.upLimit, s.top, g.x0, g.x1, text);
      for (let y = s.top - 1, gap = 0; y >= s.upLimit; y--) { if (hu[y - s.upLimit]) { ya = y; gap = 0; } else if (++gap > 1.5 * SP) break; }
      if (o.chords) for (const b of s.chordBoxes) if (b[1] >= g.x0 && b[0] <= g.x1) ya = Math.min(ya, b[2]);
      // 아래: 오선에 이어진 잉크(낮은 음표·호)까지
      const first = s.rows.length ? s.rows[0][0] : H;
      let yb = s.bottom;
      const lim = Math.min(H - 1, first - 1, s.staffBottom + 2), hd = rowsWithInk(bin, W, s.bottom, lim, g.x0, g.x1);
      for (let y = s.bottom; y <= lim; y++) if (hd[y - s.bottom]) yb = y;
      g.top = s.top; g.sh = s.bottom - s.top; g.ya = Math.max(0, ya - pad); g.yb = Math.min(H - 1, yb + pad, first - 1);
      up = Math.max(up, g.top - g.ya); dn = Math.max(dn, g.yb - g.top + 1);
    }
    // 바탕 열: 구간들을 이어 붙이고, 닫는 세로줄(-1)을 양 끝에 둔다
    const bx = [], bs = [], fixed = [], segAt = [];
    const line = si => { for (let k = 0; k < barW; k++) { bx.push(-1); bs.push(si); fixed.push(1); } };
    if (ln.barL) line(0);
    ln.segs.forEach((g, si) => {
      segAt.push(bx.length);
      for (let x = g.x0; x <= g.x1; x++) {
        let on = g.fixed ? 1 : 0;
        if (!on) for (let y = g.ya; y <= g.yb; y++) { const i = y * W + x; if (sym[i] && !(hide && hide[i])) { on = 1; break; } }
        bx.push(x); bs.push(si); fixed.push(on);
      }
    });
    if (ln.barR) line(ln.segs.length - 1);
    const n = bx.length;

    // 가사 덩이: c 바탕 열에서의 가운데, w 폭(배수를 곱하기 전), gap 앞 덩이와의 틈
    const cl = [];
    let lead = 0, lyrH = 0;
    ln.lyr = null;
    if (ln.tokens && ln.tokens.length) {
      for (const t of ln.tokens) {
        const g = ln.segs[t.seg], c = segAt[t.seg] + Math.max(0, Math.min(g.x1 - g.x0, Math.round(t.x) - g.x0));
        cl.push({ c, w: t.w * em, gap: (t.sp ? 0.3 : t.dash || (cl.length && cl[cl.length - 1].dash) ? 0.12 : 0.05) * em, s: t.s, dash: !!t.dash });
      }
      // 붙임줄로 이어 받는 음표 밑에는 붙임표를 넣는다(그 자리에 이미 글자가 있으면 넣지 않는다)
      ln.segs.forEach((g, si) => {
        if (g.fixed) return;
        for (const x of systems[g.sys].held) {
          if (x < g.x0 || x > g.x1) continue;
          const c = segAt[si] + x - g.x0;
          if (!cl.some(q => Math.abs(q.c - c) < 0.55 * em)) cl.push({ c, w: 0.45 * em, gap: 0.12 * em, s: '-', dash: true });
        }
      });
      cl.sort((a, b) => a.c - b.c);
      for (let i = 1; i < cl.length; i++) cl[i].c = Math.min(n - 1, Math.max(cl[i].c, cl[i - 1].c + 1));
      lead = Math.round(0.3 * SP); lyrH = Math.ceil(f * em * 1.2);
    } else {
      const mi = ln.segs.findIndex(g => !g.fixed), g = ln.segs[mi], s = systems[g.sys];
      if (s.rows.length) {
        const k = Math.min(Math.max(g.verse, 0), s.rows.length - 1);
        const ra = g.verse < 0 ? s.rows[0] : s.rows[k], rb = g.verse < 0 ? s.rows[s.rows.length - 1] : s.rows[k];
        ln.lyr = [Math.max(0, ra[0] - pad), Math.min(H - 1, rb[1] + pad)];
        // 가사와 오선 사이는 원본 간격을 지키되 너무 벌어지지 않게 한다
        lead = Math.max(0, Math.min(s.rows[0][0] - g.yb - 1 - pad, Math.round(0.8 * SP)));
        lyrH = Math.ceil((ln.lyr[1] - ln.lyr[0] + 1) * f);
        // 가까이 붙은 글자들(음표 하나에 달린 글자, 붙여 쓴 낱말)을 한 덩이로
        const gl = Math.round(0.5 * SP);
        let cur = null;
        for (let x = g.x0; x <= g.x1; x++) {
          let on = false;
          for (let y = ln.lyr[0]; y <= ln.lyr[1]; y++) if (bin[y * W + x]) { on = true; break; }
          if (!on) continue;
          if (cur && x - cur.b <= gl) cur.b = x; else { cur = { a: x, b: x }; cl.push(cur); }
        }
        cl.forEach((c, i) => {
          c.w = c.b - c.a + 1; c.c = segAt[mi] + ((c.a + c.b) >> 1) - g.x0;
          // 덩이 사이 틈은 원본의 틈(띄어쓰기·붙임표 자리)을 따라가되 너무 좁거나 넓지 않게 한다
          c.gap = i ? Math.max(0.35 * SP, Math.min(0.9 * SP, 0.55 * (c.a - cl[i - 1].b - 1))) : 0;
        });
      }
    }
    // 바탕 열 i를 겹쳐 놓아도 되는지: 왼쪽 열과 똑같이 생겼고, 가로대나 붙임줄처럼 얇게 누운 획만 지나는 열.
    // 머리나 임시표가 있는 열은 흐린 그림에서 이웃 열과 똑같이 생겼어도 겹치면 옆으로 퍼져 보이므로 뺀다:
    // 읽어 낸 머리 가까이의 열, 그리고 세로로 길게 이어진 획이 있는 열
    const TALL = 0.72 * SP, NEAR = 0.6 * SP;
    const alike = i => {
      if (bx[i] < 0 || bx[i - 1] < 0 || bs[i] !== bs[i - 1]) return false;
      const g = ln.segs[bs[i]];
      if (g.fixed) return false;
      for (const hx of systems[g.sys].heads) if (Math.abs(hx - bx[i]) <= NEAR) return false;
      let run = 0;
      for (let y = g.ya; y <= g.yb; y++) {
        const o = y * W + bx[i];
        if (sym[o] !== sym[o - 1]) return false;
        run = sym[o] ? run + 1 : 0;
        if (run > TALL) return false;
      }
      return true;
    };
    // 늘일 열을 고르는 마지막 수단: 머리에서 한 칸쯤(FAR) 떨어진 열의 잉크 양(오선을 걷어 낸 짙기 그림 bare의 합, 흐린 테두리까지).
    // 늘이면 안 되는 열이면 -1. 머리의 흐린 테두리가 걸친 열을 늘이면 음표 사이에 회색 가로줄이 생기므로 짙기로 잰다
    const FAR = 0.9 * SP, bare = model.bare;
    const inkOf = i => {
      if (bx[i] < 0 || bx[i - 1] < 0 || bs[i] !== bs[i - 1]) return -1;
      const g = ln.segs[bs[i]];
      if (g.fixed) return -1;
      for (const hx of systems[g.sys].heads) if (Math.abs(hx - bx[i]) <= FAR) return -1;
      let sum = 0;
      for (let y = g.ya; y <= g.yb; y++) sum += bare[y * W + bx[i]];
      return sum;
    };
    // 덩이 가운데에서 다음 덩이 가운데까지를 한 구간으로 보고, 구간마다 필요한 너비를 맞춘다
    const GAPE = Math.round(0.7 * SP);
    const cols = [], edges = [0].concat(cl.map(c => c.c), [n]);
    for (let e = 0; e + 1 < edges.length; e++) {
      const p = edges[e], q = edges[e + 1], L = e > 0 ? cl[e - 1] : null, R = e < cl.length ? cl[e] : null;
      if (L) L.U = cols.length;
      let fix = 0;
      const runs = [];
      for (let i = p; i < q; i++) {
        if (fixed[i]) { fix++; continue; }
        const last = runs[runs.length - 1];
        if (last && last.a + last.len === i) last.len++; else runs.push({ a: i, len: 1 });
      }
      const need = Math.ceil(f * (((L ? L.w : 0) + (R ? R.w : 0)) / 2 + (L && R ? R.gap : 0)));
      const extra = Math.max(0, need - (fix + runs.reduce((m, r) => m + Math.min(r.len, GAPE), 0)));
      runs.forEach((r, k) => { r.out = Math.min(r.len, GAPE) + Math.floor(extra / runs.length) + (k < extra % runs.length ? 1 : 0); });
      // 빈칸이 없는 구간(기둥을 잇는 가로대 밑처럼 음표가 빽빽한 곳)은 옆 열과 똑같이 생긴 열을 겹쳐 늘인다
      const twins = [];
      if (!runs.length && extra) for (let i = p + 1; i < q; i++) if (alike(i)) twins.push(i);
      // 그래도 없으면(기운 가로대 밑, 흐린 그림을 키워 가로대가 두꺼운 곳) 머리에서 떨어진 열 가운데 잉크가 가장 적은 열 몇 개를 늘인다
      if (!runs.length && extra && !twins.length) {
        const cand = [];
        for (let i = p + 1; i < q; i++) { const t = inkOf(i); if (t >= 0) cand.push([t, i]); }
        cand.sort((a, b) => a[0] - b[0]);
        for (const [, i] of cand.slice(0, 3).sort((a, b) => a[1] - b[1])) twins.push(i);
      }
      let ri = 0, ti = 0;
      for (let i = p; i < q; i++) {
        if (fixed[i]) {
          cols.push(i);
          if (twins[ti] === i) { const more = Math.floor(extra / twins.length) + (ti < extra % twins.length ? 1 : 0); for (let k = 0; k < more; k++) cols.push(i); ti++; }
          continue;
        }
        const r = runs[ri++];
        for (let k = 0; k < r.out; k++) cols.push(r.a + Math.min(r.len - 1, Math.floor((k + 0.5) * r.len / r.out)));
        i = r.a + r.len - 1;
      }
    }
    // 음표가 빽빽해(가로대 밑처럼) 바탕을 늘릴 수 없던 구간에서는 이웃 글자가 겹친다. 그런 줄만 글자 자리 X를 옮겨 벌린다.
    // 이웃 글자 사이가 위에서 잰 need만큼은 되게 하되, 원래 자리(U, 음표 밑)에서 옮기는 거리의 제곱 합이 가장 작게 한다:
    // y = U - (앞 글자들의 need 합)이 줄지 않게 맞추는 단조 회귀(이웃한 무리를 평균으로 합친다). 이미 넉넉한 줄은 그대로다.
    // 벌려도 악보 줄의 너비 안에 다 들지 않으면(원본 가사가 음표보다 촘촘한 줄) 그 줄의 가사 글자만 들어갈 만큼 줄인다(fit, 반까지)
    let fit = 1;
    if (cl.length) {
      const spread = k => {
        const S = [0], blocks = [];
        for (let i = 1; i < cl.length; i++) S.push(S[i - 1] + k * f * ((cl[i - 1].w + cl[i].w) / 2 + cl[i].gap));
        cl.forEach((c, i) => {
          blocks.push({ sum: c.U - S[i], n: 1 });
          for (let z = blocks.length; z > 1 && blocks[z - 2].sum / blocks[z - 2].n > blocks[z - 1].sum / blocks[z - 1].n; z--) {
            const b = blocks.pop(); blocks[z - 2].sum += b.sum; blocks[z - 2].n += b.n;
          }
        });
        let i = 0;
        for (const b of blocks) for (let q = 0; q < b.n; q++, i++) cl[i].X = b.sum / b.n + S[i];
        return S[S.length - 1];
      };
      spread(1);
      if (cl.some(c => Math.abs(c.X - c.U) >= 0.5)) {
        const first = cl[0], last = cl[cl.length - 1], half = (c, k) => k * f * c.w / 2;
        // 원래도 줄 끝 밖으로 조금 나가 있던 만큼은 나가도 된다
        const lo = Math.min(0, first.U - half(first, 1)), hi = Math.max(cols.length - 1, last.U + half(last, 1));
        const whole = spread(1) + half(first, 1) + half(last, 1);
        fit = Math.max(0.5, Math.min(1, (hi - lo) / whole));
        if (fit < 1) spread(fit);
        let move = 0;
        if (last.X + half(last, fit) > hi) move = hi - last.X - half(last, fit);
        if (first.X - half(first, fit) + move < lo) move = lo - first.X + half(first, fit);
        if (move) for (const c of cl) c.X += move;
      }
    }
    // 늘이려고 되풀이한 열(바로 앞과 같은 바탕 열). 그릴 때 이런 열에는 기호의 잉크만 옮긴다(render의 copyAt): 오선을 걷어 낸 자리의
    // 회색 부스러기나 머리의 흐린 테두리를 여러 번 되풀이하면 음표 사이에 회색 가로줄로 보이기 때문이다
    const dup = new Uint8Array(cols.length);
    for (let u = 1; u < cols.length; u++) dup[u] = cols[u] === cols[u - 1] ? 1 : 0;
    ln.bx = Int32Array.from(bx); ln.bs = Uint8Array.from(bs); ln.cols = Int32Array.from(cols); ln.dup = dup; ln.fx = Uint8Array.from(fixed); ln.clusters = cl;
    ln.up = up; ln.dn = dn; ln.lead = lead; ln.lyrH = lyrH; ln.f = f; ln.fit = fit;
    ln.width = cols.length; ln.height = up + dn + (lyrH ? lead + lyrH : 0);
    return ln;
  }

  /* ---------- 5. 줄과 장 짜기 ---------- */

  // 오선 크기(opt.staff, 0.4~1): 오선과 음표만 그만큼 줄이고 가사 글자의 크기는 지킨다.
  // 배율은 가사 배수 그대로 잰 다음(가사가 높이를 얼마나 차지하는지가 정해진다) 오선 크기를 곱하고, 줄을 짤 때의 가사 배수는 그만큼 키운다
  const staffOf = opt => Math.max(0.4, Math.min(1, +opt.staff || 1));

  // 가사를 받지 않은 조각을 가로에 맞게 나눈다. 가사가 끊기는 곳을 먼저 고른다:
  //  가사가 넓게 빈 곳(구절 사이, 쉼표가 있는 곳) > 가사 틈에 놓인 마디줄 > 낱말 중간의 마디줄
  function autoSplit(model, part, o, room) {
    const { systems, bars, SP } = model, sy = systems[part.sys], X0 = part.x0, X1 = part.x1;
    const sg = shapeLine(model, { segs: [{ sys: part.sys, x0: X0, x1: X1, verse: part.verse }] }, o);
    const total = sg.width;
    const posOf = x => { let n = 0; for (const c of sg.cols) if (sg.bx[c] <= x) n++; return n; };
    const free = x => { for (let y = sg.segs[0].ya; y <= sg.segs[0].yb; y++) { const i = y * model.W + x; if (model.sym[i] && !model.text[i]) return false; } return true; };
    // x 자리에서 가사가 비어 있는 폭(글자 위면 없음, 가사가 없는 단이면 조각 전체)
    const span = x => {
      if (!sy.lyrCol) return [X0, X1];
      const L = sy.lyrCol, i = x - sy.xL;
      if (L[i]) return null;
      let a = i, b = i;
      while (a - 1 >= X0 - sy.xL && !L[a - 1]) a--;
      while (b + 1 <= X1 - sy.xL && !L[b + 1]) b++;
      return [a + sy.xL, b + sy.xL];
    };
    const hasRest = (a, b) => sy.rests.some(q => q[1] >= a && q[0] <= b);
    const cands = [];
    for (const b of bars) {
      if (b.sys !== part.sys || b.x1 <= X0 + SP || b.x1 >= X1 - SP) continue;
      const fr = span(b.x1), w = fr ? fr[1] - fr[0] + 1 : 0;
      const pen = !fr ? 0.6 : w >= 2.6 * SP || (w >= 1.5 * SP && hasRest(fr[0], fr[1])) ? 0 : w >= 1.2 * SP ? 0.18 : 0.38;
      cands.push({ x: b.x1, pen, q: posOf(b.x1) });
    }
    // 마디줄이 없는 구절 사이: 쉼표 앞(없으면 틈 가운데)에서, 음표가 없는 열을 골라 자른다
    if (sy.lyrCol) {
      for (let x = X0; x <= X1; x++) {
        const fr = span(x);
        if (!fr) continue;
        const w = fr[1] - fr[0] + 1;
        if ((w >= 2.6 * SP || (w >= 1.5 * SP && hasRest(fr[0], fr[1]))) && fr[0] > X0 + SP && fr[1] < X1 - SP && !cands.some(c => c.x >= fr[0] && c.x <= fr[1])) {
          const rest = sy.rests.find(q => q[0] >= fr[0] && q[1] <= fr[1]);
          let cx = Math.round(rest ? rest[0] - 0.4 * SP : (fr[0] + fr[1]) / 2);
          for (let d = 0; d <= SP; d++) {
            if (cx - d > fr[0] && free(cx - d)) { cx -= d; break; }
            if (cx + d < fr[1] && free(cx + d)) { cx += d; break; }
          }
          cands.push({ x: cx, pen: 0.05, q: posOf(cx) });
        }
        x = fr[1];
      }
    }
    // n줄로 나누기: 목표 자리에 가깝고 가사가 덜 끊기는 후보를 차례로 고른다. 남은 길이가 남은 줄에 들어가야 한다
    const tryCut = (list, n) => {
      const out = [];
      let last = 0;
      for (let p = 1; p < n; p++) {
        const target = total * p / n;
        let best = null, cost = 1e9;
        for (const c of list) {
          if (c.q <= last + 2 * SP || total - c.q < 2 * SP || c.q - last > room || total - c.q > (n - p) * room) continue;
          const d = Math.abs(c.q - target) / (total / n) + c.pen;
          if (d < cost) { cost = d; best = c; }
        }
        if (!best) return null;
        out.push(best); last = best.q;
      }
      return total - last <= room ? out : null;
    };
    // 구절이 끊기는 곳만으로 나눌 수 있으면(줄이 하나 더 늘더라도) 그렇게 하고, 안 되면 마디줄까지 쓴다
    const nMin = Math.max(1, Math.ceil(total / room)), strong = cands.filter(c => c.pen <= 0.05);
    let cuts = null;
    for (let n = nMin; n <= nMin + 1 && !cuts; n++) cuts = tryCut(strong, n);
    for (let n = nMin; n <= cands.length + 1 && !cuts; n++) cuts = tryCut(cands, n);
    if (!cuts) cuts = cands.filter(c => c.pen !== 0.05);
    const out = [];
    let x0 = X0;
    for (const x1 of cuts.map(c => c.x).sort((a, b) => a - b).concat([X1])) { out.push({ sys: part.sys, x0, x1, verse: part.verse }); x0 = x1 + 1; }
    return out;
  }

  // opt: lines(장당 줄 수), keep(마디마다 넣을지), breaks(그 마디 뒤에서 줄을 바꿀 마디 번호 Set), chords(코드 이름 넣기),
  //      verses('split' 절마다 따로 | 'stack' 원본처럼 겹쳐서), lyric(가사 크기 배수),
  //      text(새로 쓸 가사. 줄 바꿈이 곧 악보를 나누는 자리다), measure(글자열의 폭을 글자 크기의 배수로 돌려주는 함수),
  //      repeats(다시 넣을 구간들. stretchesOf 참고)
  function plan(model, opt) {
    opt = opt || {};
    const { systems, bars, SP, em } = model;
    const perSlide = Math.max(1, opt.lines || 2);
    const keep = opt.keep || bars.map(b => b.lyric), breaks = opt.breaks || new Set();
    const lyr = parseLyrics(opt.text, opt.measure);
    const split = opt.verses !== 'stack' || lyr.length > 0;
    const o = { chords: !!opt.chords, lyric: opt.lyric || 1 }, staff = staffOf(opt);
    const empty = { lines: [], slides: [], scale: 1, scales: [], keys: [], scaleH: 1, gap: 0, keep, perSlide, fit: null, spans: [], slots: [], pen: new Float32Array(1), ends: [] };

    const sx = stretchesOf(model, keep, breaks, split, opt.repeats), list = sx.list;
    if (!list.length) return empty;
    const seq = sequence(model, sx);
    const fitted = lyr.length ? fit(model, sx, seq, lyr) : null;
    const parts = fitted ? fitted.parts : list.map((t, k) => ({ k, x0: t.x0, x1: t.x1, tag: -1 }));

    // 배율은 높이로 정한다: 가장 키 큰 줄 perSlide개가 한 장에 들어가야 한다(음자리표가 붙은 첫 줄의 키로 잰다)
    const gap = 0.5 * SP, roomH = OUT_H - CONTENT_TOP - MARGIN_BOTTOM, roomW = OUT_W - 2 * MARGIN_X;
    const typedH = Math.round(0.3 * SP) + Math.ceil(o.lyric * em * 1.2);
    let tall = 0, preW = 0;
    for (const p of parts) {
      const t = list[p.k], s = systems[t.sys];
      const sg = shapeLine(model, { segs: [{ sys: t.sys, x0: s.pre[0], x1: s.pre[1], verse: t.verse, fixed: true }, { sys: t.sys, x0: p.x0, x1: p.x1, verse: t.verse }] }, o);
      tall = Math.max(tall, p.tag >= 0 ? sg.up + sg.dn + typedH : sg.height);
      preW = Math.max(preW, s.pre[1] - s.pre[0] + 1);
    }
    let scale = Math.min(MAX_SCALE, roomH / (perSlide * tall + (perSlide - 1) * gap));
    scale *= staff; o.lyric /= staff;
    const scaleH = scale;

    // 줄 만들기: 가사를 받은 구간은 받은 줄대로, 나머지는 가로에 맞게 나눈다
    const lines = [];
    for (let i = 0; i < parts.length;) {
      const p = parts[i], t = list[p.k];
      if (p.tag < 0) {
        const part = { sys: t.sys, x0: p.x0, x1: p.x1, verse: t.verse };
        // 한 마디가 가로에 안 들어가면 그만큼 더 줄인다
        for (const b of bars) if (b.sys === t.sys && b.x0 >= p.x0 && b.x1 <= p.x1) {
          const w = shapeLine(model, { segs: [{ sys: t.sys, x0: b.x0, x1: b.x1, verse: t.verse }] }, o).width;
          scale = Math.min(scale, roomW / (w + preW + 0.6 * SP));
        }
        for (const g of autoSplit(model, part, o, roomW / scale - preW - 0.6 * SP)) lines.push({ segs: [g], tokens: null, typed: -1, verse: t.verse, rep: t.rep, lane: t.lane });
        i++; continue;
      }
      let j = i + 1;
      // 가사 글의 한 줄은 악보에서도 한 줄이다. 사이에 뺀 마디가 있거나 단이 바뀌어도 조각들을 이어 붙인다
      while (j < parts.length && parts[j].tag === p.tag && parts[j].k === parts[j - 1].k + 1) j++;
      const segs = [], home = new Map();
      for (let q = i; q < j; q++) {
        const u = parts[q], tu = list[u.k], last = segs[segs.length - 1];
        if (last && last.sys === tu.sys && last.x1 + 1 === u.x0) last.x1 = u.x1;
        else segs.push({ sys: tu.sys, x0: u.x0, x1: u.x1, verse: tu.verse, n: tu.n });
        home.set(u.k, { seg: segs.length - 1, x0: u.x0, x1: u.x1 });
      }
      const tokens = [];
      for (const tk of lyr[p.tag].tokens) {
        const h = home.get(tk.k);
        if (h) tokens.push({ s: tk.s, w: tk.w, sp: tk.sp, dash: tk.dash, seg: h.seg, x: Math.max(h.x0, Math.min(h.x1, tk.x)) });
      }
      // 막대는 줄의 마지막 조각이 놓인 칸에 선다
      const end = list[parts[j - 1].k];
      lines.push({ segs, tokens, typed: p.tag, verse: t.verse, rep: end.rep, lane: end.lane });
      i = j;
    }

    // 장으로 묶고, 장의 첫 줄인지에 따라 줄의 처음과 끝을 다듬은 뒤 모양을 짠다
    // 장으로 묶기: 가사 글에 빈 줄이 있으면 빈 줄에서 장을 바꾸고, 없으면 장당 줄 수대로 묶는다.
    // 가사를 받지 않은 줄들은 언제나 장당 줄 수대로 묶는다
    const slides = [], ends = [], paged = lyr.some(l => l.page);
    lines.forEach((ln, i) => {
      const prev = lines[i - 1], cur = slides[slides.length - 1];
      const fresh = !prev || (ln.typed >= 0) !== (prev.typed >= 0) ? true
        : ln.typed >= 0 && paged ? ln.typed !== prev.typed && lyr[ln.typed].page
          : cur.length >= perSlide;
      if (fresh) slides.push([ln]); else cur.push(ln);
    });
    for (const sl of slides) {
      sl.forEach((ln, li) => {
        const a = ln.segs[0], z = ln.segs[ln.segs.length - 1];
        ln.bars = [];
        bars.forEach((b, bi) => { const c = (b.x0 + b.x1) / 2; if (keep[bi] && ln.segs.some(g => g.sys === b.sys && c >= g.x0 && c <= g.x1)) ln.bars.push(bi); });
        // 줄이 끝나는 자리(가사를 받은 줄 사이마다 원본 위에 막대를 세운다)
        if (ln.typed >= 0) ends[ln.typed] = { sys: z.sys, x: z.x1, lane: ln.lane };
        dress(model, ln, li === 0);
        shapeLine(model, ln, o);
      });
    }
    // 배율은 곡 전체에 하나다. 다만 줄이 장당 줄 수보다 많은 장과, 가로로 많이 넘치는 줄(여러 구절을 한 줄로 합친 것)이
    // 있는 장은 그 장만 더 줄여 넣는다. 조금 넘치는 줄은 곡 전체를 그만큼 줄여 크기를 고르게 맞춘다
    const fitH = sl => roomH / (sl.reduce((m, ln) => m + ln.height, 0) + (sl.length - 1) * gap);
    const fitW = sl => roomW / Math.max(...sl.map(ln => ln.width));
    const top = scale;
    for (const sl of slides) {
      if (sl.length <= perSlide) scale = Math.min(scale, fitH(sl));
      for (const ln of sl) if (roomW / ln.width >= 0.92 * top) scale = Math.min(scale, roomW / ln.width);
    }
    const scales = slides.map(sl => Math.min(scale, fitH(sl), fitW(sl)));
    // 장의 이름표: 장의 순서를 바꾸거나 겹쳐 넣을 때 장을 가리키는 데 쓴다(줄 나눔이 바뀌어도 첫 글자 자리가 같으면 같은 장)
    // 줄의 이름표도 같은 식으로 붙인다(사람이 줄을 옮긴 자리를 기억하는 데 쓴다)
    for (const ln of lines) {
      const g = ln.segs.find(q => !q.fixed), part = lines.filter(q => q.typed === ln.typed && q.typed >= 0).indexOf(ln);
      ln.key = ln.typed >= 0 ? 't' + slotKey(seq.slots[fitted.info[ln.typed].from]) + (part > 0 ? '+' + part : '') : 'a' + g.sys + ':' + g.x0 + ':' + g.verse + '#' + ln.rep;
    }
    const keys = slides.map(sl => sl[0].key);
    const info = fitted ? { rows: fitted.info, extra: fitted.extra, rest: fitted.rest } : lyr.length ? { rows: [], extra: lyr.length, rest: true } : null;
    const spans = list.filter(t => t.rep).map(t => ({ id: t.rep, sys: t.sys, x0: t.x0, x1: t.x1, lane: t.lane }));
    return { lines, slides, scale, scales, keys, scaleH, gap, keep, perSlide, fit: info, slots: seq.slots, pen: seq.pen, ends, spans };
  }

  /* ---------- 6. 가사 대본으로 짜기 ---------- */
  // 가사 글(대본)이 차례와 줄을 정한다. 줄마다 악보에서 그 줄이 적힌 자리를 따로 찾고(읽은 글자는 자리를 찾는 데만 쓴다),
  // 찾은 구간을 오려 대본의 글자를 새로 써 넣는다. 도돌이표나 절의 차례는 읽지 않는다: 대본에 적힌 차례가 곧 부르는 차례다

  // 한글 한 글자를 첫소리·가운뎃소리·끝소리로
  function jamo(ch) {
    const c = ch ? ch.charCodeAt(0) - 0xac00 : -1;
    return c < 0 || c > 11171 ? null : [Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28];
  }
  // 두 글자가 닮은 정도(0~1). 읽지 못한 자리는 어느 글자와도 조금 닮았다고 본다
  function alike(a, b) {
    if (!b) return 0.3;
    if (a === b) return 1;
    const p = jamo(a), q = jamo(b);
    if (!p || !q) return 0;
    return (p[0] === q[0] ? 0.4 : 0) + (p[1] === q[1] ? 0.35 : 0) + (p[2] === q[2] ? 0.25 : 0);
  }
  // 가사 줄(단·줄)마다 글자 자리의 열 [{ sys, row, slots: [{ x, ch, blob }] }].
  // 읽은 글자가 있는 덩이는 읽은 글자 수만큼, 없는 덩이는 폭으로 어림한 수만큼 자리를 둔다
  function tracksOf(model) {
    const out = [];
    model.systems.forEach((s, si) => s.blobs.forEach((row, ri) => {
      const slots = [];
      for (const b of row) {
        if (b.dash) continue;
        const chars = b.text ? [...b.text].filter(c => c.trim()) : [], k = chars.length || b.n, w = (b.b - b.a + 1) / k;
        for (let q = 0; q < k; q++) slots.push({ x: b.a + (q + 0.5) * w, ch: jamo(chars[q]) ? chars[q] : '', blob: b });
      }
      if (slots.length) out.push({ sys: si, row: ri, slots });
    }));
    return out;
  }

  const BASE = 0.3, SKIP = 0.45;
  // 줄 text를 자리 열 seq의 어느 구간에 놓는 것이 가장 맞는지. 구간의 앞뒤는 자유롭고(starts를 주면 그 자리에서만 시작), 줄의 글자는 모두 쓴다.
  // 자리가 하나 남거나(악보에 군더더기) 글자가 하나 남는(악보에서 글자를 놓침) 것을 조금씩 허용한다.
  // 끝나는 자리마다 가장 좋은 것 하나씩 [{ score, a, b }] (a, b: 맞댄 첫 자리와 끝 자리)
  function alignLine(text, seq, starts) {
    const N = text.length, M = seq.length, D = [], from = [];
    for (let i = 0; i <= N; i++) { D.push(new Float32Array(M + 1).fill(-1e9)); from.push(new Int8Array(M + 1)); }
    for (let j = 0; j <= M; j++) D[0][j] = !starts || starts(j) ? 0 : -1e9;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
      const v = D[i][j];
      if (v < -1e8) continue;
      if (i < N && j < M) { const w = v + alike(text[i], seq[j].ch) - BASE; if (w > D[i + 1][j + 1]) { D[i + 1][j + 1] = w; from[i + 1][j + 1] = 1; } }
      if (i > 0 && i < N && j < M && v - SKIP > D[i][j + 1]) { D[i][j + 1] = v - SKIP; from[i][j + 1] = 2; }
      if (i < N && v - SKIP > D[i + 1][j]) { D[i + 1][j] = v - SKIP; from[i + 1][j] = 3; }
    }
    const out = [];
    for (let e = 0; e <= M; e++) {
      if (D[N][e] < -1e8) continue;
      let i = N, j = e, first = -1, last = -1;
      while (i > 0) { const f = from[i][j]; if (f === 1) { i--; j--; if (last < 0) last = j; first = j; } else if (f === 2) j--; else i--; }
      if (first >= 0) out.push({ score: D[N][e], a: first, b: last });
    }
    return out;
  }
  // 구간이 정해진 줄: 글자마다 그 구간의 어느 자리인지(없으면 -1). 글자와 자리를 모두 차례대로 쓴다
  function matchUp(text, slots) {
    const N = text.length, M = slots.length;
    if (N === M) return text.map((_, i) => i);
    const D = [], from = [];
    for (let i = 0; i <= N; i++) { D.push(new Float32Array(M + 1).fill(-1e9)); from.push(new Int8Array(M + 1)); }
    D[0][0] = 0;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
      const v = D[i][j];
      if (v < -1e8) continue;
      if (i < N && j < M) { const w = v + alike(text[i], slots[j].ch) - BASE; if (w > D[i + 1][j + 1]) { D[i + 1][j + 1] = w; from[i + 1][j + 1] = 1; } }
      if (j < M && v - SKIP > D[i][j + 1]) { D[i][j + 1] = v - SKIP; from[i][j + 1] = 2; }
      if (i < N && v - SKIP > D[i + 1][j]) { D[i + 1][j] = v - SKIP; from[i + 1][j] = 3; }
    }
    const map = new Array(N).fill(-1);
    for (let i = N, j = M; i > 0 || j > 0;) { const f = from[i][j]; if (f === 1) { i--; j--; map[i] = j; } else if (f === 2) j--; else i--; }
    return map;
  }

  // 대본의 줄들을 차례대로 놓되, 줄마다 후보를 여럿 들고 가서 전체로 가장 맞는 조합을 고른다.
  // 앞 줄이 끝난 바로 다음 자리에서 시작하는 후보는 더 믿는다(대본의 줄은 대개 악보에서도 이어져 있다).
  // 어디에도 맞지 않는 줄은 못 찾은 것으로 둔다.
  //  lines: [{ text: [글자…], pin: { A: { k, i }, B: { k, i } } | null }]  pin은 사람이 잡아 준 구간(k 가사 줄 번호, i 자리 번호)
  //  → 줄마다 { A, B, q(0~1 맞은 정도), near(앞 줄 바로 뒤에서 이어졌는지), pinned, parts } 또는 null
  //     parts: 줄이 악보의 두 군데에 나뉘어 적혔을 때(2절의 끝과 2번 묶음표처럼) 그 두 구간 [{ A, B, n(글자 수) }, …]
  function locate(tracks, lines, opt) {
    const o = Object.assign({ none: 0.38, bonus: 0.25, keep: 8 }, opt);
    // 줄이 지나갈 수 있는 길: 가사 줄 하나, 또는 그 줄에서 다음 단의 가사 줄로 이어지는 것
    const paths = [];
    tracks.forEach((t, k) => {
      const own = t.slots.map((s, i) => ({ ch: s.ch, k, i }));
      paths.push({ split: -1, seq: own });
      const nextSys = tracks.filter(u => u.sys > t.sys).map(u => u.sys).sort((a, b) => a - b)[0];
      tracks.forEach((u, q) => { if (u.sys === nextSys) paths.push({ split: own.length, seq: own.concat(u.slots.map((s, i) => ({ ch: s.ch, k: q, i }))) }); });
    });
    const follows = (A, e) => !!e && ((A.k === e.k && A.i === e.i + 1)
      || (A.i === 0 && e.i === tracks[e.k].slots.length - 1 && tracks[A.k].sys > tracks[e.k].sys && tracks[A.k].sys <= tracks[e.k].sys + 2));
    // 줄 하나의 후보들: 어디서든 시작하는 것 가운데 좋은 것들과, 앞 줄 후보의 끝 바로 뒤에서 시작하는 것
    const candidates = (text, ends) => {
      const full = (1 - BASE) * text.length, found = new Map();
      const add = (p, c) => {
        if (p.split >= 0 && (c.a >= p.split || c.b < p.split)) return;             // 이어진 길은 두 줄에 걸칠 때만
        const A = p.seq[c.a], B = p.seq[c.b], key = A.k + ':' + A.i + ':' + B.k + ':' + B.i, q = c.score / full;
        if (!found.has(key) || found.get(key).q < q) found.set(key, { q, A: { k: A.k, i: A.i }, B: { k: B.k, i: B.i }, seq: p.seq.slice(c.a, c.b + 1) });
      };
      for (const p of paths) {
        for (const c of alignLine(text, p.seq)) add(p, c);
        if (ends.length) for (const c of alignLine(text, p.seq, j => j < p.seq.length && ends.some(e => follows(p.seq[j], e)))) add(p, c);
      }
      const all = [...found.values()].sort((a, b) => b.q - a.q);
      // 한 군데로 놓으면 줄의 한쪽 끝 세 글자 이상이 통째로 안 맞는 줄: 앞부분과 뒷부분(저마다 세 글자 이상)을 따로 찾아
      // 둘 다 잘 맞고 이은 것이 훨씬 나으면 그것도 후보다(대본의 글자가 악보와 한두 자 다른 줄은 여기에 들지 않는다)
      const loose = c => {
        const map = matchUp(text, c.seq), bad = text.map((ch, i) => map[i] < 0 || alike(ch, c.seq[map[i]].ch) < 0.7);
        let head = 0, tail = 0;
        while (head < bad.length && bad[head]) head++;
        while (tail < bad.length && bad[bad.length - 1 - tail]) tail++;
        return Math.max(head, tail) >= 3;
      };
      if (text.length >= 6 && (!all.length || (all[0].q < 0.85 && loose(all[0])))) {
        const bestOf = part => {
          let top = null;
          for (const p of paths) for (const c of alignLine(part, p.seq)) {
            if (p.split >= 0 && (c.a >= p.split || c.b < p.split)) continue;
            if (!top || c.score > top.score) top = { score: c.score, A: { k: p.seq[c.a].k, i: p.seq[c.a].i }, B: { k: p.seq[c.b].k, i: p.seq[c.b].i }, n: part.length };
          }
          return top;
        };
        let two = null;
        for (let cut = 3; cut <= text.length - 3; cut++) {
          const a = bestOf(text.slice(0, cut)), b = a && bestOf(text.slice(cut));
          if (!b || Math.min(a.score / cut, b.score / (text.length - cut)) < 0.75 * (1 - BASE)) continue;
          if (!two || a.score + b.score > two.score) two = { score: a.score + b.score, a, b };
        }
        const q = two ? two.score / full - 0.1 : -1;
        if (q > (all.length ? all[0].q : 0) + 0.15) all.unshift({ q, A: two.a.A, B: two.b.B, parts: [two.a, two.b] });
      }
      return all.slice(0, o.keep).concat(all.slice(o.keep).filter(c => ends.some(e => follows(c.A, e))));
    };
    // 상태: 여기까지 놓은 한 가지 방법 { total, end(마지막으로 놓은 줄의 끝), pick(이 줄의 후보 또는 null), back }
    let beam = [{ total: 0, end: null, pick: null, back: null }];
    for (const ln of lines) {
      const next = [];
      if (ln.pin) for (const st of beam) next.push({ total: st.total + 1, end: ln.pin.B, pick: { q: 1, A: ln.pin.A, B: ln.pin.B, pinned: true }, near: follows(ln.pin.A, st.end), back: st });
      else {
        const cands = ln.text.length ? candidates(ln.text, beam.map(b => b.end).filter(Boolean)) : [];
        for (const st of beam) {
          next.push({ total: st.total + o.none, end: st.end, pick: null, back: st });
          for (const c of cands) { const near = follows(c.A, st.end); next.push({ total: st.total + c.q + (near ? o.bonus : 0), end: c.B, pick: c, near, back: st }); }
        }
      }
      // 같은 자리에서 끝난 것끼리는 가장 좋은 것만 남긴다
      const best = new Map();
      for (const n of next) { const key = n.end ? n.end.k + ':' + n.end.i : '-'; if (!best.has(key) || best.get(key).total < n.total) best.set(key, n); }
      beam = [...best.values()].sort((a, b) => b.total - a.total).slice(0, 4 * o.keep);
    }
    const out = [];
    for (let st = beam[0]; st && st.back; st = st.back) out.unshift(st.pick ? { A: st.pick.A, B: st.pick.B, q: st.pick.q, near: !!st.near, pinned: !!st.pick.pinned, parts: st.pick.parts || null } : null);
    return out;
  }

  // 글자 자리마다 제 음표를 짝짓는다: 글자와 (이어 받는 음이 아닌) 음표를 왼쪽부터 차례를 지키며 짝짓는다.
  // 덩이(낱말)의 첫 글자는 가로 자리가 가장 가까운 음표에, 같은 덩이의 다음 글자들은 그다음 음표들에 차례로 놓이게 한다:
  // 이어지는 글자의 자리 차이는 가볍게(CONT) 치고, 덩이 안에서 음표를 건너뛰면 그만큼 벌한다(SKIP).
  // 원본 가사를 음표보다 촘촘히 붙여 적은 악보에서 가까운 음표만 고르면 뒤로 갈수록 한 음표씩 밀리기 때문이다.
  // cont[i]: i번째 글자가 앞 글자와 같은 덩이인지. 음표가 글자보다 적게 읽혔으면 짝짓지 않는다
  function pairNotes(xs, on, cont, SP) {
    const n = xs.length, m = on.length, out = new Array(n).fill(null);
    if (!n || m < n) return out;
    const CONT = 0.3, SKIP = (SP || 16);
    const INF = 1e15, cost = [], pick = [];
    for (let i = 0; i < n; i++) {
      cost.push(new Float64Array(m).fill(INF)); pick.push(new Int32Array(m).fill(-1));
      const w = cont && cont[i] ? CONT : 1, pen = cont && cont[i] ? SKIP : 0;
      // best: 앞 글자를 j' < j에 놓은 값 가운데 cost[i-1][j'] + pen·(j - j' - 1)이 가장 작은 것(pen·j'를 빼 둔 값으로 늘 갱신)
      let best = INF, arg = -1;
      for (let j = i; j < m; j++) {
        if (i && j > 0 && cost[i - 1][j - 1] < INF) { const v = cost[i - 1][j - 1] - pen * (j - 1); if (v < best) { best = v; arg = j - 1; } }
        if (i && arg < 0) continue;
        cost[i][j] = w * Math.abs(xs[i] - on[j].x) + (i ? best + pen * (j - 1) : 0); pick[i][j] = arg;
      }
    }
    let j = -1, best = INF;
    for (let q = n - 1; q < m; q++) if (cost[n - 1][q] < best) { best = cost[n - 1][q]; j = q; }
    for (let i = n - 1; i >= 0 && j >= 0; i--) { out[i] = on[j]; j = pick[i][j]; }
    return out;
  }
  // 짝지을 음표: 이어 받는 음은 빼고, 반 칸보다 가까이 붙은 것(한 음표를 두 번 읽은 것)은 하나로 친다
  const onsets = (s, SP) => { const out = []; for (const q of s.notes) if (!q.tied && !(out.length && q.x - out[out.length - 1].x < 0.5 * SP)) out.push(q); return out; };
  // 단 s의 lo~hi 열에서 악보 잉크가 한 칸에 얼마나 있는지
  const inkAt = (model, s, x) => { let n = 0; for (let y = s.upLimit; y <= s.staffBottom; y++) { const o = y * model.W + x; if (model.sym[o] && !model.text[o]) n++; } return n; };
  // 가장 넓게 빈(오선만 지나는) 곳의 가운데 열. 없으면 -1
  function widestFree(model, s, lo, hi) {
    let best = null, run = null;
    for (let x = lo; x <= hi + 1; x++) {
      if (x <= hi && !inkAt(model, s, x)) { if (run) run[1] = x; else run = [x, x]; }
      else if (run) { if (!best || run[1] - run[0] > best[1] - best[0]) best = run; run = null; }
    }
    return best ? (best[0] + best[1]) >> 1 : -1;
  }
  // 가사 줄 c(단 s, 그 단의 마디 own, 글자 자리 t.slots, 짝지은 음표 noteOf)에서 i번째 글자 앞을 가르는 열(왼쪽 조각의 마지막 열).
  // 앞 글자의 마지막 음표(붙임줄로 이어 받는 음까지)와 이 글자의 음표 사이에 마디줄이 있으면 마디줄에서,
  // 없으면 앞 음표 바로 뒤(쉼표 앞)의 빈칸에서, 빈칸이 없으면 잉크가 가장 적은 열에서 가른다
  function cutBefore(model, c, i) {
    const { SP } = model, { t, s, own, noteOf } = c;
    const L = t.slots[i - 1], R = t.slots[i], next = noteOf[i], from = noteOf[i - 1];
    const inner = own.slice(0, -1).map(b => b.x1);
    if (next) {
      let last = null;
      for (const q of s.notes) if (q.x < next.x && q.x >= (from ? from.x : own[0].x0) && (!last || q.x > last.x)) last = q;
      if (last) {
        const line = inner.find(x => x > last.x && x < next.x);
        if (line !== undefined) return line;
        const rest = s.rests.find(q => q[0] > last.x && q[0] < next.x);
        const lo = Math.round(last.x + 0.6 * SP), hi = Math.round((rest ? rest[0] : next.x - 0.6 * SP) - 1);
        const x = widestFree(model, s, lo, hi);
        if (x >= 0) return x;
        let thin = -1, least = Infinity;
        for (let q = lo; q <= hi; q++) { const ink = inkAt(model, s, q); if (ink < least) { least = ink; thin = q; } }
        if (thin >= 0) return thin;
      }
    }
    // 음표를 짝짓지 못한 곳: 가사 틈에 놓인 마디줄, 없으면 가장 넓은 빈칸
    const a = L.blob === R.blob ? Math.round((L.x + R.x) / 2) : L.blob.b + 1, b = L.blob === R.blob ? a : R.blob.a - 1;
    const lines = inner.filter(x => x >= a - 0.5 * SP && x <= b + 0.5 * SP);
    if (lines.length) return lines[lines.length - 1];
    const lo = Math.max(own[0].x0 + 1, Math.round(a - 0.3 * SP)), hi = Math.min(own[own.length - 1].x1 - 1, Math.round(b + 0.3 * SP));
    const x = widestFree(model, s, lo, hi);
    return x >= 0 ? x : Math.max(lo, Math.min(hi, (a + b) >> 1));
  }

  // opt: text(가사 대본), lines(장당 줄 수. 대본에 빈 줄이 있으면 빈 줄에서 장을 바꾼다), lyric(가사 크기 배수), chords, measure,
  //      pins(사람이 잡아 준 구간: 줄 이름표 → { from: { sys, row, i }, to: { sys, row, i } })
  // 돌려주는 것은 plan과 같은 꼴(lines, slides, scale, scales, keys, scaleH, gap, perSlide)에 더해
  //  script: 대본의 줄마다 { row(가사 칸의 몇째 줄), key(이름표), ok, weak(덜 맞아서 살펴볼 줄), pinned, two(두 군데에 나뉜 줄), from, to, span: [{ sys, row, x0, x1 }], slide }
  //  tracks: 가사 줄마다 글자 자리의 열(원본 위에서 구간을 잡을 때 쓴다)
  function planScript(model, opt) {
    opt = opt || {};
    const { systems, bars, SP, em } = model;
    const perSlide = Math.max(1, opt.lines || 2), o = { chords: !!opt.chords, lyric: opt.lyric || 1 }, staff = staffOf(opt);
    const lyr = parseLyrics(opt.text, opt.measure), tracks = tracksOf(model);
    const trackAt = z => tracks.findIndex(t => t.sys === z.sys && t.row === z.row);
    // 줄의 이름표: 견줄 글자(띄어쓰기와 부호를 뺀 것)와 같은 글자의 줄 가운데 몇째인지
    const seen = new Map();
    const script = lyr.map(L => {
      const units = L.tokens.filter(t => t.u > 0), text = units.map(t => [...t.s][0]), id = text.join(''), nth = seen.get(id) || 0;
      seen.set(id, nth + 1);
      return { row: L.row, page: L.page, L, text, key: id + '#' + nth };
    });
    const pinOf = q => {
      const p = (opt.pins || {})[q.key];
      if (!p) return null;
      const a = trackAt(p.from), b = trackAt(p.to);
      if (a < 0 || b < 0 || !tracks[a].slots[p.from.i] || !tracks[b].slots[p.to.i]) return null;
      if (a === b ? p.from.i > p.to.i : tracks[b].sys <= tracks[a].sys) return null;
      return { A: { k: a, i: p.from.i }, B: { k: b, i: p.to.i } };
    };
    const found = locate(tracks, script.map(q => ({ text: q.text, pin: pinOf(q) })));

    // 가사 줄마다 자를 때 쓸 것들
    const ctxs = new Map();
    const ctx = k => {
      if (!ctxs.has(k)) { const t = tracks[k], s = systems[t.sys]; ctxs.set(k, { t, s, own: bars.filter(b => b.sys === t.sys), noteOf: pairNotes(t.slots.map(q => q.x), onsets(s, SP), t.slots.map((q, i) => i > 0 && q.blob === t.slots[i - 1].blob), SP) }); }
      return ctxs.get(k);
    };
    const barAt = (c, x) => c.own.find(b => x >= b.x0 && x <= b.x1) || (x < c.own[0].x0 ? c.own[0] : c.own[c.own.length - 1]);
    // 줄의 왼쪽 끝: 첫 글자 앞을 가른 자리. 다만 그 글자의 마디보다 앞선 마디(쉼표뿐인 마디)는 넣지 않는다
    const leftOf = (k, i) => { const c = ctx(k), b = barAt(c, (c.noteOf[i] || c.t.slots[i]).x).x0; return i > 0 ? Math.max(cutBefore(model, c, i) + 1, b) : b; };
    // 줄의 오른쪽 끝: 다음 글자 앞을 가른 자리. 다만 끝 글자의 음(붙임줄로 이어 받는 음까지)이 든 마디를 넘지 않는다
    const rightOf = (k, j) => {
      const c = ctx(k);
      let x = (c.noteOf[j] || c.t.slots[j]).x;
      const nextOn = Math.min(Infinity, ...c.s.notes.filter(q => !q.tied && q.x > x).map(q => q.x));
      for (const h of c.s.held) if (h > x && h < nextOn) x = Math.max(x, h);
      const b = barAt(c, x).x1;
      return j < c.t.slots.length - 1 ? Math.min(cutBefore(model, c, j + 1), b) : b;
    };

    const lines = [], info = [];
    script.forEach((q, k) => {
      const f = found[k];
      if (!f) { info.push({ row: q.row, key: q.key, ok: false }); return; }
      const ta = tracks[f.A.k], tb = tracks[f.B.k], segs = [], S = [];
      // 글자 자리마다 짝지은 음표(noteOf)가 있으면 그 음표 머리 밑에 놓는다. 원본 가사가 음표보다 촘촘히 적혀 글자 자리가 음표와 어긋난 악보가 있어서다
      const take = (k2, a, b, seg) => { const t = tracks[k2], no = ctx(k2).noteOf; for (let i = a; i <= b; i++) S.push({ x: no[i] ? no[i].x : t.slots[i].x, ch: t.slots[i].ch, seg }); };
      // 줄의 구간(두 군데에 나뉘어 적힌 줄은 구간이 둘): 한 가사 줄 안이면 조각 하나, 다음 단으로 넘어가면 두 조각
      for (const z of f.parts || [f]) {
        const t1 = tracks[z.A.k], t2 = tracks[z.B.k], n = segs.length;
        if (z.A.k === z.B.k) {
          take(z.A.k, z.A.i, z.B.i, n);
          segs.push({ sys: t1.sys, x0: leftOf(z.A.k, z.A.i), x1: rightOf(z.A.k, z.B.i), verse: t1.row });
        } else {
          const ca = ctx(z.A.k), cb = ctx(z.B.k);
          take(z.A.k, z.A.i, t1.slots.length - 1, n); take(z.B.k, 0, z.B.i, n + 1);
          segs.push({ sys: t1.sys, x0: leftOf(z.A.k, z.A.i), x1: ca.own[ca.own.length - 1].x1, verse: t1.row });
          segs.push({ sys: t2.sys, x0: cb.own[0].x0, x1: rightOf(z.B.k, z.B.i), verse: t2.row });
        }
      }
      for (const g of segs) if (g.x1 < g.x0) g.x1 = g.x0;
      // 글자마다 놓을 자리: 맞댄 글자 자리. 자리를 못 받은 글자는 양옆 글자 사이의 남는 음표에, 음표 수가 맞지 않으면 그 사이에 고르게
      const map = matchUp(q.text, S), at = q.text.map((_, u) => (map[u] >= 0 ? { x: S[map[u]].x, seg: S[map[u]].seg } : null));
      for (let u = 0; u < at.length; u++) {
        if (at[u]) continue;
        let v = u;
        while (v < at.length && !at[v]) v++;
        const P = at[u - 1] || null, N = at[v] || null, n = v - u, seg = P ? P.seg : N ? N.seg : 0, g = segs[seg];
        const lo = P && P.seg === seg ? P.x : g.x0, hi = N && N.seg === seg ? N.x : g.x1;
        const free = systems[g.sys].notes.filter(z => !z.tied && z.x > lo + 0.3 * em && z.x < hi - 0.3 * em).map(z => z.x);
        for (let w = 0; w < n; w++) at[u + w] = { x: free.length === n ? free[w] : lo + (hi - lo) * (w + 1) / (n + 1), seg };
        u = v - 1;
      }
      const tokens = [];
      let u = 0;
      for (const tk of q.L.tokens) {
        let a;
        if (tk.u > 0) a = at[u++];
        else {
          const P = u > 0 ? at[u - 1] : null, N = u < at.length ? at[u] : null;
          a = P && N && P.seg === N.seg ? { x: (P.x + N.x) / 2, seg: P.seg } : P ? { x: P.x + 0.7 * em, seg: P.seg } : N ? { x: N.x - 0.7 * em, seg: N.seg } : { x: segs[0].x0, seg: 0 };
        }
        const g = segs[a.seg];
        tokens.push({ s: tk.s, w: tk.w, sp: tk.sp, dash: tk.dash, seg: a.seg, x: Math.max(g.x0, Math.min(g.x1, a.x)) });
      }
      const ln = { segs, tokens, typed: k, verse: ta.row, key: 'L' + q.key };
      lines.push(ln);
      info.push({
        row: q.row, key: q.key, ok: true, weak: !f.pinned && f.q < 0.6, pinned: f.pinned, two: !!f.parts, line: ln,
        from: { sys: ta.sys, row: ta.row, i: f.A.i }, to: { sys: tb.sys, row: tb.row, i: f.B.i },
        span: segs.map(g => ({ sys: g.sys, row: g.verse, x0: g.x0, x1: g.x1 }))
      });
    });

    // 배율은 높이로 정한다: 가장 키 큰 줄 perSlide개가 한 장에 들어가야 한다(음자리표가 붙은 첫 줄의 키로 잰다)
    const gap = 0.5 * SP, roomH = OUT_H - CONTENT_TOP - MARGIN_BOTTOM, roomW = OUT_W - 2 * MARGIN_X;
    const typedH = Math.round(0.3 * SP) + Math.ceil(o.lyric * em * 1.2);
    let tall = 0;
    for (const ln of lines) {
      const g0 = ln.segs[0], s = systems[g0.sys];
      const sg = shapeLine(model, { segs: [{ sys: g0.sys, x0: s.pre[0], x1: s.pre[1], verse: g0.verse, fixed: true }].concat(ln.segs.map(g => Object.assign({}, g))) }, o);
      tall = Math.max(tall, sg.up + sg.dn + typedH);
    }
    let scale = Math.min(MAX_SCALE, roomH / (perSlide * Math.max(1, tall) + (perSlide - 1) * gap));
    scale *= staff; o.lyric /= staff;
    const scaleH = scale;

    // 장으로 묶기: 대본에 빈 줄이 있으면 빈 줄에서 장을 바꾸고, 없으면 장당 줄 수대로 묶는다(못 찾은 줄은 건너뛴다)
    const slides = [], paged = lyr.some(l => l.page);
    let fresh = true;
    info.forEach((r, k) => {
      if (paged && script[k].page) fresh = true;
      if (!r.ok) return;
      const cur = slides[slides.length - 1];
      if (!cur || (paged ? fresh : cur.length >= perSlide)) slides.push([r.line]); else cur.push(r.line);
      fresh = false;
      r.slide = slides.length - 1;
    });
    for (const sl of slides) sl.forEach((ln, li) => { dress(model, ln, li === 0); shapeLine(model, ln, o); });
    // 배율은 곡 전체에 하나다. 다만 줄이 장당 줄 수보다 많은 장과 가로로 많이 넘치는 줄이 있는 장은 그 장만 더 줄여 넣는다
    const fitH = sl => roomH / (sl.reduce((m, ln) => m + ln.height, 0) + (sl.length - 1) * gap);
    const fitW = sl => roomW / Math.max(...sl.map(ln => ln.width));
    const top = scale;
    for (const sl of slides) {
      if (sl.length <= perSlide) scale = Math.min(scale, fitH(sl));
      for (const ln of sl) if (roomW / ln.width >= 0.92 * top) scale = Math.min(scale, roomW / ln.width);
    }
    const scales = slides.map(sl => Math.min(scale, fitH(sl), fitW(sl)));
    for (const r of info) delete r.line;
    return { lines, slides, scale, scales, keys: slides.map(sl => sl[0].key), scaleH, gap, perSlide, script: info, tracks };
  }

  /* ---------- 7. 가사 글 다루기 ---------- */

  const slotKey = t => t.sys + ':' + t.ri + ':' + t.blob.a + ':' + t.q + '#' + t.rep;
  const lineText = toks => toks.map((t, i) => (i && t.sp ? ' ' : '') + t.s).join('');
  const joinLines = L => L.map((l, i) => (i && l.page ? '\n' : '') + lineText(l.tokens)).join('\n');
  // 낱개들을 길이 비율 f(0~1)에 가장 가까운 자리에서 둘로 가른다
  // 장 바꿈을 n줄마다 다시 놓는다
  function repage(text, n, measure) {
    const L = parseLyrics(text, measure);
    L.forEach((l, i) => { l.page = i > 0 && i % Math.max(1, n) === 0; });
    return joinLines(L);
  }
  // 읽어 낸 가사(덩이마다 blob.text)로 가사 글을 짠다.
  // 줄 나눔: 악보에서 이어지지 않는 곳은 반드시 나누고, 이어진 구간 안에서는 가로에 들어가는 한 줄을 채우되
  // 가사가 넓게 빈 곳·마디줄에서 나누는 쪽을 고른다. 끝으로 실제 너비를 재어 넘치는 줄은 더 나눈다.
  function draft(model, opt) {
    opt = opt || {};
    const { bars, systems } = model;
    const keep = opt.keep || bars.map(b => b.lyric), breaks = opt.breaks || new Set();
    const sx = stretchesOf(model, keep, breaks, true, opt.repeats), { slots, pen } = sequence(model, sx), N = slots.length;
    if (!N) return '';
    const start = new Uint8Array(N), hard = new Uint8Array(N + 1);
    hard[0] = hard[N] = 1;
    for (let c = 1; c < N; c++) {
      const L = slots[c - 1], R = slots[c];
      let joined = true;
      for (let k = L.k; k < R.k; k++) joined = joined && sx.link[k];
      // 토막 사이에서 구절이 끝난 자리도 반드시 나눈다
      hard[c] = !joined || (L.k !== R.k && pen[c] === 0) ? 1 : 0; start[c] = hard[c];
    }
    // 장은 장당 줄 수마다 바꾼다(빈 줄)
    const perSlide = Math.max(1, opt.lines || 2);
    // 장 나누기: 장마다 장당 줄 수까지 담되, 장은 되도록 구절이 새로 시작하는 줄(단이 바뀌며 노래가 쉬는 곳, 반드시 나누는 자리)에서 바꾼다.
    // 그런 자리가 아닌 데서 바꾸는 값 1.5, 줄이 덜 찬 장은 모자란 줄마다 0.5. 악보에서 앞으로 되돌아가는 자리(뒤로 보낸 2절)에서는 늘 바꾼다
    // 줄의 첫 자리들과, 그 줄에서 구절이 새로 시작하는지(장을 바꾸기 좋은 자리).
    // 앞 줄이 이어지는 말(~와 ~과 ~고 ~며 ~서 ~면 ~니, 조사 의·를·을·에·께·도·로)로 끝나면 단이 바뀌어도 말은 이어진다(존귀와 위엄과 / 능력과 아름다움)
    const heads = () => {
      const ls = [];
      for (let c = 0; c < N; c++) if (!c || start[c]) ls.push(c);
      const tail = c => { const t = slots[c - 1]; return [...(t.blob.text || '')][t.q] || ''; };
      return { ls, strong: ls.map((c, j) => j === 0 || (!!hard[c] && !/^[와과고며서면니의를을에께도로]$/.test(tail(c)))) };
    };
    const pages = () => {
      const { ls, strong } = heads();
      const m = ls.length, back = ls.map((c, j) => j > 0 && sx.list[slots[c].k].bars[0] < sx.list[slots[c - 1].k].bars[0]);
      const g = new Float64Array(m + 1).fill(Infinity), from = new Int32Array(m + 1);
      g[0] = 0;
      for (let j = 1; j <= m; j++) for (let n = 1; n <= perSlide && n <= j; n++) {
        const i = j - n;
        let ok = true;
        for (let q = i + 1; q < j && ok; q++) ok = !back[q];
        if (!ok) continue;
        // 구절 중간에서 시작한 장에 새 구절(단)이 섞이면(부르는노래 / 예수만물의주) 1.5를 더 친다
        const head = strong[i];
        let mix = false;
        for (let q = i + 1; q < j && !head && !mix; q++) mix = strong[q];
        const v = g[i] + (head ? 0 : 1.5) + (mix ? 1.5 : 0) + 0.5 * (perSlide - n);
        if (v < g[j]) { g[j] = v; from[j] = i; }
      }
      const out = new Set();
      for (let j = m; j > 0; j = from[j]) if (from[j] > 0) out.add(ls[from[j]]);
      return out;
    };
    const write = () => {
      let out = '';
      const page = pages();
      slots.forEach((t, c) => {
        // 한글이 글자 수대로 읽힌 덩이는 자리마다 한 자씩, 그 밖의 덩이(로마자 낱말 등)는 첫 자리에 통째로 적는다
        const g = [...(t.blob.text || '')], whole = g.length && !(g.length === t.n && g.every(ch => isWide(ch) || ch === '\u25a1'));
        const ch = whole ? (t.q ? '' : (c && !start[c] ? ' ' : '') + g.join('')) : g[t.q] || '\u25a1';
        if (c && start[c]) out += page.has(c) ? '\n\n' : '\n';
        out += ch;
      });
      return out;
    };
    const roomW = OUT_W - 2 * MARGIN_X;
    // 줄의 너비 어림: 원본에서 차지하는 가로 길이에, 가사를 키우느라 벌어지는 몫과 음자리표 자리를 더한다
    const first = plan(model, Object.assign({}, opt, { text: write() }));
    const room = roomW / first.scaleH, preW = Math.max(...systems.map(s => s.pre[1] - s.pre[0] + 1));
    const at = new Float64Array(N), edge = new Float64Array(N + 1);
    let off = 0;
    slots.forEach((t, c) => {
      const u = sx.list[t.k];
      if (c && slots[c - 1].k !== t.k) off += sx.list[slots[c - 1].k].x1 - sx.list[slots[c - 1].k].x0 + 1;
      at[c] = off + t.x - u.x0;
    });
    for (let c = 0; c <= N; c++) {
      const L = slots[c - 1], R = slots[c];
      edge[c] = !L ? at[0] - R.x + sx.list[R.k].x0 : !R ? at[N - 1] + sx.list[L.k].x1 - L.x : L.k === R.k ? (at[c - 1] + at[c]) / 2 : at[c] - R.x + sx.list[R.k].x0;
    }
    // 한 줄에 들어가는지는 글자 자리마다 차지할 너비로 잰다: 그 자리의 악보(음표가 없는 빈 열은 줄여 붙인다)와 키운 글자 가운데 넓은 쪽.
    // 음표가 성긴 악보는 원본에서 길어 보여도 줄여 붙이면 한 줄에 든다. 줄의 길고 짧음(est)은 원본에서 차지하는 길이로 견준다
    const tight = Math.round(0.7 * model.SP), glyph = 1.05 * Math.max(1, (opt.lyric || 1) / staffOf(opt)) * model.em, { sym, W } = model, chordText = model.text;
    const sum = new Float64Array(N + 1);
    slots.forEach((t, c) => {
      const u = sx.list[t.k], s = systems[t.sys], L = slots[c - 1], R = slots[c + 1];
      const xa = Math.round(L && L.k === t.k ? (L.x + t.x) / 2 : u.x0), xb = Math.round(R && R.k === t.k ? (R.x + t.x) / 2 : u.x1);
      let w = 0, run = 0;
      for (let x = xa; x <= xb; x++) {
        let on = false;
        for (let y = s.upLimit; y <= s.staffBottom && !on; y++) { const o = y * W + x; on = !!sym[o] && !chordText[o]; }
        if (on) { w += 1 + Math.min(run, tight); run = 0; } else run++;
      }
      sum[c + 1] = sum[c] + Math.max(w + Math.min(run, tight), glyph);
    });
    // 실제로 그려 보니 넘친 줄(과 그 줄을 품는 줄)은 들어가지 않는 것으로 친다
    const tooWide = [];
    const fits = (p, q) => sum[q] - sum[p] + preW <= room && !tooWide.some(r => p <= r[0] && q >= r[1]);
    // 낱말 가운데를 끊는 것보다는 조금(WIDE배까지) 넘치는 줄을 두고 그 장만 줄여 그리는 편이 낫다(예수만물의주 — 단 끝의 긴 음·이음줄이 자리를 차지하는 작은 악보)
    const WIDE = 1.4, squeeze = (p, q) => (sum[q] - sum[p] + preW) / room - 1;
    const loose = (p, q) => squeeze(p, q) <= WIDE - 1 && !tooWide.some(r => p <= r[0] && q >= r[1]);
    const est = (p, q) => 1.2 * (edge[q] - edge[p]) + preW;
    const layout = () => {
    start.set(hard.subarray(0, N));
    for (let a = 0; a < N;) {
      let b = a + 1;
      while (!hard[b]) b++;
      // 이어진 구간 [a,b)를 줄들로: 줄 바꾸는 자리의 값과 줄마다 남는 가로를 함께 줄인다
      const f = new Float64Array(b - a + 1).fill(Infinity), from = new Int32Array(b - a + 1);
      f[0] = 0;
      for (let c = a + 1; c <= b; c++) for (let q = a; q < c; q++) {
        const w = est(q, c);
        const inRoom = fits(q, c);
        if (!inRoom && !loose(q, c) && c - q > 1) continue;
        // 원본에서 긴 줄(줄여 붙여야 드는 줄)은 낱말 가운데를 끊는 것보다 나을 때만 쓴다
        const slack = Math.max(0, 1 - w / room), over = Math.max(0, w / room - 1);
        // 한두 글자만 남는 줄은 거의 언제나 구절이 잘못 나뉜 것이다. 세 글자 줄(되시며, 경배해)도 긴 음 뒤라도 앞뒤 줄에 붙인다
        // 노래가 쉬어 가는 자리(값 0)와 마디 끝의 긴 음 뒤(0.2 이하)는 줄이 짧아지더라도 끊는 편이 낫다
        const v = f[q - a] + (q > a ? 3 * pen[q] - (pen[q] <= 0.2 ? 1 : 0) : 0) + 1.5 * Math.max(0, slack - 0.25) ** 2 + (c - q <= 1 ? 0 : !inRoom ? 3.5 + 8 * squeeze(q, c) : over > 0 ? 1.2 + 3 * over : 0) + (b - a > 3 && c - q <= 3 ? (c - q === 1 ? 3.5 : c - q === 2 ? 3 : 2.5) : 0);
        if (v < f[c - a]) { f[c - a] = v; from[c - a] = q; }
      }
      for (let c = b; c > a; c = from[c - a]) if (from[c - a] > a) start[from[c - a]] = 1;
      a = b;
    }
    // 줄 끝 다듬기: 줄을 바꾸는 자리를 앞뒤 두 글자 안에서 끊는 값이 뚜렷이 낮은 곳(노래가 쉬어 가는 자리)으로 옮긴다.
    // 줄 길이를 고르게 하려다 구절 하나 앞뒤에서 끊긴 줄을 바로잡는다. 옮긴 뒤의 두 줄이 모두 한 줄에 들어갈 때만
    for (let c = 1; c < N; c++) {
      if (!start[c] || hard[c]) continue;
      let p = c - 1; while (p > 0 && !start[p]) p--;
      let q = c + 1; while (q < N && !start[q]) q++;
      let best = c;
      for (let d = -2; d <= 2; d++) {
        const t = c + d;
        if (t <= p || t >= q || hard[t]) continue;
        if (pen[t] + 0.45 < pen[best] && fits(p, t) && fits(t, q)) best = t;
      }
      if (best !== c) { start[c] = 0; start[best] = 1; if (best > c) c = best; }
    }
    };
    layout();
    let text = write();
    // 줄 너비 어림이 후해서 실제로 그린 줄이 넘치면, 그 줄(과 그 줄을 품는 줄)을 빼고 처음부터 다시 나눈다(넘친 줄만 쪼개면 구절이 어긋나기 쉽다)
    for (let round = 0; round < 6; round++) {
      const pl = plan(model, Object.assign({}, opt, { text }));
      if (!pl.fit) break;
      // 일부러 넘치게 둔 줄(어림으로도 안 드는 줄)은 WIDE배를 넘을 때만 뺀다
      const limit = ln => { const r = pl.fit.rows[ln.typed]; return r && !fits(r.from, r.to) ? WIDE : 1; };
      const wide = pl.lines.filter(ln => ln.typed >= 0 && ln.width * pl.scaleH / roomW > limit(ln)).map(ln => pl.fit.rows[ln.typed]).filter(r => r && r.to - r.from >= 2);
      if (!wide.length) break;
      for (const r of wide) tooWide.push([r.from, r.to]);
      layout(); text = write();
    }
    // 구절 덩이(장을 바꾸기 좋은 자리 사이)가 장당 줄 수보다 한 줄 많으면(한 단에 세 줄: 나의 모든 호흡 / 온 맘을 다해 / 부르는 노래),
    // 그 안에서 가장 약한 줄 끝(끊는 값이 가장 큰 곳) 하나를 지워 한 장에 담는다. 합친 줄이 한 줄에 들 때만
    if (perSlide >= 2) {
      const { ls, strong } = heads();
      let changed = false;
      for (let i = 0; i < ls.length;) {
        let j = i + 1;
        while (j < ls.length && !strong[j]) j++;
        if (j - i === perSlide + 1) {
          let best = -1;
          for (let q = i + 1; q < j; q++) {
            const a = ls[q - 1], b = q + 1 < ls.length ? ls[q + 1] : N;
            if (!(fits(a, b) || loose(a, b)) || hard[ls[q]] || b - a > 11) continue;
            if (best < 0 || pen[ls[q]] > pen[ls[best]]) best = q;
          }
          if (best >= 0) { start[ls[best]] = 0; changed = true; }
        }
        i = j;
      }
      if (changed) text = write();
      // 한 줄짜리 장이 남으면(부르는 노래), 바로 앞 장의 줄들 가운데 가장 약한 줄 끝을 지워 한 줄로 합치고 그 한 줄을 앞 장에 넣는다.
      // 장 수가 줄 때만 그렇게 한다(나의 모든 호흡 온 맘을 다해 / 부르는 노래)
      for (let round = 0; round < 8; round++) {
        const { ls } = heads(), page = pages(), groups = [];
        for (const c of ls) { if (!groups.length || page.has(c)) groups.push([]); groups[groups.length - 1].push(c); }
        let done = false;
        for (let s = 1; s < groups.length && !done; s++) {
          const P = groups[s - 1];
          if (groups[s].length !== 1 || P.length < perSlide) continue;
          let best = -1;
          for (let q = 1; q < P.length; q++) {
            const a = P[q - 1], b = q + 1 < P.length ? P[q + 1] : groups[s][0];
            // 합친 줄이 너무 긴 것(11자 넘게)은 하지 않는다
            if (!(fits(a, b) || loose(a, b)) || hard[P[q]] || b - a > 11) continue;
            if (best < 0 || pen[P[q]] > pen[P[best]]) best = q;
          }
          if (best < 0) continue;
          start[P[best]] = 0;
          const after = pages();
          if (after.size < page.size) { done = true; text = write(); } else start[P[best]] = 1;
        }
        if (!done) break;
      }
    }
    // 살펴보기(slides.html?debug): 글자 자리마다 끊는 값과 고른 줄 끝
    if (opt.trace) Object.assign(opt.trace, { fits, est, room, preW, glyph, sum: [...sum], tooWide: tooWide.map(r => r.slice()), hard: [...hard], list: sx.list.map((u, k) => ({ k, sys: u.sys, bars: u.bars.join(','), n: u.n, verse: u.verse, link: sx.link[k] })), slots: slots.map((t, c) => ({ c, k: t.k, sys: t.sys, x: Math.round(t.x), ch: [...(t.blob.text || '')][t.q] || '', pen: +pen[c].toFixed(2), start: start[c], hard: hard[c] })) });
    for (let round = 0; round < 16; round++) {
      const pl = plan(model, Object.assign({}, opt, { text }));
      if (!pl.fit) break;
      let worst = -1, over = 1.0;
      for (const ln of pl.lines) {
        if (ln.typed < 0) continue;
        const r = pl.fit.rows[ln.typed], v = ln.width * pl.scaleH / roomW / (r && !fits(r.from, r.to) ? WIDE : 1);
        if (v > over) { over = v; worst = ln.typed; }
      }
      const r = worst >= 0 ? pl.fit.rows[worst] : null;
      if (!r || r.to - r.from < 2) break;
      let best = -1, cost = Infinity;
      for (let c = r.from + 1; c < r.to; c++) {
        // 한두 글자만 떨어져 나가는 자리는 피한다
        const side = Math.min(c - r.from, r.to - c);
        const v = pen[c] + 2 * Math.abs((c - r.from) / (r.to - r.from) - 0.5) + (side <= 1 ? 2 : side === 2 ? 0.5 : 0);
        if (v < cost) { cost = v; best = c; }
      }
      if (best < 0 || start[best]) break;
      start[best] = 1; text = write();
    }
    return text;
  }

  /* ---------- 8. 장 그리기 ---------- */

  // 잉크까지의 거리(화소)를 R 안쪽에서만 잰다. 더 먼 곳은 R+1로 둔다(테두리는 r+0.5 안쪽만 쓰므로 그 밖은 셀 필요가 없다).
  // 세로로 가장 가까운 잉크(R에서 자름)를 먼저 구하고, 가로로 R 안의 열들에서 dx²+dy²의 가장 작은 값을 고른다. R 안에서는 정확한 유클리드 거리다
  function distanceWithin(mask, w, h, R) {
    const far = R + 1, col = new Uint8Array(w * h), out = new Float32Array(w * h).fill(far);
    for (let x = 0; x < w; x++) {
      let last = -far;
      for (let y = 0; y < h; y++) { const i = y * w + x; if (mask[i]) last = y; const d = y - last; col[i] = d > R ? far : d; }
      last = h + far;
      for (let y = h - 1; y >= 0; y--) { const i = y * w + x; if (mask[i]) last = y; const d = last - y; if (d < col[i]) col[i] = d; }
    }
    const big = far * far;
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let any = false;
      for (let x = 0; x < w; x++) if (col[o + x] <= R) { any = true; break; }
      if (!any) continue;
      for (let x = 0; x < w; x++) {
        let best = big;
        const a = x - R < 0 ? 0 : x - R, b = x + R >= w ? w - 1 : x + R;
        for (let q = a; q <= b; q++) { const dy = col[o + q]; if (dy <= R) { const dx = q - x, v = dx * dx + dy * dy; if (v < best) best = v; } }
        if (best < big) out[o + x] = Math.sqrt(best);
      }
    }
    return out;
  }

  // 장 안에서 줄마다 놓이는 자리(화소): { key, x, y, w, h }. y는 줄의 위 끝, h는 가사까지의 높이.
  // 남는 세로 공간의 일부를 줄 사이에 두고, 덩어리 전체는 화면 한가운데에 오도록 올려 놓는다
  // (제목 띠 때문에 위는 CONTENT_TOP부터라, 띠 아래 구역의 가운데에 두면 아래로 처져 보인다).
  // 첫 줄은 왼쪽, 다음 줄은 오른쪽으로 엇갈려 놓는다. moves: 줄 이름표 → 사람이 옮긴 만큼 [dx, dy]
  // pl.shift: 모든 장의 줄 덩어리를 위아래로 함께 옮기는 만큼(화소, 아래가 +). 화면 밖으로는 나가지 않고,
  // 제목이 있는 첫 장(pl.titled)에서는 제목 자리(CONTENT_TOP 위)로 올라가지 않는다
  function place(pl, index, moves) {
    const lines = pl.slides[index] || [], s = pl.scales[index] || pl.scale;
    const roomH = OUT_H - CONTENT_TOP - MARGIN_BOTTOM, used = lines.reduce((m, ln) => m + ln.height * s, 0);
    const free = Math.max(0, roomH - used - pl.gap * s * (lines.length - 1));
    const between = lines.length > 1 ? pl.gap * s + Math.min(free * 0.4 / (lines.length - 1), 0.3 * used / lines.length) : 0;
    const spare = roomH - used - between * (lines.length - 1);
    let y = CONTENT_TOP + Math.max(0, (spare + MARGIN_BOTTOM - CONTENT_TOP) / 2);
    const out = lines.map((ln, li) => {
      const w = Math.round(ln.width * s), h = Math.round(ln.height * s);
      const x = li % 2 === 0 || lines.length === 1 ? MARGIN_X : Math.max(MARGIN_X, OUT_W - MARGIN_X - w), top = Math.round(y);
      y += ln.height * s + between;
      return { key: ln.key, x, y: top, w, h };
    });
    if (pl.shift && out.length) {
      const up = index === 0 && pl.titled ? CONTENT_TOP : 0, a = out[0].y, b = Math.max(...out.map(o => o.y + o.h));
      const d = Math.max(Math.min(0, up - a), Math.min(Math.max(0, OUT_H - b), Math.round(pl.shift)));
      for (const o of out) o.y += d;
    }
    for (const o of out) {
      const mv = moves && moves[o.key];
      if (mv) { o.x = Math.max(0, Math.min(Math.max(0, OUT_W - o.w), o.x + mv[0])); o.y = Math.max(0, Math.min(Math.max(0, OUT_H - o.h), o.y + mv[1])); }
    }
    return out;
  }

  // 장 하나를 RGBA로. opt.chords: 코드 이름 넣기, opt.outline: 흰 테두리 굵기(화소, 0이면 없음), opt.moves: 사람이 옮긴 줄 자리(place 참고),
  // opt.invert: 획을 흰색으로, 테두리를 검은색으로(어두운 배경용), opt.title: {alpha, w, h, x, y} 제목 글자의 알파(0~1),
  // opt.glyph(글자열, 글자 크기 화소): 새로 쓸 가사를 그린 {alpha, w, h}(위 끝이 글자 칸의 위 끝)
  function render(model, pl, index, opt) {
    opt = opt || {};
    const { g0, bare, sym, text, W, SP, black, white, em } = model;
    const s = pl.scales[index] || pl.scale, span = Math.max(1, white - black), hide = opt.chords ? model.mark : text;
    const A = new Float32Array(OUT_W * OUT_H);
    // 그림의 짙기(0~1). 가려 둔 글자는 비운다. plain: 오선을 걷어 낸 그림에서 가져온다(오선은 따로 긋는다)
    const dark = (x, y, plain) => {
      const i = y * W + x;
      if (hide && hide[i]) return 0;
      if (plain) return bare[i] / 255;
      const v = (white - g0[i]) / span;
      return v < 0 ? 0 : v > 1 ? 1 : v;
    };
    const lines = pl.slides[index] || [];
    // 흐린 가장자리를 세운다. 크게 키울수록 경계가 여러 화소에 퍼지므로 그만큼 가파르게 세운다
    const soft = Math.max(0.16, Math.min(0.42, 0.48 / s)), floor = 0.4 - soft / 2;
    const put = (ox, oy, d) => {
      if (ox < 0 || ox >= OUT_W || oy < 0 || oy >= OUT_H) return;
      let a = (d - floor) / soft; a = a < 0 ? 0 : a > 1 ? 1 : a;
      const o = oy * OUT_W + ox;
      if (a > A[o]) A[o] = a;
    };
    const stamp = (t, x, y) => {
      for (let j = 0; j < t.h; j++) for (let i = 0; i < t.w; i++) {
        const ox = x + i, oy = y + j;
        if (ox < 0 || ox >= OUT_W || oy < 0 || oy >= OUT_H) continue;
        const a = t.alpha[j * t.w + i], o = oy * OUT_W + ox;
        if (a > A[o]) A[o] = a;
      }
    };
    // 네 점을 지나는 매끄러운 곡선(캐트멀-롬)의 무게: 두 점 사이만 잇는 것보다 계단이 덜 진다
    const curve = t => [((2 - t) * t - 1) * t / 2, ((3 * t - 5) * t * t + 2) / 2, ((4 - 3 * t) * t + 1) * t / 2, (t - 1) * t * t / 2];
    const spots = place(pl, index, opt.moves);
    lines.forEach((ln, li) => {
      const dw = spots[li].w, cols = ln.cols, last = cols.length - 1, bx = ln.bx, bs = ln.bs, segs = ln.segs;
      const dx0 = spots[li].x, top = spots[li].y, sh = Math.round((ln.up + ln.dn) * s);
      // 줄의 바탕 그림(오선은 뺀 것): 열 u, 오선 맨 윗줄에서 r - ln.up만큼 내려간 자리의 짙기. 닫는 세로줄은 오선 높이만큼만 긋는다
      // 되풀이한 열의 짙기: 기호가 없는 열(빈칸)은 비우고, 기호가 있는 열은 기호의 잉크만 옮긴다.
      // 다만 오선의 두께 안에 다 들어가는 잉크(오선을 걷고 남은 부스러기)는 뺀다. 가로대처럼 오선보다 두꺼워 위아래로 삐져나오는 잉크는 둔다
      const reach = Math.round(0.8 * SP);
      const copyAt = (c, yy, g) => {
        const x = bx[c], i = yy * W + x;
        if (!ln.fx[c] || !sym[i]) return 0;
        const st = model.systems[g.sys].st, h = (st.t || 2) / 2 + 1.5;
        for (const ly of st.lines) {
          if (Math.abs(yy - ly) > h) continue;
          let a = yy, b = yy;
          while (a > yy - reach && sym[(a - 1) * W + x]) a--;
          while (b < yy + reach && sym[(b + 1) * W + x]) b++;
          if (a >= ly - h && b <= ly + h) return 0;
        }
        return dark(x, yy, true);
      };
      const gw = last + 1, gh = ln.up + ln.dn + 2, G = new Float32Array(gw * gh);
      for (let u = 0; u < gw; u++) {
        const c = cols[u], g = segs[bs[c]];
        for (let r = 0; r < gh; r++) {
          const ry = r - ln.up, yy = g.top + ry;
          G[r * gw + u] = bx[c] < 0 ? (ry >= 0 && ry <= g.sh ? 1 : 0) : yy < g.ya || yy > g.yb ? 0 : ln.dup && ln.dup[u] ? copyAt(c, yy, g) : dark(bx[c], yy, true);
        }
      }
      // 곡선 보간을 가로 먼저(바탕 그림의 줄마다), 그다음 세로로 나눠 한다. 더하는 차례가 같아 값은 한꺼번에 할 때와 똑같고, 셈은 훨씬 적다.
      // 가장자리 밖은 가장 가까운 열·줄의 값을 쓴다
      const U = new Int32Array(4 * dw), WX = new Float64Array(4 * dw);
      for (let i = 0; i < dw; i++) {
        const fu = (i + 0.5) / s - 0.5, ua = Math.floor(fu), w = curve(fu - ua);
        for (let k = 0; k < 4; k++) { const u = ua - 1 + k; U[4 * i + k] = u < 0 ? 0 : u > last ? last : u; WX[4 * i + k] = w[k]; }
      }
      const across = new Float64Array(gh * dw);
      for (let r = 0; r < gh; r++) {
        const o = r * gw, h = r * dw;
        for (let i = 0; i < dw; i++) { const q = 4 * i; across[h + i] = WX[q] * G[o + U[q]] + WX[q + 1] * G[o + U[q + 1]] + WX[q + 2] * G[o + U[q + 2]] + WX[q + 3] * G[o + U[q + 3]]; }
      }
      const rowAt = r => (r < 0 ? 0 : r >= gh ? gh - 1 : r) * dw;
      for (let j = 0; j < sh; j++) {
        const fy = (j + 0.5) / s - 0.5, ra = Math.floor(fy), wy = curve(fy - ra);
        const r0 = rowAt(ra - 1), r1 = rowAt(ra), r2 = rowAt(ra + 1), r3 = rowAt(ra + 2);
        for (let i = 0; i < dw; i++) put(dx0 + i, top + j, wy[0] * across[r0 + i] + wy[1] * across[r1 + i] + wy[2] * across[r2 + i] + wy[3] * across[r3 + i]);
      }
      // 오선: 줄마다 같은 굵기로 새로 긋는다. 자리는 줄에서 가장 넓은 구간의 단을 따른다
      let main = null;
      for (const g of segs) if (!main || g.x1 - g.x0 > main.x1 - main.x0) main = g;
      const st = model.systems[main.sys].st, thick = Math.max(2, Math.round(0.11 * SP * s));
      const staffed = u => { const c = cols[u < 0 ? 0 : u > last ? last : u], q = model.systems[segs[bs[c]].sys].st; return bx[c] < 0 || (bx[c] >= q.xL && bx[c] <= q.xR); };
      for (const ly of st.lines) {
        const y0 = Math.round(top + (ly - main.top + ln.up + 0.5) * s - 0.5 - (thick - 1) / 2);
        for (let i = 0; i < dw; i++) {
          const ox = dx0 + i;
          if (ox < 0 || ox >= OUT_W || !staffed(Math.round((i + 0.5) / s - 0.5))) continue;
          for (let t = 0; t < thick; t++) { const oy = y0 + t; if (oy >= 0 && oy < OUT_H) A[oy * OUT_W + ox] = 1; }
        }
      }
      const ltop = top + sh + Math.round(ln.lead * s);
      if (ln.tokens && ln.tokens.length) {
        // 새로 쓴 가사: 글자마다 제 자리 가운데에 놓는다
        const px = Math.max(8, Math.round(ln.f * (ln.fit || 1) * em * s));
        if (opt.glyph) for (const c of ln.clusters) {
          const t = opt.glyph(c.s, px);
          if (t) stamp(t, Math.round(dx0 + (c.X + 0.5) * s - t.w / 2), ltop);
        }
      } else if (ln.lyr) {
        // 원본 가사 그림: 덩이마다 제 가운데를 지키며 키운다
        const k = s * ln.f * (ln.fit || 1), lh = Math.round((ln.lyr[1] - ln.lyr[0] + 1) * k);
        for (const c of ln.clusters) {
          const cx = dx0 + (c.X + 0.5) * s, w = Math.round(c.w * k), left = Math.round(cx - w / 2);
          for (let j = 0; j < lh; j++) {
            const fy = ln.lyr[0] + (j + 0.5) / k - 0.5, ya = Math.max(ln.lyr[0], Math.min(ln.lyr[1], Math.floor(fy))), yb = Math.min(ln.lyr[1], ya + 1), ty = Math.max(0, Math.min(1, fy - ya));
            for (let i = 0; i < w; i++) {
              const fx = c.a + (i + 0.5) / k - 0.5, xa = Math.max(c.a, Math.min(c.b, Math.floor(fx))), xb = Math.min(c.b, xa + 1), tx = Math.max(0, Math.min(1, fx - xa));
              put(left + i, ltop + j, (dark(xa, ya) * (1 - tx) + dark(xb, ya) * tx) * (1 - ty) + (dark(xa, yb) * (1 - tx) + dark(xb, yb) * tx) * ty);
            }
          }
        }
      }
    });
    if (opt.title) stamp(opt.title, opt.title.x, opt.title.y);
    return compose(A, opt);
  }

  // 잉크의 짙기(A, 0~1)에 테두리와 색을 입혀 RGBA로. opt.outline 테두리 두께, opt.invert 검은 바탕용 흰 잉크
  function compose(A, opt) {
    opt = opt || {};
    const out = new Uint8ClampedArray(OUT_W * OUT_H * 4);
    const r = opt.outline == null ? 4 : opt.outline, ink = opt.invert ? 255 : 0, edge = 255 - ink;
    let dist = null;
    if (r > 0) {
      const mask = new Uint8Array(OUT_W * OUT_H);
      for (let i = 0; i < mask.length; i++) mask[i] = A[i] > 0.5 ? 1 : 0;
      dist = distanceWithin(mask, OUT_W, OUT_H, Math.ceil(r + 0.5));
    }
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      let o = 0;
      if (dist) { o = r + 0.5 - dist[i]; o = o < 0 ? 0 : o > 1 ? 1 : o; }
      const na = a + o * (1 - a);
      if (na <= 0) continue;
      const c = (ink * a + edge * o * (1 - a)) / na;
      out[i * 4] = c; out[i * 4 + 1] = c; out[i * 4 + 2] = c; out[i * 4 + 3] = na * 255;
    }
    return out;
  }

  const SheetCut = { OUT_W, OUT_H, CONTENT_TOP, read, plan, planScript, tracksOf, locate, place, render, compose, parseLyrics, draft, repage, autoRepeats };
  if (typeof module !== 'undefined' && module.exports) module.exports = SheetCut;
  else root.SheetCut = SheetCut;
})(typeof self !== 'undefined' ? self : this);
