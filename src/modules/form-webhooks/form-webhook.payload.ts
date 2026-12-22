/**
 * Pure payload builder for form webhooks: turns one normalised submission (`WebhookSource`) and a webhook's mapping
 * config into the request body. No I/O here, so the admin preview, test sends and real deliveries all build the exact
 * same body.
 */

export const META_FIELDS = [
  { key: 'submissionId', label: 'Submission ID' },
  { key: 'formKey', label: 'Form key' },
  { key: 'formName', label: 'Form name' },
  { key: 'submittedAt', label: 'Submitted at (ISO date)' },
  { key: 'pageUrl', label: 'Page URL' },
  { key: 'attachmentUrl', label: 'Attachment URL' },
  { key: 'attachmentName', label: 'Attachment name' },
  { key: 'ip', label: 'Visitor IP' },
  { key: 'userAgent', label: 'Browser (user agent)' },
  { key: 'source', label: 'Source (website name)' },
] as const;

export type MetaKey = (typeof META_FIELDS)[number]['key'];

export const TRANSFORMS = ['none', 'trim', 'lowercase', 'uppercase', 'number', 'boolean'] as const;
export type Transform = (typeof TRANSFORMS)[number];

export interface SourceField {
  key: string;
  label: string;
  value: string;
}

export interface WebhookSource {
  formKey: string;
  formName: string;
  fields: SourceField[];
  meta: Record<MetaKey, string>;
  /** Field keys sent on every delivery, even when the webhook's config leaves them out (e.g. the career CV link). */
  always?: string[];
}

export interface FieldMapping {
  /** `field:<key>`, `meta:<key>` or `template` (static text, `{{key}}` / `{{meta.key}}` are filled in). */
  source: string;
  /** Key in the outgoing body; dots nest (`contact.email` → `{ contact: { email } }`). */
  target: string;
  /** Static text for `template`; for field/meta sources, the fallback used when the value is empty. */
  value?: string;
  transform?: Transform;
  enabled?: boolean;
}

export interface PayloadConfig {
  /** `all`: every answer is sent; `custom`: only the mapped keys. */
  mode: 'all' | 'custom';
  /** `all` mode: use each answer's key (`fullName`) or its label (`Full name`) as the body key. */
  keyStyle?: 'key' | 'label';
  /** `all` mode: also send the submission details (form, page, date...). */
  includeMeta?: boolean;
  /** `custom` mode: leave out keys whose final value is empty. */
  skipEmpty?: boolean;
  mappings?: FieldMapping[];
}

export type PayloadValue = string | number | boolean | null;
export type Payload = { [key: string]: PayloadValue | Payload };

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const applyTransform = (value: string, transform: Transform | undefined): PayloadValue => {
  switch (transform) {
    case 'trim':
      return value.trim();
    case 'lowercase':
      return value.toLowerCase();
    case 'uppercase':
      return value.toUpperCase();
    case 'number': {
      if (!value.trim()) return null;
      const n = Number(value.replace(/[,\s]/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    case 'boolean':
      return /^(true|yes|y|on|1|agreed|checked)$/i.test(value.trim());
    default:
      return value;
  }
};

const fieldValue = (source: WebhookSource, key: string) =>
  source.fields.find((f) => f.key === key)?.value ?? '';

const metaValue = (source: WebhookSource, key: string) =>
  Object.hasOwn(source.meta, key) ? source.meta[key as MetaKey] : '';

/** `{{fullName}}`, `{{meta.pageUrl}}` → their values; unknown tokens become ''. */
export const fillTemplate = (template: string, source: WebhookSource): string =>
  template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, token: string) =>
    token.startsWith('meta.') ? metaValue(source, token.slice(5)) : fieldValue(source, token),
  );

export const resolveMapping = (mapping: FieldMapping, source: WebhookSource): PayloadValue => {
  let raw: string;
  if (mapping.source === 'template') raw = fillTemplate(mapping.value ?? '', source);
  else if (mapping.source.startsWith('meta:')) raw = metaValue(source, mapping.source.slice(5));
  else if (mapping.source.startsWith('field:')) raw = fieldValue(source, mapping.source.slice(6));
  else raw = '';
  if (!raw && mapping.source !== 'template' && mapping.value) raw = fillTemplate(mapping.value, source);
  return applyTransform(raw, mapping.transform);
};

/** Sets `a.b.c` in `target`, creating objects on the way; a later scalar never overwrites an object and vice versa. */
export const setPath = (target: Payload, path: string, value: PayloadValue): void => {
  const parts = path
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length || parts.some((p) => FORBIDDEN_KEYS.has(p))) return;
  let node: Payload = target;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (next === undefined) node[part] = {};
    else if (next === null || typeof next !== 'object') return;
    node = node[part] as Payload;
  }
  const last = parts[parts.length - 1] ?? '';
  if (typeof node[last] === 'object' && node[last] !== null) return;
  node[last] = value;
};

