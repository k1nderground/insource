// Region hints are based on calling-code prefixes, not number ownership or verification.
// Shared plans without a safely identifiable region deliberately keep a neutral icon.
const callingRegions: Record<string, string> = {
  '20': 'EG',
  '27': 'ZA',
  '30': 'GR',
  '31': 'NL',
  '32': 'BE',
  '33': 'FR',
  '34': 'ES',
  '36': 'HU',
  '39': 'IT',
  '40': 'RO',
  '41': 'CH',
  '43': 'AT',
  '44': 'GB',
  '45': 'DK',
  '46': 'SE',
  '47': 'NO',
  '48': 'PL',
  '49': 'DE',
  '51': 'PE',
  '52': 'MX',
  '53': 'CU',
  '54': 'AR',
  '55': 'BR',
  '56': 'CL',
  '57': 'CO',
  '58': 'VE',
  '60': 'MY',
  '61': 'AU',
  '62': 'ID',
  '63': 'PH',
  '64': 'NZ',
  '65': 'SG',
  '66': 'TH',
  '81': 'JP',
  '82': 'KR',
  '84': 'VN',
  '86': 'CN',
  '90': 'TR',
  '91': 'IN',
  '92': 'PK',
  '93': 'AF',
  '94': 'LK',
  '95': 'MM',
  '98': 'IR',
  '212': 'MA',
  '213': 'DZ',
  '216': 'TN',
  '218': 'LY',
  '234': 'NG',
  '254': 'KE',
  '351': 'PT',
  '352': 'LU',
  '353': 'IE',
  '354': 'IS',
  '356': 'MT',
  '357': 'CY',
  '358': 'FI',
  '359': 'BG',
  '370': 'LT',
  '371': 'LV',
  '372': 'EE',
  '373': 'MD',
  '374': 'AM',
  '375': 'BY',
  '376': 'AD',
  '380': 'UA',
  '381': 'RS',
  '382': 'ME',
  '383': 'XK',
  '385': 'HR',
  '386': 'SI',
  '387': 'BA',
  '389': 'MK',
  '420': 'CZ',
  '421': 'SK',
  '423': 'LI',
  '502': 'GT',
  '503': 'SV',
  '504': 'HN',
  '505': 'NI',
  '506': 'CR',
  '507': 'PA',
  '591': 'BO',
  '593': 'EC',
  '595': 'PY',
  '598': 'UY',
  '852': 'HK',
  '853': 'MO',
  '855': 'KH',
  '856': 'LA',
  '880': 'BD',
  '886': 'TW',
  '960': 'MV',
  '961': 'LB',
  '962': 'JO',
  '963': 'SY',
  '964': 'IQ',
  '965': 'KW',
  '966': 'SA',
  '967': 'YE',
  '968': 'OM',
  '970': 'PS',
  '971': 'AE',
  '972': 'IL',
  '973': 'BH',
  '974': 'QA',
  '975': 'BT',
  '976': 'MN',
  '977': 'NP',
  '992': 'TJ',
  '993': 'TM',
  '994': 'AZ',
  '995': 'GE',
  '996': 'KG',
  '998': 'UZ',
};

export const russianPhoneTemplate = '+7 (___) ___-__-__';

export function phoneScaffold(formatted: string) {
  return formatted.startsWith('+7') ? russianPhoneTemplate.slice(formatted.length) : '';
}

const digitsOf = (value: string) => value.replace(/[^0-9]/g, '');

export function phoneRegion(value: string) {
  if (!value.startsWith('+')) return undefined;
  const digits = digitsOf(value);
  if (digits.startsWith('7')) return /^[7][67]/.test(digits) ? 'KZ' : 'RU';
  for (const length of [3, 2]) {
    const region = callingRegions[digits.slice(0, length)];
    if (region) return region;
  }
  return undefined;
}

export function countryFlag(region: string) {
  return String.fromCodePoint(...[...region].map((letter) => letter.charCodeAt(0) + 127397));
}

export function formatPhone(input: string): string {
  let digits = digitsOf(input);
  const explicitPrefix = input.trimStart().startsWith('+');
  // A typed 7/8 starts the Russian-style mask. An explicitly international +8 stays +8.
  if (!explicitPrefix && digits.startsWith('8')) digits = '7' + digits.slice(1);
  if (!explicitPrefix && !digits.startsWith('7')) return digits;
  if (!digits.startsWith('7')) return '+' + digits;
  const rest = digits.slice(1);
  if (!rest) return '+7';
  return (
    '+7 (' +
    rest.slice(0, 3) +
    (rest.length >= 3 ? ')' : '') +
    (rest.length > 3 ? ' ' + rest.slice(3, 6) : '') +
    (rest.length > 6 ? '-' + rest.slice(6, 8) : '') +
    (rest.length > 8 ? '-' + rest.slice(8, 10) : '') +
    (rest.length > 10 ? ' ' + rest.slice(10) : '')
  );
}

function caretAfterDigits(value: string, count: number) {
  if (!count) return value.startsWith('+') ? 1 : 0;
  let seen = 0;
  for (let i = 0; i < value.length; i++) {
    if (/[0-9]/.test(value[i] ?? '') && ++seen === count) {
      while (i + 1 < value.length && !/[0-9]/.test(value[i + 1] ?? '')) i++;
      return i + 1;
    }
  }
  return value.length;
}

export function phoneEdit(previous: string, input: string, position: number, inputType?: string) {
  let count = digitsOf(input.slice(0, position)).length;
  let value = formatPhone(input);
  if (
    (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') &&
    input !== previous &&
    value === previous
  ) {
    // Deleting an auto-inserted separator should remove the neighboring digit, not trap the caret.
    const allDigits = digitsOf(previous);
    const backward = inputType === 'deleteContentBackward';
    const target = backward ? count - 1 : count;
    if (target >= 0 && target < allDigits.length) {
      const remaining = allDigits.slice(0, target) + allDigits.slice(target + 1);
      value = remaining ? formatPhone((previous.startsWith('+') ? '+' : '') + remaining) : '';
      if (backward) count--;
    }
  }
  if (
    (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') &&
    value === '+' &&
    previous !== '+'
  )
    value = '';
  return { value, caret: caretAfterDigits(value, count) };
}

// UI completeness only: not a country-specific validity or ownership check.
export function isCompletePhone(value: string) {
  const input = value.trim();
  if (!input) return true;
  if (!/^\+?[0-9 ().-]+$/.test(input)) return false;
  const formatted = formatPhone(input);
  const digits = digitsOf(formatted);
  if (formatted.startsWith('+7')) return digits.length === 11;
  if (formatted.startsWith('+') && !/^[1-9]/.test(digits)) return false;
  return digits.length >= 7 && digits.length <= 15;
}
