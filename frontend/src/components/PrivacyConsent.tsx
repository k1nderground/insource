import { Link } from 'react-router-dom';
/** UI acknowledgement while the policy document is still a placeholder; no legal consent record is claimed. */
export function PrivacyConsent() {
  return (
    <label className="privacy-consent">
      <input type="checkbox" required />
      <span>
        Я согласен с{' '}
        <Link to="/privacy" target="_blank" rel="noopener noreferrer">
          политикой конфиденциальности
        </Link>
      </span>
    </label>
  );
}