const isEmpty = (value: PayloadValue) => value === null || value === '';

export const buildPayload = (config: PayloadConfig, source: WebhookSource): Payload => {
  const body = buildConfigured(config, source);
  for (const key of source.always ?? []) {
    const field = source.fields.find((f) => f.key === key);
    if (!field) continue;
    const mapped =
      config.mode === 'all'
        ? true
        : (config.mappings ?? []).some((m) => m.enabled !== false && m.target.trim() && m.source === `field:${key}`);
    if (!mapped && !(key in body)) body[key] = field.value;
  }
  return body;
};

const buildConfigured = (config: PayloadConfig, source: WebhookSource): Payload => {
  const body: Payload = {};
  if (config.mode === 'all') {
    for (const field of source.fields) {
      const key = config.keyStyle === 'label' ? field.label : field.key;
      if (key && !FORBIDDEN_KEYS.has(key)) body[key] = field.value;
    }
    if (config.includeMeta ?? true) {
      for (const { key } of META_FIELDS) if (!(key in body)) body[key] = source.meta[key];
    }
    return body;
  }
  for (const mapping of config.mappings ?? []) {
    if (mapping.enabled === false || !mapping.target.trim()) continue;
    const value = resolveMapping(mapping, source);
    if (config.skipEmpty && isEmpty(value)) continue;
    setPath(body, mapping.target, value);
  }
  return body;
};

/** application/x-www-form-urlencoded body; nested keys use bracket notation (`contact[email]`). */
export const toFormEncoded = (payload: Payload): string => {
  const params = new URLSearchParams();
  const walk = (node: Payload, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      const name = prefix ? `${prefix}[${key}]` : key;
      if (value !== null && typeof value === 'object') walk(value, name);
      else params.append(name, value === null ? '' : String(value));
    }
  };
  walk(payload, '');
  return params.toString();
};

/** Placeholder values for previews and test sends when a form has no submissions yet. */
export const sampleValue = (key: string, label: string): string => {
  const probe = `${key} ${label}`.toLowerCase();
  if (/e-?mail/.test(probe)) return 'jane.doe@example.com';
  if (/phone|mobile|tel/.test(probe)) return '+44 7700 900123';
  if (/first/.test(probe)) return 'Jane';
  if (/last|surname/.test(probe)) return 'Doe';
  if (/name/.test(probe)) return 'Jane Doe';
  if (/postcode|zip/.test(probe)) return 'E1 6AN';
  if (/address/.test(probe)) return 'Flat 2, 10 Commercial Road, London, E1 6AN';
  if (/nationality/.test(probe)) return 'British';
  if (/country/.test(probe)) return 'United Kingdom';
  if (/consent|terms|agree/.test(probe)) return 'Yes';
  if (/year/.test(probe)) return String(new Date().getFullYear());
  if (/url|link|cv/.test(probe)) return 'https://example.com/file.pdf';
  if (/subject/.test(probe)) return 'Free consultation request';
  if (/message|note|experience/.test(probe)) return 'Hello, I would like more information.';
  return `Sample ${label || key}`;
};
