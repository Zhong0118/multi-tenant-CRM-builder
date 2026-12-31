import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../../common/errors/api.exception';
import { ModelKeyring, type Envelope } from '../../ai/governance/model-secrets';
import { parseSupplierTime, reviveTelephonyId } from './telephony-hook';

export const YUNSHENG_ORIGIN = 'https://68.yunshengscrm.com';
const OPEN_API = '/admin/base/open-api';
/** 回拨: the line rings the member's phone first, then the customer. */
const CALLBACK_MODE = '1';
// The spec uses strings for modes and numbers in its response example.
const OTHER_MODES = new Set<unknown>([0, '0', 2, '2', 999, '999']);

export function normalizePhone(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:\+86)?1[3-9]\d{9}$/.test(value))
    throw new ApiException('FIELD_INVALID', 400, {
      message: '仅支持中国大陆手机号码或 +86 前缀。',
    });
  return value.replace(/^\+86/, '');
}

export type TelephonySecretKind = 'appSecret' | 'callbackToken';

/**
 * The platform's supplier secrets are sealed with the API's master keyring (the
 * same one that protects model keys), bound by AAD to their column so an
 * envelope cannot be replayed into the other one.
 */
export class TelephonyVault {
  private cached?: { raw: string | undefined; keyring: ModelKeyring };
  constructor(private readonly raw: () => string | undefined) {}

  private ring(): ModelKeyring {
    try {
      const raw = this.raw();
      if (!this.cached || this.cached.raw !== raw)
        this.cached = { raw, keyring: new ModelKeyring(raw) };
      return this.cached.keyring;
    } catch {
      throw new ApiException('VALIDATION_FAILED', 503, {
        message: '电话密钥不可用：服务器主密钥环未配置。',
      });
    }
  }
  seal(kind: TelephonySecretKind, value: string): string {
    return JSON.stringify(
      this.ring().seal('telephony', `platform:${kind}`, value),
    );
  }
  open(kind: TelephonySecretKind, stored: string): string {
    const ring = this.ring();
    try {
      return ring.open(
        'telephony',
        `platform:${kind}`,
        JSON.parse(stored) as Envelope,
      );
    } catch {
      throw new ApiException('VALIDATION_FAILED', 503, {
        message: '电话密钥不可用，请平台管理员重新填写。',
      });
    }
  }
}

/** The pushed recording address when it is a public HTTPS link, else nothing. */
export function recordingUrl(value?: string): string | null {
  if (!value) return null;
  try {
    return safeRecordingUrl(value);
  } catch {
    return null;
  }
}

export function safeRecordingUrl(value: string): string {
  try {
    const url = new URL(value);
    // Recording URLs are links only, never fetched by this service. Reject local/IP/credential URLs.
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      !url.hostname.includes('.') ||
      /^[\d.]+$/.test(url.hostname) ||
      /[:\]]/.test(url.hostname) ||
      /(^|\.)(localhost|local|internal|test|invalid)$/.test(url.hostname)
    )
      throw new Error('invalid');
    return url.toString();
  } catch {
    throw new ApiException('VALIDATION_FAILED', 400, {
      message: '录音地址必须是公开 HTTPS 地址。',
    });
  }
}

export type DialResult = {
  status: 'ACCEPTED' | 'UNKNOWN' | 'FAILED';
  providerBindId: string | null;
  /** The supplier's own short refusal text (never the full response). */
  failureReason: string | null;
};
export type YunshengAccount = {
  appKey: string;
  appSecret: string;
  origin: string;
};
/** The line refused or could not be reached; `reason` is safe to show. */
export class YunshengError extends Error {
  constructor(
    readonly reason: string,
    readonly userProvisioned = false,
  ) {
    super(reason);
    this.name = 'YunshengError';
  }
}

/**
 * 签名算法：参数按 key 升序，跳过空值，MD5(appSecret + key1 + value1 + key2 +
 * value2 ...)，转大写。`sign` itself is not part of `params`.
 */
