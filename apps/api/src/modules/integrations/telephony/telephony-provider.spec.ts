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
    appKey: '1422832624599883777',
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
    const move = reply({ code: 0, msg: 'success', data: '修改成功' });
    await provider.updatePhone(account, '13900000000', '13900000001', move);
    expect(sent(move).url).toBe(
      'https://yunsheng.example/admin/base/open-api/update-phone',
    );
    expect(sent(move).body).toMatchObject({
      oldMobile: '13900000000',
      newMobile: '13900000001',
    });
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
