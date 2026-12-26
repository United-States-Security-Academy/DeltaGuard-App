import Image from 'next/image';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';

// Building blocks with the Deltacon look (tokens in app/globals.css).

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="panel w-full max-w-sm p-7">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <Link href="/welcome" aria-label="Client portal home">
            <Image src="/logo.png" alt="Deltacon Security" width={64} height={80} priority />
          </Link>
          <p className="text-muted text-xs font-semibold tracking-wider uppercase">Client portal</p>
          <h1 className="text-xl font-semibold">{title}</h1>
        </div>
        {children}
      </div>
    </main>
  );
}

export function Field({
  label,
  error,
  ...props
}: ComponentProps<'input'> & { label: string; error?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <input
        className="border-line bg-surface placeholder:text-muted focus:border-gold focus:ring-gold/30 rounded-xl border px-3 py-2 transition-shadow outline-none focus:ring-2 aria-invalid:border-red-500"
        aria-invalid={error ? true : undefined}
        {...props}
      />
      {error ? <span className="text-red-600 dark:text-red-400">{error}</span> : null}
    </label>
  );
}

export function Button({ className = '', ...props }: ComponentProps<'button'>) {
  return (
    <button
      className={`bg-ink hover:bg-navy focus-visible:ring-gold/60 dark:bg-gold dark:text-ink dark:hover:bg-gold/85 rounded-full px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      {...props}
    />
  );
}

export function FormMessage({ state }: { state: { ok: boolean; message: string } | null }) {
  if (!state?.message) return null;
  return (
    <p
      role={state.ok ? 'status' : 'alert'}
      className={`text-sm ${state.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}
    >
      {state.message}
    </p>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="panel p-5 sm:p-6">
      {title ? <h2 className="mb-4 text-lg font-semibold">{title}</h2> : null}
      {children}
    </section>
  );
}

const badgeTones = {
  neutral: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  good: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  warn: 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  bad: 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-300',
} as const;
export type BadgeTone = keyof typeof badgeTones;

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${badgeTones[tone]}`}
    >
      {children}
    </span>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <p className="text-red-600 dark:text-red-400">{children}</p>;
}
