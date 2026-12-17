// 가사 글자 인식 비교 시험: Tesseract.js와 PaddleOCR PP-OCRv5 한글 모델을 같은 덩이로 견준다.
// 덩이 읽기는 lyrics.js의 SheetLyrics.read를 그대로 부른다(엔진과 읽는 방법만 opt로 바꾼다).
//
//   node ocrbench.mjs                      합성 가사 덩이(한글 글꼴 8종 × 글자 높이 13·17·22px × 가사 낱말)로 모든 방법을 견준다
//   node ocrbench.mjs --only T,P,Palt      몇 방법만(이름은 아래 VARIANTS)
//   node ocrbench.mjs --quick              빠르게: 글꼴 4종 × 13·17px만(덩이 수가 1/3쯤)
//   node ocrbench.mjs --errors             가장 나은 방법의 틀린 것들을 모두 보인다
//   node ocrbench.mjs --score 악보.png [--truth 정답.txt] [--only T,P]
//                                          실제 악보 그림: 악보 엔진(omr.js·cut.js)이 찾은 덩이를 두 엔진으로 읽어 줄마다 나란히 보인다.
//                                          정답 글(가사를 차례대로 적은 것)을 주면 글자 정확도도 낸다
//   --out 보고서.json                      읽은 것과 덩이 그림을 JSON으로 남긴다(합성이면 어느 방법에서든 틀린 덩이의 그림)
//
// 한글 글꼴이 8종에 못 미치면 있는 것만 쓴다. 리눅스에서는 다음으로 더 깔 수 있다:
//   sudo apt install fonts-noto-cjk fonts-nanum fonts-unfonts-core
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { serve } from './pagetest/serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const flag = k => args.includes(k);
const val = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

// 견줄 방법들. engine 말고는 lyrics.js의 PP_OPT를 덮어쓴다
const R3 = [{ pad: 8, band: 'blob' }, { pad: 2, band: 'blob' }, { pad: 4, band: 'row' }];
const VARIANTS = {
  T: { engine: 'tesseract', label: 'Tesseract(크기 세 가지로 읽어 고름)' },
  P: { engine: 'paddle', label: 'PaddleOCR 여백 4px 한 번', first: { pad: 4, band: 'blob' }, retry: [], fix: 'none' },
  P20: { engine: 'paddle', label: 'PaddleOCR 여백 20px', first: { pad: 20, band: 'blob' }, retry: [], fix: 'none' },
  Pp2: { engine: 'paddle', label: 'PaddleOCR 여백 2px', first: { pad: 2, band: 'blob' }, retry: [], fix: 'none' },
  Pp8: { engine: 'paddle', label: 'PaddleOCR 여백 8px', first: { pad: 8, band: 'blob' }, retry: [], fix: 'none' },
  Prow: { engine: 'paddle', label: 'PaddleOCR 가사 줄 높이로 자름', first: { pad: 4, band: 'row' }, retry: [], fix: 'none' },
  Pdrop: { engine: 'paddle', label: '+ 한글 줄에서 한글만 남김', first: { pad: 4, band: 'blob' }, retry: [], fix: 'drop' },
  Palt: { engine: 'paddle', label: '+ 한글 줄에서 영문자·숫자를 다음 한글로', first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 0 },
  Palt5: { engine: 'paddle', label: '+ 위와 같되 바꿀 한글의 확률 5% 이상', first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 5 },
  Palt15: { engine: 'paddle', label: '+ 위와 같되 15% 이상', first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 15 },
  Pre: { engine: 'paddle', label: '+ 미덥지 않으면 여백·높이 세 가지로 더 읽어 고름', first: { pad: 4, band: 'blob' }, retry: R3, fix: 'none' },
  Pre_alt: { engine: 'paddle', label: '+ 더 읽어 고름 + 다음 한글(5%)', first: { pad: 4, band: 'blob' }, retry: R3, fix: 'alt', altMin: 5 },
  Pmin160: { engine: 'paddle', label: 'PaddleOCR 너비 최소 160', first: { pad: 4, band: 'blob' }, retry: [], fix: 'none', minW: 160 },
  Pfill: { engine: 'paddle', label: 'PaddleOCR 남는 곳을 종이 색으로', first: { pad: 4, band: 'blob' }, retry: [], fix: 'none', fill: true },
  Plow90: { engine: 'paddle', label: 'PaddleOCR 믿음 90 아래는 미덥다고 봄', first: { pad: 4, band: 'blob' }, retry: [], fix: 'none', low: 90 },
  Pbest: { engine: 'paddle', label: '다음 한글(5%) + 너비 최소 160 + 믿음 90', first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 5, minW: 160, low: 90 },
  Pbest0: { engine: 'paddle', label: '기본값에서 다음 한글을 확률과 관계없이', first: { pad: 4, band: 'blob' }, retry: [], fix: 'alt', altMin: 0, minW: 160, low: 90 },
  Pre_drop: { engine: 'paddle', label: '+ 더 읽어 고름 + 한글만', first: { pad: 4, band: 'blob' }, retry: R3, fix: 'drop' }
};

