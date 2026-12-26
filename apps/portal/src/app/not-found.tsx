import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="panel w-full max-w-md p-7 text-center">
        <h1 className="text-xl font-semibold">Not found</h1>
        <p className="text-muted mt-2 text-sm">
          This page doesn’t exist, or it isn’t available to you.
        </p>
        <Link href="/" className="text-accent-ink mt-5 inline-block text-sm font-medium underline">
          Back to your sites
        </Link>
      </div>
    </main>
  );
}
