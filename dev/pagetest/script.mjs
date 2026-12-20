// 오려 쓰기 화면 시험(가사 대본): 초안 → 대본 바꾸기 → 줄 고르기 → 구간 끌기·다시 찾기 → 못 찾은 줄 잡기 → 장 옮기기·겹쳐 넣기·빼기 → 줄 옮기기
//   node pagetest/script.mjs 악보.png 결과폴더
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
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message + ' ' + (e.stack || '').split('\n')[1]));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(m.text()); });
await page.goto(site.url + 'index.html?cut');
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
const wait = ms => page.waitForTimeout(ms);
await wait(1500);
const text = () => page.evaluate(() => document.getElementById('lyricIn').value);
const count = sel => page.locator(sel).count();
const msg = () => page.evaluate(() => document.getElementById('msg').textContent);
const say = (name, ok, note) => console.log(name, ok ? '통과' : '실패', note || '');
const setScript = async t => { await page.evaluate(v => { const ta = document.getElementById('lyricIn'); ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); }, t); await wait(900); };
// 가사 칸의 n번째 줄에 커서를 놓는다
const caretAt = async n => {
  await page.evaluate(k => { const ta = document.getElementById('lyricIn'), rows = ta.value.split('\n'); let at = 0; for (let i = 0; i < k; i++) at += rows[i].length + 1; ta.focus(); ta.setSelectionRange(at, at); ta.dispatchEvent(new Event('keyup', { bubbles: true })); }, n);
  await wait(400);
};
const boxOf = async sel => { const el = page.locator(sel).first(); await el.scrollIntoViewIfNeeded(); return el.boundingBox(); };

// 1. 초안: 읽은 가사로 대본이 채워지고 줄마다 구간이 잡힌다
const draft = await text(), lines0 = draft.split('\n').filter(l => l.trim());
const first = { slides: await count('#out .slide'), spans: await count('.m-ln'), lost: await count('.gut .lost') };
say('초안', lines0.length > 3 && first.slides > 1 && first.spans >= lines0.length && first.lost === 0, `줄 ${lines0.length}, 장 ${first.slides}, 구간 ${first.spans}, 못 찾음 ${first.lost}`);

// 2. 대본 바꾸기: 첫 두 줄을 차례를 바꿔 맨 뒤에 한 번 더 적는다 → 장이 하나 는다
const a = lines0[0], b = lines0[1];
await setScript(draft.trim() + '\n\n' + b + '\n' + a);
const more = await count('#out .slide');
say('대본에 줄을 한 번 더 적기', more === first.slides + 1 && (await count('.gut .lost')) === 0, `장 ${first.slides} → ${more}`);

// 3. 줄 고르기: 가사 칸의 줄에 커서를 놓으면 원본에 그 구간과 손잡이가 뜬다
await caretAt(1);
say('줄 고르기', (await count('.m-ln.on')) >= 1 && (await count('.m-hand')) === 2 && (await count('#out .ln.sel')) === 1, await msg());

// 4. 구간 끌기: 오른쪽 손잡이를 왼쪽으로 끌면 구간이 줄고, 대본은 그대로다. 장 밑의 다시 찾기로 도구가 찾은 자리로 돌아간다
const w0 = (await boxOf('.m-ln.on')).width, t0 = await text();
const h = await boxOf('.m-hand[data-side="R"]');
await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
await page.mouse.move(h.x + h.width / 2 - w0 * 0.45, h.y + h.height / 2, { steps: 6 }); await page.mouse.up(); await wait(500);
const w1 = (await boxOf('.m-ln.on')).width;
say('손잡이 끌기', w1 < w0 * 0.85 && (await text()) === t0, `폭 ${Math.round(w0)} → ${Math.round(w1)}`);
const again = page.locator('#out .slide button[data-act="find"]:visible');
const shownFind = await again.count();
await again.first().click(); await wait(600);
const w2 = (await boxOf('.m-ln.on')).width;
say('다시 찾기', shownFind === 1 && Math.abs(w2 - w0) < 3 && (await again.count()) === 0, `폭 ${Math.round(w2)}`);