// 가사 낱말 105개: 한 글자 55개(작은 한 글자 덩이가 가장 어렵다), 여러 글자 50개
const SINGLE = '그 오 나 쉼 앎 볕 주 님 은 혜 사 랑 하 늘 빛 영 광 찬 양 기 쁨 평 안 십 자 가 길 날 맘 곧 꿈 다 를 의 에 서 도 고 며 네 리 라 내 너 우 해 손 발 눈 꽃 밤 별 왕 몸 피'.split(' ');
const MULTI = ('주님 은혜 사랑해 하나님 예수 십자가 보혈 찬양해 영원히 거룩 거룩하신 할렐루야 아멘 감사해 믿음 소망 생명 구원 은총 평화 '
  + '기쁨 나라 영광을 받으소서 우리 모두 함께 노래해 마음 다해 높이 오직 주만 따르리 걸어가 세상 끝까지 빛나는 아침 햇살 바람 '
  + '같이 흘러 넘치네 앞으로 쉼을 얻네 앎이 볕이 그날').split(' ');
const WORDS = [...SINGLE, ...MULTI];
// 영어 가사 줄(한글로 바꾸지 않는지 보려는 것)
const LATIN = 'Hal le lu jah A men Glo ry to God Ho san na in the high est'.split(' ');
// 한글 글꼴 후보(윈도·맥·리눅스). 있는 것 가운데 앞의 8종을 쓴다
const FONTS = ['Malgun Gothic', 'Batang', 'Gulim', 'Gungsuh', 'Noto Sans KR', 'Noto Serif KR', 'NanumGothic', 'NanumMyeongjo', 'NanumBarunGothic',
  'Noto Sans CJK KR', 'Noto Serif CJK KR', 'UnDotum', 'UnBatang', 'UnGungseo', 'Apple SD Gothic Neo', 'AppleMyungjo', 'KoPubWorldDotum Medium',
  'KoPubWorldBatang Medium', 'HANBatang', 'HANDotum', 'Dotum', 'GmarketSans Medium'];
const HEIGHTS = [13, 17, 22];

const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage();
const logs = [];
page.on('console', m => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', e => logs.push(e.message));
await page.goto(site.url + 'dev/ocrbench.html');
const only = (val('--only') || '').split(',').filter(Boolean);
// 글자 사이 거리(Levenshtein)
function dist(a, b) {
  a = [...a]; b = [...b];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/* ---------- 페이지 안에서 쓰는 것들 ---------- */
await page.evaluate(() => {
  // 모델의 덩이를 새로 만들어(읽은 글자를 지우고) 한 방법으로 읽는다
  window.readWith = async (model, v) => {
    const copy = Object.assign({}, model, { systems: model.systems.map(s => Object.assign({}, s, { blobs: s.blobs.map(row => row.map(b => Object.assign({}, b, { text: undefined, unsure: undefined }))) })) });
    const t0 = performance.now();
    await SheetLyrics.read(copy, null, v);
    if (SheetLyrics.used !== v.engine) throw new Error(`${v.engine} 대신 ${SheetLyrics.used}로 읽었습니다`);
    return { ms: performance.now() - t0, worker: SheetLyrics.worker, rows: copy.systems.map(s => s.blobs.map(row => row.filter(b => !b.dash).map(b => ({ t: b.text || '', u: !!b.unsure, n: b.n, truth: b.truth, box: [b.a, b.b, b.y0, b.y1] })))) };
  };
  // 덩이 그림(PNG data URL): 원본 회색 그림에서 둘레 pad만큼 더 잘라 높이 h로 맞춘다(--out 보고서용)
  window.cropPng = (model, [a, b, y0, y1], pad = 3, h = 40) => {
    const { W, H, g0 } = model;
    const xa = Math.max(0, a - pad), xb = Math.min(W - 1, b + pad), ya = Math.max(0, y0 - pad), yb = Math.min(H - 1, y1 + pad);
    const w = xb - xa + 1, hh = yb - ya + 1;
    const one = document.createElement('canvas'); one.width = w; one.height = hh;
    const c1 = one.getContext('2d'), img = c1.createImageData(w, hh);
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) { const v = g0[(ya + y) * W + xa + x], o = (y * w + x) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255; }
    c1.putImageData(img, 0, 0);
    const k = h / hh, cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * k)); cv.height = h;
    const ctx = cv.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(one, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/png');
  };
});
const outFile = val('--out');

