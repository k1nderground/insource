import { z } from 'zod';
import { registrationAcceptanceSchema } from './registration.js';
export const roles = [
  'PLATFORM_ADMIN',
  'PLATFORM_SUPPORT',
  'ORG_DIRECTOR',
  'ORG_EMPLOYEE',
  'CLIENT',
] as const;
export type Role = (typeof roles)[number];
export const permissions = [
  'notifications.read.own',
  'notifications.manage.own',
  'profile.read.own',
  'profile.update.own',
  'password.change.own',
  'sessions.read.own',
  'sessions.revoke.own',
  'sessions.revoke.any',
  'platform.read',
  'platform.write',
  'organization.read',
  'organization.manage',
  'organizations.connect',
  'tickets.create',
  'tickets.read.own',
  'tickets.manage.own',
  'tickets.read.organization',
  'tickets.work',
  'tickets.assign',
] as const;
export type Permission = (typeof permissions)[number];
const own: Permission[] = [
  'notifications.read.own',
  'notifications.manage.own',
  'profile.read.own',
  'profile.update.own',
  'password.change.own',
  'sessions.read.own',
  'sessions.revoke.own',
];
export const rolePermissions: Readonly<Record<Role, readonly Permission[]>> = {
  PLATFORM_ADMIN: [...own, 'sessions.revoke.any', 'platform.read', 'platform.write'],
  PLATFORM_SUPPORT: [...own, 'platform.read'],
  ORG_DIRECTOR: [
    ...own,
    'organization.read',
    'organization.manage',
    'tickets.read.organization',
    'tickets.assign',
  ],
  ORG_EMPLOYEE: [...own, 'organization.read', 'tickets.read.organization', 'tickets.work'],
  CLIENT: [
    ...own,
    'organization.read',
    'organizations.connect',
    'tickets.create',
    'tickets.read.own',
    'tickets.manage.own',
  ],
};
export function hasPermission(role: Role, permission: Permission) {
  return rolePermissions[role].includes(permission);
}
export const emailSchema = z
  .email()
  .max(254)
  .transform((value) => value.trim().toLowerCase());
export const PASSWORD_MIN_LENGTH = 10;
export const LOGIN_FAILURE_LIMIT = 5;
export const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(128);
export const loginSchema = z
  .object({ email: emailSchema, password: z.string().min(1).max(128) })
  .strict();
export const emailRequestSchema = z.object({ email: emailSchema }).strict();
export const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const tokenRequestSchema = z.object({ token: tokenSchema }).strict();
export const resetSchema = z.object({ token: tokenSchema, password: passwordSchema }).strict();
export const activationSchema = resetSchema
  .extend({
    firstName: z.string().trim().min(1).max(100),
    legalAcceptance: registrationAcceptanceSchema,
  })
  .strict();
export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema })
  .strict();
export const emailChangeSchema = z
  .object({ email: emailSchema, currentPassword: z.string().min(1).max(128) })
  .strict();
export const profileUpdateSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    phone: z.string().trim().max(32).nullable().optional(),
    companyName: z.string().trim().min(1).max(190).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field required');
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
export interface UserProfile {
  id: string;
  email: string;
  role: Role;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  companyName: string | null;
  emailVerified: boolean;
  status: 'ACTIVE' | 'BLOCKED';
  readOnly: boolean;
  blockedReason: string | null;
  mustChangePassword: boolean;
  permissions: readonly Permission[];
}
export interface SessionView {
  user: UserProfile;
  sessionId: string;
}

export const roleLabels: Record<Role, string> = {
  PLATFORM_ADMIN: 'Администратор платформы',
  PLATFORM_SUPPORT: 'Поддержка платформы',
  ORG_DIRECTOR: 'Директор организации',
  ORG_EMPLOYEE: 'Сотрудник организации',
  CLIENT: 'Клиент',
};
