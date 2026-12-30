// Behaviour on the changed page: tips by tap, drafts, leave guard, task form. Writes are answered here, not stored.
import {b,open,go,overflow} from './lib.mjs';
const writes=[];
const mock=async q=>{if(q.method()!=='GET'&&/work-tasks|daily-reports|work-goals/.test(q.url())){writes.push([q.method(),q.url().split('nebula-demo')[1].replace(/[0-9a-f-]{36}/,':id'),q.postData()?.slice(0,120)]);return {__status:500,message:'本地核对，不写库',code:'X',requestId:'r'}}};
let p=await open('lead',390,mock);await go(p,'/work');
for(const n of ['任务与日报说明','我的任务说明','沟通活动说明']){await p.getByRole('button',{name:n}).tap();await p.waitForTimeout(500);console.log(n,(await p.locator('.ant-tooltip:visible').allInnerTexts()).map(t=>t.slice(0,24)));await p.mouse.click(380,5);await p.waitForTimeout(400)}
await p.locator('section[aria-label="我的每日目标"] li button').first().tap();await p.waitForTimeout(500);console.log('goal',await p.locator('.ant-tooltip:visible').allInnerTexts());await p.context().close();
p=await open('lead',1440,mock);await go(p,'/work');
await p.getByRole('button',{name:'我的任务说明'}).focus();await p.waitForTimeout(400);console.log('focus tip',await p.locator('.ant-tooltip:visible').count());await p.keyboard.press('Tab');
const f=p.getByLabel('完成情况',{exact:true});const h=()=>f.evaluate(e=>Math.round(e.getBoundingClientRect().height));const h0=await h();await p.getByRole('button',{name:'填入当天完成的任务'}).click();const v=await f.inputValue();await f.fill(Array(8).fill('一行').join('\n'));await p.waitForTimeout(200);const h1=await h();await f.fill(Array(40).fill('一行').join('\n'));await p.waitForTimeout(200);console.log('grow',h0,h1,await h(),'fill',v);
await f.fill('草稿核对');await p.waitForTimeout(200);console.log(await p.getByText(/有未保存的修改/).innerText());
await p.getByRole('button',{name:'保存日报'}).click();await p.waitForTimeout(500);console.log('kept after failure',await f.inputValue());
await p.locator('aside a, nav a').filter({hasText:'跟进待办'}).first().click();await p.waitForTimeout(600);console.log('guard',await p.locator('.ant-modal:visible').innerText().then(t=>t.slice(0,20)));await p.getByRole('button',{name:'继续编辑'}).click();
p.on('dialog',d=>d.accept());await p.reload();await p.waitForTimeout(2500);console.log('recovery',await p.getByRole('button',{name:'恢复草稿'}).count());await p.getByRole('button',{name:'恢复草稿'}).click();console.log(await f.inputValue());
await p.getByRole('button',{name:'添加任务'}).click();await p.getByLabel('任务标题').fill('x');await p.waitForTimeout(200);console.log('form overflow',await overflow(p));await p.getByRole('form',{name:'添加任务'}).getByRole('button',{name:/取\s?消/}).click();
await p.locator('[aria-label="任务列表"] li').first().getByRole('button',{name:/完\s?成/}).click();await p.getByLabel(/的结果$/).fill('done');await p.getByRole('button',{name:'标记完成'}).click();await p.waitForTimeout(500);console.log('writes',JSON.stringify(writes));
// Assistant docked: the page measures its own width.
await p.context().close();p=await open('admin',1440,mock);await go(p,'/work');console.log(await p.locator('button').filter({hasText:'助手'}).allInnerTexts());await p.getByRole('button',{name:'助手'}).first().click({timeout:5000}).catch(e=>console.log('no assistant'));await p.waitForTimeout(1500);console.log('dock',await overflow(p),await p.evaluate(()=>[document.querySelector('main').clientWidth,...['我的任务','工作日报'].map(t=>{const h=[...document.querySelectorAll('main h2')].find(x=>x.textContent===t)?.getBoundingClientRect();return h&&[Math.round(h.left),Math.round(h.top)]})]));
await p.screenshot({path:process.env.S+'/out/dock.png'});console.log(p.errs);
for(const w of [900,360]){const q=await open('lead',w,mock);await go(q,'/work');console.log(w,await overflow(q));await q.context().close()}
await b.close();
