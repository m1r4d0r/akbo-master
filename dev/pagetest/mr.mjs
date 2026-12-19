// 성부 머리말과 음원(MR) 시험: 두 성부 악보를 적어 넣고, 박마다 딸깍 소리가 나는 음원을 만들어 같이 틀어 본다
//   node pagetest/mr.mjs
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// 96 BPM, 첫 박 1.5초, 32박(4/4 여덟 마디)에 여운 2초. 마디의 첫 박은 더 크게
const RATE = 22050, BPM = 96, START = 1.5, BEATS = 32;
const len = Math.round((START + BEATS * 60 / BPM + 2) * RATE), pcm = new Int16Array(len);
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x40000000 - 1; };
for (let k = 0; k < BEATS; k++) {
  const at = Math.round((START + k * 60 / BPM) * RATE), amp = k % 4 ? 0.45 : 0.9;
  for (let i = 0; i < 0.05 * RATE; i++) pcm[at + i] = Math.round(32000 * amp * rnd() * Math.exp(-i / (0.008 * RATE)));
}
const wav = Buffer.alloc(44 + len * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + len * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(len * 2, 40);
Buffer.from(pcm.buffer).copy(wav, 44);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-')), wavFile = path.join(dir, '딸깍 96.wav');
fs.writeFileSync(wavFile, wav);

const site = await serve();
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_|favicon/.test(m.text())) errs.push(m.text()); });
let bad = 0;
const check = (name, ok, note) => { if (!ok) bad++; console.log(`${name} ${ok ? '통과' : '실패'}${note == null ? '' : ' ' + note}`); };
await page.goto(site.url + 'listen.html');
const msg = () => page.evaluate(() => document.getElementById('msg').textContent);

const bar = '도 레 미 파', low = '도, 도, 도, 도,';
const song = `제목 시험\n박자 4/4\n빠르기 120\n성부 1\n${Array(8).fill(bar).join(' | ')} ||\n성부 2\n${Array(8).fill(low).join(' | ')} ||`;
await page.click('#tgIo'); await page.fill('#src', song); await page.click('#xApply'); await page.waitForTimeout(300); await page.click('#tgIo');

/* ---------- 성부 머리말 ---------- */
const heads = await page.evaluate(() => [...document.querySelectorAll('.pair')[0].querySelectorAll('.pleg button')].map(b => b.textContent + ':' + b.getAttribute('aria-pressed')));
check('성부 이름과 계이름이 머리말에 있음', heads.join(' ') === '윗성부:true 아랫성부:true 계이름:null' && !(await page.locator('#parts').count()), heads.join(' '));
await page.click('.ppart[data-part="1"]');
const off = await page.evaluate(() => ({ p: document.querySelector('.ppart[data-part="1"]').getAttribute('aria-pressed'), g: document.querySelectorAll('.pt.off').length, rows: document.querySelectorAll('.pair').length, tk: document.querySelectorAll('.tkrow.off').length }));
check('아랫성부 끄기', off.p === 'false' && off.g === off.rows && off.tk === off.rows, JSON.stringify(off));
await page.click('.plab');
check('계이름 머리말은 그대로 읽는 법을 바꿈', (await page.locator('.plab').first().textContent()) === '다장조');
await page.click('.plab');

/* ---------- 음원 ---------- */
await page.setInputFiles('#pickMr', wavFile);
await page.waitForFunction(() => /음원 빠르기|못했/.test(document.getElementById('msg').textContent), null, { timeout: 60000 });
const m = /음원 빠르기 ([\d.]+), 첫 박 ([\d.]+)초/.exec(await msg()) || [];
check('빠르기와 첫 박 재기', +m[1] === BPM && Math.abs(+m[2] - START) <= 0.05, await msg());
const ui = await page.evaluate(() => ({ on: document.getElementById('tgMr').getAttribute('aria-pressed'), tools: !document.getElementById('mrTools').hidden && !document.getElementById('sound').hidden, lock: document.getElementById('tDn').disabled && document.getElementById('tUp').disabled, tempo: document.getElementById('tVal').textContent }));
check('음원을 켜면 빠르기가 잠기고 시작 단추가 보임', ui.on === 'true' && ui.tools && ui.lock && ui.tempo === String(BPM), JSON.stringify(ui));
const val = () => page.evaluate(() => parseFloat(document.getElementById('mrVal').textContent));
const v0 = await val();
await page.click('#mrBeatUp'); const v1 = await val();
await page.click('#mrDn'); const v2 = await val();
await page.click('#mrBeatDn'); await page.click('#mrUp');
check('시작 자리 옮기기', Math.abs(v1 - v0 - 60 / BPM) < 0.011 && Math.abs(v2 - v1 + 0.02) < 0.001 && Math.abs((await val()) - v0) < 0.011, `${v0} → ${v1} → ${v2} → ${await val()}`);
// 재생: 3초 뒤에는 다섯째 박 언저리(96 BPM이면 한 박이 0.625초)
await page.click('#play');
await page.waitForTimeout(3000);
const at = await page.evaluate(() => Math.max(...[...document.querySelectorAll('#score .nt.on')].map(e => +e.dataset.n).filter(n => n < 32)));
check('음원의 빠르기로 음을 짚음', at >= 3 && at <= 5 && (await page.locator('#play').textContent()) === '멈춤', `3초 뒤 ${at + 1}번째 음`);
await page.click('#play');
await page.click('#tgMr');
const offUi = await page.evaluate(() => ({ on: document.getElementById('tgMr').getAttribute('aria-pressed'), tools: document.getElementById('mrTools').hidden, lock: document.getElementById('tDn').disabled, tempo: document.getElementById('tVal').textContent, msg: document.getElementById('msg').textContent }));
check('음원 끄기', offUi.on === 'false' && offUi.tools && !offUi.lock && offUi.tempo === '120' && !/음원/.test(offUi.msg), JSON.stringify(offUi));
// 악보보다 긴 음원이면 알린다: 악보를 두 마디로 줄인다
await page.click('#tgMr');
await page.click('#tgIo'); await page.fill('#src', `박자 4/4\n${bar} | ${bar} ||`); await page.click('#xApply'); await page.waitForTimeout(300);
check('박 수가 다르면 알림', /악보는 8박인데 음원은 \d+박쯤/.test(await msg()), await msg());

check('오류 없음', errs.length === 0, errs.join(' | '));
await browser.close(); site.close();
console.log(bad ? `실패 ${bad}개` : '모두 통과');
process.exit(bad ? 1 : 0);
