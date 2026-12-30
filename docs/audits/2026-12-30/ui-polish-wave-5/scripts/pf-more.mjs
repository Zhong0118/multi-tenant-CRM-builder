// 平台页的抽屉、确认层，以及用替换数据核对的多行和收支。写请求在浏览器里拦下。
import {b,open,go,shot,overflow} from './lib.mjs';
const only=process.argv[3]?.split(',');const run=n=>!only||only.includes(n);const writes=[];
const plan=(i,x)=>({...x,id:'p'+i,name:['演示套餐','入门版 · 小团队试用','华东大区联合电话销售旗舰套餐'][i],seats:[10,3,120][i],monthlyMinutes:[5000,800,120000][i],monthlyPrice:['999.00','199.00','28800.00'][i],companies:[1,0,2][i],assignable:i!==1});
const mock=async(q,real)=>{const u=new URL(q.url()).pathname;if(q.method()!=='GET'&&!/auth|preview/.test(u)){writes.push(q.method()+' '+u);return {__status:409,code:'CONFLICT',message:'套餐已被他人修改，请刷新后重试',requestId:'local',fieldErrors:{}}}
 if(/telephony.*plans$/.test(u)){const d=await real();const x=(d.items??d)[0];const l=[0,1,2].map(i=>plan(i,x));return d.items?{...d,items:l}:l}
 if(/telephony.*report/.test(u)){const row=(n,p,m)=>({tenantId:n,tenantName:n,planName:p,usedMinutes:m,allowance:5000,planPrice:'999.00',extraPrice:'100.00',revenue:'1099.00',minuteCost:'86.40',seatCost:m>4000?'1200.00':'200.00',seatsProvisioned:8,cost:m>4000?'1286.40':'286.40',margin:m>4000?'-187.40':'812.60'});return {month:'2026-12-01',seatMonthlyCost:'25.00',rows:[row('星云科技演示公司','演示套餐',864),row('澜舟设备','入门版',4820)],total:{usedMinutes:5684,revenue:'2198.00',cost:'1572.80',margin:'625.20'}}}};
for(const w of [1440,390]){
 if(run('plans')){const p=await open('platform',w,mock);await go(p,'/platform/telephony-plans');console.log(w,'plans',await overflow(p));await shot(p,`pf-phone-plans-many-${w}`);
  await p.getByRole('button',{name:'编辑'}).first().click();await p.waitForTimeout(700);await shot(p,`pf-phone-plan-edit-${w}`);await p.getByRole('button',{name:/^保\s?存$/}).click();await p.waitForTimeout(600);console.log(w,'409 kept',await p.getByLabel('套餐名称').inputValue());await p.keyboard.press('Escape');await p.waitForTimeout(600);
  await p.getByRole('button',{name:'删除'}).click();await p.waitForTimeout(500);console.log(w,'delete:',(await p.locator('.ant-modal:visible').innerText()).replace(/\n/g,' '));await p.keyboard.press('Escape');await p.waitForTimeout(500);
  await p.getByRole('tab',{name:'收支'}).click();await p.waitForTimeout(900);console.log(w,'report',await overflow(p));await shot(p,`pf-phone-report-${w}`);await p.context().close()}
 if(run('tenant')){const p=await open('platform',w,mock);await go(p,'/platform/tenants/a65ef881-3554-4f08-a88b-833d1aba7c10');await p.getByRole('button',{name:'暂停公司'}).click();await p.waitForTimeout(500);console.log(w,'suspend:',(await p.locator('.ant-popover:visible').innerText()).replace(/\n/g,' '));await p.locator('.ant-popover:visible').getByRole('button',{name:/取\s?消/}).click();await p.waitForTimeout(300);await p.getByRole('button',{name:'关闭公司'}).click();await p.waitForTimeout(500);console.log(w,'close:',(await p.locator('.ant-popover:visible').innerText()).replace(/\n/g,' '));await shot(p,`pf-tenant-close-${w}`);await p.context().close()}
}
console.log('writes',writes);await b.close();
