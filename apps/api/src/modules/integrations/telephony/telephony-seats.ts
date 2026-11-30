import { Injectable } from '@nestjs/common';
import { TelephonyLine, type LineMode, type LineRow } from './telephony-line';
import { YunshengError, YunshengProvider } from './telephony-provider';

/** A simulated seat does not exist on the line. */
export function seatUsable(seatId: string, mode: LineMode) {
  return Boolean(seatId) && (mode === 'MOCK' || !seatId.startsWith('MOCK-'));
}
/** The line knows a user by its phone, so the seat ID is that phone. */
export type Seat = { seatId: string };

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
    if (line.mode === 'MOCK') return { seatId: `MOCK-${phone}` };
    if (current?.seatId === phone) return { seatId: phone };
    // A new phone gets its own user. The old user stays on the line: another
    // member, or the same person at another company, may still dial with it.
    const account = this.line.account(line);
    try {
      await this.provider.addUser(account, {
        realName: member.name,
        mobile: phone,
      });
    } catch (error) {
      if (!(error instanceof YunshengError)) throw error;
      // An earlier attempt may have added the user without saving it, or the
      // same person dials for another company: use the user if the line has it.
      await this.provider.useCallback(account, phone).catch(() => {
        throw error;
      });
      return { seatId: phone };
    }
    await this.provider.useCallback(account, phone);
    return { seatId: phone };
  }
}
