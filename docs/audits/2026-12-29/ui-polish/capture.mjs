import { chromium } from 'playwright-core';
import fs from 'fs';
const [,, who, vp, ...jobs] = process.argv; // jobs: name=path[#action]
const S=process.env.S, OUT=process.env.OUT;
const pw=fs.readFileSync(S+'/pw','utf8').trim();
const phones={admin:'18800001001',lead:'18800001003',emp:'18800001004',platform:'18800001000'};
const [w,h]={d:[1440,900],n:[1280,800],m:[390,844],s:[360,740]}[vp];
const b=await chromium.launch({executablePath:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
const st=`${S}/shot/state-${who}.json`;
const ctx=await b.newContext({viewport:{width:w,height:h},deviceScaleFactor:1,locale:'zh-CN',timezoneId:'Asia/Shanghai',...(fs.existsSync(st)?{storageState:st}:{}),...("ms".includes(vp)?{hasTouch:true,isMobile:true}:{})});
const p=await ctx.newPage(); p.setDefaultTimeout(60000);
if(who!=='anon'&&!fs.existsSync(st)){await p.goto('http://localhost:3210/login');await p.waitForLoadState('networkidle');await p.fill('input[autocomplete="tel"]',phones[who]);await p.fill('input[autocomplete="current-password"]',pw);await p.keyboard.press('Enter');await p.waitForURL(u=>!u.pathname.startsWith('/login'));await ctx.storageState({path:st});}
for(const j of jobs){const [name,rest]=[j.slice(0,j.indexOf('=')),j.slice(j.indexOf('=')+1)];const [path,act]=rest.split('@@');
 try{
 await p.goto('http://localhost:3210'+path.replace(/^~/,'/workspace/nebula-demo'));await p.waitForLoadState('networkidle').catch(()=>{});await p.waitForTimeout(700);
 if(act) for(const a of act.split('||')) { await eval(`(async()=>{${a}})()`); await p.waitForTimeout(900);}
 const m=await p.evaluate(()=>{const v=innerWidth;const over=[...document.querySelectorAll('body *')].filter(e=>{const r=e.getBoundingClientRect();if(!r.width||r.right<=v+1)return false;let q=e.parentElement;while(q&&q!==document.body){const o=getComputedStyle(q).overflowX;if(o!=='visible')return false;q=q.parentElement}return true}).slice(0,3).map(e=>e.className||e.tagName);
  const main=document.querySelector('main');const first=document.querySelector('main tr.ant-table-row, main table tbody tr:not([aria-hidden])');
  const small=[...document.querySelectorAll('main button, main a, main input, main [role=button]')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&r.height<28}).length;
  const fs={};const wk=document.createTreeWalker(main||document.body,4);let n;while(n=wk.nextNode()){if(!n.textContent.trim())continue;const c=getComputedStyle(n.parentElement);if(n.parentElement.getBoundingClientRect().width===0)continue;const k=c.fontSize+'/'+c.fontWeight;fs[k]=(fs[k]||0)+1}
  return {mainScrollX:main?main.scrollWidth-main.clientWidth:null,over,firstRowTop:first?Math.round(first.getBoundingClientRect().top):null,rowH:first?Math.round(first.getBoundingClientRect().height):null,small,styles:Object.entries(fs).sort((a,b)=>b[1]-a[1]).map(x=>x.join(':')).join(' ')}});
 // Same-width zeros instead of phone numbers, and no Next.js dev badge.
 await p.addStyleTag({content:'nextjs-portal{display:none!important}'});
 await p.evaluate(()=>{const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode()){const t=n.textContent.replace(/(?<!\d)1[3-9]\d( ?)\d{4}( ?)\d{4}(?!\d)/g,'100$10000$20000');if(t!==n.textContent)n.textContent=t}});
 await p.screenshot({path:`${OUT}/${name}.png`});console.log(name,p.url().replace('http://localhost:3210',''),JSON.stringify(m));
 }catch(e){console.log(name,'ERR',e.message.slice(0,300));await p.screenshot({path:`${OUT}/${name}.png`}).catch(()=>{})}
}
await b.close();
