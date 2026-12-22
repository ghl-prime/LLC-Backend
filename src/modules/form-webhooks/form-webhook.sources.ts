import { isValidObjectId } from 'mongoose';

import { attachmentLink } from '@/core/attachments.js';
import { CareerEnquiry } from '@/modules/career-enquiries/career-enquiry.model.js';
import { Contact } from '@/modules/contact/contact.model.js';
import { FormSetting, FormSubmission } from '@/modules/form-submissions/form-submission.model.js';

import { ADDRESS_FIELDS, hasAddressFields } from './form-webhook.address.js';
import { type MetaKey, type SourceField, type WebhookSource, sampleValue } from './form-webhook.payload.js';

/**
 * Every form on the website, as a webhook can see it: the contact and career forms have their own collections; all
 * other forms are generic form submissions (POST /forms). This file turns any of them into one `WebhookSource` and
 * lists the fields each form can send, for the mapping editor.
 */
export const CONTACT_FORM_KEY = 'contact';
export const CAREER_FORM_KEY = 'career-enquiries';

export interface CatalogField {
  key: string;
  label: string;
}

export interface CatalogForm {
  formKey: string;
  formName: string;
  kind: 'contact' | 'career' | 'generic';
  fields: CatalogField[];
}

const CONTACT_FIELDS: CatalogField[] = [
  { key: 'fullName', label: 'Full name' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone number' },
  { key: 'subject', label: 'Subject' },
  { key: 'message', label: 'Message' },
  { key: 'agreedToTerms', label: 'Agreed to terms' },
];

const CAREER_FIELDS: CatalogField[] = [
  { key: 'fullName', label: 'Full name' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone number' },
  { key: 'position', label: 'Position' },
  { key: 'experience', label: 'Experience' },
  { key: 'message', label: 'Message' },
  { key: 'cvUrl', label: 'CV (link or uploaded file)' },
  { key: 'agreedToTerms', label: 'Agreed to terms' },
];

/** Generic website forms known in code, so they can be connected before their first submission. */
const KNOWN_GENERIC_FORMS: CatalogForm[] = [
  {
    formKey: 'free-consultation',
    formName: 'Free Consultation',
    kind: 'generic',
    fields: [
      { key: 'fullName', label: 'Full name' },
      { key: 'mobile', label: 'Mobile number' },
      { key: 'email', label: 'Email' },
      { key: 'nationality', label: 'Nationality' },
      { key: 'country', label: 'Country' },
      { key: 'subject', label: 'Subject' },
      { key: 'message', label: 'Message' },
      { key: 'startYear', label: 'Start year' },
      { key: 'intake', label: 'Intake' },
      { key: 'consent', label: 'Agreed to terms and privacy policy' },
    ],
  },
  {
    formKey: 'course-application',
    formName: 'Course Application',
    kind: 'generic',
    fields: [
      { key: 'fullName', label: 'Full Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone Number' },
      { key: 'address', label: 'Address' },
      { key: 'nationality', label: 'Nationality' },
      { key: 'country', label: 'Country' },
      { key: 'status', label: 'Settled or Pre-Settled Status' },
      { key: 'studentFinance', label: 'Student finance' },
      { key: 'qualification', label: 'Highest Level of Qualification' },
      { key: 'course', label: 'Course Interested' },
      { key: 'studyLocation', label: 'Study location' },
      { key: 'classTime', label: 'Class time' },
      { key: 'contactTime', label: 'Best time to contact' },
      { key: 'heardFrom', label: 'How did you hear about us' },
      { key: 'consent', label: 'Agreed to terms and conditions' },
    ],
  },
  {
    formKey: 'international-foundation-year-application',
    formName: 'International Foundation Year Application',
    kind: 'generic',
    fields: [
      { key: 'fullName', label: 'Full name' },
      { key: 'mobile', label: 'Mobile number' },
      { key: 'email', label: 'Email' },
      { key: 'progressTo', label: 'Progress to' },
      { key: 'qualification', label: 'Qualification' },
      { key: 'intake', label: 'Intake' },
      { key: 'postcode', label: 'Postcode' },
      { key: 'consent', label: 'Agreed to terms' },
    ],
  },
  {
    formKey: 'medical-foundation-application',
    formName: 'Medical Foundation Application',
    kind: 'generic',
    fields: [
      { key: 'fullName', label: 'Full name' },
      { key: 'mobile', label: 'Mobile number' },
      { key: 'email', label: 'Email' },
      { key: 'progressTo', label: 'Progress to' },
      { key: 'qualification', label: 'Qualification' },
      { key: 'intake', label: 'Intake' },
      { key: 'postcode', label: 'Postcode' },
      { key: 'consent', label: 'Agreed to terms' },
    ],
  },
];

const mergeFields = (base: CatalogField[], extra: CatalogField[]) => {
  const out = [...base];
  for (const field of extra) if (!out.some((f) => f.key === field.key)) out.push(field);
  return out;
};

/** All connectable forms with their fields: fixed forms, known generic forms, plus anything seen in submissions. */
export const listCatalog = async (): Promise<CatalogForm[]> => {
  const [seen, settings] = await Promise.all([
    FormSubmission.aggregate<{ _id: string; formName: string; fields: CatalogField[] }>([
      { $match: { status: { $ne: 'spam' } } },
      { $sort: { createdAt: -1 } },
      { $limit: 2000 },
      { $unwind: '$fields' },
      {
        $group: {
          _id: { formKey: '$formKey', key: '$fields.key' },
          formName: { $first: '$formName' },
          label: { $first: '$fields.label' },
        },
      },
      {
        $group: {
          _id: '$_id.formKey',
          formName: { $first: '$formName' },
          fields: { $push: { key: '$_id.key', label: '$label' } },
        },
      },
    ]),
    FormSetting.find().select('formKey formName').lean(),
  ]);

  const generic = new Map<string, CatalogForm>(KNOWN_GENERIC_FORMS.map((f) => [f.formKey, { ...f }]));
  for (const group of seen) {
    const known = generic.get(group._id);
    generic.set(group._id, {
      formKey: group._id,
      formName: known?.formName ?? group.formName,
      kind: 'generic',
      fields: mergeFields(known?.fields ?? [], group.fields),
    });
  }
  for (const setting of settings) {
    const known = generic.get(setting.formKey);
    if (known) known.formName = setting.formName || known.formName;
    else
      generic.set(setting.formKey, {
        formKey: setting.formKey,
        formName: setting.formName,
        kind: 'generic',
        fields: [],
      });
  }

  // Forms that collect an address or postcode also offer the split address parts for mapping.
  for (const form of generic.values())
    if (hasAddressFields(form.fields)) form.fields = mergeFields(form.fields, [...ADDRESS_FIELDS]);

  return [
    { formKey: CONTACT_FORM_KEY, formName: 'Contact form', kind: 'contact', fields: CONTACT_FIELDS },
    { formKey: CAREER_FORM_KEY, formName: 'Career enquiries', kind: 'career', fields: CAREER_FIELDS },
    ...[...generic.values()].sort((a, b) => a.formName.localeCompare(b.formName)),
  ];
};

export const findCatalogForm = async (formKey: string) =>
  (await listCatalog()).find((f) => f.formKey === formKey) ?? null;

/* -------------------------------------------------------------- adapters */

interface CommonDoc {
  _id: unknown;
  pageUrl?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  createdAt?: Date | null;
  attachment?: { url?: string | null; name?: string | null } | null;
}

const meta = (doc: CommonDoc, formKey: string, formName: string): Record<MetaKey, string> => ({
  submissionId: String(doc._id),
  formKey,
  formName,
  submittedAt: (doc.createdAt ?? new Date()).toISOString(),
  pageUrl: doc.pageUrl ?? '',
  attachmentUrl: doc.attachment?.url ? attachmentLink(doc.attachment as { url: string }) : '',
  attachmentName: doc.attachment?.name ?? '',
  ip: doc.ip ?? '',
  userAgent: doc.userAgent ?? '',
  source: 'London Language Club website',
});

const fromRecord = (catalog: CatalogField[], record: Record<string, unknown>): SourceField[] =>
  catalog.map(({ key, label }) => {
    const value = record[key];
    let text = '';
    if (typeof value === 'boolean') text = value ? 'Yes' : 'No';
    else if (typeof value === 'string' || typeof value === 'number') text = String(value);
    else if (value instanceof Date) text = value.toISOString();
    return { key, label, value: text };
  });

type ContactDoc = CommonDoc & Record<string, unknown>;

export const contactSource = (doc: ContactDoc): WebhookSource => ({
  formKey: CONTACT_FORM_KEY,
  formName: 'Contact form',
  fields: fromRecord(CONTACT_FIELDS, doc),
  meta: meta(doc, CONTACT_FORM_KEY, 'Contact form'),
});

/**
 * The CV always travels as `cvUrl`: the uploaded file's link (GHL or VPS, wherever it was stored), else the link the
 * applicant typed. It is also marked `always`, so it is sent even when the webhook's mapping leaves it out.
 */
export const careerSource = (doc: ContactDoc): WebhookSource => {
  const uploaded = doc.attachment?.url ? attachmentLink(doc.attachment as { url: string }) : '';
  const fields = fromRecord(CAREER_FIELDS, doc).map((f) => (f.key === 'cvUrl' && uploaded ? { ...f, value: uploaded } : f));
  return {
    formKey: CAREER_FORM_KEY,
    formName: 'Career enquiries',
    fields,
    meta: meta(doc, CAREER_FORM_KEY, 'Career enquiries'),
    always: ['cvUrl'],
  };
};

export const genericSource = (
  doc: CommonDoc & {
    formKey: string;
    formName: string;
    fields: { key: string; label: string; value?: string | null }[];
  },
): WebhookSource => ({
  formKey: doc.formKey,
  formName: doc.formName,
  fields: doc.fields.map((f) => ({ key: f.key, label: f.label, value: f.value ?? '' })),
  meta: meta(doc, doc.formKey, doc.formName),
});

/** A submission as a webhook source: by id, or the latest real (non-spam) one when no id is given. */
export const loadSource = async (formKey: string, submissionId?: string): Promise<WebhookSource | null> => {
  if (submissionId && !isValidObjectId(submissionId)) return null;
  const filter = submissionId ? { _id: submissionId } : { status: { $ne: 'spam' } };
  if (formKey === CONTACT_FORM_KEY) {
    const doc = await Contact.findOne(filter).sort({ createdAt: -1 }).lean();
    return doc ? contactSource(doc) : null;
  }
  if (formKey === CAREER_FORM_KEY) {
    const doc = await CareerEnquiry.findOne(filter).sort({ createdAt: -1 }).lean();
    return doc ? careerSource(doc) : null;
  }
  const doc = await FormSubmission.findOne({ ...filter, formKey })
    .sort({ createdAt: -1 })
    .lean();
  return doc ? genericSource(doc) : null;
};

/** Made-up submission built from the form's catalog fields, for forms without any submissions yet. */
export const sampleSource = (form: CatalogForm): WebhookSource => ({
  formKey: form.formKey,
  formName: form.formName,
  // The split address parts are left out here: they are worked out from the sample address when the body is built.
  fields: form.fields
    .filter((f) => !ADDRESS_FIELDS.some((a) => a.key === f.key))
    .map((f) => ({ ...f, value: sampleValue(f.key, f.label) })),
  meta: {
    submissionId: '000000000000000000000000',
    formKey: form.formKey,
    formName: form.formName,
    submittedAt: new Date().toISOString(),
    pageUrl: 'https://londonlanguageclub.co.uk/contact',
    attachmentUrl: '',
    attachmentName: '',
    ip: '203.0.113.10',
    userAgent: 'Mozilla/5.0 (sample)',
    source: 'London Language Club website',
  },
});
