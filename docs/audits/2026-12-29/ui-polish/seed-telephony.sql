begin;
create temp table t as select id from tenants where code='nebula-demo';
create temp table m as select tm.id, u.phone, right(u.phone,2)::int n from tenant_members tm join users u on u.id=tm.user_id where tm.tenant_id=(select id from t);
insert into telephony_platform_settings(id,mode) values(true,'MOCK') on conflict (id) do nothing;
insert into telephony_plans(name,seats,monthly_minutes,monthly_price) values('演示套餐',10,5000,999);
insert into tenant_telephony_configs(tenant_id,plan_id) select t.id,p.id from t,telephony_plans p;
insert into telephony_member_bindings(tenant_id,member_id,enabled,allow_manual,allow_phone_change,seat_id,phone,updated_at)
 select t.id,m.id,true,true,true,'mock-'||n,'188000010'||lpad(n::text,2,'0'),now() from t,m where n between 3 and 10;
-- two-tier groups
insert into member_groups(tenant_id,name,leader_member_id) select t.id,'华东电销中心',m.id from t,m where n=2;
insert into member_groups(tenant_id,name,leader_member_id,parent_id) select t.id,x.g,m.id,p.id from t,(values('一组',3),('二组',6)) x(g,l) join m on m.n=x.l, member_groups p where p.name='华东电销中心';
update tenant_members set group_id=(select id from member_groups where name='一组') where id in(select id from m where n between 3 and 6);
update tenant_members set group_id=(select id from member_groups where name='二组') where id in(select id from m where n between 7 and 10);
insert into member_group_telephony_managers(tenant_id,group_id,member_id,can_view_recordings,granted_at,recordings_granted_at)
 select t.id,g.id,m.id,true,now()-interval '20 days',now()-interval '20 days' from t,m,member_groups g where n=3 and g.name='华东电销中心';
update member_groups set parent_linked_at=now()-interval '20 days', created_at=now()-interval '30 days' where parent_id is not null;
-- phones on leads/customers so numbers are dialable
update records r set data=r.data||jsonb_build_object('phone','1880000'||lpad((7000+r.record_no)::text,4,'0')) from object_definitions o where o.id=r.object_id and r.data ? 'phone';
insert into telephony_calls(tenant_id,actor_member_id,request_id,object_id,object_code,record_id,field_key,mode,status,caller_phone,callee_phone,seat_id,began_at,ended_at,duration_seconds,created_at,updated_at,manual,note)
select t.id,m.id,gen_random_uuid(),r.oid,r.code,r.id,'phone','MOCK',s.st,'188000010'||lpad(m.n::text,2,'0'),'1880000'||lpad((7000+r.record_no)::text,4,'0'),'mock-'||m.n,
 s.ts, s.ts+(s.d||' s')::interval, case when s.st='CONNECTED' then s.d end, s.ts, s.ts,false,
 case when s.st='CONNECTED' and s.k%4=0 then (array['已确认采购预算，下周二给出试点门店名单','客户在开会，约定明天上午十点再联系','对价格有异议，需要主管确认折扣空间','需求明确，已约周四下午线上演示'])[1+s.k%16/4] end
from t, (select g as k, now()-(random()*8||' days')::interval as ts, case when random()<.44 then 'CONNECTED' when random()<.93 then 'NOT_CONNECTED' else 'FAILED' end as st, (8+random()*random()*420)::int as d, 3+floor(random()*random()*7.99)::int as mn from generate_series(1,860) g) s
join m on m.n=s.mn
join lateral (select r.id,r.record_no,o.id oid,o.code from records r join object_definitions o on o.id=r.object_id where r.tenant_id=(select id from t) and r.data ? 'phone' and r.deleted_at is null order by md5(r.id::text||s.k) limit 1) r on true;
insert into telephony_settings(tenant_id,phone_fields) select id,'[{"objectCode":"leads","fieldKeys":["phone"]},{"objectCode":"customers","fieldKeys":["phone"]}]' from t;
commit;
select status,count(*) from telephony_calls group by 1;
select o.code,o.name,count(*) from records r join object_definitions o on o.id=r.object_id where r.data ? 'phone' group by 1,2;
