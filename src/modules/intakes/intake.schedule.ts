/** Pure scheduling rules for intakes (no I/O), shared by the service and its tests. */

export interface Window {
  startsAt: Date;
  endsAt: Date;
}

/** Two show windows overlap when each starts before the other ends (touching end-to-start is allowed). */
export const overlaps = (a: Window, b: Window): boolean => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

/** The window live at `now` (start inclusive, end exclusive), if any. */
export const activeAt = <T extends Window>(items: readonly T[], now: Date): T | undefined =>
  items.find((item) => item.startsAt <= now && now < item.endsAt);

export type Status = 'scheduled' | 'live' | 'ended';

export const statusAt = (item: Window, now: Date): Status =>
  now < item.startsAt ? 'scheduled' : now < item.endsAt ? 'live' : 'ended';
