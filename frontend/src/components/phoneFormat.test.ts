import { describe, expect, it } from 'vitest';
import {
  countryFlag,
  formatPhone,
  isCompletePhone,
  phoneEdit,
  phoneRegion,
  phoneScaffold,
} from './phoneFormat';

describe('phone field editing', () => {
  it('starts the +7 mask with either 7 or 8 and inserts the separators', () => {
    expect(formatPhone('7')).toBe('+7');
    expect(formatPhone('8')).toBe('+7');
    expect(formatPhone('89991234567')).toBe('+7 (999) 123-45-67');
    expect(formatPhone('7 (999) 123 45 67')).toBe('+7 (999) 123-45-67');
  });

  it('keeps international country codes and local inputs, and does not invent an ambiguous flag', () => {
    expect(formatPhone('+44 20 7946 0000')).toBe('+442079460000');
    expect(formatPhone('+81 (3) 1234-5678')).toBe('+81312345678');
    expect(formatPhone('5551234')).toBe('5551234');
    expect(phoneRegion('+7 (999) 123-45-67')).toBe('RU');
    expect(phoneRegion('+7 (701) 123-45-67')).toBe('KZ');
    expect(phoneRegion('+442079460000')).toBe('GB');
    expect(phoneRegion('+12025550123')).toBeUndefined();
    expect(countryFlag('RU')).toBe('🇷🇺');
  });

  it('keeps the caret close to the edit when punctuation is inserted', () => {
    expect(phoneEdit('+7 (99', '+7 (999', 7, 'insertText')).toEqual({
      value: '+7 (999)',
      caret: 8,
    });
    expect(phoneEdit('+7 (999) 123-45-67', '+7 (9299) 123-45-67', 6, 'insertText')).toEqual({
      value: '+7 (929) 912-34-56 7',
      caret: 6,
    });
  });

  it('backspaces or deletes through generated punctuation and can clear the field', () => {
    expect(phoneEdit('+7 (999)', '+7 (999', 7, 'deleteContentBackward')).toEqual({
      value: '+7 (99',
      caret: 6,
    });
    expect(phoneEdit('+7 (999) 1', '+7 (999)1', 8, 'deleteContentForward')).toEqual({
      value: '+7 (999)',
      caret: 8,
    });
    expect(phoneEdit('+7', '+', 1, 'deleteContentBackward')).toEqual({ value: '', caret: 0 });
  });

  it('exposes only the visual remainder of the local mask, not a value or international mask', () => {
    expect(phoneScaffold('')).toBe('');
    expect(phoneScaffold('+7')).toBe(' (___) ___-__-__');
    expect(phoneScaffold('+7 (99')).toBe('_) ___-__-__');
    expect(phoneScaffold('+7 (999) 12')).toBe('_-__-__');
    expect(phoneScaffold('+7 (999) 123-45-67')).toBe('');
    expect(phoneScaffold('+442079460000')).toBe('');
  });

  it('accepts empty optional input and permits countries independently of flag resolution', () => {
    expect(isCompletePhone('')).toBe(true);
    expect(isCompletePhone('+7 (999) 123-45-67')).toBe(true);
    expect(isCompletePhone('89991234567')).toBe(true);
    expect(isCompletePhone('+442079460000')).toBe(true);
    expect(isCompletePhone('+12025550123')).toBe(true);
    expect(isCompletePhone('+7 (999) 123-45')).toBe(false);
    expect(isCompletePhone('+7 (999) 123-45-67 8')).toBe(false);
    expect(isCompletePhone('+4420')).toBe(false);
    expect(isCompletePhone('+0123456789')).toBe(false);
    expect(isCompletePhone('Call 89991234567')).toBe(false);
  });
});
