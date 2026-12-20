// 사용법(guide.html) 그림 찍기: 예제 악보(guide/demo-score.png)를 넣고 단계마다 화면을 찍어 guide/ 에 둔다
//   node guideshots.mjs
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { serve } from './pagetest/serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'guide');
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1.5, colorScheme: 'light' });
const wait = ms => page.waitForTimeout(ms);
const jpg = (name, opt = {}) => page.screenshot({ path: path.join(OUT, name + '.jpg'), type: 'jpeg', quality: 82, ...opt });
const el = (sel, name, pad = 0) => page.locator(sel).first().evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })
  .then(r => jpg(name, { clip: { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: r.height + pad * 2 } }));
const ring = sel => page.evaluate(s => { const e = document.querySelector(s); e.style.outline = '4px solid #f08c00'; e.style.outlineOffset = '3px'; }, sel);
const unring = sel => page.evaluate(s => { const e = document.querySelector(s); e.style.outline = ''; }, sel);

await page.goto(site.url + 'index.html');
await wait(800);
await ring('#openBtn');
await jpg('1-empty');
await unring('#openBtn');
// 가사를 먼저 붙여 넣어 두면 그 가사대로 장을 나눈다
await page.fill('#lyricIn', '주님의 빛이 비치네\n기쁨의 노래 부르네\n\n온 땅이 함께 찬양해\n영원히 주를 높이리');
await page.setInputFiles('#pick', path.join(OUT, 'demo-score.png'));
await page.waitForFunction(() => !document.getElementById('save').disabled && !/읽는 중/.test(document.getElementById('msg').textContent), null, { timeout: 150000 });
await page.fill('#titleIn', '기쁨의 노래');
await page.locator('#titleIn').blur();
await wait(1500);
await jpg('2-loaded');
// 조표
await page.click('#keyChip'); await wait(400);
const kr = await page.evaluate(() => { const a = document.getElementById('keyChip').getBoundingClientRect(), b = document.getElementById('keyPop').getBoundingClientRect(); const x = Math.min(a.x, b.x) - 12, y = Math.max(0, a.y - 12); return { x, y, width: Math.max(a.right, b.right) + 12 - x, height: Math.max(a.bottom, b.bottom) + 12 - y }; });
await jpg('3-key', { clip: kr });
await page.keyboard.press('Escape'); await wait(200);
// 가사 칸
await el('.lyric', '4-lyric');
// 음 고치기
await page.locator('.m-nt:not(.rest)').nth(5).click(); await wait(500);
await jpg('5-lens');
await page.keyboard.press('Escape'); await wait(300);
// 재생 막대
await page.click('#play'); await wait(2500);
await el('.foot', '6-player');
await page.click('#play'); await wait(300);
// 장 꾸미기
await page.click('#tgSetup'); await wait(400);
await el('#setup', '7-setup', 8);
await page.keyboard.press('Escape'); await wait(200);
// 내보내기
await page.click('#tgOut'); await wait(400);
await el('#outMenu', '8-out', 8);
await page.keyboard.press('Escape'); await wait(200);
// 만든 장 하나
await el('#out .slide', '9-slide');
await browser.close(); site.close();
console.log('ok');
