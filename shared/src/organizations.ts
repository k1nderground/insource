import { z } from 'zod';
import { registrationAcceptanceSchema } from './registration.js';
import { emailSchema, passwordSchema, tokenSchema } from './identity.js';
export const organizationPatchSchema = z
  .object({ name: z.string().trim().min(1).max(190) })
  .strict();
export const organizationSettingsSchema = z
  .object({
    clientConnectionMode: z.enum(['AUTO', 'APPROVAL']),
    clientRegistrationEnabled: z.boolean(),
    acceptsCommonTickets: z.boolean().optional(),
    timezone: z
      .string()
      .max(64)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .strict();
export const categorySchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();
export const categoryAssignmentSchema = z
  .object({
    categoryIds: z.array(z.string().regex(/^[1-9][0-9]*$/)).max(100),
    recommendedIds: z
      .array(z.string().regex(/^[1-9][0-9]*$/))
      .max(100)
      .default([]),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.categoryIds).size === v.categoryIds.length &&
      v.recommendedIds.every((id) => v.categoryIds.includes(id)),
  );
export const employeeStateSchema = z.object({ active: z.boolean() }).strict();
export const employeeClaimSchema = z
  .object({ token: tokenSchema, email: emailSchema, legalAcceptance: registrationAcceptanceSchema })
  .strict();
export const organizationCodeSchema = z.object({ code: tokenSchema }).strict();
export const clientRegistrationSchema = organizationCodeSchema
  .extend({
    email: emailSchema,
    password: passwordSchema,
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    companyName: z.string().trim().min(1).max(190),
    legalAcceptance: registrationAcceptanceSchema,
    phone: z.string().trim().max(32).optional(),
  })
  .strict();
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;
export interface OrganizationView {
  id: string;
  name: string;
  status: 'PENDING_CONFIRMATION' | 'ACTIVE' | 'BLOCKED' | 'ARCHIVED';
  access: 'DIRECTOR' | 'EMPLOYEE' | 'CLIENT';
  readOnly: boolean;
}
export interface OrganizationDetail extends OrganizationView {
  settings: OrganizationSettings;
  employeeLimit: number;
}
export interface EmployeeView {
  id: string;
  status: string;
  user: { firstName: string | null; lastName: string | null; email: string; status: string } | null;
  categoryIds: string[];
  recommendedIds: string[];
}
export interface CategoryView {
  id: string;
  name: string;
}
export interface ClientConnectionView {
  id: string;
  status: string;
  user: {
    firstName: string | null;
    lastName: string | null;
    email: string;
    companyName: string | null;
  };
}

export interface OwnConnectionView {
  organization: { id: string; name: string; status: OrganizationView['status'] };
  status: 'PENDING' | 'CONNECTED' | 'DISCONNECTED' | 'REJECTED';
}
