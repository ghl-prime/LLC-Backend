import { type InferSchemaType, Schema, model } from 'mongoose';

/** Where new media-library uploads are stored. One document, key `storage`. */
const storageSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'storage' },
    driver: { type: String, enum: ['local', 'ghl'], required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);

export type StorageSettingRecord = InferSchemaType<typeof storageSettingSchema>;
export const StorageSetting = model('StorageSetting', storageSettingSchema);
