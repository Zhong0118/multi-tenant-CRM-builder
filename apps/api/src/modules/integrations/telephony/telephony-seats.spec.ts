import type { ConfigService } from '@nestjs/config';
import { TelephonyLine, type LineRow } from './telephony-line';
import { YunshengError, YunshengProvider } from './telephony-provider';
import { seatUsable, TelephonySeats } from './telephony-seats';

const member = { name: '孙悦' };
const requestPath = (input: Parameters<typeof fetch>[0]) =>
  new URL(input instanceof Request ? input.url : input).pathname;

function setup() {
  const values: Record<string, string> = {
    AI_MODEL_KEYRING: JSON.stringify({
      activeKeyId: 'k',
      keys: { k: Buffer.alloc(32, 5).toString('base64') },
    }),
    TELEPHONY_LIVE_ENABLED: 'true',
    TELEPHONY_YUNSHENG_ORIGIN: 'http://127.0.0.1:3199',
  };
  const line = new TelephonyLine({
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as unknown as ConfigService);
  const provider = new YunshengProvider();
  const assigned = { mode: '1', num: '17000000001' };
  const transport = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation((url) => {
      if (requestPath(url).endsWith('/query-num'))
        return Promise.resolve(
          Response.json({
            code: 0,
            data: { townerNums: [assigned], numList: [] },
          }),
        );
      return Promise.reject(new Error('Unscripted supplier request'));
    });
  const yunsheng: LineRow = {
    mode: 'YUNSHENG',
    appKey: '1422',
    appSecretEncrypted: line.vault.seal('appSecret', 's'),
    callbackTokenEncrypted: line.vault.seal('callbackToken', 't'),
  };
  return {
    seats: new TelephonySeats(line, provider),
    transport,
    yunsheng,
    account: {
      appKey: '1422',
      appSecret: 's',
      origin: 'http://127.0.0.1:3199',
    },
    add: jest.spyOn(provider, 'addUser').mockResolvedValue(undefined),
    mode: jest.spyOn(provider, 'useCallback').mockResolvedValue(undefined),
  };
}

describe('automatic seats', () => {
  afterEach(() => jest.restoreAllMocks());
  it('counts a simulated seat only on the simulated line', () => {
    expect(seatUsable('MOCK-13900000000', 'MOCK')).toBe(true);
    expect(seatUsable('MOCK-13900000000', 'YUNSHENG')).toBe(false);
    expect(seatUsable('', 'MOCK')).toBe(false);
    expect(seatUsable('13900000000', 'YUNSHENG')).toBe(true);
  });
  it('gives a simulated seat on the simulated line without calling the line', async () => {
    const { seats, yunsheng, add, mode, transport } = setup();
    expect(
      await seats.ensure(
        { ...yunsheng, mode: 'MOCK' },
        null,
        member,
        '13900000000',
      ),
    ).toEqual({ seatId: 'MOCK-13900000000', callbackNumber: null });
    for (const spy of [add, mode, transport])
      expect(spy).not.toHaveBeenCalled();
  });
  it('adds the member as a user and switches it to 回拨', async () => {
    const { seats, yunsheng, account, add, mode } = setup();
    expect(await seats.ensure(yunsheng, null, member, '13900000000')).toEqual({
      seatId: '13900000000',
      callbackNumber: '17000000001',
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
      callbackNumber: '17000000001',
    });
    expect(mode).toHaveBeenCalledWith(account, '13900000000');
  });
  it('reports the refusal to add when the line does not have the user', async () => {
    const { seats, yunsheng, add, mode } = setup();
    add.mockRejectedValueOnce(new YunshengError('企业用户数已满'));
    mode.mockRejectedValueOnce(new YunshengError('用户不存在'));
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).rejects.toMatchObject({
      reason: '企业用户数已满',
      userProvisioned: false,
    });
  });
  it('adds a new phone and verifies mode and assignment even for an unchanged phone', async () => {
    const { seats, yunsheng, account, add, mode, transport } = setup();
    expect(
      await seats.ensure(
        yunsheng,
        { seatId: '13900000000' },
        member,
        '13900000001',
      ),
    ).toEqual({ seatId: '13900000001', callbackNumber: '17000000001' });
    expect(add).toHaveBeenCalledWith(account, {
      realName: '孙悦',
      mobile: '13900000001',
    });
    expect(mode).toHaveBeenCalledWith(account, '13900000001');
    add.mockClear();
    mode.mockClear();
    transport.mockClear();
    await seats.ensure(
      yunsheng,
      { seatId: '13900000001' },
      member,
      '13900000001',
    );
    expect(add).not.toHaveBeenCalled();
    expect(mode).toHaveBeenCalledWith(account, '13900000001');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('recovers a lost binding reply on retry without assigning a second number', async () => {
    const { seats, yunsheng, add, transport } = setup();
    transport
      .mockResolvedValueOnce(
        Response.json({
          code: 0,
          data: {
            townerNums: [],
            numList: [{ mode: 1, num: '17000000001', useCount: 0 }],
          },
        }),
      )
      .mockRejectedValueOnce(new Error('reply lost after applying update'));
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).rejects.toThrow('接口无响应');
    add.mockRejectedValueOnce(new YunshengError('手机号已存在'));
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).resolves.toEqual({
      seatId: '13900000000',
      callbackNumber: '17000000001',
    });
    expect(
      transport.mock.calls.map(([url]) => requestPath(url).split('/').pop()),
    ).toEqual(['query-num', 'update-num', 'query-num']);
  });
  it('retains proof of a successful add when setting callback mode fails', async () => {
    const { seats, yunsheng, mode } = setup();
    mode.mockRejectedValueOnce(new YunshengError('切换模式失败'));
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).rejects.toMatchObject({ reason: '切换模式失败', userProvisioned: true });
  });
  it('reports the number error after recovering an existing supplier user', async () => {
    const { seats, yunsheng, add, transport } = setup();
    add.mockRejectedValueOnce(new YunshengError('手机号已存在'));
    transport.mockResolvedValueOnce(
      Response.json({ code: 76, msg: '无查询权限' }),
    );
    await expect(
      seats.ensure(yunsheng, null, member, '13900000000'),
    ).rejects.toMatchObject({ reason: '无查询权限', userProvisioned: true });
  });
});
