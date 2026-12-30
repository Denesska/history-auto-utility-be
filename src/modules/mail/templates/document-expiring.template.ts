import {
  MailLang,
  daysText,
  formatDate,
  renderEmailLayout,
  snoozeHintHtml,
} from './base-email.template';
import { RenderedEmail } from './car-share-invitation.template';

/** Document.document_type as stored ('RCA', 'ITP', 'ROV', 'CASCO', ...); ROVINIETA is accepted as an alias of ROV. */
export type DocumentExpiryKind = string;

export interface DocumentExpiringData {
  /** Empty for a document that belongs to no car. */
  carLabel: string;
  docType: DocumentExpiryKind;
  /** The user's own name of the document (OTHER), used instead of the generic label. */
  title?: string | null;
  expiresAt: Date;
  /** Days until expiry; 0 = today, negative = already expired. */
  daysLeft: number;
  appUrl: string;
}

const DOC_LABELS: Record<string, Record<MailLang, string>> = {
  RCA: { ro: 'RCA', en: 'RCA insurance', ru: 'Страховка ОСАГО (RCA)' },
  ITP: { ro: 'ITP', en: 'technical inspection (ITP)', ru: 'Техосмотр (ITP)' },
  ROV: {
    ro: 'Rovinieta',
    en: 'road tax (rovinietă)',
    ru: 'Дорожный сбор (rovinietă)',
  },
  CASCO: { ro: 'CASCO', en: 'CASCO insurance', ru: 'Страховка КАСКО' },
};

/** Keys the frontend has labels for (sidebar.notifications.docTypes.*); anything else is sent as 'OTHER'. */
export function normalizeDocKind(docType: string): string {
  const base = docType === 'ROVINIETA' ? 'ROV' : docType;
  return base in DOC_LABELS ? base : 'OTHER';
}

export function docLabel(docType: string, lang: MailLang): string {
  const kind = normalizeDocKind(docType);
  return kind === 'OTHER'
    ? lang === 'ro'
      ? 'Documentul'
      : lang === 'ru'
        ? 'Документ'
        : 'document'
    : DOC_LABELS[kind][lang];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "expires in 3 days" / "expires today" / "expired yesterday" phrase, per language. */
function whenPhrase(daysLeft: number, lang: MailLang): string {
  if (lang === 'en') {
    if (daysLeft < 0)
      return daysLeft === -1
        ? 'expired yesterday'
        : `expired ${daysText(-daysLeft, 'en')} ago`;
    if (daysLeft === 0) return 'expires today';
    return `expires in ${daysText(daysLeft, 'en')}`;
  }
  if (lang === 'ru') {
    if (daysLeft < 0)
      return daysLeft === -1
        ? 'срок действия истёк вчера'
        : `срок действия истёк ${daysText(-daysLeft, 'ru')} назад`;
    if (daysLeft === 0) return 'срок действия истекает сегодня';
    return daysLeft === 1
      ? 'срок действия истекает завтра'
      : `срок действия истекает через ${daysText(daysLeft, 'ru')}`;
  }
  if (daysLeft < 0)
    return daysLeft === -1
      ? 'a expirat ieri'
      : `a expirat acum ${daysText(-daysLeft, 'ro')}`;
  if (daysLeft === 0) return 'expiră astăzi';
  return daysLeft === 1
    ? 'expiră mâine'
    : `expiră în ${daysText(daysLeft, 'ro')}`;
}

/** " pentru <car>", or nothing for a document without a car. `emphasis` wraps the car name. */
function forCar(
  carLabel: string | undefined,
  lang: MailLang,
  emphasis: (name: string) => string = (name) => name,
): string {
  if (!carLabel) return '';
  const preposition = lang === 'ro' ? 'pentru' : lang === 'ru' ? 'для' : 'for';
  return ` ${preposition} ${emphasis(carLabel)}`;
}

/** Short one-line text for push notifications. */
export function documentExpiringPushText(
  lang: MailLang,
  data: {
    carLabel?: string;
    docType: string;
    daysLeft: number;
    title?: string | null;
  },
): { title: string; body: string } {
  const label = data.title || docLabel(data.docType, lang);
  return {
    title:
      data.daysLeft < 0
        ? lang === 'ro'
          ? 'Document expirat'
          : lang === 'ru'
            ? 'Документ просрочен'
            : 'Document expired'
        : lang === 'ro'
          ? 'Document expiră'
          : lang === 'ru'
            ? 'Документ истекает'
            : 'Document expiring',
    body: `${label}${forCar(data.carLabel, lang)} ${lang === 'ru' ? '— ' : ''}${whenPhrase(data.daysLeft, lang)}`,
  };
}

export function documentExpiringEmail(
  lang: MailLang,
  data: DocumentExpiringData,
): RenderedEmail {
  const label = data.title || docLabel(data.docType, lang);
  const htmlLabel = escapeHtml(label);
  const expiresAtStr = formatDate(data.expiresAt, lang);
  const when = whenPhrase(data.daysLeft, lang);
  const carText = forCar(data.carLabel, lang);
  const carHtml = forCar(data.carLabel, lang, (n) => `<strong>${n}</strong>`);

  if (lang === 'ru') {
    return {
      subject: `${label}${carText} — ${when}`,
      html: renderEmailLayout(
        'ru',
        `
        <p>Здравствуйте!</p>
        <p><strong>${htmlLabel}</strong>${carHtml}: ${when} (дата окончания: <strong>${expiresAtStr}</strong>).</p>
        <p>Войдите в HAU App, чтобы обновить дату окончания после продления.</p>
        <p style="margin-top:24px;">
          <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Открыть HAU App</a>
        </p>
        ${snoozeHintHtml('ru')}
        `,
      ),
    };
  }

  if (lang === 'en') {
    return {
      subject: `${label}${carText} ${when}`,
      html: renderEmailLayout(
        'en',
        `
        <p>Hi,</p>
        <p>The <strong>${htmlLabel}</strong>${carHtml} ${when} (expiry date: <strong>${expiresAtStr}</strong>).</p>
        <p>Log in to HAU App to update the expiry date once renewed.</p>
        <p style="margin-top:24px;">
          <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Open HAU App</a>
        </p>
        ${snoozeHintHtml('en')}
        `,
      ),
    };
  }

  return {
    subject: `${label}${carText} ${when}`,
    html: renderEmailLayout(
      'ro',
      `
      <p>Salut,</p>
      <p><strong>${htmlLabel}</strong>${carHtml} ${when} (data expirării: <strong>${expiresAtStr}</strong>).</p>
      <p>Autentifică-te în HAU App pentru a actualiza data de expirare după reînnoire.</p>
      <p style="margin-top:24px;">
        <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Deschide HAU App</a>
      </p>
      ${snoozeHintHtml('ro')}
      `,
    ),
  };
}
