import { AccountService } from './account.service';

/** Only the Apple part of account deletion: revoke after the data is gone, never block. */
describe('AccountService.deleteMyAccount and Apple tokens', () => {
  const run = async (user: object) => {
    const calls: string[] = [];
    // Every other table answers with "nothing".
    const table = new Proxy({} as any, {
      get: (_t, method: string) =>
        jest.fn().mockResolvedValue(method === 'findMany' ? [] : { count: 0 }),
    });
    const userTable = {
      findUnique: jest
        .fn()
        .mockResolvedValue({
          id: 7,
          email: 'ana@example.com',
          is_company_managed: false,
          ...user,
        }),
      update: jest.fn(async ({ data }) =>
        calls.push(`anonymize:${data.apple_sub}:${data.apple_tokens}`),
      ),
    };
    const prisma: any = new Proxy(
      {},
      {
        get: (_t, name: string) => {
          if (name === 'user') return userTable;
          if (name === '$transaction') return async (fn: any) => fn(prisma);
          if (name === 'then') return undefined;
          return table;
        },
      },
    );
    const noop = {
      removeUnreferenced: jest.fn(),
      removeFor: jest.fn(),
      deleteObject: jest.fn(),
    };
    const apple = {
      revokeStored: jest.fn(async () => void calls.push('revoke')),
    };
    const service = new AccountService(
      prisma,
      noop as any,
      noop as any,
      noop as any,
      {} as any,
      apple as any,
    );
    await service.deleteMyAccount(7, 'ana@example.com');
    return { calls, apple };
  };

  it('revokes the stored tokens and clears the Apple columns', async () => {
    const { calls, apple } = await run({
      apple_sub: 's',
      apple_tokens: 'blob',
    });
    expect(apple.revokeStored).toHaveBeenCalledWith(7, 'blob');
    expect(calls).toEqual(['anonymize:null:null', 'revoke']);
  });

  it('does not call Apple for an account that never used it', async () => {
    const { apple } = await run({ apple_sub: null, apple_tokens: null });
    expect(apple.revokeStored).not.toHaveBeenCalled();
  });
});
