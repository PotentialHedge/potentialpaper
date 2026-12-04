'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CodeEntry } from '@/components/CodeEntry';
import { ui } from '@/components/ui';
import { authClient } from '@/lib/auth-client';
import { clearPending, rememberPending } from '@/lib/pending-confirmation';
import { authHref, browseHref, VERIFY_EMAIL } from '@/lib/return-to';

const field =
  'w-full border border-rule-strong bg-white p-[7px] font-sans text-[15px] leading-[normal] text-ink narrow:text-base';

/** How long "Keep browsing" waits before it shows: a mail that comes quickly needs no way out. */
const BROWSE_AFTER_MS = 5000;

/**
 * The code from a sign-in or confirmation mail, typed where the person already is. It signs in (and makes the
 * account, for an address with none); the page then re-renders signed in and asks for whatever the account still
 * lacks (`Finish`). The link in the same mail does the same from any browser, and opened in this one it resolves
 * this page too (`ConfirmBanner`'s watch on the pending address).
 *
 * After a few seconds, "Keep browsing" goes back to the page the person came from while the mail is on its way; the
 * bar across the site keeps the code field (`ConfirmBanner`).
 */
export function CodeForm({ initialEmail, next, resent }: { initialEmail: string; next: string; resent: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState(initialEmail);
  const [canLeave, setCanLeave] = useState(false);

  useEffect(() => {
    if (initialEmail) rememberPending({ email: initialEmail, next });
  }, [initialEmail, next]);

  useEffect(() => {
    const t = setTimeout(() => setCanLeave(true), BROWSE_AFTER_MS);
    return () => clearTimeout(t);
  }, []);

  /** A new mail with a new code and link: the sign-in link's, which also makes an account for a new address. */
  async function resend(): Promise<string | null> {
    const address = email.trim();
    const continueTo = authHref(VERIFY_EMAIL, next);
    const { error } = await authClient.signIn.magicLink({
      email: address,
      callbackURL: continueTo,
      newUserCallbackURL: continueTo,
      errorCallbackURL: continueTo,
    });
    if (error) {
      return error.status === 429
        ? 'Too many mails to this address. Try again later.'
        : (error.message ?? 'Could not send a new code.');
    }
    rememberPending({ email: address, next });
    return null;
  }

  return (
    <>
      <p className="my-4">
        {initialEmail ? (
          <>
            We sent a 6-digit code and a link to <b className="break-all">{initialEmail}</b>. Enter the code here, or
            open the link. No account yet? Either one makes it.
          </>
        ) : (
          <>Enter your email and the 6-digit code from the mail.</>
        )}
      </p>
      {!initialEmail && (
        <label className="mt-2.5 block font-sans text-[13px] text-muted">
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            className={field}
          />
        </label>
      )}
      <div className="mt-2.5 text-center font-sans text-[13px] text-muted">Code</div>
      <CodeEntry
        email={email.trim()}
        onConfirmed={() => {
          clearPending();
          router.refresh();
        }}
        resend={resend}
        autoFocus={!!initialEmail}
        initialNote={resent ? 'We sent you a new code.' : null}
        footer={
          <>
            Wrong address?{' '}
            <Link href={authHref('/signin', next)} onClick={clearPending}>
              Start again
            </Link>
            .
          </>
        }
      />
      {canLeave && (
        <>
          <Link href={browseHref(next)} className={ui.btn({ ghost: true })}>
            Keep browsing
          </Link>
          <p className={`${ui.fine} mb-3 text-center`}>
            A bar at the top of every page keeps the code field until you sign in.
          </p>
        </>
      )}
    </>
  );
}
