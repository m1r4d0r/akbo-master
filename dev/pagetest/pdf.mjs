// 여러 쪽 악보 시험: 그림 한 장을 두 쪽으로 갈라 PDF를 만들고, 두 화면에서 한 장일 때와 비슷하게 읽히는지 본다.
// 쪽의 여백이 달라지면 흐린 그림은 읽은 결과가 조금 달라지므로, 꼭 같은지가 아니라 거의 같은지를 본다
//   node pagetest/pdf.mjs 악보.png [결과폴더]
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const [, , img, outArg] = process.argv;
if (!img) { console.log('악보 그림 경로를 주세요'); process.exit(1); }
const outDir = outArg || fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-'));
fs.mkdirSync(outDir, { recursive: true });

// 그림을 가운데쯤의 빈 띠에서 위아래 두 장으로 가른다
const src = PNG.sync.read(fs.readFileSync(img));
const dark = y => { let n = 0; for (let x = 0; x < src.width; x++) if (src.data[(y * src.width + x) * 4 + 1] < 128) n++; return n; };
let cut = -1, best = Infinity;
for (let y = 0, a = -1; y <= src.height; y++) {
  const blank = y < src.height && dark(y) === 0;
  if (blank && a < 0) a = y;
  if (!blank && a >= 0) {
    if (y - a >= 6 && a > 0 && y < src.height) { const mid = (a + y) >> 1, d = Math.abs(mid - src.height / 2); if (d < best) { best = d; cut = mid; } }
    a = -1;
  }
}
if (cut < 0) { console.log('가를 빈 띠를 찾지 못했습니다'); process.exit(1); }
const crop = (y0, y1) => {
  const p = new PNG({ width: src.width, height: y1 - y0 });
  src.data.copy(p.data, 0, y0 * src.width * 4, y1 * src.width * 4);
  return PNG.sync.write(p);
};
const halves = [crop(0, cut), crop(cut, src.height)];
const halfFiles = halves.map((b, i) => { const f = path.join(outDir, `쪽${i + 1}.png`); fs.writeFileSync(f, b); return f; });

const site = await serve(), other = await serve();
// 다른 포트의 파일을 불러오는 시험이 막히지 않게 한다
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
// 쪽마다 그림 한 장과 쪽 번호가 있는 A4 PDF. reps번 되풀이해 쪽 수를 늘린다
async function makePdf(name, reps) {
  const page = await browser.newPage();
  const sheets = [];
  for (let r = 0; r < reps; r++) halves.forEach((b, i) => sheets.push(`<section><img src="data:image/png;base64,${b.toString('base64')}"><footer>- ${r * 2 + i + 1} -</footer></section>`));
  await page.setContent(`<style>@page{size:A4;margin:0}body{margin:0}section{width:210mm;height:297mm;box-sizing:border-box;padding:14mm 12mm;page-break-after:always;position:relative;overflow:hidden}img{width:100%;display:block}footer{position:absolute;bottom:8mm;left:0;right:0;text-align:center;font:10pt serif}</style>${sheets.join('')}`);
  const file = path.join(outDir, name);
  await page.pdf({ path: file, format: 'A4', printBackground: true });
  await page.close();
  return file;
}
const pdf2 = await makePdf('두 쪽 악보.pdf', 1), pdf10 = await makePdf('열 쪽.pdf', 5);
const broken = path.join(outDir, '깨진.pdf');
fs.writeFileSync(broken, 'PDF가 아닌 글');

let bad = 0;
const check = (name, ok, note) => { if (!ok) bad++; console.log(`${name} ${ok ? '통과' : '실패'}${note == null ? '' : ' ' + note}`); };
const errs = [];
async function open(file, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_|favicon/.test(m.text())) errs.push(m.text()); });
  // base를 주면 pdf.js를 다른 곳(다른 포트)에서 불러오게 한다
  if (base) await page.route('**/' + file, async route => { const r = await route.fetch(); await route.fulfill({ response: r, body: (await r.text()).replace('<html lang="ko">', `<html lang="ko" data-pdf="${base}">`) }); });
  await page.goto(site.url + file);
  return page;
}
const msgOf = page => page.evaluate(() => document.getElementById('msg').textContent);
const body = t => t.split('\n').filter(l => l && !/^(제목|박자|빠르기|조표|첫마디)/.test(l)).join(' ').replace(/\|\|/g, '|').replace(/\s+/g, ' ').trim().split(' ');

