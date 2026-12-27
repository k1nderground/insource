import { Link } from 'react-router-dom';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { legalDocuments, legalEdition, studyContact } from './legalDocuments';

const documents = {
  privacy: { title: 'Политика конфиденциальности', path: '/privacy' },
  terms: { title: 'Пользовательское соглашение', path: '/terms' },
  consent: {
    title: 'Согласие на обработку персональных данных',
    path: '/personal-data-consent',
  },
} as const;

type DocumentKey = keyof typeof documents;

function DocumentBody({ source }: { source: string }) {
  return source.split('\n\n').map((block) => {
    if (block.startsWith('## ')) return <h2 key={block}>{block.slice(3)}</h2>;
    if (block.startsWith('- ')) {
      return (
        <ul key={block}>
          {block.split('\n').map((line) => (
            <li key={line}>{line.slice(2)}</li>
          ))}
        </ul>
      );
    }
    return <p key={block}>{block}</p>;
  });
}

function LegalPage({ document }: { document: DocumentKey }) {
  const { title } = documents[document];
  const { operator, effectiveDate, version, status } = legalEdition;
  const isEffective = status === 'effective' && !!operator && !!effectiveDate;
  return (
    <WorkspaceLayout title={title} sidebar={false} variant="form">
      <article aria-label={title}>
        <p className="muted">
          Редакция {version}
          {isEffective ? ` · действует с ${effectiveDate}` : ' · предварительная редакция'}
        </p>
        {!isEffective && (
          <p>
            <strong>Редакция не введена в действие.</strong> Реквизиты оператора и дата вступления в
            силу ещё не утверждены. Не загружайте реальные персональные данные до утверждения
            документов.
          </p>
        )}
        <nav aria-label="Документы InSource">
          <ul>
            {Object.entries(documents)
              .filter(([key]) => key !== document)
              .map(([, item]) => (
                <li key={item.path}>
                  <Link to={item.path}>{item.title}</Link>
                </li>
              ))}
          </ul>
        </nav>
        <section aria-label="Реквизиты оператора">
          <h2>{isEffective ? 'Оператор и каналы для обращений' : 'Контакты InSource'}</h2>
          {operator ? (
            <dl>
              <dt>Оператор</dt>
              <dd>{operator.name}</dd>
              <dt>ИНН</dt>
              <dd>{operator.inn}</dd>
              {operator.registrationNumber && (
                <>
                  <dt>ОГРН или ОГРНИП</dt>
                  <dd>{operator.registrationNumber}</dd>
                </>
              )}
              <dt>Адрес</dt>
              <dd>{operator.address}</dd>
              <dt>Электронная почта</dt>
              <dd>{operator.email}</dd>
              <dt>Сайт</dt>
              <dd>{operator.website}</dd>
            </dl>
          ) : (
            <p>
              {studyContact.name}. Электронная почта:{' '}
              <a href={`mailto:${studyContact.email}`}>{studyContact.email}</a>. Это контакт
              проекта, а не указание реквизитов оператора рабочей платформы.
            </p>
          )}
        </section>
        <DocumentBody source={legalDocuments[document]} />
      </article>
    </WorkspaceLayout>
  );
}

export function PrivacyPage() {
  return <LegalPage document="privacy" />;
}

export function TermsPage() {
  return <LegalPage document="terms" />;
}

export function PersonalDataConsentPage() {
  return <LegalPage document="consent" />;
}
