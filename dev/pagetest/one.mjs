// 한 화면 작업대 시험: 악보를 넣으면 세 칸과 조표 칩이 서고, 재생하면 점과 장이 따라가고, 떠 있는 칸·접기·칸 너비가 움직인다
//   node pagetest/one.mjs 악보.png 결과폴더
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [, , img, outDir] = process.argv;
if (!img || !outDir) { console.log('악보 그림과 결과 폴더를 주세요'); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message + ' ' + (e.stack || '').split('\n')[1]));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(m.text()); });
const say = (name, ok, note) => console.log(name, ok ? '통과' : '실패', note || '');
const wait = ms => page.waitForTimeout(ms);
const shot = n => page.screenshot({ path: `${outDir}/${n}.png` });

await page.goto(site.url + 'index.html');
await shot('0-empty');
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await wait(1500);

// 1. 세 칸과 조표 칩
const chip = await page.evaluate(() => ({ shown: !document.getElementById('keyChip').hidden, name: document.getElementById('keyName').textContent, ask: !document.getElementById('keyAsk').hidden }));
say('조표 칩', chip.shown && chip.ask && chip.name.includes('장조'), JSON.stringify(chip));
const dots = await page.locator('.m-nt').count(), slides = await page.locator('#out .slide').count();
say('세 칸', dots > 10 && slides > 1, `점 ${dots}, 장 ${slides}`);
await shot('1-loaded');

// 2. 조표 칸: 열면 '맞나요?'가 지워지고, 고르면 닫히며 칩이 바뀐다
await page.click('#keyChip');
await wait(200);
await shot('2-key');
const before = await page.textContent('#keyName');
await page.click('#keyGrid button[data-f="0"]');
await wait(800);
const after = await page.evaluate(() => ({ name: document.getElementById('keyName').textContent, open: !document.getElementById('keyPop').hidden, ask: !document.getElementById('keyAsk').hidden }));
say('조표 고르기', !after.open && !after.ask && after.name.startsWith('없음'), `${before} → ${after.name}`);
// 되돌린다
await page.click('#keyChip'); await page.click('#keyGrid i'); await wait(800);

// 3. 톱니: 장 꾸미기 칸이 열리고 Esc로 닫힌다
await page.click('#tgSetup'); await wait(200);
const gearOpen = await page.isVisible('#setup');
await shot('3-gear');
// 가사 글꼴·음표·쉼표 모양: 고르면 장이 다시 그려지고 고른 것이 기억된다
const sig = () => page.evaluate(() => { let h = 0; for (const c of document.querySelectorAll('#out .slide canvas')) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; } return h; });
const settle = () => page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 30000 }).then(() => wait(1500));
const g0 = await sig();
await page.click('#faceSeg [data-v="serif"]'); await settle();
const g1 = await sig();
const saved = await page.evaluate(() => localStorage.getItem('akbo-look'));
// 테두리 스위치: 끄면 장이 달라지고, 다시 켜면 처음과 같다
await page.click('#tgEdge'); await settle();
const g2 = await sig(), sw = await page.getAttribute('#tgEdge', 'aria-checked');
await page.click('#tgEdge'); await settle();
const g3 = await sig();
// 슬라이더는 기본값이 가운데
const mid = await page.evaluate(() => ['sIn', 'fIn'].map(id => { const e = document.getElementById(id); return (+e.value - +e.min) / (+e.max - +e.min); }));
say('글꼴·테두리 스위치·가운데 기본값', g1 !== g0 && /serif/.test(saved) && sw === 'false' && g2 !== g1 && g3 === g1 && mid.every(v => Math.abs(v - 0.5) < 1e-6) && !(await page.$('#noteSeg, #restSeg, #tgChords')), saved + ' ' + mid);
await page.click('#faceSeg [data-v="gothic"]'); await settle();
await page.keyboard.press('Escape'); await wait(100);
say('장 꾸미기', gearOpen && !(await page.isVisible('#setup')));

// 4. 재생: 점과 장이 따라간다
await page.click('#play');
await wait(2500);
const play = await page.evaluate(() => ({ now: document.querySelectorAll('.m-nt.now').length, slide: [...document.querySelectorAll('#out .slide')].findIndex(f => f.classList.contains('playing')), pos: document.getElementById('pos').textContent, clock: document.getElementById('clock').textContent, playing: document.body.classList.contains('playing') }));
say('재생', play.playing && play.now > 0 && play.slide >= 0, JSON.stringify(play));
await shot('4-play'); await page.screenshot({ path: outDir + '/4-bar.png', clip: { x: 0, y: 810, width: 700, height: 90 } });
await page.click('#play');
await wait(200);
say('멈춤', !(await page.evaluate(() => document.body.classList.contains('playing'))));
// 3번째 장을 눌러 그 장부터 듣기 자리로
const segs = await page.locator('#prog button').count();
if (segs > 2) { await page.click('#prog button:nth-child(3)'); await wait(200); }
const jump = await page.textContent('#pos');
say('장 고르기', segs === slides && (segs < 3 || jump.startsWith('3장')), `칸 ${segs}, ${jump}`);

