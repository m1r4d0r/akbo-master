// 가사를 먼저 붙여 넣고 악보를 여는 흐름 시험: 붙여 넣은 가사가 그대로 남아 대본이 되고, 줄마다 악보에서 자리를 찾는지.
// 다른 악보를 열면 그 가사는 지워지는지(앞 곡의 가사가 다음 곡에 남지 않게)
//   node pagetest/paste.mjs 악보.png 가사.txt [다른 악보.png]
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [img, lyricFile, other] = process.argv.slice(2);
if (!img || !lyricFile) { console.log('악보 그림과 가사 글 경로를 주세요'); process.exit(1); }
const lyric = fs.readFileSync(lyricFile, 'utf8').trim().replace(/\r\n/g, '\n');
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto(site.url + 'index.html');
const ok = (name, pass, info) => console.log(name, pass ? '통과' : '실패', info === undefined ? '' : JSON.stringify(info));
const state = () => page.evaluate(() => ({
  text: document.getElementById('lyricIn').value, spans: document.querySelectorAll('.m-ln').length,
  lost: document.querySelectorAll('.gut .lost').length, slides: document.querySelectorAll('#out .slide').length, msg: document.getElementById('msg').textContent
}));
ok('첫 화면 안내', /붙여넣기로/.test(await page.textContent('#empty')) && /붙여 넣어도 인식/.test(await page.getAttribute('#lyricIn', 'placeholder')));
await page.fill('#lyricIn', lyric);
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => /가사를 읽는 중/.test(document.getElementById('msg').textContent), null, { timeout: 60000 });
const reading = await state();
ok('읽는 동안 안내', /붙여 넣은 가사의 자리/.test(reading.msg), reading.msg);
await page.waitForFunction(() => self.SheetLyrics && SheetLyrics.used && !/가사를 읽는 중/.test(document.getElementById('msg').textContent), null, { timeout: 150000 });
await page.waitForTimeout(800);
const s = await state(), lines = lyric.split('\n').filter(l => l.trim()).length;
ok('붙여 넣은 가사 그대로', s.text === lyric);
ok('줄마다 자리 찾기', s.spans === lines && s.lost === 0, { 줄: lines, 찾음: s.spans, 못찾음: s.lost, 장: s.slides, 알림: s.msg });
if (other) {
  await page.setInputFiles('#pick', other);
  await page.waitForFunction(t => document.getElementById('lyricIn').value !== t, lyric, { timeout: 150000 });
  ok('다른 악보를 열면 앞 곡 가사를 지움', !(await page.inputValue('#lyricIn')).includes(lyric.split('\n')[0]));
}
await browser.close(); site.close();
console.log(errs.length ? '오류:\n' + errs.join('\n') : '오류 없음');
