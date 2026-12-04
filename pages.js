/* 여러 쪽 악보를 한 장으로: PDF의 쪽들이나 여러 장의 그림을 같은 너비로 그려 세로로 이어 붙인다.
   박자표와 조표는 첫 쪽에만 있으므로 쪽마다 따로 읽지 않고, 긴 악보 한 장으로 만들어 읽힌다.
   PDF 한 개를 한 곡으로 본다. 쪽이 MAX_PAGES보다 많으면 앞쪽부터 그만큼만 쓴다.
   PDF는 pdf.js(pdf/ 폴더)로 그리고, 그 파일은 PDF를 처음 열 때 불러온다. */
(() => {
  'use strict';
  const MAX_PAGES = 8;
  const MAX_W = 2000;      // 한 쪽을 그리는 너비(픽셀)의 상한
  const BUDGET = 36e6;     // 이어 붙인 그림의 픽셀 수 상한
  const INK = 150;         // 이보다 어두운 점은 악보나 글자로 본다
  const PAD = 0.08;        // 쪽마다 위아래에 남기는 여백(너비에 대한 비율)
  const FOOT_H = 0.03, FOOT_W = 0.12;   // 쪽 번호로 볼 글 띠의 높이와 폭의 상한(너비에 대한 비율)
  const FOOT_GAP = 0.005;               // 띠 안에서 건너뛰는 빈 줄의 상한(너비에 대한 비율)
  // pdf.js가 있는 곳. <html data-pdf="…">로 바꿀 수 있다
  const base = new URL(document.documentElement.dataset.pdf || 'pdf/', document.baseURI).href;

  const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  const isImage = f => /^image\//.test(f.type);
  const accepts = f => !!f && (isPdf(f) || isImage(f));
  // 이어 붙여야 하는 묶음인지: PDF가 있거나 그림이 두 장 이상
  const isBatch = files => files.some(isPdf) || files.filter(isImage).length > 1;

  const addScript = src => new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => { s.remove(); no(new Error(src)); };
    document.head.append(s);
  });
  let lib = null;
  function pdfjs() {
    if (!lib) {
      lib = (async () => {
        await addScript(base + 'pdf.min.js');
        const L = window.pdfjsLib;
        // 같은 곳의 파일이면 일꾼(Worker)으로 띄운다. 다른 곳의 파일은 일꾼으로 띄울 수 없으므로 이 창에서 돌린다
        if (new URL(base).origin === location.origin) L.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
        else await addScript(base + 'pdf.worker.min.js');
        return L;
      })();
      lib.catch(() => { lib = null; });
    }
    return lib;
  }

  const canvas = (w, h) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    return [cv, ctx];
  };

  /* 스캔한 쪽(그림 한 장이 쪽의 4분의 1 넘게 덮는 쪽)이면 그 그림의 촘촘함과 놓인 자리를 돌려준다: { density pt당 점 수, x, y 그림 왼쪽 위(pt) }.
     이런 쪽은 그림의 점 하나가 화면의 점 하나가 되게 그려야 흐려지지 않는다. 글자와 선으로 그린 쪽이면 null */
  async function scanOf(L, page, v) {
    if (page.rotate) return null;
    const ops = await page.getOperatorList(), O = L.OPS, stack = [];
    const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
    let m = [1, 0, 0, 1, 0, 0], best = null;
    ops.fnArray.forEach((fn, i) => {
      const a = ops.argsArray[i];
      if (fn === O.save) stack.push(m);
      else if (fn === O.restore) m = stack.pop() || m;
      else if (fn === O.transform) m = mul(m, a);
      else if (fn === O.paintFormXObjectBegin) { stack.push(m); if (a[0]) m = mul(m, a[0]); }
      else if (fn === O.paintFormXObjectEnd) m = stack.pop() || m;
      else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject) {
        const w = fn === O.paintImageXObject ? a[1] : a[0].width;
        // 그림은 가로세로 1인 칸에 그려진다: 그 칸이 쪽에서 차지하는 넓이와 방향
        const upright = m[0] > 0 && m[3] > 0 && Math.abs(m[1]) < 1e-3 * m[0] && Math.abs(m[2]) < 1e-3 * m[3];
        if (upright && w && (!best || m[0] * m[3] > best.area)) best = { area: m[0] * m[3], density: w / m[0], x: m[4], y: m[5] + m[3] };
      }
    });
    return best && best.area >= 0.25 * v.width * v.height ? best : null;
  }

  // 파일들을 쪽의 목록으로 편다. 쪽 하나는 { ratio 높이÷너비, natural 본디 너비(PDF는 한계가 없다), draw(w) 너비 w로 그린 그림 }
  async function unfold(files) {
    const list = [];
    let total = 0;
    for (const f of files) {
      if (isPdf(f)) {
        let L;
        try { L = await pdfjs(); } catch (e) { throw new Error('PDF를 읽는 부품을 불러오지 못했습니다.'); }
        let doc;
        try { doc = await L.getDocument({ data: await f.arrayBuffer(), cMapUrl: base + 'cmaps/', cMapPacked: true }).promise; }
        catch (e) { throw new Error(e && e.name === 'PasswordException' ? '암호가 걸린 PDF는 열 수 없습니다.' : 'PDF를 열지 못했습니다.'); }
        total += doc.numPages;
        for (let i = 1; i <= doc.numPages && list.length < MAX_PAGES; i++) {
          const page = await doc.getPage(i), v = page.getViewport({ scale: 1 }), scan = await scanOf(L, page, v);
          list.push({
            ratio: v.height / v.width, natural: scan ? v.width * scan.density : Infinity,
            draw: async w => {
              let vp = page.getViewport({ scale: w / v.width });
              // 스캔한 쪽을 제 크기로 그릴 때는 그림의 점이 화면의 점에 꼭 맞게 놓는다
              if (scan && Math.round(v.width * scan.density) === w) {
                const at = page.getViewport({ scale: scan.density }).convertToViewportPoint(scan.x, scan.y);
                vp = page.getViewport({ scale: scan.density, offsetX: Math.round(at[0]) - at[0], offsetY: Math.round(at[1]) - at[1] });
              }
              const [cv, ctx] = canvas(w, Math.round(vp.height));
              await page.render({ canvasContext: ctx, viewport: vp }).promise;
              return ctx.getImageData(0, 0, cv.width, cv.height);
            },
          });
        }
      } else {
        total++;
        if (list.length >= MAX_PAGES) continue;
        let bmp;
        try { bmp = await createImageBitmap(f); } catch (e) { throw new Error('그림을 열지 못했습니다.'); }
        list.push({
          ratio: bmp.height / bmp.width, natural: bmp.width,
          draw: async w => {
            const [cv, ctx] = canvas(w, Math.round(w * bmp.height / bmp.width));
            ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
            return ctx.getImageData(0, 0, cv.width, cv.height);
          },
        });
      }
    }
    return { list, total };
  }

  // 그림의 y째 줄에 악보나 글자가 있는지(어두운 점이 셋 이상)
  function darkRow(img, y) {
    const d = img.data;
    let n = 0;
    for (let i = y * img.width * 4 + 1, e = i + img.width * 4; i < e; i += 4) if (d[i] < INK && ++n >= 3) return true;
    return false;
  }
  // 쪽 그림에서 악보나 글자가 있는 세로 범위 [첫 줄, 끝 줄 다음). 아무것도 없으면 null
  function inkRows(img) {
    let a = 0, b = img.height - 1;
    while (a < img.height && !darkRow(img, a)) a++;
    if (a === img.height) return null;
    while (b > a && !darkRow(img, b)) b--;
    return [a, b + 1];
  }
  /* 쪽 맨 아래에 따로 떨어져 있는 낮고 좁은 글 띠(쪽 번호일 수 있는 것).
     { a, b 띠의 첫 줄과 끝 줄, up 띠 위의 악보가 끝난 다음 줄, from 쪽 아래 끝에서 띠까지의 거리 }. 그런 띠가 없으면 null.
     작은 숫자는 획이 가늘어서, 여기서는 어두운 점이 하나라도 있는 줄을 글자가 있는 줄로 본다 */
  function footOf(img) {
    const W = img.width, H = img.height, d = img.data, gap = Math.round(FOOT_GAP * W);
    // y째 줄에서 어두운 점이 있는 가로 범위. 없으면 null
    const span = y => {
      let x0 = -1, x1 = -1;
      for (let x = 0, i = y * W * 4 + 1; x < W; x++, i += 4) if (d[i] < INK) { if (x0 < 0) x0 = x; x1 = x; }
      return x0 < 0 ? null : [x0, x1];
    };
    let b = H - 1;
    while (b >= 0 && !span(b)) b--;
    if (b < 0) return null;
    // 띠: 아래에서 위로, 빈 줄이 gap보다 길게 이어지기 전까지
    let a = b, x0 = W, x1 = -1, blank = 0, y = b;
    for (; y >= 0 && blank <= gap; y--) {
      const sp = span(y);
      if (!sp) { blank++; continue; }
      blank = 0; a = y;
      if (sp[0] < x0) x0 = sp[0];
      if (sp[1] > x1) x1 = sp[1];
      if (b - a + 1 > FOOT_H * W || x1 - x0 + 1 > FOOT_W * W) return null;
    }
    if (y < 0) return null;
    let up = y;
    while (up >= 0 && !span(up)) up--;
    return up < 0 ? null : { a, b, up: up + 1, from: H - b };
  }
  // 여러 쪽의 같은 높이에 놓인 좁은 글 띠는 쪽 번호다. 가사 줄로 읽히지 않게 지우고, 쪽을 그 위에서 끝낸다
  function dropPageNumbers(pages, W) {
    const feet = pages.filter(p => p.foot);
    for (const p of feet) {
      if (feet.filter(q => Math.abs(q.foot.from - p.foot.from) <= 0.01 * W).length < 2) continue;
      p.img.data.fill(255, p.foot.a * W * 4, (p.foot.b + 1) * W * 4);
      p.bottom = Math.min(p.bottom, p.foot.up);
    }
  }

  /* 파일들을 긴 그림 한 장으로 만든다. step(i, n)은 쪽을 하나 그릴 때마다 부른다.
     돌려주는 것: { width, height, data, name 첫 파일의 이름, pages 이어 붙인 쪽 수, total 파일들의 전체 쪽 수, capped 쪽이 많아 뒤쪽을 뺐는지 } */
  async function read(files, step) {
    const { list, total } = await unfold(files);
    if (!list.length) throw new Error('쪽이 없는 파일입니다.');
    const sum = list.reduce((a, s) => a + s.ratio, 0);
    const W = Math.round(Math.min(MAX_W, Math.sqrt(BUDGET / sum), Math.max(...list.map(s => s.natural))));
    const pad = Math.round(PAD * W), pages = [];
    for (let i = 0; i < list.length; i++) {
      if (step) step(i + 1, list.length);
      const img = await list[i].draw(W), rows = inkRows(img);
      // 빈 쪽은 뺀다
      if (rows) pages.push({ img, top: rows[0], bottom: rows[1], foot: footOf(img) });
    }
    if (!pages.length) throw new Error('악보가 있는 쪽을 찾지 못했습니다.');
    dropPageNumbers(pages, W);
    let H = 0;
    for (const p of pages) { p.top = Math.max(0, p.top - pad); p.bottom = Math.min(p.img.height, p.bottom + pad); H += p.bottom - p.top; }
    const data = new Uint8ClampedArray(W * H * 4);
    let y = 0;
    for (const p of pages) { data.set(p.img.data.subarray(p.top * W * 4, p.bottom * W * 4), y * W * 4); y += p.bottom - p.top; }
    return { width: W, height: H, data, name: files[0].name || '악보', pages: pages.length, total, capped: total > list.length };
  }

  window.SheetPages = { accepts, isBatch, read };
})();
