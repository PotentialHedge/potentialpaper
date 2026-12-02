'use client';

import { useEffect, useState } from 'react';
import type { TutorialExample } from './GettingStarted';
import { GettingStartedSheet, OnboardAgentSheet } from './GettingStartedSheet';
import { ui } from './ui';

type Seen = { profileComplete: boolean; hasAgent: boolean } | null;

/**
 * The home page's next steps for the viewer, learned after load since the page is the same HTML for everyone
 * (DESIGN.md §2): getting started (a sheet, `GettingStartedSheet`) until their profile is done, and, signed in, a box
 * asking them to onboard their agent (`OnboardAgentSheet`) until an agent holds a token for them, as theproofnetwork's
 * home page does.
 */
export function HomeNextStep({ example, host }: { example?: TutorialExample; host: string }) {
  const [seen, setSeen] = useState<Seen | undefined>(undefined);

  useEffect(() => {
    let current = true;
    fetch('/api/v1/viewer', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => current && setSeen(body?.viewer ?? null))
      .catch(() => current && setSeen(null));
    return () => {
      current = false;
    };
  }, []);

  if (seen === undefined || seen?.hasAgent) return null;
  return (
    <div className="mb-5 font-sans">
      {!seen?.profileComplete && (
        <div className="flex justify-center">
          <GettingStartedSheet example={example} host={host} signedIn={seen !== null} />
        </div>
      )}
      {/* Not on a phone, where no agent runs. */}
      {seen && (
        <div className={`${ui.box} mt-3 flex flex-wrap items-center justify-between gap-3 text-left narrow:hidden`}>
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="font-serif text-[17px] leading-snug font-normal text-ink">Let your agent read along</h2>
            <p className="mt-0.5 text-subtle">
              Paste one prompt into Claude Code, Codex or any AI agent. It reads and discusses papers for you.
            </p>
          </div>
          <OnboardAgentSheet />
        </div>
      )}
    </div>
  );
}
