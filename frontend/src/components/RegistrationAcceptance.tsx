import { useFieldFeedback } from './FormValidation';
import { registrationLegalVersion } from '@insource/shared';
import { Link } from 'react-router-dom';

const flags = [
  [
    'personalDataConsent',
    'Даю',
    '/personal-data-consent',
    'согласие на обработку персональных данных',
  ],
  ['termsAccepted', 'Принимаю', '/terms', 'пользовательское соглашение'],
  ['privacyAcknowledged', 'Ознакомился с', '/privacy', 'политикой обработки персональных данных'],
] as const;

export function readRegistrationAcceptance(form: FormData) {
  return {
    version: registrationLegalVersion,
    personalDataConsent: form.get('personalDataConsent') === 'on',
    termsAccepted: form.get('termsAccepted') === 'on',
    privacyAcknowledged: form.get('privacyAcknowledged') === 'on',
  };
}

export function RegistrationAcceptance() {
  return (
    <fieldset>
      <legend>Документы при регистрации</legend>
      {flags.map(([name, intro, path, title]) => (
        <RegistrationCheck key={name} name={name} intro={intro} path={path} title={title} />
      ))}
    </fieldset>
  );
}

function RegistrationCheck({
  name,
  intro,
  path,
  title,
}: {
  name: string;
  intro: string;
  path: string;
  title: string;
}) {
  const { inputProps, message } = useFieldFeedback(name);
  return (
    <label className="privacy-consent">
      <input type="checkbox" name={name} required {...inputProps} />
      <span>
        {intro}{' '}
        <Link to={path} target="_blank" rel="noopener noreferrer">
          {title}
        </Link>
        {message}
      </span>
    </label>
  );
}
