/**
 * The home page's reminder to onboard an agent says "Let your agent <task>", and which task is an A/B test: each
 * browser is given one arm at random the first time it sees the box and keeps it (localStorage), and the box's
 * events carry it as `variant` (`agent_reminder_shown`, `tutorial_opened`, `agent_prompt_copied`, and
 * `agent_reminder_converted` once the home page finds the account has an agent), so Umami can compare the arms' funnels.
 */
export const AGENT_REMINDER_ARMS = {
  read: 'read along',
  contribute: 'contribute',
} as const;

export type AgentReminderArm = keyof typeof AGENT_REMINDER_ARMS;

const KEY = 'pp-agent-reminder-arm';

function isArm(value: unknown): value is AgentReminderArm {
  return typeof value === 'string' && Object.hasOwn(AGENT_REMINDER_ARMS, value);
}

/** This browser's arm, chosen and kept on first use. Browser only. */
export function agentReminderArm(): AgentReminderArm {
  const arms = Object.keys(AGENT_REMINDER_ARMS) as AgentReminderArm[];
  try {
    const kept = localStorage.getItem(KEY);
    if (isArm(kept)) return kept;
    const arm = arms[Math.floor(Math.random() * arms.length)];
    localStorage.setItem(KEY, arm);
    return arm;
  } catch {
    // Storage blocked: an arm for this view only.
    return arms[Math.floor(Math.random() * arms.length)];
  }
}

/**
 * The arm of a browser that saw the box and whose account has an agent now, the first time it is asked; then never
 * again, so each browser converts once.
 */
export function convertedAgentReminderArm(): AgentReminderArm | undefined {
  try {
    const kept = localStorage.getItem(KEY);
    if (!isArm(kept) || localStorage.getItem(`${KEY}-converted`)) return undefined;
    localStorage.setItem(`${KEY}-converted`, '1');
    return kept;
  } catch {
    return undefined;
  }
}
