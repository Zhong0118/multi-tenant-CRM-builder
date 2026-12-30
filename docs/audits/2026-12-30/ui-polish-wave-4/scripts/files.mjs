import {b,open,go,shot,overflow} from './lib.mjs';
const only=process.argv.slice(3);const run=n=>!only.length||only.includes(n);
const info=async(p,name)=>{const m=await p.evaluate(()=>{const R=e=>e&&e.getBoundingClientRect();const r=[...document.querySelectorAll('main tr.ant-table-row')];return {first:r[0]&&Math.round(R(r[0]).top),rows:r.length,h:r.slice(0,4).map(e=>Math.round(R(e).height)),visible:r.filter(e=>R(e).bottom<=innerHeight).length,upload:[...document.querySelectorAll('main button')].filter(e=>/上传文件/.test(e.textContent)).map(e=>Math.round(R(e).top))}});console.log(name,'overflow',await overflow(p),JSON.stringify(m));await shot(p,name)};
if(run('empty'))for(const w of [1440,1280,390])for(const who of ['admin','emp']){const p=await open(who,w);await go(p,'/files');await info(p,`files-empty-${who}-${w}`);
 if(w!==1280)for(const t of ['公司知识库','我的知识库']){await p.getByRole('tab',{name:t}).click();await p.waitForTimeout(900);await info(p,`files-empty-${t==='公司知识库'?'company':'personal'}-${who}-${w}`)}await p.context().close()}
if(run('list'))for(const w of [1440,1280,390])for(const who of ['admin','emp']){const p=await open(who,w);await go(p,'/files');await p.waitForTimeout(800);await info(p,`files-list-${who}-${w}`);
 const t=p.getByRole('tab',{name:'公司知识库'});await t.click();await p.waitForTimeout(1200);await info(p,`files-company-${who}-${w}`);
 if(who==='admin'){await p.getByRole('tab',{name:'全部文件'}).click();await p.waitForTimeout(900);await p.getByPlaceholder(/搜索/).fill('退款');await p.keyboard.press('Enter');await p.waitForTimeout(1300);await info(p,`files-search-${w}`);
  await p.getByRole('button',{name:w<1200?/售后服务说明/:/详情与版本/}).first().click();await p.waitForTimeout(1500);console.log(' drawer',await p.locator('.ant-drawer:visible').count(),(await p.locator('.ant-drawer:visible button').allInnerTexts()).filter(Boolean).join('/'));await shot(p,`files-detail-${w}`)}
 await p.context().close()}
await b.close();
