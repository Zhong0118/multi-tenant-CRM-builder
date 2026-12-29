-- A salesperson's working day for the workbench: run after the showcase seed.
begin;
with t as (select id from tenants where code='nebula-demo'),
me as (select m.id from tenant_members m join users u on u.id=m.user_id where m.tenant_id=(select id from t) and u.phone like '%8800001003'),
r as (select r.id, row_number() over (order by r.record_no) n from records r join object_definitions o on o.id=r.object_id where r.tenant_id=(select id from t) and r.owner_member_id=(select id from me) and o.code in ('customers','leads','opportunities') and r.deleted_at is null),
x(title,off,k) as (values
 ('回电确认样品签收和安装时间',interval '-3 days',1),('补发加盖公章的报价单',interval '-2 days',2),('核对门店数量后重新核算折扣，并把结论同步给采购负责人',interval '-26 hours',3),
 ('约周四下午的线上演示',interval '-5 hours',1),('发送合同修订稿',interval '20 minutes',2),('电话确认首付款到账',interval '30 minutes',3),
 ('回访试用反馈',interval '1 day',1),('准备续约方案',interval '2 days',2),('确认下季度采购计划',interval '4 days',3))
insert into record_follow_ups(tenant_id,record_id,assignee_member_id,title,due_at)
select (select id from t),(select id from r where n=1+(x.k-1)%(select count(*) from r)),(select id from me),x.title,now()+x.off from x;
commit;
