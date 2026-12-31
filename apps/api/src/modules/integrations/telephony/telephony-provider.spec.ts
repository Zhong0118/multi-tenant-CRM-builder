import { createHash } from 'node:crypto';
import {
  normalizePhone,
  recordingUrl,
  safeRecordingUrl,
  signature,
  TelephonyVault,
  YunshengError,
  YunshengProvider,
} from './telephony-provider';

const keyring = (id: string, byte: string) =>
  JSON.stringify({
    activeKeyId: id,
    keys: { [id]: Buffer.alloc(32, byte).toString('base64') },
  });

describe('telephony provider boundary', () => {
  it('only accepts explicit mainland mobile format', () => {
    expect(normalizePhone('+8613812345678')).toBe('13812345678');
    expect(normalizePhone('13912345678')).toBe('13912345678');
    for (const value of [
      '0013812345678',
      '+12125551234',
      '138 1234 5678',
      '',
      '10086',
    ])
      expect(() => normalizePhone(value)).toThrow();
  });
  it('seals platform secrets with the keyring, bound to the secret kind', () => {
    const vault = new TelephonyVault(() => keyring('k1', 'a'));
    const sealed = vault.seal('appSecret', 'secret');
    expect(sealed).not.toContain('secret');
    expect(vault.seal('appSecret', 'secret')).not.toBe(sealed);
    expect(vault.open('appSecret', sealed)).toBe('secret');
    // Another column or another master key cannot open it.
    expect(() => vault.open('callbackToken', sealed)).toThrow();
    expect(() =>
      new TelephonyVault(() => keyring('k2', 'b')).open('appSecret', sealed),
    ).toThrow();
    expect(() =>
      new TelephonyVault(() => undefined).seal('appSecret', 'x'),
    ).toThrow('服务器主密钥环未配置');
  });
  it('allows public HTTPS recording links only', () => {
    expect(safeRecordingUrl('https://audio.example.com/call.mp3')).toBe(
      'https://audio.example.com/call.mp3',
    );
    for (const value of [
      'http://audio.example.com/a',
      'https://127.0.0.1/a',
      'https://user:pass@example.com/a',
      'javascript:alert(1)',
      'https://10.0.0.1/a',
      'https://localhost/a',
      'https://[::1]/a',
    ])
      expect(() => safeRecordingUrl(value)).toThrow();
    // A pushed recording that is not a public HTTPS link is dropped, not fatal.
    expect(recordingUrl('http://record.example.com/a.wav')).toBeNull();
    expect(recordingUrl('')).toBeNull();
    expect(recordingUrl('https://record.example.com/a.wav')).toBe(
      'https://record.example.com/a.wav',
    );
  });
  it('signs the sorted non-empty parameters after the secret, upper case', () => {
    expect(
      signature(
        { telB: '13812345678', appKey: '1422', notifyData: '', telA: '139' },
        'secret',
      ),
    ).toBe(
      createHash('md5')
        .update('secretappKey1422telA139telB13812345678')
        .digest('hex')
        .toUpperCase(),
    );
  });
});

