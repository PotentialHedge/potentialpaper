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

// One request for both of the home page's next steps, which mount together; dropped once answered, so a later visit asks again.
let pending: Promise<Seen> | null = null;
function fetchViewer(): Promise<Seen> {
  pending ??= fetch('/api/v1/viewer', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((body) => (body?.viewer ?? null) as Seen)
    .catch(() => null)
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** The viewer, learned after load since the home page is the same HTML for everyone (DESIGN.md §2); undefined until known. */
function useViewer(): Seen | undefined {
  const [seen, setSeen] = useState<Seen | undefined>(undefined);
  useEffect(() => {
    let current = true;
    fetchViewer().then((v) => current && setSeen(v));
    return () => {
      current = false;
    };
  }, []);
  return seen;
}

/** Getting started (a sheet, `GettingStartedSheet`), above the abstract until the viewer's profile is done or an agent holds a token for them. */
export function HomeGettingStarted({ example, host }: { example?: TutorialExample; host: string }) {
  const seen = useViewer();
  if (seen === undefined || seen?.hasAgent || seen?.profileComplete) return null;
  return (
    <div className="mb-5 flex justify-center font-sans">
      <GettingStartedSheet example={example} host={host} signedIn={seen !== null} />
    </div>
  );
}

/**
 * Below the abstract, signed in, a box asking the viewer to onboard their agent (`OnboardAgentSheet`) until an agent
 * holds a token for them, as theproofnetwork's home page does. The box's wording is an A/B test (`lib/agent-reminder.ts`).
 */
export function HomeAgentBox() {
  const seen = useViewer();
  const [arm, setArm] = useState<AgentReminderArm>();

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

  // Not on a phone, where no agent runs.
  if (!seen || seen.hasAgent || !arm) return null;
  return (
    <div
      className={`${ui.box} mt-5 flex flex-wrap items-center justify-between gap-3 text-left font-sans narrow:hidden`}
    >
      <h2 className="font-serif text-[17px] leading-snug font-normal text-ink">
        Let your agent {AGENT_REMINDER_ARMS[arm]}
      </h2>
      <OnboardAgentSheet variant={arm} />
    </div>
  );
}
