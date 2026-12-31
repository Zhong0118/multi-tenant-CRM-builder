import {
  matchesFieldChange,
  validateAutomationRules,
} from './automation.policy';

const rule = {
  key: 'create-order',
  label: '开单',
  enabled: true,
  allowedRoles: ['TENANT_ADMIN', 'EMPLOYEE'],
  trigger: { type: 'FIELD_CHANGED', fieldKey: 'stage', equals: 'won' },
  targetObjectCode: 'order',
  owner: 'ACTOR',
  mappings: { name: { source: 'SOURCE_FIELD', fieldKey: 'name' } },
};

describe('cross-table rule contract', () => {
  it('rejects simultaneous move and copy to the same table regardless of order', () => {
    const move = { ...rule, sourceDisposition: 'MOVE' };
    const copy = {
      ...rule,
      key: 'copy',
      trigger: { ...rule.trigger, fieldKey: 'name' },
    };
    for (const rules of [
      [move, copy],
      [copy, move],
    ])
      expect(() =>
        validateAutomationRules(rules, 'customer', ['stage', 'name']),
      ).toThrow(/转出/);
    expect(() =>
      validateAutomationRules(
        [move, { ...copy, targetObjectCode: 'invoice' }],
        'customer',
        ['stage', 'name'],
      ),
    ).not.toThrow();
  });
  it('only permits mutually exclusive automatic transfers', () => {
    const move = { ...rule, sourceDisposition: 'MOVE' };
    const other = { ...move, key: 'other', targetObjectCode: 'invoice' };
    const check = (extra: unknown) =>
      validateAutomationRules([move, extra], 'customer', ['stage', 'name']);
    expect(() => check(other)).toThrow(/转出/);
    expect(() =>
      check({ ...other, trigger: { ...rule.trigger, fieldKey: 'name' } }),
    ).toThrow(/转出/);
    expect(() =>
      check({ ...other, trigger: { ...rule.trigger, equals: 'lost' } }),
    ).not.toThrow();
    expect(() => check({ ...other, sourceDisposition: 'DELETE' })).toThrow(
      /处理方式/,
    );
  });
  it('rejects enabled rules creating into the same target for the same field condition', () => {
    expect(() =>
      validateAutomationRules(
        [
          rule,
          {
            ...rule,
            key: 'another-order',
            label: '另一条开单',
            owner: 'SOURCE_OWNER',
            mappings: {},
          },
        ],
        'customer',
        ['name', 'stage'],
      ),
    ).toThrow(/重复/);
  });
  it.each([
    { enabled: false },
    { targetObjectCode: 'invoice' },
    { trigger: { type: 'FIELD_CHANGED', fieldKey: 'stage', equals: 'lost' } },
    { trigger: { type: 'FIELD_CHANGED', fieldKey: 'name', equals: 'won' } },
    { trigger: { type: 'MANUAL' } },
  ])('allows a distinct or inactive entry: %j', (difference) => {
    expect(() =>
      validateAutomationRules(
        [rule, { ...rule, key: 'another-order', ...difference }],
        'customer',
        ['name', 'stage'],
      ),
    ).not.toThrow();
  });
  it('fires only when crossing into the matching value', () => {
    const [normalized] = validateAutomationRules([rule], 'customer', [
      'name',
      'stage',
    ]);
    expect(
      matchesFieldChange(normalized, { stage: 'new' }, { stage: 'won' }),
    ).toBe(true);
    expect(
      matchesFieldChange(
        normalized,
        { stage: 'won' },
        { stage: 'won', name: 'changed' },
      ),
    ).toBe(false);
    expect(
      matchesFieldChange(normalized, { stage: 'won' }, { stage: 'new' }),
    ).toBe(false);
  });
  it('rejects implicit manual inputs in automatic rules', () => {
    expect(() =>
      validateAutomationRules(
        [{ ...rule, mappings: { amount: { source: 'INPUT' } } }],
        'customer',
        ['name', 'stage'],
      ),
    ).toThrow();
  });
  it('rejects self-targets, missing source fields and duplicate stable keys', () => {
    expect(() =>
      validateAutomationRules(
        [{ ...rule, targetObjectCode: 'customer' }],
        'customer',
        ['name', 'stage'],
      ),
    ).toThrow();
    expect(() =>
      validateAutomationRules([rule], 'customer', ['stage']),
    ).toThrow();
    expect(() =>
      validateAutomationRules([rule, rule], 'customer', ['name', 'stage']),
    ).toThrow();
  });
  it('accepts multi-select literal keys and manual inputs', () => {
    const result = validateAutomationRules(
      [
        {
          ...rule,
          trigger: { type: 'MANUAL' },
          mappings: {
            tags: { source: 'LITERAL', value: ['a', 'b'] },
            amount: { source: 'INPUT' },
          },
        },
      ],
      'customer',
      ['name'],
    );
    expect(result[0].mappings.tags).toEqual({
      source: 'LITERAL',
      value: ['a', 'b'],
    });
  });
});
