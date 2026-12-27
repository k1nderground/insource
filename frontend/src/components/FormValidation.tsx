import {
  createContext,
  useContext,
  useId,
  useState,
  type ComponentProps,
  type FormHTMLAttributes,
  type InputHTMLAttributes,
} from 'react';
import { emailSchema, isOrganizationInn, tokenSchema } from '@insource/shared';
import { PhoneField } from './PhoneField';
import { isCompletePhone } from './phoneFormat';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const Errors = createContext<Readonly<Record<string, string>>>({});

function asField(element: EventTarget | null): Field | undefined {
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  )
    return element.name && element.willValidate ? element : undefined;
}

function fieldError(field: Field): string {
  const value = field.value;
  const input = field instanceof HTMLInputElement ? field : undefined;
  const type = input?.type;
  if (type === 'checkbox') return field.required && !input?.checked ? 'Поставьте галочку.' : '';
  if (field.validity.badInput) return 'Введите число.';
  if (!value || (type !== 'password' && !value.trim()))
    return field.required
      ? type === 'email'
        ? 'Укажите электронную почту.'
        : 'Заполните это поле.'
      : '';
  if (type === 'email' && !emailSchema.safeParse(value).success)
    return 'Введите адрес в формате name@example.com.';
  if (type === 'tel' && !isCompletePhone(value))
    return 'Введите номер полностью, включая код страны.';
  if (field.dataset.validate === 'inn') {
    if (!/^(?:[0-9]{10}|[0-9]{12})$/.test(value))
      return 'ИНН должен состоять из 10 цифр для юрлица или 12 цифр для ИП.';
    if (!isOrganizationInn(value)) return 'Проверьте контрольные цифры ИНН.';
  }
  if (field.dataset.validate === 'org-code' && !tokenSchema.safeParse(value).success)
    return 'Вставьте код организации полностью.';
  if (input?.validity.rangeUnderflow) return `Минимальное значение: ${input.min}.`;
  if (input?.validity.rangeOverflow) return `Максимальное значение: ${input.max}.`;
  if (field.validity.stepMismatch) return 'Введите целое число.';
  if (input && input.minLength > 0 && value.length < input.minLength)
    return `Введите не меньше ${input.minLength} символов.`;
  if (input && input.maxLength > 0 && value.length > input.maxLength)
    return `Введите не больше ${input.maxLength} символов.`;
  if (field.validity.patternMismatch || field.validity.typeMismatch)
    return 'Проверьте формат значения.';
  return '';
}

export function ValidatedForm({
  id,
  onSubmit,
  onBlur,
  onChange,
  ...props
}: FormHTMLAttributes<HTMLFormElement>) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  function validateOne(field: Field, always: boolean) {
    const message = fieldError(field);
    setErrors((previous) => {
      if ((!always && !previous[field.name]) || message === (previous[field.name] || ''))
        return previous;
      const next = { ...previous };
      if (message) next[field.name] = message;
      else delete next[field.name];
      return next;
    });
  }
  return (
    <Errors.Provider value={errors}>
      <form
        {...props}
        id={id}
        noValidate
        onBlur={(event) => {
          onBlur?.(event);
          const field = asField(event.target);
          if (field) validateOne(field, true);
        }}
        onChange={(event) => {
          onChange?.(event);
          const field = asField(event.target);
          if (field) validateOne(field, false);
        }}
        onSubmit={(event) => {
          const first: Field[] = [];
          const invalid: Record<string, string> = {};
          for (const element of Array.from(event.currentTarget.elements)) {
            const field = asField(element);
            if (!field) continue;
            const message = fieldError(field);
            if (!message) continue;
            invalid[field.name] = message;
            first.push(field);
          }
          setErrors(invalid);
          if (first.length) {
            event.preventDefault();
            first[0]?.focus();
            return;
          }
          return onSubmit?.(event);
        }}
      />
    </Errors.Provider>
  );
}

export function useFieldFeedback(name: string | undefined, hint?: string) {
  const errors = useContext(Errors);
  const id = useId();
  const error = name ? errors[name] : undefined;
  return {
    inputProps: {
      'aria-invalid': error ? (true as const) : undefined,
      'aria-describedby': [hint, error && id].filter(Boolean).join(' ') || undefined,
    },
    message: (
      <span className="field-error" id={id} aria-live="polite">
        {error}
      </span>
    ),
  };
}

export function FieldInput({
  'aria-describedby': hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  const { inputProps, message } = useFieldFeedback(props.name, hint);
  return (
    <>
      <input {...props} {...inputProps} />
      {message}
    </>
  );
}

export function FieldPhone({
  'aria-describedby': hint,
  ...props
}: ComponentProps<typeof PhoneField>) {
  const { inputProps, message } = useFieldFeedback(props.name, hint);
  return (
    <>
      <PhoneField {...props} {...inputProps} />
      {message}
    </>
  );
}
