// 团队动态 as the company administrator. States beyond the demo data are answered here, nothing is stored.
import {b,open,go,shot,overflow} from './lib.mjs';
const only=process.argv.slice(3);
const mock=s=>async(q,real)=>{const u=new URL(q.url()).pathname;if(q.method()!=='GET')return;
 if(/work-goals\/progress$/.test(u)){const j=await real();if(s.nogoal)j.items=[];if(s.ten){const names=['赵晨','孙悦','王宁','李昂','周敏','吴磊','郑佳','冯涛','欧阳明月','司马长风'];const [a,c]=[...new Set(j.items.map(i=>i.ruleId))].map(r=>j.items.find(i=>i.ruleId===r));j.items=names.flatMap((n,i)=>[a,c].map((x,k)=>({...x,memberId:'m'+i,memberName:n,actual:(i*7+k*3)%5})))}
  if(s.six){const ms=['calls','connectedCalls','wechatAdded','customersFollowed','followUpsDone','tasksDone'];const people=[...new Map(j.items.map(i=>[i.memberId,i])).values()];j.items=people.flatMap((p,i)=>ms.map((m,k)=>({...p,ruleId:'r'+k,metric:m,target:[60,20,8,15,3,3][k],actual:(i*13+k*5)%[70,25,9,18,4,4][k],scheduledToday:k!==4})).filter((_,k)=>!(i===1&&k===2)))}return j}
};
const states={normal:{},ten:{ten:1},six:{six:1},nogoal:{nogoal:1}};
for(const [n,s] of Object.entries(states)){if(only.length&&!only.includes(n))continue;for(const w of [1440,1280,390]){const p=await open('admin',w,mock(s));await go(p,'/team');
 const m=await p.evaluate(()=>{const R=e=>e&&e.getBoundingClientRect();const T=[...document.querySelectorAll('main .ant-table')].map(t=>{const r=[...t.querySelectorAll('tr.ant-table-row')];const c=t.querySelector('.ant-table-content,.ant-table-body');return {rows:r.length,first:r[0]&&Math.round(R(r[0]).top),h:r[0]&&Math.round(R(r[0]).height),head:Math.round(R(t.querySelector('thead'))?.height),inner:c&&c.scrollWidth-c.clientWidth,visible:r.filter(e=>R(e).bottom<=innerHeight).length}});return {T,small:[...document.querySelectorAll('main button')].filter(e=>R(e).width&&R(e).height<28).length}});
 console.log(n,w,'overflow',await overflow(p),JSON.stringify(m));await shot(p,`team-${n}-${w}`);await p.context().close()}}
await b.close();
