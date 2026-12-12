import { normalizeStaticFieldValue } from '../modules/records/record-value-engine';
import {
  buildDemoCompanyFixture,
  buildDemoDashboardDraft,
  DEMO_DASHBOARD_CONFIGURATION,
  demoPublishedDashboard,
} from './demo-company-fixture';

import { checkShowcaseTarget } from './showcase';

describe('demo company fixture', () => {
  it('rejects non-local, shared, redirected and production showcase targets', () => {
    const local = 'postgresql://127.0.0.1:5432/crm_showcase';
    expect(() => checkShowcaseTarget(local, 'development')).not.toThrow();
    for (const url of [
      local.replace('127.0.0.1', 'remote.example'),
      local.replace('crm_showcase', 'crm'),
      local + '?host=remote',
    ]) {
      expect(() => checkShowcaseTarget(url)).toThrow();
    }
    expect(() => checkShowcaseTarget(local, 'production')).toThrow();
  });
  it('builds ten company members and gives every employee data in all six tables', () => {
    const fixture = buildDemoCompanyFixture();
    const administrators = fixture.users.filter(
      ({ role }) => role === 'TENANT_ADMIN',
    );
    const employees = fixture.users.filter(({ role }) => role === 'EMPLOYEE');

    expect(administrators).toHaveLength(2);
    expect(employees).toHaveLength(8);
    expect(new Set(fixture.users.map(({ phone }) => phone)).size).toBe(10);
    expect(
      fixture.template.configuration.objects.map(({ code }) => code),
    ).toEqual([
      'leads',
      'customers',
      'opportunities',
      'activities',
      'contracts',
      'payments',
    ]);
    expect(fixture.records).toHaveLength(96);

    for (const employee of employees) {
      const owned = fixture.records.filter(
        ({ ownerEmployeeNo }) => ownerEmployeeNo === employee.employeeNo,
      );
      expect(owned.length).toBeGreaterThanOrEqual(11);
      expect(new Set(owned.map(({ objectCode }) => objectCode)).size).toBe(6);
    }

    const opportunities = fixture.records.filter(
      ({ objectCode }) => objectCode === 'opportunities',
    );
    expect(new Set(opportunities.map(({ statusKey }) => statusKey))).toEqual(
      new Set(['discovery', 'proposal', 'negotiation', 'won', 'lost']),
    );
    expect(opportunities.some(({ ownerEmployeeNo }) => !ownerEmployeeNo)).toBe(
      true,
    );
    expect(DEMO_DASHBOARD_CONFIGURATION.opportunity.wonOptionKeys).toEqual([
      'won',
    ]);
  });

  it('seeds money values that can pass normal record editing validation', () => {
    const fixture = buildDemoCompanyFixture();
    for (const [objectCode, expected] of [
      ['opportunities', '53500.00'],
      ['contracts', '85000.00'],
      ['payments', '32000.00'],
    ]) {
      const object = fixture.template.configuration.objects.find(
        (item) => item.code === objectCode,
      )!;
      const money = object.fields.find((item) => item.fieldKey === 'amount')!;
      const record = fixture.records.find(
        (item) => item.objectCode === objectCode,
      )!;
      expect(normalizeStaticFieldValue(money, record.values.amount)).toBe(
        expected,
      );
    }
  });

  it('publishes a compact KPI strip plus analysis and table bands', () => {
    const draft = buildDemoDashboardDraft();
    const byType = Object.fromEntries(
      [
        'METRIC',
        'TREND',
        'STATUS_DISTRIBUTION',
        'LEADERBOARD',
        'RECORD_LIST',
      ].map((type) => [
        type,
        draft.widgets.filter((widget) => widget.type === type),
      ]),
    );

    expect(byType.METRIC).toHaveLength(4);
    expect(byType.METRIC.map((widget) => widget.title)).toEqual([
      '商机总数',
      '预计金额',
      '跟单商机',
      '成交金额',
    ]);
    expect(
      draft.widgets.find((widget) => widget.id === 'opportunity-active')
        ?.filters,
    ).toEqual([
      {
        fieldKey: 'stage',
        operator: 'IN',
        value: ['discovery', 'proposal', 'negotiation'],
      },
    ]);
    expect(
      draft.widgets.find((widget) => widget.id === 'opportunity-won')?.filters,
    ).toEqual([{ fieldKey: 'stage', operator: 'IN', value: ['won'] }]);
    expect(byType.TREND).toHaveLength(1);
    expect(byType.STATUS_DISTRIBUTION).toHaveLength(1);
    expect(byType.LEADERBOARD).toHaveLength(1);
    expect(byType.RECORD_LIST).toHaveLength(1);
    expect(draft.widgets.every((widget) => widget.audience === 'ALL')).toBe(
      true,
    );
  });

  it('compiles filterFields from widget.filters so seeded stage IN metrics can execute', () => {
    const published = demoPublishedDashboard({
      publication: { id: 'pub-1', number: 1 },
      object: { code: 'opportunities', name: '跟单商机' },
      fields: [
        {
          fieldKey: 'stage',
          label: '商机阶段',
          type: 'SINGLE_SELECT',
          config: buildDemoCompanyFixture()
            .template.configuration.objects.find(
              (object) => object.code === 'opportunities',
            )!
            .fields.find((field) => field.fieldKey === 'stage')!.config,
        },
        { fieldKey: 'amount', label: '预计金额', type: 'NUMBER' },
        { fieldKey: 'closeDate', label: '预计成交日', type: 'DATE' },
      ],
    });
    const active = published.widgets.find(
      (widget) => widget.id === 'opportunity-active',
    );
    const won = published.widgets.find(
      (widget) => widget.id === 'opportunity-won',
    );
    const total = published.widgets.find(
      (widget) => widget.id === 'opportunity-total',
    );
    expect(active?.filterFields).toEqual([
      { fieldKey: 'stage', label: '商机阶段', type: 'SINGLE_SELECT' },
    ]);
    expect(won?.filterFields).toEqual([
      { fieldKey: 'stage', label: '商机阶段', type: 'SINGLE_SELECT' },
    ]);
    expect(total?.filterFields).toEqual([]);
    expect(
      published.widgets.find((widget) => widget.id === 'opportunity-amount')
        ?.valueField,
    ).toMatchObject({ fieldKey: 'amount' });
    expect(
      published.widgets.find((widget) => widget.id === 'opportunity-amount')
        ?.filterFields,
    ).toEqual([{ fieldKey: 'closeDate', label: '预计成交日', type: 'DATE' }]);
    expect(
      published.widgets
        .filter((widget) => widget.filters.length > 0)
        .every((widget) =>
          widget.filters.every((filter) =>
            widget.filterFields.some(
              (field) => field.fieldKey === filter.fieldKey,
            ),
          ),
        ),
    ).toBe(true);
  });
});
