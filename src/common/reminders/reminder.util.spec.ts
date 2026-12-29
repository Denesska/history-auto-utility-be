import {
  DEFAULT_REMINDER_DAYS,
  dueReminderOffset,
  startOfDay,
} from './reminder.util';

const today = startOfDay(new Date(2026, 11, 24));
const inDays = (n: number) => new Date(2026, 11, 24 + n);
const due = (
  daysLeft: number,
  reminderDays: number[],
  sentOffsets: number[] = [],
  pausedUntil: (Date | null)[] = [],
) =>
  dueReminderOffset({
    daysLeft,
    reminderDays,
    sentOffsets,
    expiresAt: inDays(daysLeft),
    pausedUntil,
  });

describe('dueReminderOffset', () => {
  it('matches a chosen day exactly, and always the day after expiry', () => {
    expect(due(7, [7, 1])).toBe(7);
    expect(due(0, [0])).toBe(0);
    expect(due(-1, [])).toBe(-1);
  });

  it('makes up a day that passed without a reminder (14 days chosen after the morning run)', () => {
    expect(due(13, [14, 7, 1])).toBe(14);
  });

  it('makes up only the latest missed day', () => {
    expect(due(5, DEFAULT_REMINDER_DAYS)).toBe(7);
    expect(due(5, DEFAULT_REMINDER_DAYS, [7])).toBeNull();
  });

  it('is quiet when that day, or a nearer one, was already sent', () => {
    expect(due(13, [14, 7, 1], [14])).toBeNull();
    expect(due(6, [14], [7])).toBeNull();
  });

  it('is still due when only an earlier day was sent', () => {
    expect(due(6, [30, 7], [30])).toBe(7);
  });

  it('does nothing before the first chosen day, with no days chosen, or long after expiry', () => {
    expect(due(20, [14, 7])).toBeNull();
    expect(due(5, [])).toBeNull();
    expect(due(-2, [30, 0])).toBeNull();
  });

  it('does not make up a day that passed during a snooze or mute, but does one that passed after it', () => {
    expect(due(5, [7], [], [inDays(-1)])).toBeNull();
    expect(due(5, [7], [], [inDays(-2)])).toBeNull();
    expect(due(5, [7], [], [inDays(-3)])).toBe(7);
    expect(due(7, [7], [], [today])).toBe(7);
  });
});
