import type { ConfigService } from '@nestjs/config';
import { TelephonyLine, type LineRow } from './telephony-line';
import { YunshengError, YunshengProvider } from './telephony-provider';
import { seatUsable, TelephonySeats } from './telephony-seats';

const member = { name: '孙悦' };

function setup() {
  const values: Record<string, string> = {
    AI_MODEL_KEYRING: JSON.stringify({
      activeKeyId: 'k',
      keys: { k: Buffer.alloc(32, 5).toString('base64') },
    }),
    TELEPHONY_LIVE_ENABLED: 'true',
  };
  const line = new TelephonyLine({
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as unknown as ConfigService);
  const provider = new YunshengProvider();
  const yunsheng: LineRow = {
    mode: 'YUNSHENG',
    appKey: '1422',
    appSecretEncrypted: line.vault.seal('appSecret', 's'),
    callbackTokenEncrypted: line.vault.seal('callbackToken', 't'),
  };
  return {
    seats: new TelephonySeats(line, provider),
    yunsheng,
    account: {
      appKey: '1422',
      appSecret: 's',
      origin: 'https://68.yunshengscrm.com',
    },
    add: jest.spyOn(provider, 'addUser').mockResolvedValue(undefined),
    mode: jest.spyOn(provider, 'useCallback').mockResolvedValue(undefined),
  };
}

describe('automatic seats', () => {
  it('counts a simulated seat only on the simulated line', () => {
    expect(seatUsable('MOCK-13900000000', 'MOCK')).toBe(true);
    expect(seatUsable('MOCK-13900000000', 'YUNSHENG')).toBe(false);
    expect(seatUsable('', 'MOCK')).toBe(false);
    expect(seatUsable('13900000000', 'YUNSHENG')).toBe(true);
  });
  it('gives a simulated seat on the simulated line without calling the line', async () => {
    const { seats, yunsheng, add, mode } = setup();
    expect(
      await seats.ensure(
        { ...yunsheng, mode: 'MOCK' },
        null,
        member,
        '13900000000',
      ),
    ).toEqual({ seatId: 'MOCK-13900000000' });
    for (const spy of [add, mode]) expect(spy).not.toHaveBeenCalled();
  });
  it('adds the member as a user and switches it to 回拨', async () => {
    const { seats, yunsheng, account, add, mode } = setup();
    expect(await seats.ensure(yunsheng, null, member, '13900000000')).toEqual({
      seatId: '13900000000',
    });
    expect(add).toHaveBeenCalledWith(account, {
      realName: '孙悦',
      mobile: '13900000000',
    });
    expect(mode).toHaveBeenCalledWith(account, '13900000000');
  });
  it('replaces a simulated seat with a real user', async () => {
    const { seats, yunsheng, add } = setup();
    await seats.ensure(
      yunsheng,
      { seatId: 'MOCK-13900000000' },
      member,
      '13900000000',
    );
    expect(add).toHaveBeenCalled();
  });
  it('uses a user the line already has when adding it is refused', async () => {
    const { seats, yunsheng, account, add, mode } = setup();
    add.mockRejectedValueOnce(new YunshengError('手机号已存在'));
    expect(await seats.ensure(yunsheng, null, member, '13900000000')).toEqual({
      seatId: '13900000000',
    });
    expect(mode).toHaveBeenCalledWith(account, '13900000000');
  });
  it('reports the refusal to add when the line does not have the user', async () => {
    const { seats, yunsheng, add, mode } = setup();
    add.mockRejectedValueOnce(new YunshengError('企业用户数已满'));
    mode.mockRejectedValueOnce(new YunshengError('用户不存在'));
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).rejects.toMatchObject({ reason: '企业用户数已满' });
  });
  it('gives a new phone its own user and leaves an unchanged phone alone', async () => {
    const { seats, yunsheng, account, add, mode } = setup();
    expect(
      await seats.ensure(
        yunsheng,
        { seatId: '13900000000' },
        member,
        '13900000001',
      ),
    ).toEqual({ seatId: '13900000001' });
    expect(add).toHaveBeenCalledWith(account, {
      realName: '孙悦',
      mobile: '13900000001',
    });
    expect(mode).toHaveBeenCalledWith(account, '13900000001');
    add.mockClear();
    mode.mockClear();
    await seats.ensure(
      yunsheng,
      { seatId: '13900000001' },
      member,
      '13900000001',
    );
    expect(add).not.toHaveBeenCalled();
    expect(mode).not.toHaveBeenCalled();
  });
});
