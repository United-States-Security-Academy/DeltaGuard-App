import { COMPANY_NAME } from '@deltaguard/shared';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { LegalLinks } from '@/components/legal';

// The portal's front door for signed-out visitors (src/proxy.ts sends "/"
// here). Static: no session, no data. Always dark, in the Deltacon palette.
// The preview card is a drawing of the portal, not real data.

export const metadata: Metadata = { title: `${COMPANY_NAME} Client Portal` };

export default function WelcomePage() {
  return (
    <div className="bg-ink relative isolate flex-1 overflow-hidden text-white [color-scheme:dark]">
      <Backdrop />

      <header className="relative mx-auto flex w-full max-w-6xl items-center gap-3 px-5 py-5 sm:px-8">
        <Image src="/logo.png" alt="" width={32} height={40} className="h-10 w-auto" priority />
        <div className="leading-tight">
          <p className="text-[11px] font-semibold tracking-[0.25em] text-white/50 uppercase">
            {COMPANY_NAME}
          </p>
          <p className="text-sm font-semibold">Client portal</p>
        </div>
        <Link
          href="/login"
          className="border-gold/40 text-gold hover:bg-gold/10 ml-auto rounded-full border px-5 py-2 text-sm font-semibold transition-colors"
        >
          Sign in
        </Link>
      </header>

      {/* Hero */}
      <section className="relative mx-auto grid w-full max-w-6xl items-center gap-14 px-5 pt-10 pb-20 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:pt-16 lg:pb-28">
        <div className="flex flex-col items-start gap-7">
          <p className="animate-rise border-gold/25 bg-gold/5 text-gold flex items-center gap-2.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold tracking-[0.2em] uppercase">
            <LiveDot />
            Live from your sites
          </p>
          <h1 className="animate-rise text-4xl leading-[1.05] font-bold tracking-tight [animation-delay:80ms] sm:text-6xl">
            Your sites, protected.
            <span className="from-gold mt-1 block bg-gradient-to-r via-[#f1dc9f] to-[#b8923f] bg-clip-text text-transparent">
              And always in view.
            </span>
          </h1>
          <p className="animate-rise max-w-xl text-lg leading-8 text-white/65 [animation-delay:160ms]">
            See who is on duty right now, today’s shifts, incident reports and the officers’
            activity logs: everything happening at your sites, in one calm page.
          </p>
          <div className="animate-rise flex flex-wrap items-center gap-3 [animation-delay:240ms]">
            <Link
              href="/login"
              className="bg-gold text-ink group flex items-center gap-2 rounded-full px-7 py-3.5 text-base font-semibold shadow-[0_10px_40px_-10px_rgba(214,181,98,0.7)] transition-transform hover:-translate-y-0.5"
            >
              Sign in to your portal
              <ArrowIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
            <a
              href="#how"
              className="rounded-full px-5 py-3.5 text-base font-medium text-white/70 transition-colors hover:text-white"
            >
              How it works
            </a>
          </div>
          <ul className="animate-rise flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/50 [animation-delay:320ms]">
            {['By invitation only', 'Read-only', 'Private to your company'].map((t) => (
              <li key={t} className="flex items-center gap-2">
                <CheckIcon className="text-gold size-4" />
                {t}
              </li>
            ))}
          </ul>
        </div>

        <Preview />
      </section>

      {/* What you see */}
      <section className="relative mx-auto w-full max-w-6xl px-5 pb-24 sm:px-8">
        <SectionHeading
          eyebrow="What you see"
          title="Everything that matters, nothing to dig for."
        />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Feature
            icon={<ShieldIcon />}
            title="Right now"
            text="Which officers are on duty at this moment, and whether anyone is late to clock in."
          />
          <Feature
            icon={<ClockIcon />}
            title="Today’s shifts"
            text="Every shift of the day: on time, in progress, finished, or still to come."
          />
          <Feature
            icon={<ReportIcon />}
            title="Incident reports"
            text="Reports from the last 30 days, shared once a supervisor has reviewed them."
          />
          <Feature
            icon={<ListIcon />}
            title="Activity logs"
            text="What officers recorded on patrol over the last 7 days, with their photos."
          />
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="relative scroll-mt-8 border-y border-white/5 bg-white/[0.02]">
        <div className="mx-auto w-full max-w-6xl px-5 py-24 sm:px-8">
          <SectionHeading eyebrow="How it works" title="Three steps, then it simply runs." />
          <ol className="mt-12 grid gap-10 md:grid-cols-3">
            <Step
              n="01"
              title="You’re invited"
              text="Deltacon Security sends an invitation to the people at your company who should see your sites."
            />
            <Step
              n="02"
              title="Choose a password"
              text="Open the email, set your password, and you’re in. Forgot it later? Reset it from the sign-in page."
            />
            <Step
              n="03"
              title="Check in any time"
              text="On a phone or a computer. The page refreshes itself every minute while it’s open."
            />
          </ol>
        </div>
      </section>

      {/* Privacy */}
      <section className="relative mx-auto grid w-full max-w-6xl gap-10 px-5 py-24 sm:px-8 lg:grid-cols-[1fr_1.2fr] lg:items-center">
        <div className="flex flex-col gap-4">
          <SectionHeading eyebrow="Private by design" title="Your sites. Only yours." />
          <p className="max-w-md leading-7 text-white/60">
            Your login shows your own company’s sites, nothing else. Access is personal, and every
            sign-in ends after 12 hours.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ['Read-only', 'Nothing you see can be changed by accident.'],
            ['Reviewed first', 'Incident reports appear after a supervisor’s review.'],
            ['Only your sites', 'Each login belongs to one company.'],
            ['Secure sign-in', 'Encrypted connection, and sessions that expire.'],
          ].map(([title, text]) => (
            <div key={title} className="rounded-2xl border border-white/8 bg-white/[0.03] p-5">
              <p className="text-gold flex items-center gap-2 font-semibold">
                <LockIcon className="size-4" />
                {title}
              </p>
              <p className="mt-1.5 text-sm leading-6 text-white/55">{text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Closing call */}
      <section className="relative mx-auto w-full max-w-6xl px-5 pb-20 sm:px-8">
        <div className="border-gold/20 from-navy relative overflow-hidden rounded-[2rem] border bg-gradient-to-br to-[#0a1628] px-6 py-14 text-center sm:px-12">
          <div className="bg-gold/15 pointer-events-none absolute -top-24 left-1/2 size-72 -translate-x-1/2 rounded-full blur-3xl" />
          <h2 className="relative text-3xl font-bold tracking-tight sm:text-4xl">
            Peace of mind, one sign-in away.
          </h2>
          <p className="relative mx-auto mt-3 max-w-lg text-white/60">
            Already invited? Sign in. Need access for someone at your company? Contact your Deltacon
            account manager.
          </p>
          <Link
            href="/login"
            className="bg-gold text-ink relative mt-8 inline-flex items-center gap-2 rounded-full px-7 py-3.5 font-semibold transition-transform hover:-translate-y-0.5"
          >
            Sign in
            <ArrowIcon className="size-4" />
          </Link>
        </div>
      </section>

      <footer className="relative mx-auto flex w-full max-w-6xl flex-col items-center gap-2 px-5 pb-10 text-center text-xs text-white/35 sm:px-8">
        <Image src="/logo.png" alt="" width={20} height={25} className="h-6 w-auto opacity-60" />
        <p>{COMPANY_NAME} · Client portal</p>
        <LegalLinks />
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** Navy glow, a faint grid and a slow radar sweep behind the hero. */
function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
      <div className="absolute -top-40 left-1/2 h-[42rem] w-[70rem] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(16,33,58,0.95),transparent)]" />
      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.04)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.04)_1px,transparent_1px)] [mask-image:radial-gradient(ellipse_at_top,black_20%,transparent_70%)] bg-[size:56px_56px]" />
      <div className="absolute top-24 right-[-12rem] size-[46rem] rounded-full border border-white/5 max-lg:hidden">
        <div className="absolute inset-[18%] rounded-full border border-white/5" />
        <div className="absolute inset-[36%] rounded-full border border-white/5" />
        <div className="animate-sweep absolute inset-0 rounded-full bg-[conic-gradient(from_0deg,rgba(214,181,98,0.16),transparent_22%)]" />
      </div>
    </div>
  );
}