// 5. 악보에 없는 줄: 못 찾음으로 표시되고, 그 줄을 고른 뒤 원본에서 첫 글자와 끝 글자를 누르면 그 구간으로 잡힌다
const before = await count('#out .slide');
await setScript((await text()) + '\n\n가나다라마바');
const lost = await count('.gut .lost');
const rowsNow = (await text()).split('\n');
await caretAt(rowsNow.length - 1);
const hint = await msg();
const ref = await boxOf('.m-ln:not(.on)');
await page.mouse.click(ref.x + ref.width * 0.12, ref.y + ref.height - 8); await wait(300);
const picking = await count('.m-pick');
await page.mouse.click(ref.x + ref.width * 0.88, ref.y + ref.height - 8); await wait(700);
say('못 찾은 줄', lost === 1 && /찾지 못했/.test(hint) && picking === 1, hint);
say('원본에서 구간 잡기', (await count('.gut .lost')) === 0 && (await count('#out .slide')) === before + 1, `장 ${before} → ${await count('#out .slide')}`);

// 6. 장 옮기기·겹쳐 넣기·빼기는 대본의 줄을 옮긴다
const t1 = await text(), n1 = await count('#out .slide');
await page.locator('#out .slide').nth(0).locator('button[data-act="down"]').click(); await wait(700);
const t2 = await text();
say('장 아래로', t2 !== t1 && t2.split('\n').filter(l => l.trim()).sort().join('|') === t1.split('\n').filter(l => l.trim()).sort().join('|') && (await count('#out .slide')) === n1, t2.split('\n').slice(0, 5).join(' | '));
await page.locator('#out .slide').nth(1).locator('button[data-act="copy"]').click(); await wait(700);
const n2 = await count('#out .slide');
await page.locator('#out .slide').nth(2).locator('button[data-act="cut"]').click(); await wait(700);
say('장 한 번 더·빼기', n2 === n1 + 1 && (await count('#out .slide')) === n1 && (await text()) === t2, `${n1} → ${n2} → ${await count('#out .slide')}`);

// 7. 장 안에서 줄 옮기기와 제자리
const ln = await boxOf('#out .slide:nth-child(1) .ln');
await page.mouse.move(ln.x + ln.width / 2, ln.y + ln.height / 2); await page.mouse.down();
await page.mouse.move(ln.x + ln.width / 2 + 30, ln.y + ln.height / 2 + 18, { steps: 4 }); await page.mouse.up(); await wait(500);
const ln2 = await boxOf('#out .slide:nth-child(1) .ln');
const home = page.locator('#out .slide').nth(0).locator('button[data-act="home"]');
const shown = await home.isVisible();
await home.click(); await wait(500);
const ln3 = await boxOf('#out .slide:nth-child(1) .ln');
say('줄 옮기기·제자리', shown && Math.abs(ln2.x - ln.x - 30) < 6 && Math.abs(ln3.x - ln.x) < 3, `${Math.round(ln.x)} → ${Math.round(ln2.x)} → ${Math.round(ln3.x)}`);

await wait(3000);
const urls = await page.evaluate(() => [...document.querySelectorAll('#out .slide canvas')].map(c => c.toDataURL('image/png')));
urls.forEach((u, i) => fs.writeFileSync(`${outDir}/s${String(i + 1).padStart(2, '0')}.png`, Buffer.from(u.split(',')[1], 'base64')));
await page.screenshot({ path: `${outDir}/page.png` });
// 좁은 화면에서 가로로 넘치지 않는지
await page.setViewportSize({ width: 390, height: 800 }); await wait(500);
const nar = await page.evaluate(() => { const out = []; for (const e of document.querySelectorAll('body *')) { const r = e.getBoundingClientRect(); if (r.right > innerWidth + 1 && r.width > 0) out.push(e.tagName + '.' + e.className + '<' + (e.parentElement && e.parentElement.className) + '> ' + (e.textContent || '').slice(0, 12) + ' ' + Math.round(r.left) + '-' + Math.round(r.right)); } return [document.documentElement.scrollWidth, innerWidth, out.slice(0, 6).join(', ')]; });
say('좁은 화면', nar[0] <= nar[1] + 1, JSON.stringify(nar));
console.log(errs.length ? errs.join('\n') : '오류 없음');
await browser.close();
site.close();
