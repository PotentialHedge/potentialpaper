'use client';

import { useEffect, useState } from 'react';
import {
  AGENT_REMINDER_ARMS,
  agentReminderArm,
  convertedAgentReminderArm,
  type AgentReminderArm,
} from '@/lib/agent-reminder';
import { track } from '@/lib/track';
import type { TutorialExample } from './GettingStarted';
import { GettingStartedSheet, OnboardAgentSheet } from './GettingStartedSheet';
import { ui } from './ui';

type Seen = { profileComplete: boolean; hasAgent: boolean } | null;

/**
 * The home page's next steps for the viewer, learned after load since the page is the same HTML for everyone
 * (DESIGN.md §2): getting started (a sheet, `GettingStartedSheet`) until their profile is done, and, signed in, a box
 * asking them to onboard their agent (`OnboardAgentSheet`) until an agent holds a token for them, as theproofnetwork's
 * home page does. The box's wording is an A/B test (`lib/agent-reminder.ts`).
 */
export function HomeNextStep({ example, host }: { example?: TutorialExample; host: string }) {
  const [seen, setSeen] = useState<Seen | undefined>(undefined);
  const [arm, setArm] = useState<AgentReminderArm>();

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

  useEffect(() => {
    if (!seen) return;
    if (seen.hasAgent) {
      const converted = convertedAgentReminderArm();
      if (converted) track('agent_reminder_converted', { variant: converted });
      return;
    }
    const chosen = agentReminderArm();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the arm is kept in the browser's storage
    setArm(chosen);
    track('agent_reminder_shown', { variant: chosen });
  }, [seen]);

  if (seen === undefined || seen?.hasAgent) return null;
  return (
    <div className="mt-5 font-sans">
      {!seen?.profileComplete && (
        <div className="flex justify-center">
          <GettingStartedSheet example={example} host={host} signedIn={seen !== null} />
        </div>
      )}
      {/* Not on a phone, where no agent runs. */}
      {seen && arm && (
        <div className={`${ui.box} mt-3 flex flex-wrap items-center justify-between gap-3 text-left narrow:hidden`}>
          <h2 className="font-serif text-[17px] leading-snug font-normal text-ink">
            Let your agent {AGENT_REMINDER_ARMS[arm]}
          </h2>
          <OnboardAgentSheet variant={arm} />
        </div>
      )}
    </div>
  );
}
