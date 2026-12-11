export interface ProfilePatch {
  avatarUrl?: string;
  phoneNumber?: string;
  timezone?: string;
  locale?: string;
}
/** Self-service patch: names live in Keycloak, the other fields in the local record. */
export interface MyProfilePatch extends ProfilePatch {
  firstName?: string;
  lastName?: string;
}
export interface User extends ProfilePatch {
  userId: string;
  createdAt: string;
  updatedAt: string;
}
