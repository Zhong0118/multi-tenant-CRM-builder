import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import {
  createTestClients,
  migrateTestDatabase,
  withSettings,
  cleanupTestFixtures,
} from "./helpers.mjs";

test("workspace file and version RLS enforces tenant boundaries with restricted runtime grants", async () => {
  migrateTestDatabase();
  const { admin, runtime } = createTestClients();
  const tenantCodes = ["files-rls-a", "files-rls-b"],
    phones = ["+8613800077889"];
  const fileId = randomUUID(),
    versionId = randomUUID();
  try {
    const [a, b] = await Promise.all(
      tenantCodes.map((code) =>
        admin.tenant.create({ data: { name: code, code, status: "ACTIVE" } }),
      ),
    );
    const user = await admin.user.create({
      data: {
        phone: phones[0],
        phoneVerifiedAt: new Date(),
        displayName: "File owner",
        passwordHash: "test",
      },
    });
    const member = await admin.tenantMember.create({
      data: {
        tenantId: a.id,
        userId: user.id,
        role: "EMPLOYEE",
        status: "ACTIVE",
      },
    });
    const context = { tenantId: a.id, userId: user.id };
    const modelKey = "b".repeat(64);
    await admin.$executeRaw`INSERT INTO file_answer_access(tenant_id,model_key) VALUES (${a.id}::uuid,${modelKey})`;
    await withSettings(runtime, context, async (tx) => {
      const tables =
        await tx.$queryRaw`SELECT relrowsecurity AND relforcerowsecurity AS secured
        FROM pg_class WHERE oid IN ('assistant_knowledge_access'::regclass,'assistant_personal_knowledge'::regclass,'protected_knowledge_answers'::regclass)`;
      assert.deepEqual(tables, [{ secured: true }, { secured: true }, { secured: true }]);
      assert.equal(await tx.assistantKnowledgeAccess.count(), 0);
      assert.equal(await tx.assistantPersonalKnowledge.count(), 0);
    });
    await assert.rejects(
      withSettings(
        runtime,
        context,
        (tx) =>
          tx.$executeRaw`INSERT INTO assistant_knowledge_access(tenant_id,model_key) VALUES (${a.id}::uuid,${modelKey})`,
      ),
      /row-level security/,
    );
    await admin.tenantMember.update({
      where: { id: member.id },
      data: { role: "TENANT_ADMIN" },
    });
    await withSettings(runtime, context, async (tx) => {
      const [grant] =
        await tx.$queryRaw`INSERT INTO assistant_knowledge_access(tenant_id,model_key) VALUES (${a.id}::uuid,${modelKey}) RETURNING grant_id`;
      await tx.assistantPersonalKnowledge.create({
        data: { tenantId: a.id, memberId: member.id, grantId: grant.grant_id },
      });
    });
    await withSettings(runtime, { ...context, tenantId: b.id }, async (tx) => {
      assert.equal(await tx.assistantKnowledgeAccess.count(), 0);
      assert.equal(await tx.assistantPersonalKnowledge.count(), 0);
    });
    await admin.tenantMember.update({
      where: { id: member.id },
      data: { role: "EMPLOYEE" },
    });
    await withSettings(runtime, context, async (tx) => {
      assert.equal((await tx.assistantKnowledgeAccess.deleteMany()).count, 0);
      assert.equal(await tx.assistantPersonalKnowledge.count(), 1);
    });
    const consent = {
      tenantId: a.id,
      ownerUserId: user.id,
      modelKey: "a".repeat(64),
      grantId: randomUUID(),
    };
    await withSettings(runtime, context, async (tx) => {
      const [table] =
        await tx.$queryRaw`SELECT relrowsecurity AND relforcerowsecurity AS secured FROM pg_class WHERE oid='knowledge_automation_consent'::regclass`;
      assert.equal(table.secured, true);
      assert.equal(await tx.knowledgeAutomationConsent.count(), 0);
      const first = await tx.knowledgeAutomationConsent.create({
        data: consent,
      });
      await tx.knowledgeAutomationConsent.deleteMany();
      const next = await tx.knowledgeAutomationConsent.create({
        data: consent,
      });
      assert.notEqual(first.consentEpoch, next.consentEpoch);
    });
    await assert.rejects(
      withSettings(runtime, context, (tx) =>
        tx.knowledgeAutomationConsent.create({
          data: { ...consent, ownerUserId: null },
        }),
      ),
      /row-level security/,
    );
    for (const other of [
      { ...context, tenantId: b.id },
      { ...context, userId: randomUUID() },
    ]) {
      await withSettings(runtime, other, async (tx) => {
        assert.equal(await tx.knowledgeAutomationConsent.count(), 0);
        assert.equal(
          (await tx.knowledgeAutomationConsent.deleteMany()).count,
          0,
        );
      });
    }
    const insertFile = (tx, id) =>
      tx.$executeRaw`INSERT INTO workspace_files (id,tenant_id,scope,title,created_by_member_id) VALUES (${id}::uuid,${a.id}::uuid,'COMPANY','Policy',${member.id}::uuid)`;
    const insertVersion = (tx, id, num) =>
      tx.$executeRaw`INSERT INTO workspace_file_versions (id,tenant_id,file_id,version_number,filename,byte_size,content,status,uploaded_by_member_id) VALUES (${id}::uuid,${a.id}::uuid,${fileId}::uuid,${num},'policy.md',1,decode('41','hex'),'DRAFT',${member.id}::uuid)`;
    const tables = ["workspace_files", "workspace_file_versions"];
    await withSettings(runtime, { tenantId: a.id }, async (tx) => {
      await insertFile(tx, fileId);
      await insertVersion(tx, versionId, 1);
      for (const table of tables) {
        const [row] =
          await tx.$queryRaw`SELECT current_user AS role,relrowsecurity AND relforcerowsecurity AS secured,
     has_table_privilege(current_user,oid,'SELECT') AND has_table_privilege(current_user,oid,'INSERT') AND has_table_privilege(current_user,oid,'UPDATE') AS allowed,
     has_table_privilege(current_user,oid,'DELETE') OR has_table_privilege(current_user,oid,'TRUNCATE') AS destructive FROM pg_class WHERE oid=${table}::regclass`;
        assert.deepEqual(row, {
          role: "crm_app",
          secured: true,
          allowed: true,
          destructive: false,
        });
        assert.equal(
          (await tx.$queryRawUnsafe(`SELECT id FROM ${table}`)).length,
          1,
        );
      }
    });
    await withSettings(runtime, { tenantId: b.id }, async (tx) => {
      for (const table of tables) {
        assert.deepEqual(
          await tx.$queryRawUnsafe(`SELECT id FROM ${table}`),
          [],
        );
        assert.equal(
          await tx.$executeRawUnsafe(`UPDATE ${table} SET deleted_at=now()`),
          0,
        );
      }
    });
    await assert.rejects(
      withSettings(runtime, { tenantId: b.id }, (tx) =>
        insertFile(tx, randomUUID()),
      ),
      /row-level security/,
    );
    await assert.rejects(
      withSettings(runtime, { tenantId: b.id }, (tx) =>
        insertVersion(tx, randomUUID(), 2),
      ),
      /row-level security/,
    );
  } finally {
    await admin.$executeRaw`DELETE FROM workspace_file_versions WHERE file_id=${fileId}::uuid`;
    await admin.$executeRaw`DELETE FROM workspace_files WHERE id=${fileId}::uuid`;
    await cleanupTestFixtures(admin, { tenantCodes, phones });
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
});
