import { Car, User, UserSettings } from '@prisma/client';
import {
  MailLang,
  resolveMailLang,
} from '../../modules/mail/templates/base-email.template';

/** Helpers shared by the daily reminder jobs (document-reminders, maintenance-reminders). */

export type UserWithSettings = User & { settings: UserSettings | null };

/** Every "before expiry" offset the settings offer (0 = the day itself). */
export const REMINDER_DAYS = [30, 14, 7, 3, 1, 0];
/** Everything is on until the user turns some off. Keep in step with the schema default of `expiry_reminder_days`. */
export const DEFAULT_REMINDER_DAYS = REMINDER_DAYS;
/** Sent once, the day after expiry, to every user with reminders enabled. */
export const EXPIRED_OFFSET = -1;
/** A reminder whose email failed is retried for this many days after it was first sent. */
export const EMAIL_RETRY_DAYS = 3;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Whole calendar days from `today` (a start of day) to `date`; negative once it has passed. */
export function daysUntil(date: Date, today: Date): number {
  return Math.round(
    (startOfDay(date).getTime() - today.getTime()) / MS_PER_DAY,
  );
}

/**
 * The offset a reminder is due for today, or null. Besides an exact match this catches up a MISSED one: the last
 * chosen offset already passed (document added late, days changed after the morning run, server down), as long as
 * nothing was sent for it or for a nearer day, and it did not pass while the user had the item snoozed or the car
 * muted. Only one is made up, never the whole backlog, and nothing is made up after expiry.
 */
export function dueReminderOffset(input: {
  daysLeft: number;
  reminderDays: number[];
  /** Offsets already sent to this user for this item and expiry date. */
  sentOffsets: number[];
  expiresAt: Date;
  /** Ends of this user's elapsed snooze / car mute, if any. */
  pausedUntil?: (Date | null | undefined)[];
}): number | null {
  const {
    daysLeft,
    reminderDays,
    sentOffsets,
    expiresAt,
    pausedUntil = [],
  } = input;
  if (daysLeft === EXPIRED_OFFSET || reminderDays.includes(daysLeft))
    return daysLeft;
  if (daysLeft < 0) return null;
  const passed = reminderDays.filter((d) => d > daysLeft);
  if (!passed.length) return null;
  const offset = Math.min(...passed);
  if (sentOffsets.some((d) => d <= offset)) return null;
  const passedOn = startOfDay(expiresAt);
  passedOn.setDate(passedOn.getDate() - offset);
  return pausedUntil.some((until) => until && startOfDay(until) >= passedOn)
    ? null
    : offset;
}

/** The recipient's own label for the car (private nickname, else make+model) plus the plate. */
export function reminderCarLabel(
  car: Pick<Car, 'make' | 'model' | 'license_plate'>,
  nickname: string | undefined,
): string {
  const name = nickname ?? `${car.make} ${car.model}`.trim();
  return car.license_plate ? `${name} (${car.license_plate})` : name;
}

export function reminderLang(user: UserWithSettings): MailLang {
  return resolveMailLang(user.settings?.language);
}

/** Car owner + users with accepted CarUserAccess, deduplicated. */
export function uniqueRecipients(car: {
  user: UserWithSettings;
  access_entries: { user: UserWithSettings }[];
}): UserWithSettings[] {
  const byId = new Map<number, UserWithSettings>();
  byId.set(car.user.id, car.user);
  for (const entry of car.access_entries) {
    byId.set(entry.user.id, entry.user);
  }
  return [...byId.values()];
}
