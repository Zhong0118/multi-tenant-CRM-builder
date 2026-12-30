import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestClients, migrateTestDatabase } from "./helpers.mjs";

test("only the restricted runtime can use the owner scheduler and cannot rewrite identity", async () => {
  migrateTestDatabase();
  const { admin, runtime } = createTestClients();
  try {
    const [security] = await admin.$queryRaw`
      SELECT c.relrowsecurity, c.relforcerowsecurity, p.prosecdef, p.proconfig,
        p.proowner=c.relowner AND p.proowner<>'crm_app'::regrole AS owner,
        has_function_privilege('crm_app',p.oid,'EXECUTE') AS scheduler,
        NOT EXISTS (SELECT FROM aclexplode(p.proacl) WHERE grantee NOT IN (p.proowner,'crm_app'::regrole)) AS private,
        has_table_privilege('crm_app',c.oid,'DELETE') AS can_delete,
        has_column_privilege('crm_app',c.oid,'session_created_at','UPDATE') AS can_retime
      FROM pg_class c, pg_proc p WHERE c.oid='public.background_jobs'::regclass
        AND p.oid='public.claim_background_job(text[],integer)'::regprocedure`;
    assert.deepEqual(security, {
      relrowsecurity: true,
      relforcerowsecurity: true,
      prosecdef: true,
      proconfig: ["search_path=pg_catalog, public"],
      owner: true,
      scheduler: true,
      private: true,
      can_delete: false,
      can_retime: false,
    });
    await assert.rejects(
      runtime.$queryRaw`SELECT * FROM public.claim_background_job(ARRAY['FILE_PARSE'],0)`,
      /Invalid lease duration/,
    );
    assert.deepEqual(
      await runtime.$queryRaw`SELECT * FROM public.claim_background_job(ARRAY[]::text[])`,
      [],
    );
  } finally {
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
});
