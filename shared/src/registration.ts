import { z } from 'zod';

export const registrationLegalVersion = '1.0' as const;
export const registrationAcceptanceSchema = z
  .object({
    version: z.literal(registrationLegalVersion),
    personalDataConsent: z.literal(true),
    termsAccepted: z.literal(true),
    privacyAcknowledged: z.literal(true),
  })
  .strict();

export function isOrganizationInn(value: string): boolean {
  if (!/^(?:[0-9]{10}|[0-9]{12})$/.test(value) || /^00/.test(value)) return false;
  const digits = [...value].map(Number);
  const check = (weights: number[]) =>
    (weights.reduce((sum, weight, i) => sum + weight * digits[i]!, 0) % 11) % 10;
  return digits.length === 10
    ? check([2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[9]
    : check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[10] &&
        check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[11];
}

export const organizationInnSchema = z
  .string()
  .trim()
  .refine(isOrganizationInn, 'Укажите корректный ИНН: 10 цифр для организации или 12 цифр для ИП.');
