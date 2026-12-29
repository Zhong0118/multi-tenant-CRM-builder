import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanupTestFixtures,
  createTestClients,
  withSettings,
} from "./helpers.mjs";

test("telephony manager grants enforce tenant isolation and composite keys", async () => {
  const { admin, runtime } = createTestClients();
  const tenantCodes = ["manager-test-a", "manager-test-b"];
  const phones = ["+8613900000187"];
  const cleanup = async () => {
    await admin.memberGroup.deleteMany({
      where: { tenant: { code: { in: tenantCodes } } },
    });
    await cleanupTestFixtures(admin, { tenantCodes, phones });
  };
  try {
    await cleanup();
    const user = await admin.user.create({
      data: {
        phone: phones[0],
        displayName: "Manager",
        phoneVerifiedAt: new Date(),
        passwordHash: "test-hash",
      },
    });
    const [a, b] = await Promise.all(
      tenantCodes.map(async (code) => {
        const { id: tenantId } = await admin.tenant.create({
          data: { code, name: code, status: "ACTIVE" },
        });
        const member = await admin.tenantMember.create({
          data: { tenantId, userId: user.id, role: "EMPLOYEE" },
        });
        const group = await admin.memberGroup.create({
          data: { tenantId, name: "Team" },
        });
        return { tenantId, memberId: member.id, groupId: group.id };
      }),
    );
    const inCompany = (tenantId, work) =>
      withSettings(runtime, { tenantId, userId: user.id }, work);
    const grant = await inCompany(a.tenantId, (tx) =>
      tx.memberGroupTelephonyManager.create({ data: a }),
    );
    assert.equal(grant.canViewRecordings, false);
    assert.equal(grant.recordingsGrantedAt, null);
    assert.deepEqual(
      await inCompany(b.tenantId, (tx) =>
        tx.memberGroupTelephonyManager.findMany(),
      ),
      [],
    );
    await assert.rejects(
      inCompany(a.tenantId, (tx) =>
        tx.memberGroupTelephonyManager.create({ data: b }),
      ),
    );
    await assert.rejects(
      admin.memberGroupTelephonyManager.create({
        data: { ...a, memberId: b.memberId },
      }),
      { code: "P2003" },
    );
    await assert.rejects(
      admin.memberGroup.update({
        where: { id: a.groupId },
        data: { parentId: b.groupId },
      }),
      { code: "P2003" },
    );
  } finally {
    await cleanup();
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
});
