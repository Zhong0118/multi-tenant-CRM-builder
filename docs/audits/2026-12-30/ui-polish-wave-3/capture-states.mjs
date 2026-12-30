import { chromium } from 'playwright-core';import fs from 'fs';
const [,,side,...only]=process.argv;const NEW=side==='after';const WEB=NEW?'http://localhost:3230':'http://localhost:3210';const OUT=process.env.S+'/out/'+side;
const b=await chromium.launch({executablePath:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
const W={1440:[1440,900],1280:[1280,800],390:[390,844]};
const open=async(who,w,mock)=>{const [vw,vh]=W[w];const c=await b.newContext({viewport:{width:vw,height:vh},locale:'zh-CN',timezoneId:'Asia/Shanghai',storageState:`${process.env.S}/shot/state-${who}.json`,...(w<768?{hasTouch:true,isMobile:true}:{})});
 // The demo API only trusts :3210. Forward :3230's requests under that origin.
 await c.route('http://localhost:3211/**',async r=>{const q=r.request();const cors={'access-control-allow-origin':WEB,'access-control-allow-credentials':'true','access-control-allow-headers':'content-type,x-request-id,idempotency-key','access-control-allow-methods':'GET,POST,PATCH,PUT,DELETE'};
  if(q.method()==='OPTIONS')return r.fulfill({status:204,headers:cors});
  if(mock){const m=await mock(q);if(m!==undefined)return r.fulfill({status:m.__status||200,headers:{...cors,'content-type':'application/json'},body:JSON.stringify(m)});}
  try{const res=await r.fetch({headers:{...await q.allHeaders(),origin:'http://localhost:3210'}});await r.fulfill({response:res,headers:{...res.headers(),...cors}});}catch{await r.abort().catch(()=>{})}});
 const p=await c.newPage();p.errs=[];p.on('pageerror',e=>p.errs.push(e.message.slice(0,120)));p.on('console',m=>m.type()==='error'&&!/Failed to load|WebSocket/.test(m.text())&&p.errs.push(m.text().slice(0,160)));return p;};
const go=async(p,path)=>{await p.goto(WEB+'/workspace/nebula-demo'+path);await p.waitForLoadState('networkidle').catch(()=>{});await p.waitForTimeout(700)};
const shot=async(p,name)=>{const m=await p.evaluate(()=>{const R=e=>e.getBoundingClientRect();const M=document.querySelector('main');const row=[...document.querySelectorAll('main tr.ant-table-row, main table tbody tr:not([aria-hidden])')].filter(e=>R(e).height)[0];const dock=document.querySelector('[aria-label="电话面板"]');const o={x:M.scrollWidth-M.clientWidth,first:row&&Math.round(R(row).top),rowH:row&&Math.round(R(row).height*10)/10,font:row&&getComputedStyle(row.cells[1]).fontSize,head:(h=>h&&[Math.round(R(h).height),getComputedStyle(h).fontSize+'/'+getComputedStyle(h).fontWeight,getComputedStyle(h).backgroundColor])(row?.closest('table').querySelector('thead th'))};
  if(dock){const d=R(dock);o.dock=[Math.round(d.left),Math.round(d.top),Math.round(d.width),Math.round(d.height)];const acts=[...document.querySelectorAll('main .ant-table-row td:last-child button, main li button')].filter(e=>!dock.contains(e)&&R(e).width&&R(e).bottom<innerHeight);o.actions=acts.length;o.covered=acts.filter(e=>{const r=R(e);const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return dock.contains(h)}).length;}return o});
 await p.addStyleTag({content:'nextjs-portal{display:none!important}'});
 await p.evaluate(()=>{const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode()){const t=n.textContent.replace(/(?<!\d)1[3-9]\d( ?)\d{4}( ?)\d{4}(?!\d)/g,'100$10000$20000');if(t!==n.textContent)n.textContent=t}
  for(const i of document.querySelectorAll('input'))if(/1[3-9]\d{9}/.test(i.value)){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'10000000000')}});
 await p.screenshot({path:`${OUT}/${name}.png`});console.log(name,JSON.stringify(m),p.errs.length?p.errs:'');};
