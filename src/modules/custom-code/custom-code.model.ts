import { type InferSchemaType, Schema, model } from 'mongoose';

import { CODE_PLACEMENTS } from './custom-code.schema.js';

const snippetSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    placement: { type: String, enum: CODE_PLACEMENTS, required: true },
    code: { type: String, required: true },
    enabled: { type: Boolean, default: true },
  },
  { _id: false, id: false },
);

/**
 * Code snippets placed on every public page (Settings > Custom code): Google Tag Manager, Search Console / Bing
 * verification tags, chat widgets, pixels. One document, key `customCode`, in the existing `sitesettings` collection
 * (next to `site` and `mail`): the shared Atlas cluster is at its 500-collection limit, so no new collection. Every
 * query on that collection filters by `key`, so the documents never mix.
 */
const customCodeSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'customCode' },
    snippets: { type: [snippetSchema], default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);

export type CustomCodeSettingRecord = InferSchemaType<typeof customCodeSettingSchema>;
export const CustomCodeSetting = model('CustomCodeSetting', customCodeSettingSchema, 'sitesettings');
