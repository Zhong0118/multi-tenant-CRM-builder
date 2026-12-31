import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { TelephonyHookDto } from './telephony.dto';
import { parseSupplierTime, reviveTelephonyId } from './telephony-hook';

const callback = (id: string, seconds = '60') => {
  const body = JSON.parse(
    `{"bindId":${id},"telA":"13900000000","telB":"13800000000","duration":${seconds}}`,
    reviveTelephonyId,
  ) as unknown;
  return plainToInstance(TelephonyHookDto, body);
};

it('keeps adjacent 19-digit JSON identifiers distinct and does not coerce other supplier fields', () => {
  for (const id of ['9007199254740993123', '9007199254740993124']) {
    const row = callback(id, '"61"');
    expect(validateSync(row)).toHaveLength(0);
    expect(row).toMatchObject({ bindId: id, duration: 61 });
  }
  expect(callback('"00001234"').bindId).toBe('00001234');
  expect(
    JSON.parse('{"id":9007199254740993123,"duration":0}', reviveTelephonyId),
  ).toEqual({
    id: '9007199254740993123',
    duration: 0,
  });
});

it('never converts a rounded JS number to a binding when the original token is unavailable', () => {
  const id = Number('9007199254740993123');
  expect(reviveTelephonyId('bindId', id)).toBe(id);
  expect(
    validateSync(
      plainToInstance(TelephonyHookDto, { ...callback('123'), bindId: id }),
    ),
  ).toContainEqual(expect.objectContaining({ property: 'bindId' }));
});

it('rejects malformed identifiers and durations that would otherwise coerce to billable values', () => {
  for (const id of ['1e18', '1.2', '-1', 'true', '"  "', '""']) {
    expect(validateSync(callback(id)).map((e) => e.property)).toEqual([
      'bindId',
    ]);
  }
  for (const seconds of ['true', 'false', '""', '"4.7"', 'null', '[]']) {
    expect(
      validateSync(callback('123', seconds)).map((e) => e.property),
    ).toEqual(['duration']);
  }
});

it('uses Beijing time for supplier dates and never exposes a rejected value', () => {
  expect(parseSupplierTime('2026-12-23 17:29:06')?.toISOString()).toBe(
    '2026-12-23T09:29:06.000Z',
  );
  expect(parseSupplierTime('2026-12-23T17:29:06+08:00')).toEqual(
    parseSupplierTime('2026-12-23 17:29:06'),
  );
  expect.assertions(3);
  try {
    parseSupplierTime('invalid', 'endTime');
  } catch (error) {
    expect(error).toMatchObject({ fieldErrors: { endTime: ['INVALID_TIME'] } });
  }
});
