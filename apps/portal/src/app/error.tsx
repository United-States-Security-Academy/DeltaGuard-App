'use client';

// Any unexpected error on a page. Shows nothing about the error itself (no
// message, stack, SQL or data): only the digest, which matches the server log
// entry so staff can quote it.
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="panel w-full max-w-md p-7 text-center">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="text-muted mt-2 text-sm">
          The page couldn’t be loaded. Try again; if it keeps happening, contact Deltacon Security
          {error.digest ? (
            <>
              {' '}
              and quote reference <code className="font-mono">{error.digest}</code>
            </>
          ) : null}
          .
        </p>
        <button
          type="button"
          onClick={reset}
          className="bg-ink dark:bg-gold dark:text-ink mt-5 rounded-full px-4 py-2 text-sm font-medium text-white"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
