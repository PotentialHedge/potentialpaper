'use client';

import { track } from '@/lib/track';
import { useState } from 'react';
import { DISMISSED_COOKIE, withDismissed } from '@/lib/announcements';
import { ui } from './ui';

function readCookie(name: string): string | undefined {
  const pair = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return pair && decodeURIComponent(pair.slice(name.length + 1));
}

/**
 * One announcement, with a × that hides it in this browser for good (by id, so a new one shows again). Remembered in a
 * cookie, which the home page reads, so a dismissed one is never drawn at all. `boxed`: in a box, as an HTML one is.
 */
export function DismissAnnouncement({
  id,
  boxed = false,
  children,
}: {
  id: string;
  boxed?: boolean;
  children: React.ReactNode;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      role="note"
      className={
        boxed
          ? `${ui.box} flex items-start gap-x-3 text-ink`
          : 'flex items-baseline gap-x-3 border-b border-rule pb-1 text-[14px] text-subtle'
      }
      onClick={(e) => {
        if ((e.target as Element).closest('a')) track('announcement_clicked', { announcement: id });
      }}
    >
      {children}
      <button
        type="button"
        className={`cursor-pointer font-sans text-muted hover:text-ink ${boxed ? '-mt-1 -mr-1 px-1 text-xl leading-none' : ''}`}
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => {
          const value = withDismissed(readCookie(DISMISSED_COOKIE), id);
          document.cookie = `${DISMISSED_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
          setDismissed(true);
          track('announcement_dismissed', { announcement: id });
        }}
      >
        ×
      </button>
    </div>
  );
}