if (val('--score')) await realScore(val('--score'), val('--truth'));
else await synthetic();
await browser.close(); site.close();
if (logs.length) console.log('페이지 오류:\n' + [...new Set(logs)].join('\n'));

/* ---------- 합성 가사 덩이 ---------- */
async function synthetic() {
  const fonts = await page.evaluate(list => {
    const ctx = document.createElement('canvas').getContext('2d'), s = '가나다라한글쉼앎볕', w = f => { ctx.font = `40px ${f}`; return ctx.measureText(s).width; };
    const gen = ['monospace', 'serif', 'sans-serif'];
    return list.filter(f => gen.some(g => Math.abs(w(`"${f}", ${g}`) - w(g)) > 0.5));
  }, FONTS);
  const quick = flag('--quick'), use = fonts.slice(0, quick ? 4 : 8), heights = quick ? [13, 17] : HEIGHTS;
  console.log(`한글 글꼴 ${use.length}종: ${use.join(', ')}`);
  if (use.length < 8) console.log('  글꼴이 모자랍니다. 리눅스라면: sudo apt install fonts-noto-cjk fonts-nanum fonts-unfonts-core');

  // 글꼴·높이마다 악보 한 장 꼴의 모델을 만든다: 가사 줄마다 덩이들, 줄 앞에는 절 번호("1.")를 둔다. 회색조에 흐림과 잡음
  const models = await page.evaluate(({ use, heights, WORDS, LATIN }) => {
    const rng = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const out = [];
    let seed = 7;
    for (const font of use) for (const h of heights) for (const latin of [false, true]) {
      if (latin && h !== 17) continue;
      const words = latin ? LATIN : WORDS, rand = rng(seed++);
      // 한글 '한'의 잉크 높이가 h가 되게 글자 크기를 정한다
      const m = document.createElement('canvas').getContext('2d');
      m.font = `100px "${font}"`;
      const mt = m.measureText('한'), size = 100 * h / (mt.actualBoundingBoxAscent + mt.actualBoundingBoxDescent);
      const W = 1500, perRow = [], gap = Math.round(1.3 * h), lineH = Math.round(3.2 * h);
      // 줄 나누기
      let row = [], x = 20 + 3 * h;
      m.font = `${size}px "${font}"`;
      for (const wd of words) {
        const ww = m.measureText(wd).width;
        if (x + ww > W - 20) { perRow.push(row); row = []; x = 20 + 3 * h; }
        row.push({ wd, x }); x += ww + gap + rand() * h;
      }
      if (row.length) perRow.push(row);
      const H = Math.round((perRow.length + 1) * lineH);
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#000'; ctx.font = `${size}px "${font}"`; ctx.textBaseline = 'alphabetic';
      const items = [];
      perRow.forEach((r, ri) => {
        const base = Math.round((ri + 1) * lineH);
        const num = `${ri % 4 + 1}.`;
        ctx.fillText(num, 20, base);
        items.push({ ri, wd: num, truth: String(ri % 4 + 1), x0: 20, x1: 20 + m.measureText(num).width, base, verse: true });
        for (const it of r) { ctx.fillText(it.wd, it.x, base); items.push({ ri, wd: it.wd, truth: it.wd, x0: it.x, x1: it.x + m.measureText(it.wd).width, base }); }
      });
      // 깨끗한 그림에서 덩이마다 잉크 자리를 잰다
      const clean = ctx.getImageData(0, 0, W, H).data, ink = (x, y) => clean[(y * W + x) * 4] < 128;
      for (const it of items) {
        let a = Infinity, b = -1, y0 = Infinity, y1 = -1;
        for (let y = Math.max(0, it.base - 2 * h); y < Math.min(H, it.base + h); y++) for (let x = Math.max(0, Math.floor(it.x0) - 3); x <= Math.min(W - 1, Math.ceil(it.x1) + 3); x++) if (ink(x, y)) { a = Math.min(a, x); b = Math.max(b, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        Object.assign(it, { a, b, y0, y1 });
      }
      // 흐림과 잡음: 종이 245, 잉크 35쯤, 흐림 0.6px, 잡음 ±12
      const dirty = document.createElement('canvas');
      dirty.width = W; dirty.height = H;
      const dc = dirty.getContext('2d', { willReadFrequently: true });
      dc.filter = 'blur(0.6px)'; dc.drawImage(cv, 0, 0); dc.filter = 'none';
      const d = dc.getImageData(0, 0, W, H).data, g0 = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) g0[i] = Math.max(0, Math.min(255, Math.round(35 + d[i * 4] * (245 - 35) / 255 + (rand() + rand() + rand() - 1.5) * 14)));
      // 한 단(system)에 가사 줄 여럿. 줄의 위아래는 그 줄 덩이들의 잉크 끝(cut.js와 같게)
      const rows = perRow.map((_, ri) => { const its = items.filter(i => i.ri === ri); return [Math.min(...its.map(i => i.y0)), Math.max(...its.map(i => i.y1))]; });
      const blobs = perRow.map((_, ri) => items.filter(i => i.ri === ri).map(i => ({ a: i.a, b: i.b, y0: i.y0, y1: i.y1, n: i.verse ? 1 : [...i.truth].length, dash: false, truth: i.truth, verse: !!i.verse })));
      out.push({ font, h, latin, model: { W, H, g0, white: 245, systems: [{ rows, blobs }] } });
    }
    window.MODELS = out;
    return out.filter(m => !m.latin).reduce((s, m) => s + m.model.systems[0].blobs.flat().filter(b => !b.verse).length, 0);
  }, { use, heights, WORDS, LATIN });
  const nWords = models;
  console.log(`가사 덩이 ${nWords}개(+ 절 번호 덩이, 영어 가사 덩이)\n`);

  const names = only.length ? only : Object.keys(VARIANTS);
  const table = [], report = { kind: 'synthetic', date: new Date().toISOString().slice(0, 10), fonts: use, heights, words: WORDS.length, variants: {} };
  let bestName = null, bestScore = -1, bestRes = null;
  for (const name of names) {
    const v = VARIANTS[name];
    if (!v) { console.log('모르는 방법:', name); continue; }
    const res = await page.evaluate(async v => {
      const out = [];
      let ms = 0;
      for (let mi = 0; mi < MODELS.length; mi++) {
        const m = MODELS[mi], r = await readWith(m.model, v);
        ms += r.ms;
        for (const b of r.rows.flat(2)) out.push(Object.assign(b, { font: m.font, h: m.h, latin: m.latin, mi }));
      }
      return { ms, out };
    }, v);
    const all = res.out;
    const ko = all.filter(b => !b.latin && !/^\d$/.test(b.truth)), verse = all.filter(b => /^\d$/.test(b.truth)), en = all.filter(b => b.latin && !/^\d$/.test(b.truth));
    const pct = (a, n) => (n ? (100 * a / n).toFixed(1) : '-') + '%';
    const exact = list => list.filter(b => b.t === b.truth).length;
    const chars = list => { let e = 0, n = 0; for (const b of list) { e += Math.min(b.truth.length, dist(b.t, b.truth)); n += [...b.truth].length; } return 1 - e / n; };
    const one = ko.filter(b => [...b.truth].length === 1), many = ko.filter(b => [...b.truth].length > 1);
    const wrong = ko.filter(b => b.t !== b.truth), flagged = wrong.filter(b => b.u).length, falseFlag = ko.filter(b => b.t === b.truth && b.u).length;
    const row = {
      방법: name, 통째로: pct(exact(ko), ko.length), 글자: (100 * chars(ko)).toFixed(1) + '%', 한글자: pct(exact(one), one.length), 여러글자: pct(exact(many), many.length),
      '틀린것 표시': pct(flagged, wrong.length), '맞은것 표시': pct(falseFlag, ko.length - wrong.length), 절번호: pct(exact(verse), verse.length), 영어: pct(exact(en), en.length),
      '덩이당 ms': (res.ms / all.length).toFixed(1)
    };
    table.push(row);
    console.log(name.padEnd(8), v.label);
    console.log('        ', Object.entries(row).slice(1).map(([k, x]) => `${k} ${x}`).join(' · '));
    const score = exact(ko) / ko.length + exact(verse) / verse.length * 0.05 + exact(en) / en.length * 0.05;
    if (score > bestScore) { bestScore = score; bestName = name; bestRes = res; }
    // 글자 높이별
    const byH = heights.map(h => `${h}px ${pct(exact(ko.filter(b => b.h === h)), ko.filter(b => b.h === h).length)}`).join(' · ');
    console.log('         높이별 통째로:', byH);
    const rate = list => list.length ? exact(list) / list.length : null;
    report.variants[name] = {
      label: v.label, row, ms: res.ms / all.length,
      byH: heights.map(h => [h, rate(ko.filter(b => b.h === h)), rate(one.filter(b => b.h === h))]),
      byFont: use.map(fn => [fn, rate(ko.filter(b => b.font === fn))]),
      read: all.map(b => [b.t, b.u ? 1 : 0])
    };
    report.blobs = report.blobs || all.map(b => ({ truth: b.truth, font: b.font, h: b.h, latin: b.latin, mi: b.mi, box: b.box }));
  }
  if (!bestRes) return;
  console.log(`\n가장 나은 방법: ${bestName}`);
  const wrong = bestRes.out.filter(b => b.t !== b.truth);
  const tally = new Map();
  for (const b of wrong) { const k = `${b.truth}→${b.t || '(못 읽음)'}`; tally.set(k, (tally.get(k) || 0) + 1); }
  const top = [...tally].sort((a, b) => b[1] - a[1]);
  console.log(`틀린 것 ${wrong.length}개:`, (flag('--errors') ? top : top.slice(0, 30)).map(([k, n]) => n > 1 ? `${k} ×${n}` : k).join(', '));
  if (outFile) {
    // 어느 방법에서든 틀린 덩이는 그림도 남긴다
    const bad = report.blobs.map((b, i) => i).filter(i => Object.values(report.variants).some(v => v.read[i][0] !== report.blobs[i].truth));
    const pics = await page.evaluate(list => list.map(([mi, box]) => cropPng(MODELS[mi].model, box)), bad.map(i => [report.blobs[i].mi, report.blobs[i].box]));
    report.images = Object.fromEntries(bad.map((i, k) => [i, pics[k]]));
    fs.writeFileSync(outFile, JSON.stringify(report));
    console.log('보고서:', outFile);
  }
}

/* ---------- 실제 악보 그림 ---------- */
async function realScore(img, truthFile) {
  const file = path.resolve(img);
  const bytes = fs.readFileSync(file).toString('base64');
  const ext = path.extname(file).toLowerCase().replace('.', '').replace('jpg', 'jpeg');
  const info = await page.evaluate(async ({ bytes, ext }) => {
    const blob = await (await fetch(`data:image/${ext};base64,${bytes}`)).blob();
    const bmp = await createImageBitmap(blob);
    // slides.js와 같게: 아주 큰 그림은 줄인다
    const k = Math.min(1, 4200 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    const R = OMR.recognize(ctx.getImageData(0, 0, cv.width, cv.height));
    if (R.error) return { error: R.error };
    window.MODEL = SheetCut.read(R._A, OMR, R);
    const rows = MODEL.systems.reduce((n, s) => n + s.blobs.length, 0), blobs = MODEL.systems.reduce((n, s) => n + s.blobs.flat().filter(b => !b.dash).length, 0);
    return { W: cv.width, H: cv.height, systems: MODEL.systems.length, rows, blobs };
  }, { bytes, ext });
  if (info.error) { console.log('악보를 읽지 못했습니다:', info.error); return; }
  console.log(`${path.basename(file)}: ${info.W}×${info.H}, 단 ${info.systems}개, 가사 줄 ${info.rows}개, 덩이 ${info.blobs}개\n`);
  const names = only.length ? only : ['T', 'P', 'Pbest'];
  const got = {}, report = { kind: 'score', date: new Date().toISOString().slice(0, 10), name: path.basename(file), info, picture: `data:image/${ext};base64,${bytes}`, variants: {} };
  for (const name of names) {
    const v = VARIANTS[name];
    got[name] = await page.evaluate(v => readWith(MODEL, v), v);
    console.log(`${name}: ${v.label} — ${(got[name].ms / 1000).toFixed(1)}초${v.engine === 'paddle' ? (got[name].worker ? ' (웹 워커)' : ' (화면 스레드)') : ''}`);
  }
  // 줄마다 나란히. 덩이 사이는 '·', 틀렸을 수 있다고 표시한 덩이는 [ ]
  const show = r => r.map(b => (b.u ? `[${b.t || '?'}]` : b.t || '?')).join('·');
  const first = got[names[0]];
  first.rows.forEach((sys, si) => sys.forEach((_, ri) => {
    console.log(`\n${si + 1}단 ${ri + 1}줄`);
    for (const name of names) console.log(`  ${name.padEnd(8)} ${show(got[name].rows[si][ri])}`);
  }));
  // 서로 다르게 읽은 덩이 수
  if (names.length > 1) {
    const flat = n => got[n].rows.flat(2);
    const diff = flat(names[0]).filter((b, i) => b.t !== flat(names[1])[i].t).length;
    console.log(`\n${names[0]}와 ${names[1]}가 다르게 읽은 덩이: ${diff}/${flat(names[0]).length}`);
  }
  // 정답 글이 있으면: 읽은 글자를 차례로 이어 정답과 견준다(글자 정확도 = 1 - 거리/정답 글자 수)
  if (truthFile) {
    const truth = [...fs.readFileSync(truthFile, 'utf8')].filter(ch => /[가-힣0-9A-Za-z]/.test(ch)).join('');
    for (const name of names) {
      const read = got[name].rows.flat(2).map(b => b.t).join('');
      // 정답이 더 길 수 있다(가사가 없는 줄, 반복): 정답의 앞부분 가운데 가장 잘 맞는 길이로 잰다
      const acc = await page.evaluate(({ read, truth }) => {
        const a = [...read], b = [...truth];
        let prev = Array.from({ length: b.length + 1 }, (_, j) => j), best = Infinity, at = 0;
        for (let i = 1; i <= a.length; i++) {
          const cur = [i];
          for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
          prev = cur;
        }
        for (let j = 0; j <= b.length; j++) if (prev[j] < best || (prev[j] === best && Math.abs(j - a.length) < Math.abs(at - a.length))) { best = prev[j]; at = j; }
        return { d: best, n: at };
      }, { read, truth });
      console.log(`${name} 글자 정확도: ${(100 * (1 - acc.d / Math.max(1, acc.n))).toFixed(1)}% (정답 앞 ${acc.n}자와 견줌, 거리 ${acc.d})`);
      report.variants[name] = { acc: 1 - acc.d / Math.max(1, acc.n), dist: acc.d, n: acc.n };
    }
    report.truth = fs.readFileSync(truthFile, 'utf8').split(/\r?\n/).filter(Boolean);
  }
  if (outFile) {
    for (const name of names) report.variants[name] = Object.assign(report.variants[name] || {}, { label: VARIANTS[name].label, ms: got[name].ms, rows: got[name].rows.map(sys => sys.map(r => r.map(b => [b.t, b.u ? 1 : 0]))) });
    report.images = await page.evaluate(rows => rows.map(sys => sys.map(r => r.map(b => cropPng(MODEL, b.box, 3, 48)))), got[names[0]].rows);
    fs.writeFileSync(outFile, JSON.stringify(report));
    console.log('보고서:', outFile);
  }
}
