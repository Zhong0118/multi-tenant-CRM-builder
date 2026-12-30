// 成员、小组和编辑小组抽屉。只读，不提交任何写操作。
import {b,open,go,shot,overflow,metrics} from './lib.mjs';
const drawer=p=>p.evaluate(()=>{const d=document.querySelector('.ant-drawer-body');return {inner:d.scrollHeight,view:d.clientHeight,overX:d.scrollWidth-d.clientWidth}});
for(const w of [1440,1280,390]){const p=await open('admin',w);await go(p,'~/members');console.log(w,'members',await overflow(p),JSON.stringify(await metrics(p)));await shot(p,`members-${w}`);
 await p.locator('.ant-segmented-item',{hasText:'小组'}).click();await p.waitForTimeout(900);console.log(w,'groups',await overflow(p),JSON.stringify(await metrics(p)));await shot(p,`groups-${w}`);
 const edit=p.getByRole('button',{name:/^编\s?辑/});await edit.nth(1).click();await p.waitForTimeout(900);console.log(w,'drawer',JSON.stringify(await drawer(p)));await shot(p,`group-edit-${w}`);
 await p.evaluate(()=>{const d=document.querySelector('.ant-drawer-body');d.scrollTop=d.scrollHeight});await p.waitForTimeout(400);await shot(p,`group-edit-end-${w}`);await p.context().close()}
await b.close();