describe('yunsheng line', () => {
  const account = {
    appKey: 'test-key',
    appSecret: 'app-secret',
    origin: 'https://yunsheng.example',
  };
  const call = {
    caller: '13911113002',
    callee: '13812345678',
    callId: '0195d1c0-0000-7000-8000-000000000001',
  };
  const provider = new YunshengProvider();
  const reply = (payload: unknown, status = 200) =>
    jest.fn(() =>
      Promise.resolve(new Response(JSON.stringify(payload), { status })),
    );
  const sent = (transport: jest.Mock, index = 0) => {
    const [url, init] = transport.mock.calls[index] as unknown as [
      string,
      RequestInit,
    ];
    return {
      url,
      contentType: (init.headers as Record<string, string>)['content-type'],
      body: JSON.parse(init.body as string) as Record<string, string>,
    };
  };

  it('dials with signed JSON and accepts only code 0 plus data.bindId', async () => {
    const transport = reply({
      code: 0,
      msg: 'success',
      data: { bindId: '1596989966985', model: 1, text: '拨打成功,请等待接听' },
    });
    expect(await provider.dial(account, call, transport)).toEqual({
      status: 'ACCEPTED',
      providerBindId: '1596989966985',
      failureReason: null,
    });
    const { url, contentType, body } = sent(transport);
    expect(url).toBe('https://yunsheng.example/admin/base/open-api/call');
    expect(contentType).toBe('application/json;charset=utf-8');
    const params = {
      appKey: account.appKey,
      telA: call.caller,
      telB: call.callee,
      notifyData: call.callId,
    };
    expect(body).toEqual({
      ...params,
      sign: signature(params, 'app-secret'),
    });
  });

  const pending = {
    id: call.callId,
    providerBindId: '9007199254740993001',
    callerPhone: call.caller,
    calleePhone: call.callee,
    createdAt: new Date('2026-12-31T15:59:01.589Z'),
  };
  const detail = {
    id: pending.providerBindId,
    telA: call.caller,
    telB: '+86' + call.callee,
    createTime: '2026-12-31 23:59:01',
    startTime: '2026-12-31 23:59:05',
    endTime: '2027-01-01 00:00:06',
    duration: 61,
    callStatus: 2,
    preRecordUrl: 'https://record.example.com/sample.wav',
  };

  it('preserves unquoted 19-digit binding and detail IDs end to end', async () => {
    const numeric = (data: object) =>
      jest.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ code: 0, data }).replaceAll(
              JSON.stringify(pending.providerBindId),
              pending.providerBindId,
            ),
          ),
        ),
      );
    await expect(
      provider.dial(account, call, numeric({ bindId: pending.providerBindId })),
    ).resolves.toMatchObject({
      status: 'ACCEPTED',
      providerBindId: pending.providerBindId,
    });
    const transport = numeric({ records: [detail], total: '1' });
    await expect(
      provider.callDetail(account, pending, transport),
    ).resolves.toEqual({
      duration: 61,
      beganAt: new Date('2026-12-31T15:59:05Z'),
      endedAt: new Date('2026-12-31T16:00:06Z'),
      recordingUrl: detail.preRecordUrl,
    });
    const params = {
      appKey: account.appKey,
      telA: call.caller,
      telB: call.callee,
      startTimeBegin: '2026-12-31 23:57:01',
      startTimeFinish: '2027-01-01 00:09:01',
    };
    expect(sent(transport)).toMatchObject({
      url: 'https://yunsheng.example/admin/base/open-api/call-detail',
      body: { ...params, sign: signature(params, account.appSecret) },
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('accepts the section 8 data.data example and filters an unsafe recording link', async () => {
    const data = [
      { ...detail, id: 'other' },
      {
        ...detail,
        duration: '0',
        callStatus: '2',
        bindId: pending.providerBindId,
        notifyData: pending.id,
        startTime: null,
        endTime: undefined,
        preRecordUrl: 'http://record.example.com/call',
      },
    ];
    await expect(
      provider.callDetail(
        account,
        pending,
        reply({ code: '0', data: { data, total: 2 } }),
      ),
    ).resolves.toEqual({
      duration: 0,
      beganAt: null,
      endedAt: null,
      recordingUrl: null,
    });
  });

  it('never reconciles unbound, incomplete, conflicting or non-final details', async () => {
    const transport = reply({ code: 0, data: { total: 1, records: [detail] } });
    await expect(
      provider.callDetail(
        account,
        { ...pending, providerBindId: null },
        transport,
      ),
    ).resolves.toBeNull();
    expect(transport).not.toHaveBeenCalled();
    for (const patch of [
      { id: '9007199254740993002' },
      { bindId: 'wrong' },
      { notifyData: 'other' },
      { telA: call.callee },
      { telB: call.caller },
      { callStatus: 1 },
      { createTime: undefined },
      { createTime: '2026-12-31 23:57:00' },
      { createTime: '2027-01-01 00:09:02' },
      { endTime: '2026-12-31 23:58:00' },
      { duration: null },
      { duration: '' },
      { duration: -1 },
      { duration: 1.5 },
      { duration: 604801 },
    ]) {
      const data = { total: 1, records: [{ ...detail, ...patch }] };
      await expect(
        provider.callDetail(account, pending, reply({ code: 0, data })),
      ).resolves.toBeNull();
    }
    for (const data of [
      { total: 2, records: [detail, detail] },
      { total: 2, records: [detail] },
      { total: 1, records: [detail], data: [detail] },
      { records: [detail] },
    ])
      await expect(
        provider.callDetail(account, pending, reply({ code: 0, data })),
      ).resolves.toBeNull();
  });

  it('never exposes supplier errors or retries a failed lookup', async () => {
    for (const transport of [
      reply({ code: 500, msg: 'sensitive upstream text' }),
      reply({}, 502),
      jest.fn(() => Promise.reject(new Error('secret network failure'))),
      jest.fn(() => Promise.resolve(new Response('not json'))),
    ]) {
      await expect(
        provider.callDetail(account, pending, transport),
      ).rejects.toMatchObject({
        name: 'YunshengError',
        reason: '云升话单查询失败，请稍后重试',
      });
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it('treats ambiguous response or timeout as UNKNOWN without retrying', async () => {
    let attempts = 0;
    const result = await provider.dial(account, call, () => {
      attempts++;
      throw new Error('network secret body');
    });
    expect(result).toEqual({
      status: 'UNKNOWN',
      providerBindId: null,
      failureReason: null,
    });
    expect(attempts).toBe(1);
    for (const payload of [
      { code: 'garbage' },
      {},
      { code: 0, data: { bindId: '  ' } },
      { code: 0, data: null },
      // A top-level bindId is not the documented shape.
      { code: 0, bindId: 'top' },
    ])
      expect(await provider.dial(account, call, reply(payload))).toEqual({
        status: 'UNKNOWN',
        providerBindId: null,
        failureReason: null,
      });
    expect(await provider.dial(account, call, reply({}, 502))).toEqual({
      status: 'UNKNOWN',
      providerBindId: null,
      failureReason: null,
    });
  });

  it('keeps the line refusal, reads its JSON message, and drops one that echoes the secret', async () => {
    expect(
      await provider.dial(
        account,
        call,
        reply({ code: 10056, msg: '签名验证失败', data: null }),
      ),
    ).toEqual({
      status: 'FAILED',
      providerBindId: null,
      failureReason: '签名验证失败',
    });
    expect(
      (
        await provider.dial(
          account,
          call,
          reply({
            code: 500,
            msg: '{"reason":"参数不正确","fieldError":[{"field":"telB","message":"被叫号码不能为空"}]}',
          }),
        )
      ).failureReason,
    ).toBe('参数不正确：被叫号码不能为空');
    expect(
      (
        await provider.dial(
          account,
          call,
          reply({ code: 1, msg: 'bad sign for app-secret' }),
        )
      ).failureReason,
    ).toBeNull();
    expect(
      (
        await provider.dial(
          account,
          call,
          reply({ code: 2, msg: '长'.repeat(300) }),
        )
      ).failureReason,
    ).toHaveLength(120);
  });

  it('adds a user by name and mobile, then switches it to 回拨', async () => {
    const add = reply({ code: 0, msg: 'success', data: null });
    await provider.addUser(
      account,
      { realName: '孙悦', mobile: '13900000000' },
      add,
    );
    expect(sent(add).url).toBe(
      'https://yunsheng.example/admin/base/open-api/add-user',
    );
    expect(sent(add).body).toMatchObject({
      appKey: account.appKey,
      realName: '孙悦',
      mobile: '13900000000',
    });
    const mode = reply({ code: 0, msg: 'success', data: null });
    await provider.useCallback(account, '13900000000', mode);
    expect(sent(mode).url).toBe(
      'https://yunsheng.example/admin/base/open-api/update-call-type',
    );
    expect(sent(mode).body).toMatchObject({ telA: '13900000000', mode: '1' });
  });

  it('keeps a callback number already assigned by the supplier', async () => {
    const transport = reply({
      code: '0',
      data: {
        townerNums: [
          { mode: 0, num: '17000000000' },
          { mode: 1, num: '' },
          { mode: 1, num: '17000000009' },
        ],
        numList: [{ mode: '1', num: '17000000001', useCount: 0 }],
      },
    });
    await expect(
      provider.ensureCallbackNumber(account, '13900000000', transport),
    ).resolves.toBe('17000000009');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(sent(transport)).toEqual({
      url: 'https://yunsheng.example/admin/base/open-api/query-num',
      contentType: 'application/json;charset=utf-8',
      body: {
        appKey: account.appKey,
        telA: '13900000000',
        mode: '1',
        sign: createHash('md5')
          .update(`app-secretappKey${account.appKey}mode1telA13900000000`)
          .digest('hex')
          .toUpperCase(),
      },
    });
    expect(transport.mock.calls[0]).toContainEqual(
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('keeps the assigned callback number from the live ownerNums response', async () => {
    const transport = reply({
      code: 0,
      data: {
        ownerNums: [{ mode: 1, num: '17000000009' }],
        numList: [{ mode: 1, num: '17000000009', useCount: '1' }],
      },
    });
    await expect(
      provider.ensureCallbackNumber(account, '13900000000', transport),
    ).resolves.toBe('17000000009');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('binds a least-used callback number with a stable tie break', async () => {
    const transport = reply({ code: 0, data: '切换成功' });
    transport.mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          townerNums: [{ mode: 2, num: '17000000000' }],
          numList: [
            { mode: '0', num: '17000000001', useCount: 0 },
            { mode: '1', num: '17000000006', useCount: 3 },
            { mode: 1, num: '17000000007', useCount: 2 },
            { mode: '1', num: '17000000005', useCount: '2' },
            { mode: 1, num: '17000000000', useCount: '' },
            { mode: '1', num: '17000000002', useCount: -1 },
            { mode: 1, num: '17000000001' },
            { mode: 1, num: 'invalid number', useCount: 0 },
            { mode: 1, num: '17000000003', useCount: null },
            { mode: 1, num: '17000000004', useCount: 0.5 },
          ],
        },
      }),
    );
    await expect(
      provider.ensureCallbackNumber(account, '13900000000', transport),
    ).resolves.toBe('17000000005');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(sent(transport, 1)).toEqual({
      url: 'https://yunsheng.example/admin/base/open-api/update-num',
      contentType: 'application/json;charset=utf-8',
      body: {
        appKey: account.appKey,
        telA: '13900000000',
        telX: '17000000005',
        sign: createHash('md5')
          .update(
            `app-secretappKey${account.appKey}telA13900000000telX17000000005`,
          )
          .digest('hex')
          .toUpperCase(),
      },
    });
    expect(transport.mock.calls[1]).toContainEqual(
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it.each([
    null,
    { numList: [{ mode: 1, num: '17000000001', useCount: 0 }] },
    { townerNums: {}, numList: [] },
    {
      townerNums: [
        { mode: 1, num: '17000000002' },
        { mode: '1', num: '17000000003' },
      ],
      numList: [],
    },
    {
      townerNums: [{ mode: 'corrupt', num: '17000000000' }],
      numList: [{ mode: 1, num: '17000000001', useCount: 0 }],
    },
    {
      townerNums: [{ mode: 1, num: '' }],
      numList: [{ mode: 1, num: '17000000001', useCount: 0 }],
    },
    { townerNums: [], numList: null },
    { townerNums: [], numList: [] },
    { townerNums: [], numList: [{ mode: '1', num: ' ', useCount: 0 }] },
    {
      townerNums: [],
      numList: [{ mode: '0', num: '17000000001', useCount: 0 }],
    },
  ])(
    'rejects invalid assignments and unavailable pools without updating',
    async (data) => {
      const transport = reply({ code: 0, data });
      await expect(
        provider.ensureCallbackNumber(account, '13900000000', transport),
      ).rejects.toBeInstanceOf(YunshengError);
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it('reports a query refusal and a binding refusal', async () => {
    const transport = reply({ code: 1, msg: '没有小号权限' });
    await expect(
      provider.ensureCallbackNumber(account, '13900000000', transport),
    ).rejects.toMatchObject({ reason: '没有小号权限' });
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          townerNums: [],
          numList: [{ mode: '1', num: '17000000001', useCount: 0 }],
        },
      }),
    );
    await expect(
      provider.ensureCallbackNumber(account, '13900000000', transport),
    ).rejects.toMatchObject({ reason: '没有小号权限' });
    expect(sent(transport, 2).url).toMatch(/update-num$/);
  });

  it('turns a refusal, an outage or a broken reply into a readable error', async () => {
    const user = { realName: '孙悦', mobile: '13900000000' };
    await expect(
      provider.addUser(account, user, reply({ code: 1, msg: '用户已存在' })),
    ).rejects.toMatchObject({ reason: '用户已存在' });
    await expect(
      provider.addUser(
        account,
        user,
        jest.fn(() => Promise.reject(new Error('ECONNRESET'))),
      ),
    ).rejects.toEqual(expect.any(YunshengError));
    await expect(
      provider.addUser(
        account,
        user,
        jest.fn(() => Promise.reject(new Error('ECONNRESET'))),
      ),
    ).rejects.toMatchObject({ reason: '云升接口无响应，请稍后重试' });
    await expect(
      provider.addUser(account, user, reply({}, 502)),
    ).rejects.toMatchObject({ reason: '云升接口返回 HTTP 502' });
    await expect(
      provider.addUser(
        account,
        user,
        jest.fn(() => Promise.resolve(new Response('<html>'))),
      ),
    ).rejects.toMatchObject({ reason: '云升接口返回了无法识别的内容' });
    await expect(
      provider.addUser(
        account,
        user,
        reply({ code: 1, msg: 'app-secret 错误' }),
      ),
    ).rejects.toMatchObject({ reason: '云升拒绝了请求' });
  });
});
