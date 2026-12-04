/* 가사 읽기: 원본 가사 줄의 글자를 읽어 덩이마다 blob.text에 적는다. 읽는 길은 둘이다.
    - Tesseract.js(ocr/ 폴더)가 있으면 이 브라우저 안에서 덩이마다 읽는다. 그림은 밖으로 나가지 않는다
    - 없고 Claude 아티팩트 안이면 가사 줄만 오린 그림을 Claude에게 보내 읽힌다(보는 사람에게 먼저 허락을 묻는다)
   덩이의 글자 수(blob.n)는 cut.js가 너비로 세어 둔 값이다. 읽은 글자 수가 그와 다른 곳은
   틀렸을 수 있는 곳(blob.unsure)으로 표시한다.
   전역 SheetLyrics.read(model, onProgress) → Promise. 읽을 수 없으면 거절된다.
   SheetLyrics.title(model) → Promise<제목 글>. 이 브라우저 안의 엔진으로만 읽는다. */
(function (root) {
  'use strict';
  const HERE = (document.currentScript && document.currentScript.src) || location.href;
  const at = f => new URL('ocr/' + f, HERE).href;
  const isHangul = ch => /[가-힣]/.test(ch);
  const clean = s => [...String(s || '')].filter(ch => isHangul(ch) || /[0-9A-Za-z']/.test(ch)).join('');

  let worker = null;
  function engine() {
    if (!worker) {
      worker = (async () => {
        if (!root.Tesseract) throw new Error('글자 인식 엔진이 없습니다');
        return root.Tesseract.createWorker('kor', 1, {
          workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').replace(/\/$/, ''),
          workerBlobURL: false, gzip: true, cacheMethod: 'none'
        });
      })();
      worker.catch(() => { worker = null; });
    }
    return worker;
  }

  // 원본의 가로 [x0,x1], 가사 줄 r을 흰 여백을 둘러 잘라 낸 캔버스. k배로 키울 수 있다
  function crop(model, x0, x1, r, k) {
    const { W, H, g0 } = model, pad = 20;
    const xa = Math.max(0, x0), xb = Math.min(W - 1, x1), ya = Math.max(0, r[0] - 2), yb = Math.min(H - 1, r[1] + 2);
    const w = xb - xa + 1, h = yb - ya + 1;
    const one = document.createElement('canvas');
    one.width = w; one.height = h;
    const c1 = one.getContext('2d'), img = c1.createImageData(w, h), d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = g0[(ya + y) * W + xa + x], o = (y * w + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
    }
    c1.putImageData(img, 0, 0);
    const kw = Math.round(w * (k || 1)), kh = Math.round(h * (k || 1));
    const cv = document.createElement('canvas');
    cv.width = kw + 2 * pad; cv.height = kh + 2 * pad;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(one, pad, pad, kw, kh);
    return cv;
  }

  /* 같은 덩이를 크기를 달리해 읽은 것들(got: [{ t 글자, c 믿음 정도 }]) 가운데 하나를 고른다.
     작은 글자는 크기에 따라 한 번은 못 읽거나 달리 읽는 일이 있어서다. 글자 수가 맞는 것 가운데 가장 여러 번 나온 것을 고르고,
     읽은 것들이 서로 달랐거나 믿음 정도가 낮으면 sure를 거짓으로 돌려준다 */
  const SCALES = [1, 1.5, 1.25], LOW = 75;
  function choose(got, n) {
    const some = got.filter(g => g.t), fit = some.filter(g => [...g.t].length === n), pool = fit.length ? fit : some;
    const tally = new Map();
    for (const g of pool) { const e = tally.get(g.t) || { n: 0, c: 0 }; e.n++; e.c = Math.max(e.c, g.c); tally.set(g.t, e); }
    let best = { t: '', c: 0 }, top = -1;
    for (const [t, e] of tally) if (e.n > top || (e.n === top && e.c > best.c)) { best = { t, c: e.c }; top = e.n; }
    return { t: best.t, sure: !!best.t && some.every(g => g.t === best.t) && best.c >= LOW };
  }

  // 이 브라우저 안에서 읽기: 덩이마다 세 가지 크기로 읽어 고르고, 글자 수가 다르면 한 자씩 잘라 다시 읽는다
  async function readLocal(model, onProgress) {
    const w = await engine();
    const jobs = [];
    for (const s of model.systems) s.blobs.forEach((row, ri) => { for (const b of row) if (!b.dash) jobs.push({ b, r: s.rows[ri] }); });
    await w.setParameters({ tessedit_pageseg_mode: '7' });
    const again = [];
    for (let i = 0; i < jobs.length; i++) {
      const { b, r } = jobs[i], got = [];
      for (const k of SCALES) { const d = (await w.recognize(crop(model, b.a - 2, b.b + 2, r, k))).data; got.push({ t: clean(d.text), c: d.confidence }); }
      const pick = choose(got, b.n), chars = [...pick.t];
      b.unsure = false;
      // 한글만 나왔는데 글자 수가 다르면 다시 읽는다. 로마자·숫자가 섞인 덩이는 글자 수로 따지지 않는다
      if (chars.length && chars.every(isHangul) && chars.length !== b.n) again.push(jobs[i]);
      else { b.text = pick.t; b.unsure = !pick.sure; }
      if (onProgress) onProgress(i + 1, jobs.length);
    }
    if (again.length) {
      await w.setParameters({ tessedit_pageseg_mode: '10' });
      for (const { b, r } of again) {
        const step = (b.b - b.a + 1) / b.n;
        let out = '';
        for (let q = 0; q < b.n; q++) {
          const one = [...clean((await w.recognize(crop(model, Math.round(b.a + q * step) - 1, Math.round(b.a + (q + 1) * step), r))).data.text)];
          out += one.length ? one[0] : '□';
        }
        b.text = out; b.unsure = true;
      }
    }
    return jobs.length;
  }

  /* 제목 읽기(이 브라우저 안의 엔진이 있을 때만): 첫 단 위쪽에서 가장 큰 글 줄 가운데 쪽 한가운데에 놓인 덩이를 제목으로 보고 읽는다.
     오른쪽 위의 상표나 작곡자 이름처럼 옆으로 멀리 떨어진 글은 다른 덩이라 빠진다. 못 찾거나 못 읽으면 빈 글 */
  async function title(model) {
    if (!root.Tesseract || !model.systems.length) return '';
    const { W, bin, SP, rowH } = model, s0 = model.systems[0];
    // 제목이 있을 띠: 그림 맨 위부터 첫 단의 코드 이름 위까지
    const yMax = Math.max(0, Math.round(Math.min(s0.top - 4.8 * SP, ...s0.chordBoxes.map(b => b[2] - 0.3 * SP))));
    const inkRow = y => { const o = y * W; for (let x = 0; x < W; x++) if (bin[o + x]) return true; return false; };
    const bands = [];
    for (let y = 0, a = -1; y <= yMax; y++) {
      const on = y < yMax && inkRow(y);
      if (on && a < 0) a = y;
      if (!on && a >= 0) { if (y - a >= 0.9 * rowH) bands.push([a, y - 1]); a = -1; }
    }
    let best = null;
    for (const [ya, yb] of bands) {
      const h = yb - ya + 1, cols = [];
      for (let x = 0; x < W; x++) { let on = false; for (let y = ya; y <= yb && !on; y++) on = !!bin[y * W + x]; cols.push(on); }
      // 글 높이보다 넓게 빈 곳에서 덩이를 가른다
      for (let x = 0, a = -1, last = -1; x <= W; x++) {
        if (x < W && cols[x]) { if (a < 0) a = x; last = x; continue; }
        if (a >= 0 && (x === W || x - last > 1.2 * h)) {
          // 덩이의 제 높이로 다시 잰다(옆 덩이가 더 클 수 있다)
          let t = yb, b = ya;
          for (let y = ya; y <= yb; y++) for (let q = a; q <= last; q++) if (bin[y * W + q]) { if (y < t) t = y; if (y > b) b = y; break; }
          const gh = b - t + 1, score = gh * (a <= W / 2 && last >= W / 2 ? 1 : 0.4);
          if (last - a + 1 >= 2 * gh && gh >= 0.9 * rowH && (!best || score > best.score)) best = { score, a, b: last, r: [t, b] };
          a = -1;
        }
      }
    }
    if (!best) return '';
    const w = await engine();
    await w.setParameters({ tessedit_pageseg_mode: '7' });
    // 제목은 가사보다 크다: 가사 글자 크기쯤으로 줄여서도 읽어 더 믿을 만한 쪽을 고른다
    const k = Math.min(1, 1.2 * rowH / (best.r[1] - best.r[0] + 1));
    let out = { t: '', c: 0 };
    for (const scale of k < 0.9 ? [1, k] : [1]) {
      const d = (await w.recognize(crop(model, best.a - 4, best.b + 4, best.r, scale))).data;
      // 앞에 붙은 곡 번호(72_ , 73. 따위)와 뒤에 붙은 괄호 속 덧이름은 뗀다
      const raw = String(d.text || '').replace(/^\s*\d+\s*[_.\-):]+\s*/, '').replace(/\s*[(（\[].*$/, '');
      const t = [...raw].filter(ch => isHangul(ch) || /[0-9A-Za-z' ]/.test(ch)).join('').replace(/\s+/g, ' ').trim();
      if (t && d.confidence > out.c) out = { t, c: d.confidence };
    }
    // 틀린 제목이 들어가느니 비워 두는 편이 낫다: 엔진이 꽤 믿는 읽기만 쓴다
    return out.c >= 80 && [...out.t.replace(/ /g, '')].length >= 2 ? out.t : '';
  }

  /* ---------- Claude에게 읽히기(아티팩트 안) ---------- */

  // 그림을 보낼 수 있는 Claude 묻기 기능. 없으면 null
  async function asker() {
    if (!root.claude || typeof root.claude.use !== 'function') return null;
    try {
      const ask = await root.claude.use('sample');
      const lim = ask ? await ask.limits() : null;
      return lim && lim.images ? { ask, max: Math.max(1, lim.images.maxCount) } : null;
    } catch (e) { return null; }
  }
  // 가사 줄들을 번호를 붙여 위에서 아래로 쌓은 그림(PNG). 글자 덩이마다 옅은 색 상자를 번갈아 깔아
  // 어디서 어디까지가 한 덩이인지 보이게 한다(읽은 글자를 덩이마다 따로 돌려받아, 한 자를 놓쳐도 뒤가 밀리지 않게 하려는 것)
  function stack(model, rows, first) {
    const { W, g0 } = model, pad = 10, gap = 14, label = 76;
    const hs = rows.map(q => q.r[1] - q.r[0] + 1 + 2 * pad), w = Math.max(...rows.map(q => q.s.xR - q.s.xL + 1)) + label + 12;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = hs.reduce((m, h) => m + h + gap, gap);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    let y = gap;
    rows.forEach((q, i) => {
      const { s, r } = q, rw = s.xR - s.xL + 1, rh = r[1] - r[0] + 1;
      const img = ctx.createImageData(rw, rh), d = img.data;
      for (let yy = 0; yy < rh; yy++) for (let xx = 0; xx < rw; xx++) {
        const v = g0[(r[0] + yy) * W + s.xL + xx], o = (yy * rw + xx) * 4;
        d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
      }
      ctx.putImageData(img, label, y + pad);
      ctx.globalCompositeOperation = 'multiply';
      q.blobs.forEach((b, k) => {
        ctx.fillStyle = k % 2 ? '#bfe3ff' : '#ffe9a8';
        ctx.fillRect(label + b.a - s.xL - 3, y + 3, b.b - b.a + 7, hs[i] - 6);
      });
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#b00'; ctx.font = '700 30px sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText(String(first + i + 1) + '.', 8, y + hs[i] / 2);
      y += hs[i] + gap;
    });
    return new Promise(done => cv.toBlob(done, 'image/png'));
  }
  async function readByClaude(model, via) {
    const rows = [];
    for (const s of model.systems) s.blobs.forEach((row, ri) => {
      const blobs = row.filter(b => !b.dash);
      if (blobs.length) rows.push({ s, r: s.rows[ri], blobs, n: blobs.reduce((m, b) => m + b.n, 0) });
    });
    if (!rows.length) return 0;
    // 보낸 그림은 1.2메가픽셀쯤으로 줄여지므로, 글자가 뭉개지지 않게 줄을 몇 장으로 나눠 싣는다
    const per = Math.max(1, Math.floor(1.0e6 / ((model.W + 90) * (model.rowH + 34))));
    for (let a = 0; a < rows.length; a += per * via.max) {
      const part = rows.slice(a, a + per * via.max), images = [];
      for (let i = 0; i < part.length; i += per) images.push(await stack(model, part.slice(i, i + per), a + i));
      const prompt = '글자 인식(OCR) 작업이다. 이 그림들은 사용자가 가진 악보에서 가사 줄만 오려 위에서 아래로 쌓은 것이고, 줄마다 왼쪽 끝에 빨간 번호가 있다.\n'
        + '줄마다 글자 덩이에 노란색과 하늘색 상자가 번갈아 칠해져 있다. 상자 하나가 한 덩이다. 상자 밖의 붙임표(-)는 읽지 않는다.\n'
        + `${a + 1}번부터 ${a + part.length}번 줄까지, 상자마다 그 안에 인쇄된 글자를 왼쪽부터 그대로 읽어라. 보이는 대로만 적고 고치거나 보태지 않는다. 상자를 건너뛰지 않는다.\n`
        + '줄마다 상자 수와 상자마다의 글자 수 어림은 다음과 같다(그림에서 잰 값이라 글자 수는 한두 자 다를 수 있다):\n'
        + part.map((q, i) => `${a + i + 1}번 줄: 상자 ${q.blobs.length}개, 글자 수 ${q.blobs.map(b => b.n).join(' ')}`).join('\n') + '\n'
        + `답은 JSON 배열 하나로만 한다. 줄마다 배열 하나, 그 안에 상자마다 문자열 하나다(${part.length}줄). 예: [["가나다", "라", "마바"], ["사", "아자"]]`;
      const out = await via.ask.json(prompt, { images });
      if (!Array.isArray(out)) throw new Error('답의 모양이 다릅니다');
      part.forEach((q, i) => {
        const got = out[i];
        if (Array.isArray(got) && got.length === q.blobs.length) {
          // 상자 수가 맞으면 덩이마다 제 글자를 담는다. 글자 수가 다른 덩이만 표시해 둔다
          q.blobs.forEach((b, k) => {
            const chars = [...clean(got[k])];
            b.unsure = !chars.length || (chars.every(isHangul) && chars.length !== b.n);
            b.text = chars.length ? chars.join('') : '□'.repeat(b.n);
          });
          return;
        }
        // 상자 수가 안 맞으면 읽은 글자를 차례로 나눠 담고 그 줄 전체를 표시해 둔다
        const chars = [...clean(Array.isArray(got) ? got.join('') : got)];
        let at = 0;
        q.blobs.forEach((b, k) => {
          const take = k === q.blobs.length - 1 ? Math.max(b.n, chars.length - at) : b.n;
          const one = chars.slice(at, at + take);
          at += take;
          while (one.length < b.n) one.push('□');
          b.text = one.join(''); b.unsure = true;
        });
      });
    }
    return rows.length;
  }

  async function read(model, onProgress) {
    if (root.Tesseract) return readLocal(model, onProgress);
    const via = await asker();
    if (!via) throw new Error('가사를 읽을 수단이 없습니다');
    return readByClaude(model, via);
  }

  root.SheetLyrics = { read, title };
})(typeof self !== 'undefined' ? self : this);