const tab=(p,t)=>p.getByText(t,{exact:true}).first().click().then(()=>p.waitForTimeout(1000));
const jobs={
 async ranking(){for(const w of [1440,390]){const p=await open('admin',w);await go(p,'/calls');await tab(p,'外呼排行');await shot(p,'ranking-'+w);await p.context().close()}},
 async period(){for(const w of [1440,390]){const p=await open('admin',w);await go(p,'/calls');await tab(p,'日/月统计');await shot(p,'period-'+w);await p.context().close()}},
 async team(){for(const w of [1440,1280,390]){const p=await open('lead',w);await go(p,'/calls');await tab(p,'团队通话');await shot(p,'team-'+w);if(w!==1280){await p.getByText('团队坐席状态（只读）').click();await p.waitForTimeout(800);await shot(p,'seats-'+w)}await p.context().close()}},
 async emp(){for(const w of [1440,390]){const p=await open('emp',w);await go(p,'/calls');await shot(p,'emp-'+w);await p.context().close()}},
 async dock(){for(const w of [1440,1280,390]){const p=await open('emp',w);await go(p,'/calls');await p.getByRole('button',{name:/手动拨号/}).last().click();await p.waitForTimeout(1200);await shot(p,'dock-manual-'+w);
   const D=p.locator('[aria-label="电话面板"]');await D.getByLabel('客户手机号').fill('18800007001');await p.waitForTimeout(1500);await shot(p,'dock-ready-'+w);
   if(process.env.DIAL!=='0'){await D.getByLabel('客户手机号').fill('18800007001');await p.waitForTimeout(900);await D.getByRole('button',{name:/呼\s?叫/}).click();await D.getByText(/正在模拟回拨|正在提交|已接通|未接通/).waitFor();await p.waitForTimeout(300);await shot(p,'dock-calling-'+w);await D.getByText(/已接通|未接通/).waitFor({timeout:30000});await p.waitForTimeout(1200);
   await D.getByLabel('通话纪要').fill('客户确认预算，约周四下午看线上演示');await p.waitForTimeout(300);await shot(p,'dock-note-'+w);
   await D.getByLabel('关闭拨号面板').click();const t=p.locator('.ant-modal-confirm-title');await t.waitFor();await p.waitForTimeout(300);if(w===1440)await shot(p,'dock-confirm-'+w);
   await p.getByRole('button',{name:'继续编辑'}).click();await p.waitForTimeout(400);console.log(' kept note:',await D.getByLabel('通话纪要').inputValue());
   await D.getByLabel('收起拨号面板').click();await p.waitForTimeout(400);await shot(p,'dock-mini-'+w);await D.locator('button[aria-expanded]').click();
   await D.getByText('保存纪要').click();await D.getByText('已保存',{exact:true}).waitFor();await D.getByLabel('关闭拨号面板').click();await p.waitForTimeout(400);console.log(' closed:',await D.count(),'focus:',await p.evaluate(()=>document.activeElement.textContent||document.activeElement.tagName));}
   await p.context().close()}},
 // Supplier recordings and a masked, reviewable team list: answered here, no line is involved.
 async rec(){const demo=async(who,q)=>{const u=new URL(q.url());if(!/telephony\/(calls|team)$/.test(u.pathname)||q.method()!=='GET')return;
   u.searchParams.set('mode','MOCK');if(u.searchParams.has('status'))u.searchParams.delete('status');
   const h=await q.allHeaders();const j=await(await fetch(u,{headers:{cookie:h.cookie}})).json();
   const url='https://example.com/recording.mp3';if(!j.items)return;
   j.items=j.items.map((x,i)=>u.pathname.endsWith('team')?{...x,...(i%3?{recordId:'00000000-0000-4000-8000-00000000000'+i%9,objectCode:'leads',recordTitle:['晴川文旅','远帆教育','森海零售'][i%3],calleePhone:'188****700'+i%9,note:i%2?'客户确认下周复谈，先发样品清单':null,recordingUrl:i%2?url:null}:{})}:{...x,mode:'YUNSHENG',recordingUrl:x.status==='CONNECTED'?url:null});
   if(j.mode)j.mode='YUNSHENG';return j};
  for(const [who,w] of [['admin',1440],['admin',1280],['admin',390],['lead',1440],['lead',390]]){const p=await open(who,w,q=>demo(who,q));await go(p,'/calls');
   if(who==='lead')await tab(p,'团队通话');else if(NEW){await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitem',{name:'真实话单'}).click();await p.waitForTimeout(900)}else await tab(p,'真实话单');
   await shot(p,'recording-'+who+'-'+w);if(who==='lead')console.log(' masked:',(await p.locator('main').innerText()).match(/188\*{4}\d{4}/g)?.length);
   await p.context().close()}},
 async queue(){for(const w of [1440,1280,390]){const p=await open('emp',w);await go(p,'/follow-ups');const q=p.getByRole('button',{name:/连续回访/});await q.click();await p.waitForTimeout(1800);await shot(p,'queue-'+w);
   const D=p.locator('[aria-label="电话面板"]');const skip=D.getByRole('button',{name:/跳过/});const seen=[];while(await skip.count()){seen.push(await skip.innerText()+':'+await skip.evaluate(e=>e.className.includes('primary')));await skip.click();await p.waitForTimeout(1500);if(seen.length===1)await shot(p,'queue-nonumber-'+w)}
   console.log(' ',seen.join(' | '),'| last:',await D.getByRole('button',{name:/保留待办/}).innerText());await D.getByRole('button',{name:/保留待办/}).click();await p.waitForTimeout(400);console.log('  closed',await D.count());await p.context().close()}},
 // A line that has accepted the call but not reported yet, young and past one minute.
 async wait(){let age=12;for(const w of [1440,1280,390])for(const a of [12,75]){age=a;const p=await open('emp',w,async q=>{const u=new URL(q.url());if(q.method()==='GET'&&/telephony\/calls\/[^/]+$/.test(u.pathname)){const h=await q.allHeaders();const j=await(await fetch(u,{headers:{cookie:h.cookie}})).json();return {...j,mode:'YUNSHENG',status:'ACCEPTED',durationSeconds:null,createdAt:new Date(Date.now()-age*1000).toISOString()}}});
   await go(p,'/calls');await p.getByRole('button',{name:/写纪要|查看纪要/}).locator('visible=true').first().click();await p.waitForTimeout(1800);await shot(p,(a>60?'dock-long-':'dock-waiting-')+w);
   const D=p.locator('[aria-label="电话面板"]');console.log('  ',a,(await D.locator('button').allInnerTexts()).filter(Boolean).join('/'));await p.context().close()}},
 async reach(){for(const w of [1440,1280,390])for(const mini of [false,true]){const p=await open('emp',w);await go(p,'/calls');await p.getByRole('button',{name:/手动拨号/}).last().click();await p.waitForTimeout(1000);const D=p.locator('[aria-label="电话面板"]');if(mini)await D.getByLabel('收起拨号面板').click();
   await p.evaluate(()=>{const m=document.querySelector('main');m.scrollTop=m.scrollHeight});await p.waitForTimeout(400);
   console.log('reach',w,mini?'mini':'open',await p.evaluate(()=>{const d=document.querySelector('[aria-label="电话面板"]');const v=e=>e.getBoundingClientRect().width;const rows=[...document.querySelectorAll('main .ant-table-row, main ul[aria-label="通话"] > li')].filter(v);const r=rows.at(-1).getBoundingClientRect();const pg=[...document.querySelectorAll('.ant-pagination')].find(v)?.getBoundingClientRect();const k=d.getBoundingClientRect();const hit=x=>x&&!(x.right<=k.left||x.bottom<=k.top);return {lastRowCovered:hit(r),pagerCovered:hit(pg)}}));await p.context().close()}},
 async other(){for(const w of [1440,1280,390])for(const path of ['/objects/customers','/objects/opportunities','/','/work']){const p=await open('emp',w);await go(p,path);await p.evaluate(()=>0);const nav=p.getByRole('button',{name:'手动拨号'});if(w<768){await p.locator('header button').first().click();await p.waitForTimeout(400)}await nav.last().click();await p.waitForTimeout(1200);await shot(p,'other-'+w+path.replace(/\W/g,'_'));
   if(w===1440&&path==='/objects/customers'){await p.getByRole('button',{name:'助手'}).first().click();await p.waitForTimeout(1500);console.log('assistant',await p.evaluate(()=>[document.documentElement.dataset.assistantDock,getComputedStyle(document.querySelector('main')).paddingRight]))}
   await p.context().close()}},
};
for(const j of only.length?only:Object.keys(jobs)){try{await jobs[j]()}catch(e){console.log(j,'ERR',e.message.slice(0,300))}}
await b.close();