/** A drawing of the portal (sample content, not real data). */
function Preview() {
  return (
    <div
      className="animate-rise relative mx-auto w-full max-w-md [animation-delay:200ms]"
      aria-hidden
    >
      <div className="animate-float rounded-[1.75rem] border border-white/10 bg-[#0c1a2e]/90 p-5 shadow-[0_40px_120px_-30px_rgba(0,0,0,0.9)] backdrop-blur">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold tracking-[0.2em] text-white/45 uppercase">
            Right now
          </p>
          <span className="flex items-center gap-1.5 rounded-full bg-emerald-400/10 px-2.5 py-1 text-xs font-semibold text-emerald-300">
            <LiveDot tone="green" />
            On duty
          </span>
        </div>
        <p className="mt-3 text-xl font-semibold">Main entrance</p>
        <p className="text-sm text-white/45">2 officers on duty</p>

        <div className="mt-5 flex flex-col gap-2.5">
          <PreviewShift time="06:00 – 14:00" state="Finished" tone="done" />
          <PreviewShift time="14:00 – 22:00" state="On duty" tone="live" />
          <PreviewShift time="22:00 – 06:00" state="Later today" tone="later" />
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl bg-white/[0.04] p-3.5">
            <p className="text-xs text-white/45">Incident reports</p>
            <p className="mt-1 text-2xl font-semibold">
              1 <span className="text-sm font-normal text-white/40">· 30 days</span>
            </p>
          </div>
          <div className="rounded-2xl bg-white/[0.04] p-3.5">
            <p className="text-xs text-white/45">Activity entries</p>
            <p className="mt-1 text-2xl font-semibold">
              48 <span className="text-sm font-normal text-white/40">· 7 days</span>
            </p>
          </div>
        </div>
      </div>

      {/* Floating notes */}
      <div className="animate-float-slow absolute -top-12 left-6 rounded-2xl border border-white/10 bg-[#10213a]/95 px-4 py-3 shadow-xl max-sm:hidden">
        <p className="flex items-center gap-2 text-sm font-medium">
          <CheckIcon className="size-4 text-emerald-300" />
          Patrol completed
        </p>
        <p className="mt-0.5 text-xs text-white/45">All doors secure</p>
      </div>
      <div className="animate-float-slow absolute -right-5 -bottom-6 rounded-2xl border border-white/10 bg-[#10213a]/95 px-4 py-3 shadow-xl [animation-delay:-3s] max-sm:hidden">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ClockIcon className="text-gold size-4" />
          Shift started on time
        </p>
        <p className="mt-0.5 text-xs text-white/45">Updated every minute</p>
      </div>
    </div>
  );
}

