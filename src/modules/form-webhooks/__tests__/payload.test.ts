import { describe, expect, it } from 'vitest';

import {
  type WebhookSource,
  buildPayload,
  fillTemplate,
  setPath,
  toFormEncoded,
} from '../form-webhook.payload.js';

const source: WebhookSource = {
  formKey: 'course-application',
  formName: 'Course Application',
  fields: [
    { key: 'fullName', label: 'Full Name', value: 'Jane Doe' },
    { key: 'email', label: 'Email', value: 'JANE@Example.com' },
    { key: 'age', label: 'Age', value: '1,024' },
    { key: 'consent', label: 'Consent', value: 'Yes' },
    { key: 'address', label: 'Address', value: '' },
  ],
  meta: {
    submissionId: 'abc',
    formKey: 'course-application',
    formName: 'Course Application',
    submittedAt: '2026-01-01T00:00:00.000Z',
    pageUrl: 'https://example.com/apply',
    attachmentUrl: '',
    attachmentName: '',
    ip: '',
    userAgent: '',
    source: 'LLC',
  },
};

describe('buildPayload: all fields', () => {
  it('sends every answer by key, with submission details', () => {
    const body = buildPayload({ mode: 'all', keyStyle: 'key', includeMeta: true }, source);
    expect(body.fullName).toBe('Jane Doe');
    expect(body.formKey).toBe('course-application');
    expect(body.pageUrl).toBe('https://example.com/apply');
  });

  it('uses labels as keys and can leave the details out', () => {
    const body = buildPayload({ mode: 'all', keyStyle: 'label', includeMeta: false }, source);
    expect(body['Full Name']).toBe('Jane Doe');
    expect(body).not.toHaveProperty('formKey');
  });
});

describe('buildPayload: custom mapping', () => {
  it('maps chosen fields to custom, nested keys with transforms', () => {
    const body = buildPayload(
      {
        mode: 'custom',
        mappings: [
          { source: 'field:fullName', target: 'contact.name' },
          { source: 'field:email', target: 'contact.email', transform: 'lowercase' },
          { source: 'field:age', target: 'age', transform: 'number' },
          { source: 'field:consent', target: 'optIn', transform: 'boolean' },
          { source: 'meta:submittedAt', target: 'created_at' },
          { source: 'template', target: 'tags', value: 'website,{{meta.formKey}}' },
          { source: 'field:fullName', target: 'skipped', enabled: false },
        ],
      },
      source,
    );
    expect(body).toEqual({
      contact: { name: 'Jane Doe', email: 'jane@example.com' },
      age: 1024,
      optIn: true,
      created_at: '2026-01-01T00:00:00.000Z',
      tags: 'website,course-application',
    });
  });

  it('uses the fallback for empty values, and skipEmpty drops empty keys', () => {
    const withFallback = buildPayload(
      { mode: 'custom', mappings: [{ source: 'field:address', target: 'address', value: 'N/A' }] },
      source,
    );
    expect(withFallback.address).toBe('N/A');
    const skipped = buildPayload(
      { mode: 'custom', skipEmpty: true, mappings: [{ source: 'field:address', target: 'address' }] },
      source,
    );
    expect(skipped).toEqual({});
  });
});

describe('helpers', () => {
  it('ignores prototype-polluting paths', () => {
    const target = {};
    setPath(target, '__proto__.polluted', 'x');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(target).toEqual({});
  });

  it('fills templates and form-encodes nested bodies', () => {
    expect(fillTemplate('Hi {{fullName}} ({{unknown}})', source)).toBe('Hi Jane Doe ()');
    expect(toFormEncoded({ a: 'x y', b: { c: 1 } })).toBe('a=x+y&b%5Bc%5D=1');
  });
});