/* ---------- 악보 미리 듣기 ---------- */
async function listen(files, base) {
  const page = await open('listen.html', base);
  await page.setInputFiles('#pick', files);
  await page.waitForFunction(() => /마디 \d+개를 읽음|못했|없는|오류/.test(document.getElementById('msg').textContent), null, { timeout: 180000 });
  const out = await page.evaluate(() => ({ msg: document.getElementById('msg').textContent, text: document.getElementById('src').value, title: document.getElementById('title').textContent, strips: document.querySelectorAll('.strip').length, rows: document.querySelectorAll('.pair').length }));
  await page.close();
  out.bars = +(/마디 (\d+)개/.exec(out.msg) || [0, 0])[1];
  return out;
}
const one = await listen(img), two = await listen(pdf2);
// 두 글자 악보에서 차례대로 같은 토큰의 수
const lcs = (a, b) => { const m = new Uint16Array(b.length + 1); for (let i = 0; i < a.length; i++) { let prev = 0; for (let j = 0; j < b.length; j++) { const t = m[j + 1]; m[j + 1] = a[i] === b[j] ? prev + 1 : Math.max(m[j + 1], m[j]); prev = t; } } return m[b.length]; };
const near = (x, y, slack) => Math.abs(x - y) <= slack;
const a = body(one.text), same = lcs(a, body(two.text));
check('PDF 두 쪽을 이어 읽기', near(two.bars, one.bars, 2) && same >= 0.9 * a.length && /2쪽을 이어서 읽음/.test(two.msg) && two.strips === two.rows && two.strips === one.strips, `마디 ${one.bars} → ${two.bars}, 단 ${one.strips} → ${two.strips}, 차례대로 같은 토큰 ${same}/${a.length}`);
check('제목은 파일 이름', two.title === '두 쪽 악보', two.title);
const pics = await listen(halfFiles);
check('그림 두 장을 이어 읽기', near(pics.bars, one.bars, 2) && lcs(a, body(pics.text)) >= 0.9 * a.length && /2쪽을 이어서 읽음/.test(pics.msg), `마디 ${pics.bars}`);
const far = await listen(pdf2, other.url + 'pdf/');
check('다른 곳에서 불러온 pdf.js', far.text === two.text, `마디 ${far.bars}`);
const ten = await listen(pdf10);
check('여덟 쪽에서 끊기', /전체 10쪽 가운데 앞 8쪽만 읽음/.test(ten.msg) && ten.bars > one.bars * 3, ten.msg.slice(0, 60));
const no = await listen(broken);
check('열 수 없는 PDF', no.msg === 'PDF를 열지 못했습니다.', no.msg);

/* ---------- 악보 PPT 만들기 ---------- */
async function slides(files, shot) {
  const page = await open('index.html');
  await page.setInputFiles('#pick', files);
  await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0 || /못했|없는|골라/.test(document.getElementById('msg').textContent), null, { timeout: 240000 });
  await page.waitForTimeout(1500);
  const out = await page.evaluate(() => ({ msg: document.getElementById('msg').textContent, lines: document.getElementById('lyricIn').value.split('\n').filter(l => l.trim()), slides: document.querySelectorAll('#out .slide').length, lost: document.querySelectorAll('.gut .lost').length, page: [document.getElementById('page').width, document.getElementById('page').height] }));
  if (shot) await page.screenshot({ path: path.join(outDir, shot) });
  await page.close();
  return out;
}
const s1 = await slides(img), s2 = await slides(pdf2, 'slides-pdf.png');
const sameLines = s2.lines.filter(l => s1.lines.includes(l)).length;
check('PPT: PDF 두 쪽', near(s2.slides, s1.slides, 1) && near(s2.lines.length, s1.lines.length, 2) && sameLines >= 0.8 * s1.lines.length && s2.lost === 0, `장 ${s1.slides} → ${s2.slides}, 대본 줄 ${s1.lines.length} → ${s2.lines.length}(같은 줄 ${sameLines}), 못 찾음 ${s2.lost}, 원본 ${s2.page.join('×')}`);
const s10 = await slides(pdf10);
check('PPT: 여덟 쪽에서 끊기', /^전체 10쪽 가운데 앞 8쪽만 읽었습니다\./.test(s10.msg) && s10.slides > s1.slides * 3, s10.msg.slice(0, 40) + ` 장 ${s10.slides}`);
const sNo = await slides(broken);
check('PPT: 열 수 없는 PDF', sNo.msg === 'PDF를 열지 못했습니다.', sNo.msg);

check('오류 없음', errs.length === 0, errs.join(' | '));
await browser.close(); site.close(); other.close();
console.log(bad ? `실패 ${bad}개` : '모두 통과', '· 결과 폴더', outDir);
process.exit(bad ? 1 : 0);
