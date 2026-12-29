import { describe, expect, it } from 'vitest';

import { activeAt, overlaps, statusAt } from '../intake.schedule.js';
import { intakeSchemas, youtubeIdFrom } from '../intake.schema.js';

const d = (s: string) => new Date(s);
const w = (a: string, b: string) => ({ startsAt: d(a), endsAt: d(b) });

describe('intake schedule', () => {
  it('detects overlapping windows but allows back-to-back ones', () => {
    expect(overlaps(w('2027-01-01', '2027-01-10'), w('2027-01-09', '2027-01-20'))).toBe(true);
    expect(overlaps(w('2027-01-01', '2027-01-10'), w('2027-01-02', '2027-01-03'))).toBe(true);
    expect(overlaps(w('2027-01-01', '2027-01-10'), w('2027-01-10', '2027-01-20'))).toBe(false);
  });

  it('picks the live intake (start inclusive, end exclusive) and reports status', () => {
    const first = w('2027-01-01', '2027-01-10');
    const items = [first, w('2027-01-10', '2027-02-01')];
    expect(activeAt(items, d('2026-12-31'))).toBeUndefined();
    expect(activeAt(items, d('2027-01-01'))).toBe(items[0]);
    expect(activeAt(items, d('2027-01-10'))).toBe(items[1]);
    expect(activeAt(items, d('2027-02-01'))).toBeUndefined();
    expect(statusAt(first, d('2026-12-31'))).toBe('scheduled');
    expect(statusAt(first, d('2027-01-05'))).toBe('live');
    expect(statusAt(first, d('2027-01-10'))).toBe('ended');
  });
});

describe('intake validation', () => {
  it('reads the id from any YouTube link', () => {
    expect(youtubeIdFrom('2P9FzVT_Dw4')).toBe('2P9FzVT_Dw4');
    expect(youtubeIdFrom('https://www.youtube.com/shorts/2P9FzVT_Dw4')).toBe('2P9FzVT_Dw4');
    expect(youtubeIdFrom('https://youtu.be/2P9FzVT_Dw4?si=x')).toBe('2P9FzVT_Dw4');
    expect(youtubeIdFrom('https://www.youtube.com/watch?v=2P9FzVT_Dw4&t=3')).toBe('2P9FzVT_Dw4');
    expect(youtubeIdFrom('https://example.com/video')).toBeUndefined();
  });

  const base = { title: 'January 2027 intake', poster: '/images/home/january-2027-intake.webp' };

  it('needs a video and an end after the start', () => {
    const body = intakeSchemas.create.body;
    expect(body.safeParse({ ...base, startsAt: '2027-01-01', endsAt: '2027-01-10' }).success).toBe(false);
    expect(
      body.safeParse({ ...base, youtubeId: 'https://youtu.be/2P9FzVT_Dw4', startsAt: '2027-01-10', endsAt: '2027-01-01' })
        .success,
    ).toBe(false);
    const ok = body.safeParse({ ...base, youtubeId: 'https://youtu.be/2P9FzVT_Dw4', startsAt: '2027-01-01', endsAt: '2027-01-10' });
    expect(ok.success && ok.data.youtubeId).toBe('2P9FzVT_Dw4');
  });
});
