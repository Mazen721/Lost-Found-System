import { Schema, model, models, type HydratedDocument, type Model } from 'mongoose';
import { ROLES, type Role } from '../../config/constants';

export interface IUser {
  name: string;
  nameAr?: string;
  email: string;
  passwordHash: string;
  role: Role;
  department?: string;
  departmentAr?: string;
  contactPhone?: string;
  isActive: boolean;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = HydratedDocument<IUser>;

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    nameAr: { type: String, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, required: true, enum: ROLES },
    department: { type: String, trim: true, maxlength: 120 },
    departmentAr: { type: String, trim: true, maxlength: 120 },
    contactPhone: { type: String, trim: true, maxlength: 40 },
    isActive: { type: Boolean, default: true },
    tokenVersion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform: (_document, returned) => {
        const safe = returned as unknown as Record<string, unknown>;
        delete safe.passwordHash;
        delete safe.tokenVersion;
        return safe;
      },
    },
  },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ createdAt: -1, name: 1 });

export const User =
  (models.User as Model<IUser> | undefined) ?? model<IUser>('User', userSchema);
