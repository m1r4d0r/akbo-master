// 다시 그리기의 음 고치기: 원본 위 점을 끌고, ↑↓ 키로 옮기고, 두 번 눌러 되돌린다. 장 그림이 바뀌는지 본다
//   node pagetest/notes.mjs 악보.png [그림 저장 폴더]
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [img, dir] = process.argv.slice(2);
const site = await serve(), b = await chromium.launch(), page = await b.newPage({ viewport: { width: 1400, height: 1000 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.goto(site.url + 'slides.html');
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await page.waitForTimeout(500);
const dots0 = await page.locator('.m-nt').count();
await page.click('#tgEngrave'); await page.waitForTimeout(1500);
const dots = await page.locator('.m-nt').count();
console.log('점', dots0 === 0 && dots > 0 ? '통과' : '실패', `끈 때 ${dots0}, 켠 때 ${dots}개, 빨강 ${await page.locator('.m-nt.bad').count()}`);
// 장 그림의 잉크 지문
const sig = () => page.evaluate(() => { let h = 0; for (const c of document.querySelectorAll('#out .slide canvas')) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; } return h; });
const settle = () => page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 30000 }).then(() => page.waitForTimeout(1200));
const s0 = await sig();
const dot = page.locator('.m-nt').nth(3), box = await dot.boundingBox(), id = await dot.getAttribute('data-id');
const top = async () => page.evaluate(id => document.querySelector(`.m-nt[data-id="${id}"]`).getBoundingClientRect().top, id);
const t0 = await top();
// 위로 두 음(반 칸 × 2 = 한 칸)만큼 끈다
const stepPx = box.height / 1.1 / 2;
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
for (let k = 1; k <= 6; k++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - k * stepPx * 2 / 6);
await page.mouse.up();
await settle();
const t1 = await top(), s1 = await sig(), ed1 = await page.locator('.m-nt.ed').count();
console.log('끌기', ed1 === 1 && Math.abs((t0 - t1) - 2 * stepPx) < stepPx * 0.6 && s1 !== s0 ? '통과' : '실패', JSON.stringify({ 올라감: +(t0 - t1).toFixed(1), 한음: +stepPx.toFixed(1), 고친음: ed1 }));
if (dir) await page.locator('#out .slide').first().screenshot({ path: path.join(dir, 'notes_after.png') });
await page.keyboard.press('ArrowDown'); await settle();
const t2 = await top();
console.log('↓ 키', Math.abs((t2 - t1) - stepPx) < stepPx * 0.6 ? '통과' : '실패', +(t2 - t1).toFixed(1));
await page.locator(`.m-nt[data-id="${id}"]`).dblclick(); await settle();
const t3 = await top(), s3 = await sig();
console.log('되돌리기', Math.abs(t3 - t0) < 1 && (await page.locator('.m-nt.ed').count()) === 0 && s3 === s0 ? '통과' : '실패', JSON.stringify([t0, t3, s0 === s3]));
if (dir) await page.locator('.sheet').screenshot({ path: path.join(dir, 'notes_sheet.png') });
await page.click('#tgEngrave'); await page.waitForTimeout(1200);
console.log('끄면 점이 없어짐', (await page.locator('.m-nt').count()) === 0 ? '통과' : '실패');
console.log(errs.length ? '오류 ' + errs.join(' / ') : '오류 없음');
await b.close(); site.close && site.close(); process.exit(0);
