import { describe, expect, it } from 'vitest';

import { countryForNationality, withNationalityCountry } from '../nationalities.js';

describe('countryForNationality', () => {
  it('maps a nationality to its country name', () => {
    expect(countryForNationality('British')).toBe('United Kingdom');
    expect(countryForNationality(' american ')).toBe('United States');
    expect(countryForNationality('Congolese (DRC)')).toBe('Democratic Republic of the Congo');
  });

  it('returns an empty string for unknown or empty values', () => {
    expect(countryForNationality('Martian')).toBe('');
    expect(countryForNationality('')).toBe('');
  });
});

describe('withNationalityCountry', () => {
  it('adds the country right after the nationality', () => {
    const out = withNationalityCountry([
      { key: 'fullName', label: 'Full name', value: 'Jane' },
      { key: 'nationality', label: 'Nationality', value: 'Indian', type: 'select' },
      { key: 'email', label: 'Email', value: 'jane@example.com' },
    ]);
    expect(out.map((a) => a.key)).toEqual(['fullName', 'nationality', 'country', 'email']);
    expect(out[2]).toMatchObject({ key: 'country', label: 'Country', value: 'India' });
  });

  it('replaces a country sent by the browser with the one derived from the nationality', () => {
    const out = withNationalityCountry([
      { key: 'country', label: 'Country', value: 'Nowhere' },
      { key: 'nationality', label: 'Nationality', value: 'Dutch' },
    ]);
    expect(out).toEqual([
      { key: 'nationality', label: 'Nationality', value: 'Dutch' },
      { key: 'country', label: 'Country', value: 'Netherlands', type: 'text' },
    ]);
  });

  it('leaves answers unchanged without a known nationality', () => {
    const answers = [{ key: 'country', label: 'Country', value: 'India' }];
    expect(withNationalityCountry(answers)).toBe(answers);
    const unknown = [{ key: 'nationality', label: 'Nationality', value: 'Martian' }];
    expect(withNationalityCountry(unknown)).toBe(unknown);
  });
});
