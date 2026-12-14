import { logger } from '@/core/logger.js';

import type { SourceField, WebhookSource } from './form-webhook.payload.js';

/**
 * Splits a submitted address into separate parts for webhooks (street, city, state, zip, country), so a CRM can
 * map them to its own fields. Works on any form: a free-text "Address" answer is parsed, and a UK postcode (typed in
 * the address or in its own "Postcode" field) is looked up on postcodes.io to fill in the city and county.
 */

export interface AddressParts {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

/** The fields added to a submission, in the order they are sent. Keys are kept when a form already uses them. */
export const ADDRESS_FIELDS = [
  { key: 'street', label: 'Street address' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State / County' },
  { key: 'zip', label: 'Zip / Postcode' },
  { key: 'addressCountry', label: 'Address country' },
] as const;

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const ZIP_CODE = /\b\d{5}(?:-\d{4})?\b/;
const COUNTRIES = /^(united kingdom|uk|u\.k\.|great britain|gb|england|scotland|wales|northern ireland|ireland|united states|usa|us)$/i;
const UK_NATIONS = /^(uk|u\.k\.|great britain|gb|england|scotland|wales|northern ireland)$/i;

const ADDRESS_KEY = /address/i;
const POSTCODE_KEY = /post\s*code|zip|postal/i;

const formatPostcode = (outward: string, inward: string) => `${outward} ${inward}`.toUpperCase();

/** Best-effort split of a typed address, e.g. "Flat 2, 10 Baker Street, London, Greater London, NW1 6XE". */
export const parseAddress = (text: string): AddressParts => {
  const parts: AddressParts = { street: '', city: '', state: '', zip: '', country: '' };
  let rest = text.replace(/\s+/g, ' ').trim();
  if (!rest) return parts;

  const uk = rest.match(UK_POSTCODE);
  if (uk) {
    parts.zip = formatPostcode(uk[1] ?? '', uk[2] ?? '');
    parts.country = 'United Kingdom';
    rest = rest.replace(uk[0], ' ');
  } else {
    const zip = rest.match(ZIP_CODE);
    if (zip) {
      parts.zip = zip[0];
      rest = rest.replace(zip[0], ' ');
    }
  }

  const pieces = rest
    .split(/[,\n;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = pieces[pieces.length - 1];
  if (last && COUNTRIES.test(last)) {
    pieces.pop();
    parts.country = UK_NATIONS.test(last) ? 'United Kingdom' : last;
  }

  // Everything up to the last piece with a number (house / flat / street number) is the street.
  let streetEnd = -1;
  pieces.forEach((p, i) => {
    if (/\d/.test(p) || /^(flat|apartment|apt|unit|suite|house|floor)\b/i.test(p)) streetEnd = i;
  });
  if (streetEnd === -1 && pieces.length >= 3) streetEnd = 0;
  if (streetEnd === -1 && pieces.length === 1) streetEnd = 0;

  parts.street = pieces.slice(0, streetEnd + 1).join(', ');
  const place = pieces.slice(streetEnd + 1);
  parts.city = place[0] ?? '';
  parts.state = place.slice(1).join(', ');
  return parts;
};

/* ------------------------------------------------------- postcode lookup */

interface PostcodeInfo {
  city: string;
  state: string;
  country: string;
}

const cache = new Map<string, { at: number; info: PostcodeInfo | null }>();
const CACHE_MS = 24 * 60 * 60 * 1000;

/** City and county for a UK postcode from postcodes.io (free, no key). Null when unknown or the lookup fails. */
export const lookupPostcode = async (postcode: string): Promise<PostcodeInfo | null> => {
  if (process.env.POSTCODE_LOOKUP === 'off') return null;
  const key = postcode.replace(/\s+/g, '').toUpperCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info;
  let info: PostcodeInfo | null = null;
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const { result } = (await res.json()) as {
        result?: { admin_district?: string | null; admin_county?: string | null; region?: string | null };
      };
      if (result) {
        const london = result.region === 'London';
        info = {
          city: london ? 'London' : (result.admin_district ?? ''),
          state: result.admin_county || (london ? 'Greater London' : (result.region ?? '')),
          country: 'United Kingdom',
        };
      }
    }
  } catch (error) {
    logger.debug({ error }, 'Postcode lookup failed');
  }
  cache.set(key, { at: Date.now(), info });
  return info;
};

/* ------------------------------------------------------------ enrichment */

const findField = (fields: SourceField[], test: RegExp) =>
  fields.find((f) => (test.test(f.key) || test.test(f.label)) && f.value.trim());

/** Whether a form's fields include an address or postcode, i.e. whether it gets the split address fields. */
export const hasAddressFields = (fields: { key: string; label: string }[]) =>
  fields.some((f) => ADDRESS_KEY.test(f.key) || ADDRESS_KEY.test(f.label) || POSTCODE_KEY.test(f.key) || POSTCODE_KEY.test(f.label));

/** The source with street / city / state / zip / addressCountry added, for forms that collect an address. */
export const withAddressParts = async (source: WebhookSource): Promise<WebhookSource> => {
  if (!hasAddressFields(source.fields)) return source;
  const address = findField(source.fields, ADDRESS_KEY);
  const postcodeField = findField(source.fields, POSTCODE_KEY);

  const parts = parseAddress(address?.value ?? '');
  if (!parts.zip && postcodeField) {
    const uk = postcodeField.value.match(UK_POSTCODE);
    parts.zip = uk ? formatPostcode(uk[1] ?? '', uk[2] ?? '') : postcodeField.value.trim();
    if (uk) parts.country ||= 'United Kingdom';
  }
  if (parts.zip && UK_POSTCODE.test(parts.zip) && (!parts.city || !parts.state)) {
    const info = await lookupPostcode(parts.zip);
    if (info) {
      parts.city ||= info.city;
      parts.state ||= info.state;
      parts.country ||= info.country;
    }
  }

  const values: Record<(typeof ADDRESS_FIELDS)[number]['key'], string> = {
    street: parts.street,
    city: parts.city,
    state: parts.state,
    zip: parts.zip,
    addressCountry: parts.country,
  };
  const taken = new Set(source.fields.map((f) => f.key));
  const extra = ADDRESS_FIELDS.filter((f) => !taken.has(f.key)).map((f) => ({ ...f, value: values[f.key] }));
  return { ...source, fields: [...source.fields, ...extra] };
};
