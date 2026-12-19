// 다시 그리기(시험) 화면: 악보를 넣고 가사를 다 읽은 뒤 '다시 그리기'를 눌러 장을 그림으로 떠 둔다
//   node pagetest/engrave.mjs 악보.png 저장할폴더
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [img, dir = '.'] = process.argv.slice(2);
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : process.env.CH ? { channel: process.env.CH } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(m.text()); });
await page.goto(site.url + 'index.html');
const tOpen = Date.now();
await page.setInputFiles('#pick', img);
const seen = new Set(); const watch = setInterval(async () => { try { const t = await page.textContent('#msg'); if (t && !seen.has(t.replace(/[0-9/]+/g, ''))) { seen.add(t.replace(/[0-9/]+/g, '')); console.log('  [' + ((Date.now() - tOpen) / 1000).toFixed(1) + 's] ' + t.slice(0, 80)); } } catch (e) {} }, 250);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await page.waitForTimeout(500); clearInterval(watch);
console.log('  키움', await page.evaluate(() => { const c = document.getElementById('page'); return c.width + 'x' + c.height; }));
const t0 = Date.now();
if (process.env.MODE !== 'cut') await page.click('#tgSetup'); await page.click('#tgEngrave'); await page.keyboard.press('Escape');
await page.waitForFunction(() => document.querySelector('#out .slide') && !document.getElementById('save').disabled, null, { timeout: 30000 });
await page.waitForTimeout(1500);
// KEY=3처럼 주면 조표 고르기 칸에서 그 조표를 고른다(작은 악보에서 조표를 못 읽은 경우 시험)
if (process.env.KEY != null && process.env.MODE !== 'cut') {
  if (await page.isHidden('#keyChip')) errs.push('조표 칩이 보이지 않음');
  await page.click('#keyChip');
  await page.click(`#keyGrid button[data-f="${process.env.KEY}"]`);
  await page.waitForTimeout(1500);
  console.log('  조표', await page.textContent('#keyName'), await page.textContent('#msg'));
}
const info = await page.evaluate(() => ({ n: document.querySelectorAll('#out .slide').length, bad: document.querySelectorAll('#out .bad').length, msg: document.getElementById('msg').textContent, sp: window.__sp }));
console.log(JSON.stringify(info), (Date.now() - t0) + 'ms');
const n = info.n;
for (let i = 0; i < n; i++) {
  const data = await page.evaluate(i => { const c = document.querySelectorAll('#out .slide canvas')[i]; const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const x = o.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0); return o.toDataURL('image/png'); }, i);
  fs.writeFileSync(path.join(dir, `${process.env.PFX || "eng"}_${i}.png`), Buffer.from(data.split(',')[1], 'base64'));
}
await page.locator('#out').screenshot({ path: path.join(dir, 'eng_view.png') });
console.log('errors', errs);
await browser.close(); site.close && site.close();
process.exit(0);
