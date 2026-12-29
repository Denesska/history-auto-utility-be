import { Logger } from '@nestjs/common';
import { DocumentRemindersService } from './document-reminders.service';

/** ITP expiring 6 Jan; the user turned "14 days" on after the 23 Dec morning run, so 24 Dec is 13 days before. */
describe('DocumentRemindersService: made-up reminders', () => {
  const expiry = new Date(2027, 0, 6);
  const morning = (month: number, day: number) =>
    new Date(month === 0 ? 2027 : 2026, month, day, 8);
  let rows: Array<{
    user_id: number;
    car_id: number;
    doc_type: string;
    expiry_date: Date;
    days_before: number;
  }>;
  let create: jest.Mock;
  let mail: jest.Mock;
  let service: DocumentRemindersService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    rows = [];
    const user = {
      id: 1,
      email: 'a@b.c',
      settings: {
        language: 'ro',
        expiry_reminders_enabled: true,
        expiry_reminder_days: [14, 7, 1],
      },
    };
    const doc = {
      id: 5,
      document_type: 'ITP',
      country: null,
      is_active: true,
      expiry_date: expiry,
      issue_date: null,
    };
    const car = {
      id: 2,
      make: 'BMW',
      model: '116i',
      license_plate: null,
      organization_id: null,
      user,
      access_entries: [],
      documents: [doc],
    };
    const none = { findMany: () => Promise.resolve([]) };
    const prisma = {
      car: { findMany: () => Promise.resolve([car]) },
      carUserNickname: none,
      reminderSnooze: none,
      carReminderMute: none,
      document: none,
      documentReminderSent: {
        // The email-retry query filters on email_sent; nothing is pending here.
        findMany: (q: { where: { email_sent?: boolean } }) =>
          Promise.resolve(q.where.email_sent === false ? [] : rows),
        findUnique: (q: { where: Record<string, { days_before: number }> }) =>
          Promise.resolve(
            rows.find(
              (r) => r.days_before === Object.values(q.where)[0].days_before,
            ) ?? null,
          ),
        create: (q: { data: (typeof rows)[number] }) => {
          rows.push(q.data);
          return Promise.resolve({ id: rows.length, ...q.data });
        },
        update: () => Promise.resolve({}),
      },
    };
    create = jest.fn().mockResolvedValue({});
    mail = jest.fn().mockResolvedValue(true);
    service = new DocumentRemindersService(
      prisma as never,
      { create } as never,
      { sendDocumentExpiring: mail } as never,
      { get: () => 'https://app' } as never,
      { disabledOrgIds: () => Promise.resolve(new Set()) } as never,
    );
  });

  const daysSent = () =>
    create.mock.calls.map(
      (c) => (c as [number, string, { daysLeft: number }])[2].daysLeft,
    );

  it('sends the missed one once, with the real days left, then the normal schedule', async () => {
    for (const day of [24, 25, 26, 27, 28, 29, 30, 31])
      await service.run({ today: morning(11, day) });
    for (const day of [1, 2, 3, 4, 5, 6, 7, 8])
      await service.run({ today: morning(0, day) });
    expect(daysSent()).toEqual([13, 7, 1, -1]);
    expect(rows.map((r) => r.days_before)).toEqual([14, 7, 1, -1]);
    expect(mail).toHaveBeenCalledTimes(4);
  });

  it('adds nothing when no reminder was missed', async () => {
    for (const day of [22, 23, 24, 25])
      await service.run({ today: morning(11, day) });
    expect(daysSent()).toEqual([14]);
  });

  it('writes and sends nothing in a dry run', async () => {
    const summary = await service.run({ dryRun: true, today: morning(11, 24) });
    expect(summary.candidates).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });
});
