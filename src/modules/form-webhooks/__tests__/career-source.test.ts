import { describe, expect, it } from 'vitest';

import { publicUrl } from '@/services/storage/storage.js';

import { careerSource } from '../form-webhook.sources.js';

const base = {
  _id: '65f000000000000000000001',
  fullName: 'Jane Doe',
  email: 'jane@example.com',
  phone: '+44 7700 900123',
  agreedToTerms: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
};

const cvOf = (doc: Parameters<typeof careerSource>[0]) =>
  careerSource(doc).fields.find((f) => f.key === 'cvUrl')?.value;

describe('careerSource CV', () => {
  it('sends an uploaded CV file as its absolute link in cvUrl', () => {
    const doc = { ...base, attachment: { url: '/uploads/forms/cv.pdf', name: 'My CV.pdf' } };
    expect(cvOf(doc)).toBe(publicUrl('/uploads/forms/cv.pdf'));
    expect(careerSource(doc).meta.attachmentName).toBe('My CV.pdf');
  });

  it('keeps a shared CV link as is', () => {
    expect(cvOf({ ...base, cvUrl: 'https://drive.google.com/file/abc' })).toBe(
      'https://drive.google.com/file/abc',
    );
  });

  it('is empty when no CV was given', () => {
    expect(cvOf(base)).toBe('');
  });
});
