import { Injectable } from '@nestjs/common';
import { TelephonyLine, type LineMode, type LineRow } from './telephony-line';
import { YunshengError, YunshengProvider } from './telephony-provider';

/** A simulated seat does not exist on the line. */
export function seatUsable(seatId: string, mode: LineMode) {
  return Boolean(seatId) && (mode === 'MOCK' || !seatId.startsWith('MOCK-'));
}
/** The line knows a user by its phone, so the seat ID is that phone. */
export type Seat = { seatId: string; callbackNumber: string | null };

@Injectable()
export class TelephonySeats {
  constructor(
    private readonly line: TelephonyLine,
    private readonly provider: YunshengProvider,
  ) {}

  /**
   * Makes sure the member is a 回拨 user of the line on `phone`. Calls the
   * line only; the caller saves the result. Throws YunshengError.
   */
  async ensure(
    line: LineRow,
    current: { seatId: string } | null,
    member: { name: string },
    phone: string,
  ): Promise<Seat> {
    if (line.mode === 'MOCK')
      return { seatId: `MOCK-${phone}`, callbackNumber: null };
    const account = this.line.account(line);
    let addError: YunshengError | undefined;
    let userProvisioned = false;
    if (current?.seatId !== phone) {
      try {
        await this.provider.addUser(account, {
          realName: member.name,
          mobile: phone,
        });
        userProvisioned = true;
      } catch (error) {
        if (!(error instanceof YunshengError)) throw error;
        // An earlier attempt or another company may already have added this user.
        addError = error;
      }
    }
    try {
      await this.provider.useCallback(account, phone);
      userProvisioned = true;
      const callbackNumber = await this.provider.ensureCallbackNumber(
        account,
        phone,
      );
      return { seatId: phone, callbackNumber };
    } catch (error) {
      if (!userProvisioned && addError) throw addError;
      if (userProvisioned && error instanceof YunshengError)
        throw new YunshengError(error.reason, true);
      throw error;
    }
  }
}
