import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import {
  DefaultViewDto,
  DefaultViewSortDto,
  CreateFieldDefinitionDto,
  CreateObjectDefinitionDto,
  EmployeePermissionsDto,
  ExpectedVersionDto,
  UpdateFieldDefinitionDto,
  UpdateObjectDefinitionDto,
} from './object.dto';

describe('object configuration DTOs', () => {
  it('accepts legacy keys in references but keeps new field keys lowercase', async () => {
    const expectedVersion = 1;
    for (const dto of [
      plainToInstance(UpdateObjectDefinitionDto, {
        expectedVersion,
        titleFieldKey: 'displayName',
      }),
      plainToInstance(UpdateFieldDefinitionDto, {
        expectedVersion,
        fieldKey: 'closeDate',
      }),
      plainToInstance(DefaultViewDto, {
        expectedVersion,
        name: '商机',
        columnFieldKeys: ['displayName', 'closeDate'],
        searchFieldKeys: ['displayName'],
        sort: { field: 'closeDate', direction: 'asc' },
      }),
    ]) {
      expect(await validate(dto)).toEqual([]);
    }
    const field = plainToInstance(CreateFieldDefinitionDto, {
      expectedVersion,
      fieldKey: 'closeDate',
      label: '日期',
      type: 'DATE',
      required: false,
    });
    expect((await validate(field)).map((error) => error.property)).toEqual([
      'fieldKey',
    ]);
  });

  it.each(['business_date', 'signDate'])(
    'accepts business field %s sorting and a boolean date interpretation setting',
    async (sortField) => {
      const sort = plainToInstance(DefaultViewSortDto, {
        field: sortField,
        direction: 'asc',
      });
      expect(await validate(sort)).toEqual([]);
      const field = plainToInstance(UpdateFieldDefinitionDto, {
        expectedVersion: 1,
        config: { dateInterpretation: true },
      });
      expect(
        await validate(field, { whitelist: true, forbidNonWhitelisted: true }),
      ).toEqual([]);
    },
  );

  it('rejects a string date interpretation setting', async () => {
    const field = plainToInstance(UpdateFieldDefinitionDto, {
      expectedVersion: 1,
      config: { dateInterpretation: 'true' },
    });
    expect(
      (await validate(field, { whitelist: true, forbidNonWhitelisted: true }))
        .length,
    ).toBeGreaterThan(0);
  });

  const initialField = {
    fieldKey: 'col_1',
    label: '名称',
    type: 'TEXT',
    required: true,
  };

  it('accepts initial fields without a version or system flag', async () => {
    const dto = plainToInstance(CreateObjectDefinitionDto, {
      name: '客户',
      code: 'customers',
      titleFieldKey: 'col_1',
      initialFields: [initialField],
    });
    expect(
      await validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).toEqual([]);
  });

  it.each([
    ['missing title', { initialFields: [initialField] }],
    ['empty fields', { initialFields: [], titleFieldKey: 'col_1' }],
    [
      'too many fields',
      {
        initialFields: Array.from({ length: 41 }, () => initialField),
        titleFieldKey: 'col_1',
      },
    ],
    [
      'member',
      {
        initialFields: [{ ...initialField, type: 'MEMBER' }],
        titleFieldKey: 'col_1',
      },
    ],
    [
      'attachment',
      {
        initialFields: [{ ...initialField, type: 'ATTACHMENT' }],
        titleFieldKey: 'col_1',
      },
    ],
    [
      'system flag',
      {
        initialFields: [{ ...initialField, isSystem: true }],
        titleFieldKey: 'col_1',
      },
    ],
    [
      'invalid nested option',
      {
        initialFields: [
          {
            ...initialField,
            type: 'SINGLE_SELECT',
            config: { options: [{ key: 'ok', label: '' }] },
          },
        ],
        titleFieldKey: 'col_1',
      },
    ],
  ])('rejects invalid initial field input: %s', async (_reason, fields) => {
    const dto = plainToInstance(CreateObjectDefinitionDto, {
      name: '客户',
      code: 'customers',
      ...fields,
    });
    expect(
      (await validate(dto, { whitelist: true, forbidNonWhitelisted: true }))
        .length,
    ).toBeGreaterThan(0);
  });

  it('requires a positive integer configuration version', async () => {
    const dto = Object.assign(new ExpectedVersionDto(), { expectedVersion: 0 });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('expectedVersion');
  });

  it.each([
    'GRAY',
    'BLUE',
    'CYAN',
    'GREEN',
    'YELLOW',
    'ORANGE',
    'RED',
    'PURPLE',
    'PINK',
    'INDIGO',
    'TEAL',
    'BROWN',
  ])('accepts nested option color %s when updating a field', async (color) => {
    const dto = plainToInstance(UpdateFieldDefinitionDto, {
      expectedVersion: 1,
      config: { options: [{ key: 'saved', label: '已保存', color }] },
    });

    expect(
      await validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).toEqual([]);
  });

  it('rejects unknown nested option colors', async () => {
    const dto = plainToInstance(UpdateFieldDefinitionDto, {
      expectedVersion: 1,
      config: {
        options: [{ key: 'saved', label: '已保存', color: 'MAGENTA' }],
      },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const colorError = errors[0]?.children?.[0]?.children?.[0]?.children?.[0];
    expect(colorError?.property).toBe('color');
    expect(colorError?.constraints).toHaveProperty('isIn');
  });

  it('accepts attachment fields, rejects invalid display modes, file limits and unknown types', async () => {
    const check = (config: object, type = 'ATTACHMENT') =>
      validate(
        plainToInstance(CreateFieldDefinitionDto, {
          expectedVersion: 1,
          fieldKey: 'cover',
          label: '封面',
          type,
          required: false,
          config,
        }),
        { whitelist: true, forbidNonWhitelisted: true },
      );
    expect(await check({ display: 'image', maxFiles: 1 })).toEqual([]);
    for (const config of [
      { display: 'gallery' },
      { maxFiles: 0 },
      { maxFiles: 11 },
      { maxFiles: 1.2 },
    ]) {
      expect(await check(config)).toContainEqual(
        expect.objectContaining({ property: 'config' }),
      );
    }
    expect(await check({}, 'UNKNOWN')).toContainEqual(
      expect.objectContaining({ property: 'type' }),
    );
  });

  it('never accepts employee record deletion permission', async () => {
    const dto = Object.assign(new EmployeePermissionsDto(), {
      expectedVersion: 1,
      canCreate: true,
      canRead: true,
      canUpdate: true,
      canDelete: true,
      readScope: 'ALL',
      updateScope: 'OWN',
      fields: { name: 'EDIT' },
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('canDelete');
  });
});