export function signature(params: Record<string, string>, appSecret: string) {
  const pairs = Object.keys(params)
    .sort()
    .filter((key) => params[key] !== '')
    .map((key) => key + params[key])
    .join('');
  return createHash('md5')
    .update(appSecret + pairs)
    .digest('hex')
    .toUpperCase();
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function codeOf(payload: Record<string, unknown>): number {
  const code = payload.code;
  return typeof code === 'number'
    ? code
    : typeof code === 'string' && /^-?\d+$/.test(code)
      ? Number(code)
      : NaN;
}
// Validate the supplier number without restricting it to member-mobile prefixes.
function callbackNumber(value: unknown): string | null {
  return typeof value === 'string' && /^\+?\d{7,15}$/.test(value)
    ? value
    : null;
}

function selectCallbackNumber(data: unknown): {
  number: string;
  assigned: boolean;
} {
  const pool = objectOf(data);
  const invalid = '云升返回的小号分配信息无效，请稍后重试';
  if (!pool) throw new YunshengError(invalid);
  // The live API calls this ownerNums; the published example uses townerNums.
  const assignments = [pool.ownerNums, pool.townerNums].filter(
    (value) => value !== undefined,
  );
  if (!assignments.length || !assignments.every(Array.isArray))
    throw new YunshengError(invalid);
  let ambiguousAssignment = false;
  let assigned: string | undefined;
  for (const item of assignments.flat()) {
    const row = objectOf(item);
    if (OTHER_MODES.has(row?.mode)) continue;
    if (row && (row.mode === 1 || row.mode === CALLBACK_MODE)) {
      const number = callbackNumber(row.num);
      if (number) {
        if (assigned && assigned !== number)
          throw new YunshengError(
            '该用户有多个回拨小号，请向云升确认当前使用的小号',
          );
        assigned = number;
        continue;
      }
    }
    ambiguousAssignment = true;
  }

  if (assigned) return { number: assigned, assigned: true };
  if (ambiguousAssignment || !Array.isArray(pool.numList))
    throw new YunshengError(invalid);
  let selected: { number: string; useCount: number } | undefined;
  for (const item of pool.numList) {
    const row = objectOf(item);
    if (!row || (row.mode !== 1 && row.mode !== CALLBACK_MODE)) continue;
    const number = callbackNumber(row.num);
    const count =
      typeof row.useCount === 'string' && /^\d+$/.test(row.useCount)
        ? Number(row.useCount)
        : row.useCount;
    if (
      !number ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    )
      continue;
    if (
      !selected ||
      count < selected.useCount ||
      (count === selected.useCount && number < selected.number)
    )
      selected = { number, useCount: count };
  }
  if (!selected)
    throw new YunshengError('没有可用的回拨小号，请联系平台管理员');
  return { number: selected.number, assigned: false };
}

/** `msg` is plain text, or JSON like {"reason":"参数不正确","fieldError":[{message}]}. */
function messageOf(payload: Record<string, unknown>): unknown {
  const message = payload.msg ?? payload.message;
  if (typeof message !== 'string' || !message.startsWith('{')) return message;
  try {
    const parsed = objectOf(JSON.parse(message));
    const fields = Array.isArray(parsed?.fieldError)
      ? (parsed.fieldError as unknown[]).map(
          (entry) => objectOf(entry)?.message,
        )
      : [];
    const parts = [parsed?.reason, ...fields].filter(
      (part): part is string => typeof part === 'string' && Boolean(part),
    );
    return parts.length ? parts.join('：') : message;
  } catch {
    return message;
  }
}
function refusal(message: unknown, secrets: string[]): string | null {
  if (typeof message !== 'string') return null;
  const text = [...message]
    .map((char) => (char < ' ' || char === '\u007f' ? ' ' : char))
    .join('')
    .trim();
  if (!text || secrets.some((secret) => secret && text.includes(secret)))
    return null;
  return text.slice(0, 120);
}
const UNKNOWN: DialResult = {
  status: 'UNKNOWN',
  providerBindId: null,
  failureReason: null,
};

type DetailTarget = {
  id: string;
  providerBindId: string | null;
  callerPhone: string;
  calleePhone: string;
  createdAt: Date;
};

function beijingTime(ms: number) {
  return new Date(ms + 8 * 3600_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
}

function unsignedInteger(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function matchDetail(
  data: Record<string, unknown>,
  call: DetailTarget,
  from: number,
  to: number,
) {
  // Section 8 calls the list "records", while the sample nests it under "data".
  // An incomplete page cannot establish uniqueness. Never fall back to A/B alone.
  if (data.records !== undefined && data.data !== undefined) return null;
  const rows: unknown = data.records ?? data.data;
  if (!Array.isArray(rows) || unsignedInteger(data.total) !== rows.length)
    return null;
  const matches = rows
    .map(objectOf)
    .filter((row) => row?.id === call.providerBindId);
  const row = matches[0];
  if (
    matches.length !== 1 ||
    !row ||
    (row.bindId != null && row.bindId !== call.providerBindId) ||
    (row.notifyData != null &&
      row.notifyData !== '' &&
      row.notifyData !== call.id) ||
    unsignedInteger(row.callStatus) !== 2 ||
    typeof row.createTime !== 'string' ||
    (row.startTime != null && typeof row.startTime !== 'string') ||
    (row.endTime != null && typeof row.endTime !== 'string')
  )
    return null;
  const duration = unsignedInteger(row.duration);
  if (duration === null || duration > 604800) return null;
  try {
    if (
      normalizePhone(row.telA) !== call.callerPhone ||
      normalizePhone(row.telB) !== call.calleePhone
    )
      return null;
    const created = parseSupplierTime(row.createTime);
    if (!created || created.getTime() < from || created.getTime() > to)
      return null;
    const beganAt = parseSupplierTime(row.startTime ?? undefined);
    const endedAt = parseSupplierTime(row.endTime ?? undefined);
    if (beganAt && endedAt && endedAt < beganAt) return null;
    return {
      duration,
      beganAt,
      endedAt,
      recordingUrl:
        typeof row.preRecordUrl === 'string'
          ? recordingUrl(row.preRecordUrl)
          : null,
    };
  } catch (error) {
    if (error instanceof ApiException) return null;
    throw error;
  }
}

/** 云升 SCRM open API: users keyed by mobile, 回拨 calls, signed JSON. */
@Injectable()
export class YunshengProvider {
  /**
   * 拨打接口. `code=0` with `data.bindId` only means the line accepted the
   * request; it says nothing about whether anyone answered.
   */
  async dial(
    account: YunshengAccount,
    call: { caller: string; callee: string; callId: string },
    transport: typeof fetch = fetch,
  ): Promise<DialResult> {
    try {
      const response = await this.send(
        account,
        'call',
        { telA: call.caller, telB: call.callee, notifyData: call.callId },
        transport,
      );
      if (!response.ok) return UNKNOWN;
      const payload = objectOf(
        JSON.parse(await response.text(), reviveTelephonyId),
      );
      if (payload && 'code' in payload) {
        const code = codeOf(payload);
        const bindId = objectOf(payload.data)?.bindId;
        if (
          code === 0 &&
          typeof bindId === 'string' &&
          bindId.trim() &&
          bindId.length <= 200
        )
          return {
            status: 'ACCEPTED',
            providerBindId: bindId,
            failureReason: null,
          };
        if (Number.isFinite(code) && code !== 0)
          return {
            status: 'FAILED',
            providerBindId: null,
            failureReason: refusal(messageOf(payload), [account.appSecret]),
          };
      }
    } catch {
      /* Ambiguous submission: never retry a dial or expose provider payloads. */
    }
    return UNKNOWN;
  }

  async callDetail(
    account: YunshengAccount,
    call: DetailTarget,
    transport: typeof fetch = fetch,
  ) {
    if (!call.providerBindId?.trim()) return null;
    const second = Math.floor(call.createdAt.getTime() / 1000) * 1000;
    const from = second - 2 * 60_000;
    const to = second + 10 * 60_000;
    const failure = new YunshengError('云升话单查询失败，请稍后重试');
    let payload: Record<string, unknown> | null;
    try {
      const response = await this.send(
        account,
        'call-detail',
        {
          telA: call.callerPhone,
          telB: call.calleePhone,
          startTimeBegin: beijingTime(from),
          startTimeFinish: beijingTime(to),
        },
        transport,
      );
      if (!response.ok) throw failure;
      payload = objectOf(JSON.parse(await response.text(), reviveTelephonyId));
    } catch {
      throw failure;
    }
    const data = objectOf(payload?.data);
    if (!payload || codeOf(payload) !== 0 || !data) throw failure;
    return matchDetail(data, call, from, to);
  }

  /** 用户添加: the member's phone becomes a user of the line. */
  async addUser(
    account: YunshengAccount,
    user: { realName: string; mobile: string },
    transport: typeof fetch = fetch,
  ): Promise<void> {
    await this.manage(
      account,
      'add-user',
      { realName: user.realName.slice(0, 30), mobile: user.mobile },
      transport,
    );
  }

  /** 切换模式: 回拨. Also tells whether the line knows this phone. */
  async useCallback(
    account: YunshengAccount,
    mobile: string,
    transport: typeof fetch = fetch,
  ): Promise<void> {
    await this.manage(
      account,
      'update-call-type',
      { telA: mobile, mode: CALLBACK_MODE },
      transport,
    );
  }

  async ensureCallbackNumber(
    account: YunshengAccount,
    mobile: string,
    transport: typeof fetch = fetch,
  ): Promise<string> {
    const data = await this.manage(
      account,
      'query-num',
      { telA: mobile, mode: CALLBACK_MODE },
      transport,
    );
    const { number, assigned } = selectCallbackNumber(data);
    if (!assigned)
      await this.manage(
        account,
        'update-num',
        { telA: mobile, telX: number },
        transport,
      );
    return number;
  }

  /** One signed management call; anything but `code=0` is a YunshengError. */
  private async manage(
    account: YunshengAccount,
    name: string,
    fields: Record<string, string>,
    transport: typeof fetch,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.send(account, name, fields, transport);
    } catch {
      throw new YunshengError('云升接口无响应，请稍后重试');
    }
    if (!response.ok)
      throw new YunshengError(`云升接口返回 HTTP ${response.status}`);
    const payload = objectOf(await response.json().catch(() => null));
    if (!payload) throw new YunshengError('云升接口返回了无法识别的内容');
    if (codeOf(payload) !== 0)
      throw new YunshengError(
        refusal(messageOf(payload), [account.appSecret]) ?? '云升拒绝了请求',
      );
    return payload.data;
  }

  private send(
    account: YunshengAccount,
    name: string,
    fields: Record<string, string>,
    transport: typeof fetch,
  ) {
    const params = { appKey: account.appKey, ...fields };
    return transport(`${account.origin}${OPEN_API}/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json;charset=utf-8' },
      body: JSON.stringify({
        ...params,
        sign: signature(params, account.appSecret),
      }),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
  }
}
