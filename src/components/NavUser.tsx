'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { NAV_ITEMS, pluginNavItems } from '@/lib/nav';
import { arrangePanels } from '@/lib/panels';
import { usePlugins } from '@/lib/plugins/client';
import { usePending } from '@/lib/pending-confirmation';
import { authHref, VERIFY_EMAIL } from '@/lib/return-to';
import { noteSignedIn, useSetting } from '@/lib/settings/client';
import { ConfirmBanner } from './ConfirmBanner';
import { SettingsImport } from './SettingsImport';
import { track } from '@/lib/track';

const signInClicked = () => track('signin_prompt_clicked', { target: 'nav' });

interface SeenViewer {
  handle: string;
  isAdmin: boolean;
  profileComplete: boolean;
}

/** To `/signin`, or, while a mailed code waits in this browser, to that sign-in's code page. */
function SignIn() {
  const pathname = usePathname();
  const qs = useSearchParams().toString();
  const here = qs ? `${pathname}?${qs}` : pathname;
  const pending = usePending();
  const href = pending ? authHref(VERIFY_EMAIL, here, { email: pending.email }) : authHref('/signin', here);
  return (
    <Link href={href} onClick={signInClicked}>
      sign in
    </Link>
  );
}

/**
 * The navbar's links (`lib/nav.ts`): the site's and installed plugins', as the reader's `navbar.order` and
 * `navbar.hidden` arrange them. Plugins are known only once fetched, so their links join after load.
 */
function NavLinks({ signedIn }: { signedIn: boolean }) {
  const order = useSetting<string[] | undefined>('navbar.order') ?? [];
  const hidden = useSetting<string[] | undefined>('navbar.hidden') ?? [];
  const { plugins } = usePlugins(null);
  const items = [...NAV_ITEMS.filter((i) => signedIn || !i.signedIn), ...pluginNavItems(plugins)];
  const byId = new Map(items.map((i) => [i.id, i]));
  const shown = arrangePanels(
    items.map((i) => i.id),
    hidden.filter((id) => !byId.get(id)?.locked),
    order,
  );
  return shown.map((id) => (
    <Link key={id} href={byId.get(id)!.href}>
      {byId.get(id)!.title}
    </Link>
  ));
}

/**
 * The navbar's viewer, filled in after load: the page itself stays the same HTML for every reader, so
 * that the edge can cache it (DESIGN.md §2). Refetched on navigation, since signing in or out happens
 * without a full page load.
 */
export function NavUser() {
  const pathname = usePathname();
  const [viewer, setViewer] = useState<SeenViewer | null | undefined>(undefined);
  // Bumped when a sign-in happens without a navigation (a code in the bar, a link opened in another tab).
  const [signIns, setSignIns] = useState(0);
  const signedInHere = useCallback(() => setSignIns((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    fetch('/api/v1/viewer', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!current) return;
        setViewer(body?.viewer ?? null);
        // Signing in or out changes whose settings.json applies.
        noteSignedIn(!!body?.viewer);
      })
      .catch(() => {
        if (current) setViewer(null);
      });
    return () => {
      current = false;
    };
  }, [pathname, signIns]);

  return (
    <>
      <nav aria-label="Main navigation" className="flex flex-wrap items-baseline gap-x-4.5 gap-y-1 text-sm">
        {viewer ? (
          viewer.profileComplete ? (
            <>
              <NavLinks signedIn />
              <Link href="/profile">@{viewer.handle}</Link>
            </>
          ) : (
            <Link href={authHref(VERIFY_EMAIL, pathname)}>finish your profile</Link>
          )
        ) : viewer === null ? (
          <>
            <NavLinks signedIn={false} />
            <Suspense
              fallback={
                <Link href="/signin" onClick={signInClicked}>
                  sign in
                </Link>
              }
            >
              <SignIn />
            </Suspense>
          </>
        ) : null}
      </nav>
      {/* Out of the header's row, across the page. */}
      <div className="w-full empty:hidden">
        <ConfirmBanner signedIn={!!viewer} onSignedIn={signedInHere} />
        {viewer && <SettingsImport />}
      </div>
    </>
  );
}
