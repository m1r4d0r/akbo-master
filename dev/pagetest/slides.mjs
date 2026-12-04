// 오려 쓰기 화면 시험: 악보 그림을 넣어 장이 만들어지고 PPTX가 내려받아지는지 본다
//   node pagetest/slides.mjs 악보.png [받은 pptx를 둘 자리]
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const img = process.argv[2], outFile = process.argv[3] || 'slides-test.pptx';
if (!img) { console.log('악보 그림 경로를 주세요'); process.exit(1); }
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errs = [];
for (const [name, w, h] of [['wide', 1280, 860], ['phone', 390, 800]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, acceptDownloads: true });
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(name + ': ' + m.text()); });
  page.on('pageerror', e => errs.push(name + ' pageerror: ' + e.message));
  await page.goto(site.url + 'slides.html');
  await page.setInputFiles('#pick', img);
  await page.waitForFunction(() => document.querySelectorAll('#out .slide').length > 0, null, { timeout: 60000 });
  const info = async () => page.evaluate(() => ({
    slides: document.querySelectorAll('#out .slide').length,
    spans: document.querySelectorAll('.m-ln').length,
    lost: document.querySelectorAll('.gut .lost').length,
    count: document.getElementById('count').textContent,
    msg: document.getElementById('msg').textContent,
    overflowX: document.documentElement.scrollWidth > innerWidth
  }));
  console.log(name, JSON.stringify(await info()));
  if (name === 'wide') {
    // 가사를 다 읽어 대본이 채워진 뒤에 장당 줄 수를 바꾸고 제목을 넣는다
    await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
    await page.waitForTimeout(800);
    console.log('  대본', JSON.stringify(await info()));
    await page.click('#lUp');
    await page.waitForTimeout(600);
    console.log('  장당 3줄', JSON.stringify(await info()));
    await page.click('#lDn');
    await page.fill('#titleIn', '시험 제목');
    await page.waitForTimeout(600);
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#save')]);
    await dl.saveAs(outFile);
    console.log('  받은 파일', dl.suggestedFilename(), fs.statSync(outFile).size, '바이트');
    // PNG 받기: 여러 장이면 ZIP 한 개에 장마다 1920×1080 PNG
    const [dz] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#savePng')]);
    const zipFile = outFile.replace(/\.pptx$/, '') + '-png.zip';
    await dz.saveAs(zipFile);
    const z = fs.readFileSync(zipFile), names = [], sizes = [];
    for (let o = 0; o + 30 < z.length && z.readUInt32LE(o) === 0x04034b50;) {
      const n = z.readUInt16LE(o + 26), len = z.readUInt32LE(o + 18), at = o + 30 + n;
      names.push(z.toString('utf8', o + 30, at));
      sizes.push(z.readUInt32BE(at + 16) + '×' + z.readUInt32BE(at + 20) + (z[at + 25] === 6 ? ' 투명' : ' 불투명'));
      o = at + len;
    }
    const slides = await page.locator('#out .slide').count();
    console.log('  PNG 받기', dz.suggestedFilename(), names.length === slides && names[0] === '시험 제목 01.png' && sizes.every(v => v === '1920×1080 투명') ? '통과' : '실패', `${names.length}장`, names[0], sizes[0], await page.evaluate(() => document.getElementById('msg').textContent));
    // 첫 장에 제목 획이 있는지(제목 자리의 불투명 화소 수)
    const ink = await page.evaluate(() => { const c = document.querySelector('#out .slide canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, 170).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) n++; return n; });
    console.log('  제목 자리 화소', ink);
  }
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `slides-${name}.png`, fullPage: name === 'phone' });
  await page.close();
}
await browser.close(); site.close();
console.log(errs.length ? '오류:\n' + errs.join('\n') : '오류 없음');
