-- 12,000 more deals for scrolling, paging and view checks: run after the showcase seed.
begin;
create temp table o as select o.id, o.tenant_id from object_definitions o join tenants t on t.id=o.tenant_id where t.code='nebula-demo' and o.code='opportunities';
create temp table m as select m.id, row_number() over (order by u.phone)-1 n from tenant_members m join users u on u.id=m.user_id where m.tenant_id=(select tenant_id from o) and m.role='EMPLOYEE';
create temp table base as select coalesce(max(record_no),0) n from records where object_id=(select id from o);
insert into records(tenant_id,object_id,record_no,owner_member_id,status_key,title,data,created_at,updated_at)
select o.tenant_id,o.id,base.n+g,m.id,s.k,x.name,
 jsonb_build_object('name',x.name,'stage',s.k,'amount',((10+(g*7919)%990)*100)::text||'.00','closeDate',(date '2026-10-01'+(g*37)%180)::text,
  'note',(array['客户已确认预算，等待法务审核合同条款。','需要补充门店清单和安装排期，周五前给到采购负责人，同时确认是否分两批交付。','价格有异议，主管确认折扣后再报。',null])[1+g%4]),
 now()-(g||' minutes')::interval, now()-(g||' minutes')::interval
from o, base, generate_series(1,12000) g
join m on m.n=g%(select count(*) from m)
cross join lateral (select (array['discovery','proposal','negotiation','won','lost'])[1+(g*13)%5] k) s
cross join lateral (select (array['晴川','远帆','启明','海榆','林澜','衡岳','云栖','嘉木','南岭','盛禾','锦程','正合'])[1+g%12]||(array['制造','贸易','医材','物流','教育','电气','建材','食品','零售','科技'])[1+(g/12)%10]||' · '||(array['销售数字化','门店升级','服务续约','渠道协同','区域仓配一体化二期扩容'])[1+(g/7)%5] name) x;
update record_counters c set next_record_no=(select max(record_no)+1 from records where object_id=c.object_id) where object_id=(select id from o);
commit;
analyze records;