// 5. 가사에서 빈 줄을 하나 지우면 장이 하나 준다
const n0 = slides;
await page.evaluate(() => { const ta = document.getElementById('lyricIn'), v = ta.value, i = v.indexOf('\n\n'); if (i >= 0) { ta.value = v.slice(0, i) + v.slice(i + 1); ta.dispatchEvent(new Event('input', { bubbles: true })); } });
await wait(1200);
const n1 = await page.locator('#out .slide').count();
say('빈 줄로 장 바꿈', n1 === n0 - 1, `${n0} → ${n1}`);

// 6. 악보 칸 접기·펼치기, 칸 너비
await page.click('#fold'); await wait(300);
const folded = await page.evaluate(() => [document.getElementById('work').classList.contains('folded'), document.querySelector('.sheet').offsetWidth]);
await shot('5-folded');
await page.click('#unfold'); await wait(300);
const g = await page.locator('.grip').first().boundingBox();
const w0 = await page.evaluate(() => document.querySelector('.sheet').offsetWidth);
await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await page.mouse.down(); await page.mouse.move(g.x - 120, g.y + g.height / 2, { steps: 5 }); await page.mouse.up();
const w1 = await page.evaluate(() => document.querySelector('.sheet').offsetWidth);
say('접기·너비', folded[0] && folded[1] < 70 && Math.abs(w0 - 120 - w1) < 8, `접힘 ${folded[1]}px, 너비 ${w0} → ${w1}`);
await page.evaluate(() => localStorage.clear());

// 도움말: 정보 단추 → 사용법·개인정보 처리방침 창(안에서는 페이지 머리를 감춤)
await page.click('#infoBtn'); await page.waitForTimeout(1200);
const info1 = await page.evaluate(() => ({ open: document.getElementById('infoDlg').open, src: document.getElementById('infoFrame').src.split('/').pop(), embed: document.getElementById('infoFrame').contentDocument.documentElement.classList.contains('embed') }));
await page.click('[data-info="privacy.html"]'); await page.waitForTimeout(800);
const info2 = await page.evaluate(() => document.getElementById('infoFrame').src.split('/').pop());
await page.keyboard.press('Escape'); await page.waitForTimeout(300);
const info3 = await page.evaluate(() => document.getElementById('infoDlg').open);
say('도움말 창', info1.open && info1.src === 'guide.html' && info1.embed && info2 === 'privacy.html' && !info3, JSON.stringify([info1, info2, info3]));

// 7. 내보내기: MusicXML, MP3
const { readFileSync } = await import('fs');
const [dx] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#tgOut').then(() => page.click('#saveXml'))]);
const xml = readFileSync(await dx.path(), 'utf8');
const nNotes = (xml.match(/<note>/g) || []).length;
say('MusicXML 받기', nNotes > 20 && /<fifths>/.test(xml), `음 ${nNotes}개, ${dx.suggestedFilename()}`);
const menuWav = await page.$('#saveWav');
const [dm] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#tgOut').then(() => page.click('#saveMp3'))]);
const mp3 = readFileSync(await dm.path());
const songSecs = await page.evaluate(() => { const m = document.querySelector('#clock, .clock'); const x = m && /\/\s*(\d+):(\d+)/.exec(m.textContent); return x ? +x[1] * 60 + +x[2] : 0; });
const mp3Secs = await page.evaluate(async b64 => {
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const ac = new (window.OfflineAudioContext)(1, 1, 22050);
  try { return (await ac.decodeAudioData(bin.buffer)).duration; } catch (e) { return -1; }
}, mp3.toString('base64'));
say('MP3 받기', dm.suggestedFilename().endsWith('.mp3') && mp3[0] === 0xFF && (mp3[1] & 0xE0) === 0xE0 && !menuWav && songSecs > 0 && Math.abs(mp3Secs - songSecs) < 3, `${dm.suggestedFilename()} ${Math.round(mp3.length / 1024)}KB, ${mp3Secs.toFixed(1)}초(곡 ${songSecs}초), WAV 항목 ${menuWav ? '남음' : '없음'}`);
await page.evaluate(() => localStorage.clear());
await page.goto(site.url + 'slides.html');
await page.waitForURL(/index\.html/, { timeout: 10000 });
say('예전 주소', /index\.html$/.test(page.url()), page.url());
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await wait(800);

// 8. 좁은 화면
await page.setViewportSize({ width: 900, height: 900 }); await wait(400); await shot('6-tablet');
await page.setViewportSize({ width: 390, height: 844 }); await wait(400); await shot('7-phone');
const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
say('좁은 화면', over <= 1, `가로 넘침 ${over}px`);

say('오류', !errs.length, errs.join(' | '));
await browser.close(); site.close();
