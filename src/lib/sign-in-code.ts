'use client';

import { authClient } from './auth-client';
import { track } from './track';

/** Why a code was refused: `dead` when no later try with it can work (used up or expired). */
export interface CodeRefusal {
  dead: boolean;
  message: string;
}

/**
 * Sign in with the 6-digit code from a sign-in or confirmation mail (Better Auth's `/sign-in/email-otp`). It
 * does what the mail's link does: signs in, confirming the address, and makes the user if there is none.
 * `null` once signed in. `wasDead`: an earlier try was refused as dead, since Better Auth then forgets the code
 * and a later guess, even the right one, reads as merely wrong.
 */
export async function signInWithCode(email: string, otp: string, wasDead = false): Promise<CodeRefusal | null> {
  const { error } = await authClient.signIn.emailOtp({ email, otp });
  if (!error) {
    track('code_confirmed');
    return null;
  }
  track('code_failed', { reason: error.code ?? String(error.status) });
  const dead = wasDead || error.code === 'TOO_MANY_ATTEMPTS' || error.code === 'OTP_EXPIRED';
  return {
    dead,
    message: dead
      ? 'That code no longer works. Send a new one.'
      : error.code === 'INVALID_OTP'
        ? 'That code is not right. Check the newest mail.'
        : (error.message ?? 'Could not sign in.'),
  };
}
