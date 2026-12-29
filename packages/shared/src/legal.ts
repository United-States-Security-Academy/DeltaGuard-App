// The privacy policy, the terms and the consent screen's text: one source for
// the phone app, the admin console and the client portal (/privacy, /terms).
//
// LEGAL_VERSION is saved with each person's consent (user_consents.version).
// After ANY change of meaning below, set it to the date of the change: the app
// then asks everyone to agree again. Old wordings stay in git history.
//
// These texts must be reviewed by a lawyer before the public launch.

export const LEGAL_VERSION = '2026-12-30';
const EFFECTIVE = 'December 30, 2026';

/** Shown on the SOS and consent screens. The Call 911 button only opens the phone's dialer. */
export const EMERGENCY_NOTICE = 'This app does not contact 911.';

/** What the person agrees to, in short, on the consent screen. */
export const CONSENT_POINTS = [
  {
    key: 'privacy',
    title: 'Privacy',
    text: 'DeltaGuard keeps your work records: your profile, shifts, clock-ins, reports, forms, training, messages and the phone you use. Your supervisors and administrators can see them. Clients see the officer’s name on shifts, approved incident reports and activity logs at their own sites.',
  },
  {
    key: 'location',
    title: 'Location',
    text: 'If your company turns location on, your position is used when you clock in, when you clock out, and while an SOS you sent is open, on or off duty. You are never tracked in the background.',
  },
  {
    key: 'photos',
    title: 'Photos',
    text: 'Photos you add to reports and messages are stored and shown to the people who handle them. Approved reports and activity logs, with their photos, can be seen by the client of that site.',
  },
  {
    key: 'ai',
    title: 'AI',
    text: 'If your company turns AI on, incident photos are sent to an AI service (Anthropic) that suggests a description. AI can be wrong: you check every suggestion before it is saved.',
  },
] as const;

export type LegalDocument = 'privacy' | 'terms';
export const LEGAL_DOCUMENTS: Record<LegalDocument, { title: string; body: string }> = {
  privacy: {
    title: 'DeltaGuard Privacy Policy',
    body: `Effective ${EFFECTIVE}

This policy explains what information DeltaGuard collects, why, and who can see it. DeltaGuard is a work app for security officers, supervisors and administrators, with a read-only website for clients. Accounts are by invitation only.

## What we collect

- **Account and profile:** name, email, phone number, role, and for officers the employee number, home address, date hired, emergency contact, licences and qualifications.
- **Work records:** shifts, clock-in and clock-out times, timesheets, activity logs, incident reports, forms and signatures, training results, and answers to welfare checks.
- **Messages** sent in the app, and their attachments.
- **Photos** you choose to add to a report or a message.
- **Location,** only if your company has turned it on (see below).
- **Phone information:** a random ID for the registered phone, its model and system, security checks, a notification token, and the battery level and last contact while you are on duty.
- **Security records:** sign-ins, password changes and important administrator actions.
- **Crash reports,** which carry your user ID and role, not your name, photos or messages.

Fingerprint and face unlock are done by your phone. DeltaGuard never receives your fingerprint or face data.

## Location

Location is off until your company turns it on. When it is on, your position is used at these moments only:

- when you clock in or clock out, to confirm you are at the site
- while an SOS you sent is open and the app is on screen, so that help can find you, whether or not you are clocked in

DeltaGuard does not track you in the background.

## Photos

Photos are used to document work. They are seen by the supervisors and administrators who handle the report, or by the people in the conversation. The client of a site can see approved incident reports and activity logs, with their photos.

## AI

AI is off until your company turns it on. When it is on, incident photos are sent to Anthropic, an AI company, to suggest a caption, visible text, number plates, damage and the number of people. It is not used to identify people. The suggestions may be wrong and are saved only after a person has checked them.

## Why we use information

To schedule and pay for work, keep officers and sites safe, document incidents, meet licensing and legal duties, and protect the service. We do not sell personal information and do not use it for advertising.

## Who can see it

- **Supervisors and administrators,** as far as their role allows.
- **Clients:** for their own sites only, shifts and hours with the officer’s name, approved incident reports, activity logs and post orders.
- **Service providers** that run DeltaGuard for us: Supabase (database and files), Expo, Apple and Google (app updates and notifications), Twilio (SOS and welfare texts and calls), Resend (email), Sentry (crash reports), Vercel (websites), Anthropic (AI, when on) and OpenStreetMap (map images).
- **Authorities,** when the law requires it.

## How long we keep it

Records are kept while they are needed for work, pay, safety and legal reasons. If your company turns on automatic deletion, location data is removed after the number of months it has chosen. Reports, photos and timesheets are not part of that deletion.

## Security

Data is encrypted while it is sent, drafts are encrypted on the phone, and access is limited by role. No system is perfectly secure.

## Your choices

You can ask your DeltaGuard administrator to see, correct or delete your information, or to close your account. Some records must be kept by law. You can turn off the location, camera and notification permissions in your phone’s settings; features that need them will then stop working.

DeltaGuard is not for anyone under 18.

## Changes and contact

If this policy changes in an important way, the app will ask you to agree again. For questions, contact your DeltaGuard administrator.`,
  },
  terms: {
    title: 'DeltaGuard Terms of Use',
    body: `Effective ${EFFECTIVE}

These terms apply to the DeltaGuard app, admin console and client portal. By using them you agree to these terms.

## Not an emergency service

**${EMERGENCY_NOTICE}** An SOS alerts your supervisors and administrators, not the police, fire or medical services. In an emergency, call 911 yourself. Alerts depend on the phone, its battery and the network, and may arrive late or not at all.

## Your account

- Accounts are by invitation. Yours is personal: do not share it.
- Keep your password and phone safe, and tell your administrator at once if either is lost.
- Your access can be paused or ended, for example when your work with us ends.

## Using DeltaGuard

- Record true and complete information. Clock in and out yourself.
- Take photos only for work, and respect other people’s privacy and the law.
- Do not share reports, photos or client information outside DeltaGuard without permission.
- Do not try to get around security checks, falsify your location, or harm the service.

## AI suggestions

AI suggestions may be wrong. A person must review them before they are used, and whoever submits a report is responsible for what it says.

## The service

We work to keep DeltaGuard available and correct, but cannot promise that it will never fail or be interrupted. Nothing in these terms limits rights that the law does not allow to be limited, or changes your employment agreement.

## Privacy and changes

The Privacy Policy explains how information is used. If these terms change in an important way, the app will ask you to agree again. For questions, contact your DeltaGuard administrator.`,
  },
};
