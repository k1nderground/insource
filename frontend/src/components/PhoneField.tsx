import { useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, ComponentPropsWithoutRef } from 'react';
import {
  countryFlag,
  formatPhone,
  phoneEdit,
  phoneRegion,
  phoneScaffold,
  russianPhoneTemplate,
} from './phoneFormat';
import './phoneField.css';

type PhoneFieldProps = Omit<
  ComponentPropsWithoutRef<'input'>,
  'type' | 'inputMode' | 'value' | 'defaultValue' | 'onChange'
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

export function PhoneField({
  value,
  defaultValue,
  onValueChange,
  autoComplete = 'tel',
  placeholder = russianPhoneTemplate,
  className,
  ...props
}: PhoneFieldProps) {
  const [uncontrolled, setUncontrolled] = useState(() => formatPhone(defaultValue ?? ''));
  const current = value === undefined ? uncontrolled : formatPhone(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const region = phoneRegion(current);
  const scaffold = phoneScaffold(current);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    if (input && input === input.ownerDocument.activeElement && caret !== null)
      input.setSelectionRange(caret, caret);
  });

  function change(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const native = event.nativeEvent as InputEvent;
    const next = phoneEdit(
      current,
      input.value,
      input.selectionStart ?? input.value.length,
      native.inputType,
    );
    if (next.value === current) {
      // The DOM may have dropped only punctuation while leaving the controlled value unchanged.
      input.value = current;
      input.setSelectionRange(next.caret, next.caret);
      return;
    }
    pendingCaret.current = next.caret;
    if (value === undefined) setUncontrolled(next.value);
    onValueChange?.(next.value);
  }

  return (
    <span className="phone-field">
      <span className="phone-field-flag" aria-hidden="true">
        {region ? countryFlag(region) : '🌐'}
      </span>
      {scaffold && (
        <span className="phone-field-scaffold" aria-hidden="true">
          <span>{current}</span>
          {scaffold}
        </span>
      )}
      <input
        {...props}
        ref={inputRef}
        className={className ? 'phone-field-input ' + className : 'phone-field-input'}
        type="tel"
        inputMode="tel"
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={current}
        onChange={change}
      />
    </span>
  );
}
