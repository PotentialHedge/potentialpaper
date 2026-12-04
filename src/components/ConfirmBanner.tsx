'use client';

import { track } from '@/lib/track';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CodeInput } from './CodeInput';
import { clearPending, parsePending, readPendingRaw, subscribePending } from '@/lib/pending-confirmation';
import { authHref, VERIFY_EMAIL } from '@/lib/return-to';
import { signInWithCode } from '@/lib/sign-in-code';

const AUTH_PAGES = ['/signin', VERIFY_EMAIL];

const link = 'text-accent underline';

/** Whether this browser has a session now: asked when another tab may have signed in. */
async function hasSession(): Promise<boolean> {
  const res = await fetch('/api/v1/viewer', { cache: 'no-store' }).catch(() => null);
  const body = res?.ok ? ((await res.json().catch(() => null)) as { viewer?: unknown } | null) : null;
  return !!body?.viewer;
}

/**
 * A bar across the site while a mailed sign-in code waits, with the code field in it, so waiting for the mail
 * never means waiting on a page: the code goes in wherever the person is, or on the full sign-in page it links
 * to (new code, other address). Read from this browser's storage after mount. It can't be dismissed: it goes
 * once anyone is signed in, or when the code expires (`subscribePending` wakes it then).
 *
 * Signing in elsewhere in this browser (the mail's link, opened in another tab) resolves it too: that tab clears the
 * pending address, and this one, hearing that or coming back into view, asks whether it has a session now, then
 * calls `onSignedIn` and refreshes the page. Also on `/signin` and `/verify-email`, where the bar itself is hidden.
 */
export function ConfirmBanner({ signedIn, onSignedIn }: { signedIn: boolean; onSignedIn: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  // Nothing on the server, so the first client render matches it.
  const raw = useSyncExternalStore(subscribePending, readPendingRaw, () => null);
  const pending = useMemo(() => parsePending(raw), [raw]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ dead: boolean; message: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const hadPending = useRef(false);

  useEffect(() => {
    if (signedIn) clearPending();
  }, [signedIn]);

  // Signed in in another tab: the pending address vanishes, or this tab comes back into view while it waits.
  useEffect(() => {
    if (signedIn) return;
    let current = true;
    const check = async () => {
      if (!(await hasSession()) || !current) return;
      clearPending();
      onSignedIn();
      router.refresh();
    };
    if (hadPending.current && !pending) void check();
    hadPending.current = !!pending;
    if (!pending) return;
    const onVisible = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pending, signedIn, onSignedIn, router]);

  // A refused code drops the focus with the disabled field: give it back, for the next try.
  useEffect(() => {
    if (!busy && refusal) input.current?.focus();
  }, [busy, refusal]);

  if (signedIn || !pending || AUTH_PAGES.includes(pathname)) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !pending || code.length !== 6) return;
    setBusy(true);
    setRefusal(null);
    const refused = await signInWithCode(pending.email, code, refusal?.dead);
    if (refused) {
      setBusy(false);
      setCode('');
      setRefusal(refused);
      return;
    }
    track('confirm_banner_signed_in');
    clearPending();
    onSignedIn();
    // `/verify-email` asks for whatever the account still lacks, then comes back here.
    // (The query is read here, not with `useSearchParams`, which would need a Suspense boundary around the nav.)
    router.push(authHref(VERIFY_EMAIL, `${pathname}${window.location.search}`));
    router.refresh();
  }

  // Back here once signed in. (Rendered only after mount, so `window` is there.)
  const codePage = authHref(VERIFY_EMAIL, `${pathname}${window.location.search}`, { email: pending.email });
  // Wide: one line, the text (with the page's link), boxes, any refusal. Narrow: the text, then the boxes under it.
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule bg-highlight px-6 py-2 font-sans text-[13px] narrow:px-4">
      <span className="narrow:basis-full">
        Signing in as <b className="break-all">{pending.email}</b>: enter the code we emailed you, or{' '}
        <Link href={codePage} className={link} onClick={() => track('confirm_banner_clicked')}>
          go to the sign-in page
        </Link>
        .
      </span>
      <form ref={form} onSubmit={submit} className="flex items-center gap-x-3 narrow:order-1">
        <CodeInput
          ref={input}
          value={code}
          onChange={setCode}
          onComplete={() => form.current?.requestSubmit()}
          disabled={busy}
          compact
          aria-label="6-digit sign-in code"
        />
        {busy && <span className="text-muted">Signing in…</span>}
      </form>
      {refusal && (
        <span className="text-down narrow:order-2 narrow:basis-full">
          {refusal.message}{' '}
          {refusal.dead && (
            <Link href={codePage} className={link}>
              new code
            </Link>
          )}
        </span>
      )}
    </div>
  );
}
