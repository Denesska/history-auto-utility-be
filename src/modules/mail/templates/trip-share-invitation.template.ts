import { MailLang, renderEmailLayout } from './base-email.template';
import { RenderedEmail } from './car-share-invitation.template';

export interface TripShareInvitationData {
  inviterName: string;
  tripName: string;
  /** Deep link to the trip page in the app. */
  appUrl: string;
}

export function tripShareInvitationEmail(
  lang: MailLang,
  data: TripShareInvitationData,
): RenderedEmail {
  if (lang === 'ru') {
    return {
      subject: `${data.inviterName} поделился(-ась) с вами поездкой в HAU App`,
      html: renderEmailLayout(
        'ru',
        `
        <p>Здравствуйте!</p>
        <p><strong>${data.inviterName}</strong> поделился(-ась) с вами поездкой <strong>${data.tripName}</strong> в HAU App.</p>
        <p>Войдите в свой аккаунт, чтобы просмотреть и принять приглашение.</p>
        <p style="margin-top:24px;">
          <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Открыть поездку</a>
        </p>
        `,
      ),
    };
  }

  if (lang === 'en') {
    return {
      subject: `${data.inviterName} shared a trip with you on HAU App`,
      html: renderEmailLayout(
        'en',
        `
        <p>Hi,</p>
        <p><strong>${data.inviterName}</strong> shared the trip <strong>${data.tripName}</strong> with you on HAU App.</p>
        <p>Log in to your account to view and accept the invitation.</p>
        <p style="margin-top:24px;">
          <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Open the trip</a>
        </p>
        `,
      ),
    };
  }

  return {
    subject: `${data.inviterName} ți-a partajat o călătorie pe HAU App`,
    html: renderEmailLayout(
      'ro',
      `
      <p>Salut,</p>
      <p><strong>${data.inviterName}</strong> ți-a partajat călătoria <strong>${data.tripName}</strong> pe HAU App.</p>
      <p>Autentifică-te în contul tău pentru a vedea și accepta invitația.</p>
      <p style="margin-top:24px;">
        <a href="${data.appUrl}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Deschide călătoria</a>
      </p>
      `,
    ),
  };
}
