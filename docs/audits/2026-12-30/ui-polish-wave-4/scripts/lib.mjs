import { chromium } from 'playwright-core';import fs from 'fs';
export const S=process.env.S;
export const side=process.argv[2];export const NEW=side==='after';export const WEB=NEW?'http://localhost:3240':'http://localhost:3210';export const OUT=S+'/out/'+side;
const phones={admin:'18800001001',lead:'18800001003',emp:'18800001004'};
export const b=await chromium.launch({executablePath:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
export const W={1440:[1440,900],1280:[1280,800],390:[390,844],900:[900,900],360:[360,740]};
export const state=async who=>{const st=`${S}/shot/state-${who}.json`;if(!fs.existsSync(st)){const c=await b.newContext();const p=await c.newPage();await p.goto('http://localhost:3210/login');await p.waitForLoadState('networkidle');await p.fill('input[autocomplete="tel"]',phones[who]);await p.fill('input[autocomplete="current-password"]',fs.readFileSync(S+'/pw','utf8').trim());await p.keyboard.press('Enter');await p.waitForURL(u=>!u.pathname.startsWith('/login'));await c.storageState({path:st});await c.close()}return st};
export const open=async(who,w,mock)=>{const [vw,vh]=W[w];const c=await b.newContext({viewport:{width:vw,height:vh},locale:'zh-CN',timezoneId:'Asia/Shanghai',storageState:await state(who),...(w<768?{hasTouch:true,isMobile:true}:{})});
 // The demo API only trusts :3210. Forward this port's requests under that origin.
 await c.route('http://localhost:3211/**',async r=>{const q=r.request();const cors={'access-control-allow-origin':WEB,'access-control-allow-credentials':'true','access-control-allow-headers':'content-type,x-request-id,idempotency-key','access-control-allow-methods':'GET,POST,PATCH,PUT,DELETE'};
  if(q.method()==='OPTIONS')return r.fulfill({status:204,headers:cors});
  if(mock){const m=await mock(q,async()=>{const h=await q.allHeaders();return (await fetch(q.url(),{headers:{cookie:h.cookie}})).json()});if(m?.__sse)return r.fulfill({status:200,headers:{...cors,'content-type':'text/event-stream'},body:m.__sse});if(m!==undefined)return r.fulfill({status:m.__status||200,headers:{...cors,'content-type':'application/json'},body:JSON.stringify(m)});}
  try{const res=await r.fetch({headers:{...await q.allHeaders(),origin:'http://localhost:3210'}});await r.fulfill({response:res,headers:{...res.headers(),...cors}});}catch{await r.abort().catch(()=>{})}});
 const p=await c.newPage();p.errs=[];p.on('pageerror',e=>p.errs.push(e.message.slice(0,160)));p.on('console',m=>m.type()==='error'&&!/Failed to load|WebSocket/.test(m.text())&&p.errs.push(m.text().slice(0,200)));return p;};
export const go=async(p,path)=>{await p.goto(WEB+'/workspace/nebula-demo'+path);await p.waitForLoadState('networkidle').catch(()=>{});await p.waitForTimeout(900)};
export const shot=async(p,name)=>{await p.addStyleTag({content:'nextjs-portal{display:none!important}'});
 await p.evaluate(()=>{const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode()){const t=n.textContent.replace(/(?<!\d)1[3-9]\d( ?)\d{4}( ?)\d{4}(?!\d)/g,'100$10000$20000');if(t!==n.textContent)n.textContent=t}});
 await p.screenshot({path:`${OUT}/${name}.png`});if(p.errs.length)console.log('  errs',p.errs)};
export const overflow=p=>p.evaluate(()=>{const m=document.querySelector('main');return Math.max(m.scrollWidth-m.clientWidth,document.documentElement.scrollWidth-innerWidth)});
