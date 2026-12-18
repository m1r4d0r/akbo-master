// 가사 초안의 줄 끝 시험: 악보를 열어 읽은 가사 초안(SheetCut.draft)의 줄 끝이 구절대로 나눈 정답(그림이름.lines.txt)과 얼마나 맞는지 잰다.
// 글자 인식이 틀린 곳이 있어도 맞출 수 있게 정답과 초안의 글자를 편집 거리로 맞춰 놓고, 정답의 줄 끝이 초안의 어느 자리인지 찾는다.
//   node pagetest/lines.mjs 그림.png [그림.png …]   (정답이 없는 그림은 초안만 보인다)
// 맞음: 초안의 줄 끝 가운데 정답에도 있는 것의 비율(틀린 자리에서 끊지 않았는지), 찾음: 정답의 줄 끝 가운데 초안에도 있는 것의 비율
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { serve } = await import('./serve.mjs');

const files = process.argv.slice(2);
if (!files.length) { console.log('악보 그림 경로를 주세요'); process.exit(1); }

// 줄들 → 이어 붙인 글(띄어쓰기 없이)과 줄 끝 자리(글자 수)
const split = lines => {
  let text = '';
  const ends = new Set();
  for (const l of lines) { const s = l.replace(/\s+/g, ''); if (!s) continue; text += s; ends.add(text.length); }
  ends.delete(text.length);
  return { text, ends };
};
// a의 앞 i자가 b의 앞 몇 자에 맞는지(편집 거리 정렬)
function mapping(a, b) {
  const n = a.length, m = b.length, D = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = 0; i <= n; i++) D[i][0] = i;
  for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  const at = new Int32Array(n + 1);
  let i = n, j = m;
  at[n] = m;
  while (i > 0) {
    if (j > 0 && D[i][j] === D[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) { i--; j--; }
    else if (D[i][j] === D[i - 1][j] + 1) i--;
    else { j--; continue; }
    at[i] = j;
  }
  return at;
}

const site = await serve(), browser = await chromium.launch();
let totDraft = 0, totHit = 0, totTruth = 0, totFound = 0;
for (const img of files) {
  const page = await browser.newPage();
  await page.goto(site.url + 'slides.html');
  await page.setInputFiles('#pick', img);
  const name = img.split(/[\\/]/).pop();
  // 가사를 못 찾은 악보는 초안이 비어 있다: 알림 글을 보이고 정답의 줄 끝은 모두 놓친 것으로 센다
  const got = await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0 || /못|없/.test(document.getElementById('msg').textContent), null, { timeout: 150000 }).then(() => true, () => false);
  await page.waitForTimeout(300);
  const draft = (await page.inputValue('#lyricIn')).split('\n');
  const msg = await page.textContent('#msg');
  await page.close();
  if (!got || !draft.join('').trim()) {
    console.log('== ' + name + '\n  초안 없음: ' + (msg || '(알림 없음, 시간 초과)'));
    const truthFile = img.replace(/\.png$/i, '.lines.txt');
    if (fs.existsSync(truthFile)) totTruth += split(fs.readFileSync(truthFile, 'utf8').split(/\r?\n/)).ends.size;
    continue;
  }
  console.log('== ' + name + '\n' + draft.filter(l => l.trim()).join(' | '));
  const truthFile = img.replace(/\.png$/i, '.lines.txt');
  if (!fs.existsSync(truthFile)) continue;
  const T = split(fs.readFileSync(truthFile, 'utf8').split(/\r?\n/)), G = split(draft), at = mapping(T.text, G.text);
  const want = new Set([...T.ends].map(i => at[i]));
  const hit = [...G.ends].filter(j => want.has(j)).length, found = [...want].filter(j => G.ends.has(j)).length;
  totDraft += G.ends.size; totHit += hit; totTruth += want.size; totFound += found;
  const miss = [...G.ends].filter(j => !want.has(j)).map(j => G.text.slice(Math.max(0, j - 4), j) + '|' + G.text.slice(j, j + 3));
  console.log(`  맞음 ${hit}/${G.ends.size}, 찾음 ${found}/${want.size}` + (miss.length ? `  틀린 줄 끝: ${miss.join('  ')}` : ''));
}
if (totTruth) console.log(`합계: 맞음 ${(100 * totHit / Math.max(1, totDraft)).toFixed(1)}% (${totHit}/${totDraft}), 찾음 ${(100 * totFound / totTruth).toFixed(1)}% (${totFound}/${totTruth})`);
await browser.close(); site.close && site.close(); process.exit(0);
