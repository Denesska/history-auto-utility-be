import { UserSettingsService } from './user-settings.service';

describe('UserSettingsService.updateSettings', () => {
  type Upsert = {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  };
  const save = async (dto: object): Promise<Upsert> => {
    const upsert = jest
      .fn()
      .mockImplementation((q: Upsert) => Promise.resolve(q.create));
    await new UserSettingsService(
      { userSettings: { upsert } } as never,
      {} as never,
    ).updateSettings(1, dto);
    return (upsert.mock.calls as [Upsert][])[0][0];
  };

  it('records when the user picks the reminder days, an empty choice included', async () => {
    for (const days of [[14, 7], []]) {
      const { create, update } = await save({ expiry_reminder_days: days });
      expect(update).toEqual({
        expiry_reminder_days: days,
        reminder_days_set_at: expect.any(Date) as Date,
      });
      expect(create.reminder_days_set_at).toBeInstanceOf(Date);
    }
  });

  it('leaves it alone for other settings; a new row gets every day on', async () => {
    const { create, update } = await save({ theme: 'dark' });
    expect(update).toEqual({ theme: 'dark' });
    expect(create).not.toHaveProperty('reminder_days_set_at');
    expect(create.expiry_reminder_days).toEqual([30, 14, 7, 3, 1, 0]);
  });
});
