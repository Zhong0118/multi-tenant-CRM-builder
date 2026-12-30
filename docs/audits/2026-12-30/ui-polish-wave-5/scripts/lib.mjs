import { chromium } from 'playwright-core';import fs from 'fs';
export const S=process.env.S;export const side=process.argv[2];export const WEB=process.env.WEB||'http://localhost:3240';export const OUT=S+'/out/'+side;
const phones={admin:'18800001001',lead:'18800001003',emp:'18800001004',platform:'18800001000'};
export const b=await chromium.launch({executablePath:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
export const W={1440:[1440,900],1280:[1280,800],390:[390,844],360:[360,740]};
const cors={'access-control-allow-origin':WEB,'access-control-allow-credentials':'true','access-control-allow-headers':'content-type,x-request-id,idempotency-key','access-control-allow-methods':'GET,POST,PATCH,PUT,DELETE'};
// The demo API only trusts :3210. Requests from this port are forwarded under that origin.
const forward=(c,mock)=>c.route('http://localhost:3211/**',async r=>{const q=r.request();
  if(q.method()==='OPTIONS')return r.fulfill({status:204,headers:cors});
  if(mock){const m=await mock(q,async()=>{const h=await q.allHeaders();return (await fetch(q.url(),{headers:{cookie:h.cookie}})).json()});if(m!==undefined)return r.fulfill({status:m.__status||200,headers:{...cors,'content-type':'application/json'},body:JSON.stringify(m)});}
  try{const res=await r.fetch({headers:{...await q.allHeaders(),origin:'http://localhost:3210'}});await r.fulfill({response:res,headers:{...res.headers(),...cors}});}catch{await r.abort().catch(()=>{})}});
const state=async who=>{const st=`${S}/shot/state-${who}.json`;if(!fs.existsSync(st)){const c=await b.newContext();await forward(c);const p=await c.newPage();await p.goto(WEB+'/login');await p.waitForLoadState('networkidle');await p.fill('input[autocomplete="tel"]',phones[who]);await p.fill('input[autocomplete="current-password"]',fs.readFileSync(S+'/pw','utf8').trim());await p.keyboard.press('Enter');await p.waitForURL(u=>!u.pathname.startsWith('/login'));await c.storageState({path:st});await c.close()}return st};
export const open=async(who,w,mock)=>{const [vw,vh]=W[w];const c=await b.newContext({viewport:{width:vw,height:vh},deviceScaleFactor:Number(process.env.DSF||1),locale:'zh-CN',timezoneId:'Asia/Shanghai',...(who==='anon'?{}:{storageState:await state(who)}),...(w<768?{hasTouch:true,isMobile:true}:{})});await forward(c,mock);
 const p=await c.newPage();p.errs=[];p.on('pageerror',e=>p.errs.push(e.message.slice(0,160)));p.on('console',m=>m.type()==='error'&&!/Failed to load|WebSocket/.test(m.text())&&p.errs.push(m.text().slice(0,200)));return p;};
export const go=async(p,path)=>{await p.goto(WEB+path.replace(/^~/,'/workspace/nebula-demo'));await p.waitForLoadState('networkidle').catch(()=>{});await p.waitForTimeout(900)};
// Same-width zeros instead of phone numbers, and no Next.js dev badge.
export const shot=async(p,name)=>{await p.addStyleTag({content:'nextjs-portal{display:none!important}'});
 await p.evaluate(()=>{const z=s=>s.replace(/(?<!\d)1[3-9]\d( ?)\d{4}( ?)\d{4}(?!\d)/g,'100$10000$20000');const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode()){const t=z(n.textContent);if(t!==n.textContent)n.textContent=t}});
 await p.screenshot({path:`${OUT}/${name}.png`});if(p.errs.length)console.log('  errs',p.errs)};
export const overflow=p=>p.evaluate(()=>{const m=document.querySelector('main');return Math.max(m?m.scrollWidth-m.clientWidth:0,document.documentElement.scrollWidth-innerWidth)});
export const metrics=p=>p.evaluate(()=>{const r=e=>e.getBoundingClientRect();const rows=[...document.querySelectorAll('main tr.ant-table-row')];const f={};const wk=document.createTreeWalker(document.querySelector('main')||document.body,4);let n;while(n=wk.nextNode()){if(!n.textContent.trim()||!r(n.parentElement).width)continue;const c=getComputedStyle(n.parentElement);const k=c.fontSize+'/'+c.fontWeight;f[k]=(f[k]||0)+1}
 // One word per line: text wider than one glyph that broke into three or more lines.
 const vertical=[...document.querySelectorAll('main th,main td,main td span')].filter(e=>{const t=e.textContent.trim();const b=r(e);return b.width&&t.length>2&&b.width<40&&b.height>50}).map(e=>e.textContent.trim().slice(0,10));
 return {firstRow:rows[0]&&Math.round(r(rows[0]).top),heights:[...new Set(rows.map(e=>Math.round(r(e).height)))],full:rows.filter(e=>r(e).bottom<=innerHeight).length,cols:[...document.querySelectorAll('main thead th')].map(e=>(e.textContent.trim()||'·')+Math.round(r(e).width)),vertical,fonts:Object.keys(f).join(' ')}});
