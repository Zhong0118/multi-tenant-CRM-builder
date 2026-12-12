import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@crm/database';

export function checkShowcaseTarget(url: string, environment?: string) {
  const target = new URL(url);
  if (
    environment === 'production' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.pathname !== '/crm_showcase' ||
    target.search ||
    !['postgres:', 'postgresql:'].includes(target.protocol)
  ) {
    throw new Error('Use a dedicated local crm_showcase database');
  }
}

// Only called during first creation, in the same transaction as the business fixture.
export async function createShowcasePlatform(
  tx: Prisma.TransactionClient,
  passwordHash: string,
  now: Date,
) {
  if ((await tx.user.count()) || (await tx.tenant.count()))
    throw new Error('Showcase requires an empty database');
  const actor = await tx.user.create({
    data: {
      displayName: '林遥',
      phone: '+8618800001000',
      phoneVerifiedAt: now,
      passwordHash,
      isPlatformAdmin: true,
    },
  });
  const administrators = [];
  for (const [index, name] of [
    '禾川供应链',
    '青野设计',
    '印桥文创',
    '澜舟设备',
    '松原商贸',
  ].entries()) {
    const createdAt = new Date(
      now.getTime() - [1, 9, 3, 4, 5][index] * 86_400_000,
    );
    const status = index === 2 ? 'SUSPENDED' : index === 4 ? 'CLOSED' : 'DRAFT';
    const tenant = await tx.tenant.create({
      data: {
        name,
        code: 'sample-' + (index + 1),
        status,
        createdAt,
        activatedAt: status === 'DRAFT' ? null : createdAt,
      },
    });
    const phone = '+861880000200' + index;
    const admin = await tx.user.create({
      data: {
        displayName: ['许月', '李夏', '张怀远', '陈艾', '苏禾'][index],
        phone,
        passwordHash,
        phoneVerifiedAt: createdAt,
      },
    });
    const accepted = index >= 2;
    const invitation = await tx.tenantInvitation.create({
      data: {
        tenantId: tenant.id,
        targetPhone: phone,
        targetUserId: admin.id,
        role: 'TENANT_ADMIN',
        createdByUserId: actor.id,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 7 * 86_400_000),
        status: accepted ? 'ACCEPTED' : index === 1 ? 'EXPIRED' : 'PENDING',
        acceptedByUserId: accepted ? admin.id : null,
        acceptedAt: accepted ? createdAt : null,
        invitationCodeHash: createHash('sha256')
          .update(randomUUID())
          .digest('hex'),
      },
    });
    if (accepted) {
      await tx.tenantMember.create({
        data: {
          tenantId: tenant.id,
          userId: admin.id,
          role: 'TENANT_ADMIN',
          displayName: admin.displayName,
          joinedAt: createdAt,
          createdAt,
        },
      });
    }
    administrators.push({
      company: name,
      phone,
      invitation: invitation.status,
    });
    await tx.auditLog.create({
      data: {
        tenantId: tenant.id,
        actorId: actor.id,
        actorType: 'USER',
        action: 'platform.tenant.created',
        resourceId: tenant.id,
        resourceType: 'tenant',
        createdAt,
        requestId: randomUUID(),
      },
    });
  }
  return administrators;
}

export async function createShowcaseWork(
  tx: Prisma.TransactionClient,
  tenantId: string,
  adminId: string,
  now: Date,
) {
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
  }).format(now);
  const at = (offset: number, hour: number) =>
    new Date(
      Date.parse(date + 'T00:00:00+08:00') + (offset * 24 + hour) * 3600000,
    );
  const records = await tx.record.findMany({
    where: {
      tenantId,
      object: { code: 'opportunities' },
      ownerMemberId: { not: null },
    },
    orderBy: { recordNo: 'asc' },
  });
  for (const [index, row] of records.entries()) {
    if (!row.ownerMemberId) continue;
    await tx.recordActivity.create({
      data: {
        tenantId,
        recordId: row.id,
        actorMemberId: row.ownerMemberId,
        activityType: 'MEETING',
        content:
          '客户确认了试点范围，希望先在华东区域试用，采购部将参加下一次评审。',
        createdAt: at(-3, 10),
      },
    });
    if (['won', 'lost'].includes(row.statusKey ?? '')) continue;
    await tx.recordFollowUp.create({
      data: {
        tenantId,
        recordId: row.id,
        assigneeMemberId: row.ownerMemberId,
        title: ['确认报价及交付周期', '回访试用反馈', '约定方案评审时间'][
          index % 3
        ],
        dueAt: at((index % 3) - 1, 14),
        createdAt: at(-2, 9),
      },
    });
  }
  const first = records[0].ownerMemberId!;
  const accounts = await tx.record.findMany({
    where: { tenantId, object: { code: 'customers' }, ownerMemberId: first },
    orderBy: { recordNo: 'asc' },
  });
  for (const [index, row] of accounts.entries()) {
    await tx.recordFollowUp.create({
      data: {
        tenantId,
        recordId: row.id,
        assigneeMemberId: first,
        title: ['核对采购清单', '发送新版服务协议'][index],
        dueAt: at(index, 11),
        createdAt: at(-2, 9),
      },
    });
  }
  for (const [i, title] of [
    '整理本周商机进展',
    '准备渠道复盘材料',
    '校对试用计划',
    '更新报价审批表',
  ].entries()) {
    await tx.workTask.create({
      data: {
        tenantId,
        assigneeMemberId: first,
        createdByMemberId: adminId,
        title,
        dueAt: at(i - 1, 16),
        createdAt: at(-2, 9),
        ...(i === 3
          ? { status: 'DONE', completedAt: now, result: '已核对' }
          : {}),
      },
    });
  }
  for (const metric of ['tasksDone', 'followUpsDone']) {
    await tx.workGoalRule.create({
      data: {
        tenantId,
        metric,
        target: 3,
        audience: 'ALL_EMPLOYEES',
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      },
    });
  }
}
