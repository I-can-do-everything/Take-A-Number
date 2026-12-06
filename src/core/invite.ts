export type InviteState = 'open' | 'accepted' | 'expired';

/**
 * An invite is claimed once and never reopens. Expiry is inclusive of the
 * stated moment, so a link that reads "expires at" is already dead at it.
 */
export function inviteState(
  invite: { acceptedAt: number | null; expiresAt: number },
  now: number,
): InviteState {
  if (invite.acceptedAt !== null) return 'accepted';
  if (invite.expiresAt <= now) return 'expired';
  return 'open';
}

export function inviteRefusal(state: InviteState): string {
  if (state === 'accepted') return 'This invite has already been used.';
  if (state === 'expired') return 'This invite has expired. Ask for a new one.';
  return 'This invite link is not valid.';
}
