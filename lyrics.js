/* 가사 읽기: 원본 가사 줄의 글자를 읽어 덩이마다 blob.text에 적는다. 읽는 길은 셋이고, 앞의 것이 안 되면 다음 것으로 간다.
    - PaddleOCR PP-OCRv5 한글 글자 읽기 모델(ocr/ 폴더)로 이 브라우저 안에서 덩이마다 읽는다. 그림은 밖으로 나가지 않는다
    - 그 파일이 없거나 읽다가 실패하면 Tesseract.js(ocr/ 폴더)로 이 브라우저 안에서 읽는다
    - 둘 다 없고 Claude 아티팩트 안이면 가사 줄만 오린 그림을 Claude에게 보내 읽힌다(보는 사람에게 먼저 허락을 묻는다)
   덩이의 글자 수(blob.n)는 cut.js가 너비로 세어 둔 값이다. 읽은 글자 수가 그와 다른 곳은
   틀렸을 수 있는 곳(blob.unsure)으로 표시한다.
   전역 SheetLyrics.read(model, onProgress, opt) → Promise. 읽을 수 없으면 거절된다.
     opt는 시험 도구(dev/ocrbench.mjs)용이다: { engine: 'paddle' | 'tesseract' } 그리고 PaddleOCR 읽기 방법(PP_OPT 참고)
     SheetLyrics.used에 마지막으로 쓴 길('paddle' | 'tesseract' | 'claude')이, SheetLyrics.worker에 PaddleOCR가 웹 워커에서 돌았는지가 남는다.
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

  /* ---------- PaddleOCR PP-OCRv5 한글 글자 읽기 모델 ----------
     모델은 ppocr.js가 돌린다. 웹 워커로 띄워 읽는 동안 화면이 멈추지 않게 하고, 워커를 띄울 수 없으면 이 화면에서 import()로 불러 돌린다.
     엔진: { run(input) → Promise<{ t, c, alt }>, worker } */
  const PP_H = 48, PP_W = 320, PP_MAXW = 2400;
  const PP_SRC = new URL('ppocr.js', HERE).href;
  let paddle = null;
  function paddleEngine() {
    if (!paddle) {
      paddle = (async () => {
        const base = at('');
        try {
          const w = new Worker(PP_SRC, { type: 'module' });
          await new Promise((ok, no) => {
            w.onmessage = e => (e.data.type === 'ready' ? ok() : no(new Error(e.data.message)));
            w.onerror = e => { e.preventDefault(); no(new Error(e.message || '글자 인식 워커를 띄우지 못했습니다')); };
            w.postMessage({ type: 'init', base });
          });
          const wait = new Map();
          let seq = 0;
          w.onmessage = e => { const q = wait.get(e.data.id); if (!q) return; wait.delete(e.data.id); if (e.data.error) q.no(new Error(e.data.error)); else q.ok(e.data); };
          w.onerror = e => { e.preventDefault(); for (const q of wait.values()) q.no(new Error('글자 인식 워커가 멈췄습니다')); wait.clear(); paddle = null; };
          return {
            worker: true,
            run: input => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no }); w.postMessage({ type: 'run', id, shape: Array.from(input.shape), data: input.data }, [input.data.buffer]); })
          };
        } catch (e) {
          // 워커를 띄울 수 없는 곳(모듈 워커가 없는 브라우저 따위): 이 화면에서 돌린다
          const m = await import(PP_SRC), eng = await m.load(base);
          return { worker: false, run: async input => m.read(eng, Array.from(input.shape), input.data) };
        }
      })();
      paddle.catch(() => { paddle = null; });
    }
    return paddle;
  }

  // 원본의 [x0,x1]×[y0,y1]를 둘레 pad만큼 종이 색으로 띄워 모델 입력으로 바꾼다(PaddleOCR의 resize_norm_img와 같게):
  // 높이 48, 너비는 비율대로(최소 320, 남는 곳은 0), 값은 (v/255-0.5)/0.5, BGR 순서의 NCHW(회색이라 세 판이 같다)
  function ppInput(model, x0, x1, y0, y1, pad, minW, fill) {
    const { W, H, g0 } = model, paper = model.white > 0 ? model.white : 255;
    const xa = Math.max(0, x0), xb = Math.min(W - 1, x1), ya = Math.max(0, y0), yb = Math.min(H - 1, y1);
    const w = xb - xa + 1 + 2 * pad, h = yb - ya + 1 + 2 * pad;
    const one = document.createElement('canvas');
    one.width = w; one.height = h;
    const c1 = one.getContext('2d'), img = c1.createImageData(w, h), d = img.data;
    d.fill(paper);
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const v = g0[y * W + x], o = ((y - ya + pad) * w + x - xa + pad) * 4;
      d[o] = d[o + 1] = d[o + 2] = v;
    }
    for (let o = 3; o < d.length; o += 4) d[o] = 255;
    c1.putImageData(img, 0, 0);
    const tw = Math.max(1, Math.min(PP_MAXW, Math.ceil(PP_H * w / h))), TW = Math.max(minW || PP_W, tw);
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = PP_H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(one, 0, 0, tw, PP_H);
    const px = ctx.getImageData(0, 0, tw, PP_H).data, plane = PP_H * TW, data = new Float32Array(3 * plane);
    if (fill) data.fill(paper / 127.5 - 1);
    for (let y = 0; y < PP_H; y++) for (let x = 0; x < tw; x++) {
      const v = px[(y * tw + x) * 4] / 127.5 - 1, i = y * TW + x;
      data[i] = data[plane + i] = data[2 * plane + i] = v;
    }
    return { shape: Uint32Array.of(1, 3, PP_H, TW), data };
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
  function choose(got, n, low = LOW) {
    const some = got.filter(g => g.t), fit = some.filter(g => [...g.t].length === n), pool = fit.length ? fit : some;
    const tally = new Map();
    for (const g of pool) { const e = tally.get(g.t) || { n: 0, c: 0 }; e.n++; e.c = Math.max(e.c, g.c); tally.set(g.t, e); }
    let best = { t: '', c: 0 }, top = -1;
    for (const [t, e] of tally) if (e.n > top || (e.n === top && e.c > best.c)) { best = { t, c: e.c }; top = e.n; }
    return { t: best.t, sure: !!best.t && some.every(g => g.t === best.t) && best.c >= low };
  }

  // 가사 줄마다 읽을 덩이들(붙임표는 뺀다)
  function jobsOf(model) {
    const jobs = [];
    for (const s of model.systems) s.blobs.forEach((row, ri) => {
      const line = [];
      for (const b of row) if (!b.dash) { const j = { b, r: s.rows[ri], line }; jobs.push(j); line.push(j); }
    });
    return jobs;
  }

  /* PaddleOCR로 읽는 방법(dev/ocrbench.mjs로 견주어 고른 값):
     first 처음 읽는 법. pad 둘레 여백(px), band 'blob'이면 덩이의 잉크 위아래로, 'row'면 가사 줄의 위아래로 자른다
     retry 처음 읽은 것이 미덥지 않을 때(한글이 아닌 글자, 못 읽음, 글자 수가 다름, 믿음 정도가 낮음) 더 읽어 볼 방법들. 모두 choose()로 고른다
     fix 한글 줄(읽은 글자의 대부분이 한글인 가사 줄)에서 한글이 아닌 글자를 어떻게 할지: 'none' 그대로, 'drop' 버림, 'alt' 다음으로 그럴듯한 한글로 바꿈
     low 믿음 정도(0~100)가 이보다 낮으면 미덥다고 본다. minW 모델 입력의 가장 작은 너비, fill 남는 곳을 0 대신 종이 색으로 채움
     altMin 'alt'로 바꾸려면 바꾼 한글의 확률이 이만큼(0~100)은 돼야 한다. 바꾼 뒤의 글자 수가 덩이의 글자 수와 같아야 한다 */
  // 2026-12-17 합성 덩이 840개(글꼴 4종 × 13·17px): 한 번 읽기 91.7% → 다음 한글로 바꿈 93.1%, 너비 최소 160으로 시간 절반(덩이당 34ms), 92.7%.
  // 여백 8·20px, 남는 곳을 종이 색으로, 한글만 남기기, 더 읽어 고르기는 나아지지 않았거나 느렸다. 믿음 90 아래를 표시하면 틀린 덩이의 79%가 표시된다
  const PP_OPT = { first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 5, low: 90, minW: 160, fill: false };
  const HANGUL_ROW = 0.6, STROKE = /^[1lI|!ij]$/;

  async function readPaddle(eng, model, onProgress, opt) {
    const o = Object.assign({}, PP_OPT, opt);
    const jobs = jobsOf(model);
    const one = (b, r, v) => {
      const own = v.band !== 'row' && b.y1 >= b.y0 && isFinite(b.y0);
      return eng.run(ppInput(model, b.a, b.b, own ? b.y0 : r[0], own ? b.y1 : r[1], v.pad, o.minW, o.fill));
    };
    const doubtful = (g, n) => { const ch = [...clean(g.t)]; return !ch.length || !ch.every(isHangul) || ch.length !== n || g.c < o.low; };
    // 덩이 몇 개를 겹쳐 보내 워커가 쉬지 않게 한다(다음 덩이의 입력은 이 화면이 그동안 만든다)
    let next = 0, done = 0;
    const lane = async () => {
      while (next < jobs.length) {
        const i = next++, { b, r } = jobs[i], got = [await one(b, r, o.first)];
        if (doubtful(got[0], b.n)) for (const v of o.retry) got.push(await one(b, r, v));
        jobs[i].got = got;
        if (onProgress) onProgress(++done, jobs.length);
        // 워커 없이 이 화면에서 돌 때는 덩이마다 쉬어 화면이 굳지 않게 한다
        if (!eng.worker) await new Promise(res => setTimeout(res, 0));
      }
    };
    await Promise.all(Array.from({ length: eng.worker ? 3 : 1 }, lane));
    // 한글 줄인지는 가사 줄마다 처음 읽은 글자들로 정한다(영어 가사나 줄 앞의 절 번호를 한글로 바꾸지 않게)
    const hangulLine = new Map();
    for (const j of jobs) if (!hangulLine.has(j.line)) {
      let h = 0, all = 0;
      for (const q of j.line) for (const ch of clean(q.got[0].t)) { all++; if (isHangul(ch)) h++; }
      hangulLine.set(j.line, all > 0 && h >= HANGUL_ROW * all);
    }
    for (const j of jobs) {
      const { b } = j, ko = hangulLine.get(j.line);
      const cands = j.got.map(g => {
        const t = clean(g.t);
        if (!ko || o.fix === 'none') return { t, c: g.c };
        if (o.fix === 'drop') return { t: [...t].filter(isHangul).join(''), c: g.c };
        // 한글은 덩이의 글자 수만큼 읽었는데 획 같은 글자(1, l, I, |)가 붙어 나온 것은 그 글자를 버린다(글자 옆에 걸친 붙임줄·기둥 조각)
        const ko2 = [...t].filter(isHangul);
        if (ko2.length === b.n && ko2.length < [...t].length && [...t].every(ch => isHangul(ch) || STROKE.test(ch))) return { t: ko2.join(''), c: Math.min(g.c, o.low - 1) };
        const a = g.alt && [...clean(g.alt.t)];
        if (a && a.length === b.n && a.every(isHangul) && g.alt.c >= o.altMin && (![...t].every(isHangul) || [...t].length !== b.n)) return { t: a.join(''), c: Math.min(g.c, g.alt.c) };
        return { t, c: g.c };
      });
      const pick = choose(cands, b.n, o.low), chars = [...pick.t];
      b.text = pick.t;
      b.unsure = !pick.sure || (chars.length > 0 && chars.every(isHangul) && chars.length !== b.n);
    }
    return jobs.length;
  }

  // Tesseract로 읽기: 덩이마다 세 가지 크기로 읽어 고르고, 글자 수가 다르면 한 자씩 잘라 다시 읽는다
  async function readTess(model, onProgress) {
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
    if (!model.systems.length) return '';
    let eng = null;
    try { eng = await paddleEngine(); } catch (e) { eng = null; }
    if (!eng && !root.Tesseract) return '';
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
    // 앞에 붙은 곡 번호(72_ , 73. 따위)와 뒤에 붙은 괄호 속 덧이름은 뗀다
    const tidy = s => [...String(s || '').replace(/^\s*\d+\s*[_.\-):]+\s*/, '').replace(/\s*[(（\[].*$/, '')]
      .filter(ch => isHangul(ch) || /[0-9A-Za-z' ]/.test(ch)).join('').replace(/\s+/g, ' ').trim();
    const enough = t => [...t.replace(/ /g, '')].length >= 2;
    if (eng) {
      try {
        const g = await eng.run(ppInput(model, best.a, best.b, best.r[0], best.r[1], 4)), t = tidy(g.t);
        // 틀린 제목이 들어가느니 비워 두는 편이 낫다: 모델이 꽤 믿는 읽기만 쓴다
        return g.c >= TITLE_PP && enough(t) ? t : '';
      } catch (e) { if (!root.Tesseract) return ''; }
    }
    const w = await engine();
    await w.setParameters({ tessedit_pageseg_mode: '7' });
    // 제목은 가사보다 크다: 가사 글자 크기쯤으로 줄여서도 읽어 더 믿을 만한 쪽을 고른다
    const k = Math.min(1, 1.2 * rowH / (best.r[1] - best.r[0] + 1));
    let out = { t: '', c: 0 };
    for (const scale of k < 0.9 ? [1, k] : [1]) {
      const d = (await w.recognize(crop(model, best.a - 4, best.b + 4, best.r, scale))).data, t = tidy(d.text);
      if (t && d.confidence > out.c) out = { t, c: d.confidence };
    }
    return out.c >= 80 && enough(out.t) ? out.t : '';
  }
  const TITLE_PP = 90;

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

  // PaddleOCR → (파일이 없거나 실패하면) Tesseract → (둘 다 없으면) Claude
  // 읽은 글 다듬기: 한글 노래에서 절 번호(1. 2.)는 가사가 아니고, 한글이 한 자도 없는 덩이(맨 밑의 저작권 글 따위)는 가사 줄로 잘못 잡힌 것이다.
  // 그런 덩이는 blob.skip으로 표시해 가사 대본에 넣지 않는다
  function tidy(model) {
    const all = model.systems.flatMap(s => s.blobs.flat()).filter(b => !b.dash && b.text);
    let han = 0, other = 0;
    for (const b of all) for (const ch of b.text) { if (isHangul(ch)) han++; else if (/[0-9A-Za-z]/.test(ch)) other++; }
    if (han < 2 * other || han < 10) return;
    // 줄의 첫 덩이 앞에 붙은 숫자는 절 번호, 한글 사이에 낀 숫자는 잘못 읽은 글자(니→4 따위)라 모르는 글자(□)로 둔다
    for (const s of model.systems) for (const row of s.blobs) row.filter(b => !b.dash && b.text).forEach((b, i) => {
      if (i === 0 || /^\d{1,2}[.)]/.test(b.text)) b.text = b.text.replace(/^\d{1,2}[.)]?(?=[가-힣□])/, '');
      if (/[가-힣]/.test(b.text)) b.text = b.text.replace(/\d/g, '□');
      // 혼자 떨어진 영문자 한 자(내→H)는 어디서든, 숫자 한 자는 줄 첫 덩이(절 번호)가 아니면 잘못 읽은 한글이다
      // H는 ㄴ과 ㅐ가 붙은 모양 그대로라 '내'로 되돌린다
      else if (b.text === 'H') b.text = '내';
      else if (/^[A-Za-z]$/.test(b.text) || (i > 0 && /^\d$/.test(b.text))) b.text = '□';
      if (!/[가-힣□]/.test(b.text)) b.skip = true;
    });
    // 한글을 한 자도 읽지 못한 줄(□뿐)이 곡 끝에 몰려 있으면 맨 밑의 저작권 글 같은 것이다: 빼낸다.
    // 곡 중간에서 못 읽은 줄은 자리를 지키도록 남긴다(□ 자리에 가사를 적어 넣으면 된다)
    const rows = model.systems.flatMap(s => s.blobs.map(row => row.filter(b => !b.dash && !b.skip))).filter(r => r.length);
    const hasHan = r => r.some(b => /[가-힣]/.test(b.text || ""));
    let last = -1;
    rows.forEach((r, i) => { if (hasHan(r)) last = i; });
    if (last >= 0) for (const r of rows.slice(last + 1)) for (const b of r) b.skip = true;
  }
  async function read(model, onProgress, opt) {
    const n = await readAny(model, onProgress, opt);
    tidy(model);
    return n;
  }
  async function readAny(model, onProgress, opt) {
    const want = opt && opt.engine;
    if (want !== 'tesseract') {
      let eng = null;
      try { eng = await paddleEngine(); } catch (e) { if (want === 'paddle') throw e; }
      if (eng) {
        try { const n = await readPaddle(eng, model, onProgress, opt); api.used = 'paddle'; api.worker = eng.worker; return n; }
        catch (e) { if (want === 'paddle' || !root.Tesseract) throw e; }
      }
    }
    if (root.Tesseract) { const n = await readTess(model, onProgress); api.used = 'tesseract'; return n; }
    if (want) throw new Error('글자 인식 엔진이 없습니다');
    const via = await asker();
    if (!via) throw new Error('가사를 읽을 수단이 없습니다');
    const n = await readByClaude(model, via);
    api.used = 'claude';
    return n;
  }

  // 글자 인식 모델을 미리 받아 띄워 둔다(악보를 키우는 동안처럼 기다리는 틈에). 실패해도 알리지 않는다: 읽을 때 다시 해 본다
  function warm() { paddleEngine().catch(() => {}); }
  const api = { read, title, warm, used: '', worker: false };
  root.SheetLyrics = api;
})(typeof self !== 'undefined' ? self : this);