function PreviewShift({
  time,
  state,
  tone,
}: {
  time: string;
  state: string;
  tone: 'done' | 'live' | 'later';
}) {
  const styles = {
    done: 'bg-white/[0.03] text-white/40',
    live: 'border border-gold/30 bg-gold/[0.07] text-white',
    later: 'bg-white/[0.03] text-white/60',
  }[tone];
  return (
    <div className={`flex items-center gap-3 rounded-2xl px-3.5 py-3 ${styles}`}>
      <span
        className={`size-2 rounded-full ${tone === 'live' ? 'bg-gold animate-pulse' : tone === 'done' ? 'bg-white/25' : 'bg-white/45'}`}
      />
      <span className="flex-1 text-sm font-medium tabular-nums">{time}</span>
      <span className={`text-xs ${tone === 'live' ? 'text-gold font-semibold' : ''}`}>{state}</span>
    </div>
  );
}

function SectionHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-gold text-xs font-semibold tracking-[0.25em] uppercase">{eyebrow}</p>
      <h2 className="max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">{title}</h2>
    </div>
  );
}

function Feature({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="group hover:border-gold/30 rounded-3xl border border-white/8 bg-white/[0.03] p-6 transition-colors">
      <div className="bg-gold/10 text-gold ring-gold/20 flex size-11 items-center justify-center rounded-2xl ring-1 transition-transform group-hover:-translate-y-0.5">
        {icon}
      </div>
      <p className="mt-5 text-lg font-semibold">{title}</p>
      <p className="mt-2 text-sm leading-6 text-white/55">{text}</p>
    </div>
  );
}

function Step({ n, title, text }: { n: string; title: string; text: string }) {
  return (
    <li className="flex flex-col gap-3">
      <span className="from-gold bg-gradient-to-b to-transparent bg-clip-text text-5xl font-bold text-transparent tabular-nums">
        {n}
      </span>
      <div className="from-gold/60 h-px w-16 bg-gradient-to-r to-transparent" />
      <p className="text-lg font-semibold">{title}</p>
      <p className="text-sm leading-6 text-white/55">{text}</p>
    </li>
  );
}

function LiveDot({ tone = 'gold' }: { tone?: 'gold' | 'green' }) {
  const color = tone === 'gold' ? 'bg-gold' : 'bg-emerald-400';
  return (
    <span className="relative flex size-2">
      <span className={`absolute inset-0 animate-ping rounded-full opacity-60 ${color}`} />
      <span className={`relative size-2 rounded-full ${color}`} />
    </span>
  );
}

// Icons (stroke, 24 px grid)
function Svg({ className = 'size-5', children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  );
}
function ArrowIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Svg>
  );
}
function CheckIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Svg>
  );
}
function ShieldIcon() {
  return (
    <Svg>
      <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2 2 4-4" />
    </Svg>
  );
}
function ClockIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Svg>
  );
}
function ReportIcon() {
  return (
    <Svg>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5M10 13h6M10 17h4" />
    </Svg>
  );
}
function ListIcon() {
  return (
    <Svg>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" />
      <circle cx="4.5" cy="12" r="1" />
      <circle cx="4.5" cy="18" r="1" />
    </Svg>
  );
}
function LockIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" />
    </Svg>
  );
}
