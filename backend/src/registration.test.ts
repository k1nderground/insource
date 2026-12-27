import { expect, it } from 'vitest';
import {
  activationSchema,
  clientRegistrationSchema,
  employeeClaimSchema,
  isOrganizationInn,
  organizationInnSchema,
  registrationAcceptanceSchema,
} from '@insource/shared';

const acceptance = {
  version: '1.0',
  personalDataConsent: true,
  termsAccepted: true,
  privacyAcknowledged: true,
};
it('accepts legal entity and individual entrepreneur INN, preserving leading zeros', () => {
  for (const inn of ['0102030406', '010203040559'])
    expect(organizationInnSchema.parse(inn)).toBe(inn);
  expect(organizationInnSchema.parse(' 0102030406 ')).toBe('0102030406');
});
it('rejects invalid length, characters and checksums, and numeric inputs', () => {
  for (const inn of [
    '0000000000',
    '010203040',
    '010203040609',
    '010203040558',
    '010203040549',
    '010203040a',
    '٠١٠٢٠٣٠٤٠٦',
  ])
    expect(isOrganizationInn(inn)).toBe(false);
  expect(organizationInnSchema.safeParse(102030406).success).toBe(false);
});
it('requires explicit current-version acknowledgement of all three documents', () => {
  expect(registrationAcceptanceSchema.safeParse(acceptance).success).toBe(true);
  for (const flag of ['personalDataConsent', 'termsAccepted', 'privacyAcknowledged']) {
    expect(registrationAcceptanceSchema.safeParse({ ...acceptance, [flag]: false }).success).toBe(
      false,
    );
    expect(
      registrationAcceptanceSchema.safeParse({ ...acceptance, [flag]: undefined }).success,
    ).toBe(false);
  }
  expect(registrationAcceptanceSchema.safeParse({ ...acceptance, version: '0.9' }).success).toBe(
    false,
  );
});
it('rejects missing legal acknowledgements for client registration, employee claim, and activation', () => {
  const fixtures = [
    [
      clientRegistrationSchema,
      {
        code: 'x'.repeat(43),
        email: 'client@example.test',
        password: 'safe long password',
        firstName: 'Client',
        lastName: 'Test',
        companyName: 'Synthetic',
      },
    ],
    [employeeClaimSchema, { token: 'x'.repeat(43), email: 'staff@example.test' }],
    [
      activationSchema,
      { token: 'x'.repeat(43), password: 'safe long password', firstName: 'Test' },
    ],
  ] as const;
  for (const [schema, data] of fixtures) {
    expect(schema.safeParse(data).success).toBe(false);
    expect(schema.safeParse({ ...data, legalAcceptance: acceptance }).success).toBe(true);
  }
});
