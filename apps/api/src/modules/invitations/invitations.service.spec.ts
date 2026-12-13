import {
  InvitationsService,
  type InvitationStore,
  type PersonalInvitation,
} from './invitations.service';

const user = { id: 'user-1', phone: '+8613800138000', isPlatformAdmin: false };
const now = new Date('2026-08-20T00:00:00Z');

class MemoryInvitationStore implements InvitationStore {
  invitation: PersonalInvitation = {
    id: 'invite-1',
    tenantId: 'tenant-1',
    targetPhone: user.phone,
    targetUserId: user.id,
    role: 'EMPLOYEE',
    status: 'PENDING',
    expiresAt: new Date('2026-08-21T00:00:00Z'),
  };
  membership: {
    id: string;
    tenantId: string;
    userId: string;
    role: 'EMPLOYEE';
    status: 'ACTIVE';
    displayName?: string;
  } | null = null;
  accepted = 0;
  declined = 0;

  listOwned() {
    return Promise.resolve([this.invitation]);
  }
  findOwned(id: string) {
    return Promise.resolve(id === this.invitation.id ? this.invitation : null);
  }
  findMembership() {
    return Promise.resolve(this.membership);
  }
  createMembership(input: { displayName?: string }) {
    this.membership ??= {
      displayName: input.displayName,
      id: 'member-1',
      tenantId: 'tenant-1',
      userId: user.id,
      role: 'EMPLOYEE',
      status: 'ACTIVE',
    };
    return Promise.resolve(this.membership);
  }
  markAccepted() {
    this.accepted += 1;
    this.invitation.status = 'ACCEPTED';
    return Promise.resolve();
  }
  markDeclined() {
    this.declined += 1;
    this.invitation.status = 'DECLINED';
    return Promise.resolve();
  }
  appendAudit() {
    return Promise.resolve();
  }
}

function fixture() {
  const store = new MemoryInvitationStore();
  const repository = {
    withUser: <T>(
      _userId: string,
      work: (value: InvitationStore) => Promise<T>,
    ) => work(store),
    transaction: <T>(
      _userId: string,
      work: (value: InvitationStore) => Promise<T>,
    ) => work(store),
  };
  return { store, service: new InvitationsService(repository, () => now) };
}

describe('InvitationsService', () => {
  it.each([
    ['PENDING', 1, 'PENDING'],
    ['PENDING', 0, 'EXPIRED'],
    ['PENDING', -1, 'EXPIRED'],
    ['ACCEPTED', -1, 'ACCEPTED'],
    ['DECLINED', -1, 'DECLINED'],
    ['REVOKED', -1, 'REVOKED'],
    ['EXPIRED', -1, 'EXPIRED'],
  ] as const)(
    'reads %s expiring in %i ms as %s in list and detail without changing storage',
    async (status, offset, expectedStatus) => {
      const { service, store } = fixture();
      store.invitation.status = status;
      store.invitation.expiresAt = new Date(now.getTime() + offset);
      const expected = { ...store.invitation, status: expectedStatus };

      const list = await service.list(user);
      const detail = await service.detail(user, store.invitation.id);
      expect({ list, detail }).toEqual({ list: [expected], detail: expected });
      expect(store.invitation.status).toBe(status);
    },
  );

  it('preserves the company name on acceptance without changing the account', async () => {
    const { service, store } = fixture();
    store.invitation.displayName = '研发张三';
    await service.accept(user, 'invite-1', { requestId: 'name-accept' });
    expect(store.membership?.displayName).toBe('研发张三');
  });

  it('returns the existing membership when acceptance is repeated', async () => {
    const { service, store } = fixture();
    const first = await service.accept(user, 'invite-1', {
      requestId: 'req-1',
    });
    const second = await service.accept(user, 'invite-1', {
      requestId: 'req-2',
    });
    expect(second).toEqual(first);
    expect(store.membership).toBeTruthy();
    expect(store.accepted).toBe(1);
  });

  it('declines without creating a membership', async () => {
    const { service, store } = fixture();
    await service.decline(user, 'invite-1', { requestId: 'req-1' });
    expect(store.declined).toBe(1);
    expect(store.membership).toBeNull();
  });
});
