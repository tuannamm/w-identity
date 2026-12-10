import { Entity, Field } from '@lib-infrastructure/database';
import type { ProfilePatch } from '../../../../domain/models/user';
import type { UserStatus } from '../../../../domain/models/user-account';

export interface ProfileRecord extends ProfilePatch {
  keycloakUserId: string;
  username: string;
  displayName: string;
  profileVersion?: number;
  status?: UserStatus;
  statusVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}

@Entity({
  collection: 'users',
  autoIndex: true,
  timestamps: true,
  versionKey: false,
  bufferCommands: false,
})
export class UserPersistenceEntity implements ProfileRecord {
  @Field({ type: String, required: true, unique: true })
  keycloakUserId!: string;

  @Field({ type: String, required: true })
  username!: string;

  @Field({ type: String, required: true })
  displayName!: string;

  @Field({ type: String })
  avatarUrl?: string;

  @Field({ type: String })
  phoneNumber?: string;

  @Field({ type: String })
  timezone?: string;

  @Field({ type: String })
  locale?: string;

  @Field({ type: Number })
  profileVersion?: number;

  @Field({ type: String })
  status?: UserStatus;

  @Field({ type: Number })
  statusVersion?: number;

  createdAt!: Date;
  updatedAt!: Date;
}
