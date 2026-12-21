// 예배온 연동 시험: 가짜 예배온 페이지(다른 주소)가 악보 마스터를 ?from=yebaeon 으로 열고 인사하면
// [예배온 문서로 보내기]가 생기고 제목이 채워지는지, 보내면 PPTX 바이트가 연 쪽으로 가는지, 인사 없이 열면 항목이 숨는지.
// 예배온용 주소(?to=yebaeon)로 바로 열면 보내기가 늘 보이고, 누르면 예배온을 새 탭(?from=akbo)으로 열어 준비 신호 뒤에 PPTX를 넘기는지.
//   node pagetest/yebaeon.mjs 악보.png
import { createRequire } from 'module';
import http from 'http';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const img = process.argv[2];
if (!img) { console.log('악보 그림 경로를 주세요'); process.exit(1); }
const site = await serve();
const yebSrv = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><meta charset=utf-8><title>가짜 예배온</title><script>window.got=[];addEventListener("message",e=>{window.got.push({origin:e.origin,type:e.data&&e.data.type,title:e.data&&e.data.title,slides:e.data&&e.data.slides,head:e.data&&e.data.bytes?Array.from(new Uint8Array(e.data.bytes,0,4)):null,size:e.data&&e.data.bytes?e.data.bytes.byteLength:0});if(e.data&&e.data.type==="akbo-hello")e.source.postMessage({type:"yebaeon-hello",title:"시험 찬양"},e.origin);if(e.data&&e.data.type==="akbo-pptx")e.source.postMessage({type:"yebaeon-got"},e.origin);});const q=new URLSearchParams(location.search);if(q.get("from")==="akbo"&&opener){window.ready=q.get("akbo");opener.postMessage({type:"yebaeon-ready"},q.get("akbo"));}</script>'); });
await new Promise(r => yebSrv.listen(0, '127.0.0.1', r));
const yebOrigin = 'http://127.0.0.1:' + yebSrv.address().port;
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
// 애드센스는 실제로 받지 않고, 불러오려 했는지만 본다
await ctx.route(/googlesyndication\.com/, r => r.fulfill({ contentType: 'text/javascript', body: '' }));
const ADS = () => !!document.querySelector('script[src*="adsbygoogle"]');
const errs = [];
let failed = false;
const say = (name, pass, info) => { if (!pass) failed = true; console.log(name, pass ? '통과' : '실패', info === undefined ? '' : info); };
try {
  // 인사 없이(직접) 열면 보내기 항목이 없다
  const plain = await ctx.newPage();
  await plain.goto(site.url + 'index.html?from=yebaeon&yo=' + encodeURIComponent(yebOrigin));
  await plain.waitForTimeout(600);
  say('opener 없이 열면 숨김(?from=yebaeon이라 광고도 안 불러옴)', await plain.evaluate(ADS) === false && await plain.evaluate(() => document.getElementById('saveYeb').hidden));
  await plain.close();
  const yeb = await ctx.newPage();
  await yeb.goto(yebOrigin + '/');
  const [akbo] = await Promise.all([ctx.waitForEvent('page'), yeb.evaluate(u => { window.w = window.open(u, 'akbomaster'); }, site.url + 'index.html?from=yebaeon&yo=' + encodeURIComponent(yebOrigin))]);
  akbo.on('pageerror', e => errs.push(e.message));
  await akbo.waitForFunction(() => !document.getElementById('saveYeb').hidden, null, { timeout: 15000 });
  const s1 = await akbo.evaluate(() => ({ title: document.getElementById('titleIn').value, noAds: !document.querySelector('script[src*="adsbygoogle"]'), cls: document.body.classList.contains('from-yebaeon') }));
  say('인사하면 보내기 항목·제목·광고 끔', s1.title === '시험 찬양' && s1.noAds && s1.cls, JSON.stringify(s1));
  await akbo.setInputFiles('#pick', img);
  await akbo.waitForFunction(() => !document.getElementById('saveYeb').disabled && !/읽는 중/.test(document.getElementById('msg').textContent), null, { timeout: 180000 });
  const keepTitle = await akbo.evaluate(() => document.getElementById('titleIn').value);
  say('악보를 열어도 예배온 제목 유지', keepTitle === '시험 찬양', keepTitle);
  await akbo.waitForTimeout(4000);
  await akbo.click('#tgOut'); await akbo.click('#saveYeb');
  await yeb.waitForFunction(() => window.got.some(m => m.type === 'akbo-pptx'), null, { timeout: 60000 });
  const got = await yeb.evaluate(() => window.got.find(m => m.type === 'akbo-pptx'));
  const n = await akbo.evaluate(() => document.querySelectorAll('#out .slide').length);
  say('보내기: PPTX 바이트가 연 쪽으로', got.origin === new URL(site.url).origin && got.title === '시험 찬양' && got.slides === n && got.head.join() === '80,75,3,4' && got.size > 10000, JSON.stringify(got));
  await akbo.waitForFunction(() => /예배온이 받았습니다/.test(document.getElementById('msg').textContent), null, { timeout: 10000 });
  say('받았다는 알림', true);
  // 예배온용 주소로 바로 열기
  const direct = await ctx.newPage();
  direct.on('pageerror', e => errs.push(e.message));
  await direct.goto(site.url + 'index.html?to=yebaeon&yo=' + encodeURIComponent(yebOrigin));
  await direct.waitForTimeout(500);
  const d1 = await direct.evaluate(() => ({ shown: !document.getElementById('saveYeb').hidden, noAds: !document.querySelector('script[src*="adsbygoogle"]'), msg: document.getElementById('msg').textContent }));
  say('예배온용 주소: 보내기 항목(광고는 그대로)', d1.shown && !d1.noAds && /예배온 연동 주소/.test(d1.msg), JSON.stringify(d1));
  await direct.setInputFiles('#pick', img);
  await direct.waitForFunction(() => !document.getElementById('saveYeb').disabled && !/읽는 중/.test(document.getElementById('msg').textContent), null, { timeout: 180000 });
  await direct.waitForTimeout(4000);
  await direct.click('#tgOut');
  const [tab] = await Promise.all([ctx.waitForEvent('page'), direct.click('#saveYeb')]);
  await tab.waitForFunction(() => window.got.some(m => m.type === 'akbo-pptx'), null, { timeout: 60000 });
  const tu = new URL(tab.url()), g2 = await tab.evaluate(() => window.got.find(m => m.type === 'akbo-pptx'));
  say('보내기: 예배온 새 탭(?from=akbo)으로 PPTX', tu.origin === yebOrigin && tu.searchParams.get('from') === 'akbo' && tu.searchParams.get('akbo') === new URL(site.url).origin && g2.head.join() === '80,75,3,4' && g2.size > 10000, JSON.stringify({ url: tab.url(), got: g2 }));
  await direct.waitForFunction(() => /예배온이 받았습니다/.test(document.getElementById('msg').textContent), null, { timeout: 10000 });
  say('받았다는 알림(새 탭)', true);
  // 한 번 더 누르면 같은 탭으로 다시 보낸다(새 탭을 또 열지 않음)
  const pages0 = ctx.pages().length;
  await direct.click('#tgOut'); await direct.click('#saveYeb');
  await tab.waitForFunction(() => window.got.filter(m => m.type === 'akbo-pptx').length === 2, null, { timeout: 30000 });
  say('다시 보내기는 같은 탭으로', ctx.pages().length === pages0, ctx.pages().length + ' / ' + pages0);
} catch (e) { failed = true; console.log('오류', e.message); }
say('오류', !errs.length, errs.join(' | '));
await browser.close(); site.close(); yebSrv.close();
process.exit(failed ? 1 : 0);
