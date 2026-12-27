import { expect, it } from 'vitest';
import {
  categoryAssignmentSchema,
  clientRegistrationSchema,
  employeeClaimSchema,
  hasPermission,
  organizationSettingsSchema,
} from '@insource/shared';
const legalAcceptance = {
  version: '1.0',
  personalDataConsent: true,
  termsAccepted: true,
  privacyAcknowledged: true,
};
it('rejects protected registration attributes and incomplete client identity', () => {
  const input = {
    code: 'x'.repeat(43),
    email: 'client@example.test',
    password: 'Cedar!marble7-orbit-Passphrase',
    firstName: 'A',
    lastName: 'B',
    companyName: 'C',
    legalAcceptance,
  };
  expect(clientRegistrationSchema.safeParse(input).success).toBe(true);
  expect(clientRegistrationSchema.safeParse({ ...input, role: 'PLATFORM_ADMIN' }).success).toBe(
    false,
  );
  expect(clientRegistrationSchema.safeParse({ ...input, companyName: '' }).success).toBe(false);
});
it('requires unambiguous category assignments and valid timezone settings', () => {
  expect(categoryAssignmentSchema.safeParse({ categoryIds: ['1', '1'] }).success).toBe(false);
  expect(
    categoryAssignmentSchema.safeParse({ categoryIds: ['1'], recommendedIds: ['2'] }).success,
  ).toBe(false);
  expect(
    organizationSettingsSchema.safeParse({
      clientConnectionMode: 'AUTO',
      clientRegistrationEnabled: true,
      timezone: 'Europe/Moscow',
    }).success,
  ).toBe(true);
  expect(
    organizationSettingsSchema.safeParse({
      clientConnectionMode: 'AUTO',
      clientRegistrationEnabled: true,
      timezone: 'Invalid/Zone',
    }).success,
  ).toBe(false);
});
it('separates tenant management from client connections and platform permissions', () => {
  expect(hasPermission('ORG_DIRECTOR', 'organization.manage')).toBe(true);
  for (const role of ['ORG_EMPLOYEE', 'CLIENT', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as const)
    expect(hasPermission(role, 'organization.manage')).toBe(false);
  expect(hasPermission('CLIENT', 'organizations.connect')).toBe(true);
  expect(hasPermission('ORG_EMPLOYEE', 'organizations.connect')).toBe(false);
  expect(
    employeeClaimSchema.safeParse({
      token: 'x'.repeat(43),
      email: 'staff@example.test',
      legalAcceptance,
      organizationId: '1',
    }).success,
  ).toBe(false);
});
