// Synthetic documents for the local crm_showcase demo only. Adds, never removes.
import {b,state} from './lib.mjs';import fs from 'fs';import {execFileSync} from 'child_process';
const A='http://localhost:3211/api/v1/workspaces/nebula-demo/files';
const cookie=async w=>JSON.parse(fs.readFileSync(await state(w))).cookies.map(c=>c.name+'='+c.value).join('; ');
const req=async(w,path,init={})=>{const r=await fetch(A+path,{...init,headers:{cookie:await cookie(w),origin:'http://localhost:3210',...(init.headers||{})}});const t=await r.text();if(!r.ok)console.log(path,r.status,t.slice(0,200));return t?JSON.parse(t):null};
if((await req('admin','?scope=ALL&page=1&limit=1')).total)throw new Error('already seeded');
const p=await b.newPage();await p.setContent('<h1>星云科技演示公司报价单模板</h1><p>基础版每席位每月 80 元，专业版每席位每月 160 元，按年付费。</p><p>报价有效期 30 天，折扣由部门负责人审批。</p>');const pdf=await p.pdf();
const md=`# 售后服务说明\n\n## 退款规则\n\n合同签订后七日内可以申请退款，客户需提交书面申请并注明原因。已开通的席位按实际使用天数扣除费用。\n\n## 响应时间\n\n工作日 9:00 至 18:00 内两小时响应，非工作时间次日处理。严重故障由值班工程师电话跟进。\n\n## 续约\n\n到期前三十天由客户经理联系，确认席位数量与版本。\n`.repeat(3);
const up=async(w,name,body,fields)=>{const f=new FormData();for(const [k,v] of Object.entries(fields))f.set(k,v);f.set('file',new File([body],name));return req(w,'',{method:'POST',body:f})};
const items=[['admin','售后服务说明.md',md,{scope:'COMPANY',status:'PUBLISHED',title:'售后服务说明'},'服务规范'],
['admin','quotation-template-2027.pdf',pdf,{scope:'COMPANY',status:'PUBLISHED',title:'2027 年标准报价单模板'},'报价与合同'],
['admin','客户成功团队季度复盘与续约策略调整说明（含渠道伙伴协同安排）.txt','续约策略：优先联系九十天内到期的客户，逐个核对使用情况。\n渠道伙伴每周同步一次进展。',{scope:'COMPANY',status:'PUBLISHED'},'服务规范'],
['admin','新版试用计划.md','# 新版试用计划\n\n试用期十四天，到期前两天提醒负责人回访。',{scope:'COMPANY',status:'DRAFT',title:'新版试用计划'}],
['admin','商机跟进话术.txt','先确认需求与预算，再约演示时间。遇到退款顾虑时说明七日规则。',{scope:'OBJECT',objectCode:'opportunities',title:'商机跟进话术'}],
['emp','个人学习笔记.md','# 个人学习笔记\n\n演示前先准备三个客户案例。退款问题引用售后服务说明。',{scope:'PERSONAL',title:'个人学习笔记'},'笔记','PERSONAL'],
['admin','席位统计.csv','部门,席位\n销售,12\n客服,6\n',{scope:'PERSONAL',title:'席位统计'}]];
for(const [w,n,body,f,cat,lib] of items){const it=await up(w,n,body,f);if(!it)continue;const v=it.versionId;const pr=await req(w,`/${it.id}/versions/${v}/parse`,{method:'POST'});console.log(n,it.scope,it.status,pr?.parseStatus,pr?.parseError||'');
 if(cat)await req(w,`/${it.id}/versions/${v}/knowledge`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({category:cat})})}
await b.close();
