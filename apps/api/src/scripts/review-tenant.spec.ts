import {
  checkReviewTarget,
  reviewFields,
  reviewMappings,
  reviewVersions,
} from './review-tenant';

describe('offline tenant review', () => {
  const local = 'postgresql://crm_app:sample@127.0.0.1:15432/crm_review_test';
  const employee = {
    canCreate: true,
    canRead: true,
    canUpdate: false,
    canDelete: false,
    readScope: 'OWN',
    updateScope: 'NONE',
    fields: {},
  } as const;
  const tenant = '00000000-0000-4000-8000-000000000001';

  it('requires a dedicated loopback copy, restricted login and explicit tenant', () => {
    expect(checkReviewTarget(local, tenant, 'test').tenantId).toBe(tenant);
    for (const url of [
      local.replace('crm_app', 'crm'),
      local.replace('127.0.0.1', 'other.example'),
      local.replace('crm_review_test', 'crm_showcase'),
      local + '?host=other.example',
      local + '#redirect',
      'invalid',
      undefined,
    ]) {
      expect(() => checkReviewTarget(url, tenant)).toThrow();
    }
    expect(() => checkReviewTarget(local, undefined)).toThrow();
    expect(() => checkReviewTarget(local, tenant, 'production')).toThrow();
  });

  it('distinguishes never published and lifecycle-only edits from a changed draft', () => {
    const published = { number: 2, sourceDraftVersion: 5 };
    expect(reviewVersions(7, 2, published).hasUnpublishedChanges).toBe(false);
    expect(reviewVersions(8, 2, published).hasUnpublishedChanges).toBe(true);
    expect(reviewVersions(1, 0, undefined).hasUnpublishedChanges).toBe(true);
  });

  it('compares exact keys, permissions and retired fields without copying labels or defaults', () => {
    const base = {
      fieldKey: 'dealNo',
      isSystem: false,
      type: 'TEXT',
      required: true,
      label: 'private',
      defaultValue: 'secret',
    };
    const result = reviewFields(
      [base, { ...base, fieldKey: 'retired' }],
      { ...employee, fields: { dealNo: 'EDIT', retired: 'READ_ONLY' } },
      [
        { ...base, status: 'ACTIVE', permissions: [{ access: 'CREATE_ONLY' }] },
        { ...base, fieldKey: 'retired', status: 'INACTIVE', permissions: [] },
        { ...base, fieldKey: 'deal_no', status: 'ACTIVE', permissions: [] },
      ],
    );
    expect(result).toMatchObject({
      dealNo: {
        published: { access: 'EDIT' },
        draft: { access: 'CREATE_ONLY' },
      },
      retired: { published: { access: 'READ_ONLY' }, draft: null },
      deal_no: { published: null, draft: { access: 'HIDDEN' } },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  });

  it('reports runtime defaults for older publications without per-field access', () => {
    const base = { type: 'TEXT', required: false };
    const fields = [
      { ...base, fieldKey: 'ordinary', isSystem: false },
      { ...base, fieldKey: 'system', isSystem: true },
    ];
    const result = reviewFields(fields, employee, []);
    expect(result).toMatchObject({
      ordinary: { published: { access: 'EDIT' } },
      system: { published: { access: 'READ_ONLY' } },
    });
  });

  it('shows mapping direction and source types without literal values or actor identifiers', () => {
    expect(
      reviewMappings({
        target: { source: 'SOURCE_FIELD', fieldKey: 'sourceKey' },
        fixed: { source: 'LITERAL', value: 'not-for-output' },
        actor: { source: 'ACTOR', memberId: 'not-for-output' },
        alias: {
          source: 'ACTION_OUTPUT',
          actionKey: 'convert',
          property: 'recordNo',
        },
      }),
    ).toEqual({
      target: { source: 'SOURCE_FIELD', fieldKey: 'sourceKey' },
      fixed: { source: 'LITERAL' },
      actor: { source: 'ACTOR' },
      alias: {
        source: 'ACTION_OUTPUT',
        actionKey: 'convert',
        property: 'recordNo',
      },
    });
  });
});
