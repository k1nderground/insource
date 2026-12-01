import type { UserProfile } from '@insource/shared';
export type AuthState =
  { status: 'loading' } | { status: 'anonymous' } | { status: 'authenticated'; user: UserProfile };
