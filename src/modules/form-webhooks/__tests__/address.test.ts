import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseAddress, withAddressParts } from '../form-webhook.address.js';
import type { WebhookSource } from '../form-webhook.payload.js';

const meta = {
  submissionId: '1',
  formKey: 'course-application',
  formName: 'Course Application',
  submittedAt: '2026-01-01T00:00:00.000Z',
  pageUrl: '',
  attachmentUrl: '',
  attachmentName: '',
  ip: '',
  userAgent: '',
  source: 'London Language Club website',
};

describe('parseAddress', () => {
  it('splits a full UK address', () => {
    expect(parseAddress('Flat 2, 10 Baker Street, London, Greater London, nw16xe')).toEqual({
      street: 'Flat 2, 10 Baker Street',
      city: 'London',
      state: 'Greater London',
      zip: 'NW1 6XE',
      country: 'United Kingdom',
    });
  });

  it('handles street, city and postcode only', () => {
    expect(parseAddress('12 High St, Manchester M1 1AE, UK')).toMatchObject({
      street: '12 High St',
      city: 'Manchester',
      state: '',
      zip: 'M1 1AE',
      country: 'United Kingdom',
    });
  });

  it('keeps a lone line as the street', () => {
    expect(parseAddress('10 Downing Street')).toMatchObject({ street: '10 Downing Street', city: '' });
  });

  it('returns empty parts for an empty answer', () => {
    expect(parseAddress('  ')).toEqual({ street: '', city: '', state: '', zip: '', country: '' });
  });
});

describe('withAddressParts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('adds the split fields and fills the county from the postcode lookup', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ result: { admin_district: 'Manchester', admin_county: null, region: 'North West' } }),
      })),
    );
    const source: WebhookSource = {
      formKey: 'course-application',
      formName: 'Course Application',
      fields: [{ key: 'address', label: 'Address', value: '12 High St, Manchester, M1 1AE' }],
      meta,
    };
    const out = await withAddressParts(source);
    const value = (key: string) => out.fields.find((f) => f.key === key)?.value;
    expect(value('street')).toBe('12 High St');
    expect(value('city')).toBe('Manchester');
    expect(value('state')).toBe('North West');
    expect(value('zip')).toBe('M1 1AE');
    expect(value('addressCountry')).toBe('United Kingdom');
  });

  it('works from a postcode-only field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ result: { admin_district: 'Tower Hamlets', admin_county: null, region: 'London' } }),
      })),
    );
    const out = await withAddressParts({
      formKey: 'medical-foundation-application',
      formName: 'Medical Foundation Application',
      fields: [{ key: 'postcode', label: 'Postcode', value: 'e1 6an' }],
      meta,
    });
    const value = (key: string) => out.fields.find((f) => f.key === key)?.value;
    expect(value('zip')).toBe('E1 6AN');
    expect(value('city')).toBe('London');
    expect(value('state')).toBe('Greater London');
  });

  it('leaves forms without an address untouched', async () => {
    const source: WebhookSource = {
      formKey: 'free-consultation',
      formName: 'Free Consultation',
      fields: [{ key: 'country', label: 'Country', value: 'India' }],
      meta,
    };
    expect(await withAddressParts(source)).toBe(source);
  });
});
