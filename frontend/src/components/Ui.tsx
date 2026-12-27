import { ValidatedForm } from './FormValidation';
import { createContext, useContext, useId, useRef, useState, useEffect } from 'react';
import type { ReactNode, FormHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { WorkspaceIcon } from './Icons';

export function Dialog({
  open,
  title,
  children,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    heading = useId();
  useEffect(() => {
    const node = ref.current;
    if (open && !node?.open) node?.showModal();
    if (!open && node?.open) node.close();
  }, [open]);
  return createPortal(
    <dialog
      ref={ref}
      className="ui-dialog"
      aria-labelledby={heading}
      onCancel={onClose}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <header className="ui-dialog-heading">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Закрыть диалог" onClick={onClose}>
          <WorkspaceIcon name="close" />
        </button>
      </header>
      <div className="ui-dialog-content">{children}</div>
    </dialog>,
    document.body,
  );
}
export function ActionMenu({
  children,
  label = 'Действия',
}: {
  children: ReactNode;
  label?: string;
}) {
  const id = useId(),
    ref = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  return (
    <span className="action-menu">
      <button
        type="button"
        ref={trigger}
        className="icon-button"
        aria-label={label}
        aria-haspopup="menu"
        popoverTarget={id}
        onClick={() => {
          const r = trigger.current!.getBoundingClientRect();
          setPosition({
            top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 180)),
            left: Math.max(8, Math.min(r.right - 224, window.innerWidth - 232)),
          });
        }}
      >
        <WorkspaceIcon name="more" />
      </button>
      {createPortal(
        <div
          id={id}
          ref={ref}
          popover="auto"
          role="menu"
          aria-label={label}
          className="ui-menu"
          style={{ ...position, maxHeight: Math.max(80, window.innerHeight - position.top - 8) }}
          onToggle={(e) => {
            if ((e.nativeEvent as ToggleEvent).newState === 'open') {
              const items = ref.current?.querySelectorAll<HTMLElement>('button,a[href]');
              items?.forEach((item) => item.setAttribute('role', 'menuitem'));
              items?.[0]?.focus();
            }
          }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button,a')) ref.current?.hidePopover();
          }}
          onKeyDown={(e) => {
            const items = Array.from(
              ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled),a[href]'),
            );
            const i = items.indexOf(document.activeElement as HTMLElement);
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
              e.preventDefault();
              items[
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? items.length - 1
                    : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              ]?.focus();
            }
          }}
        >
          {children}
        </div>,
        document.body,
      )}
    </span>
  );
}
export function ActionForm({
  title = 'Изменить параметры',
  initiallyOpen = false,
  validateFields = false,
  triggerClassName = 'secondary',
  children,
  onSubmit,
  ...props
}: FormHTMLAttributes<HTMLFormElement> & {
  title?: string;
  initiallyOpen?: boolean;
  validateFields?: boolean;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const Form = validateFields ? ValidatedForm : 'form';
  return (
    <>
      <button type="button" className={triggerClassName} onClick={() => setOpen(true)}>
        {title}
      </button>
      <Dialog open={open} title={title} onClose={() => setOpen(false)}>
        <Form
          {...props}
          onSubmit={async (e) => {
            await onSubmit?.(e);
            setOpen(false);
          }}
        >
          {children}
          <button type="button" className="text-button" onClick={() => setOpen(false)}>
            Отмена
          </button>
        </Form>
      </Dialog>
    </>
  );
}
type Confirmation = { title: string; description?: string };
const ConfirmContext = createContext<(options: Confirmation) => Promise<boolean>>(
  async () => false,
);
export function UiProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Confirmation>();
  const resolver = useRef<((value: boolean) => void) | undefined>(undefined);
  const finish = (answer: boolean) => {
    resolver.current?.(answer);
    resolver.current = undefined;
    setPending(undefined);
  };
  return (
    <ConfirmContext.Provider
      value={(options) =>
        new Promise((resolve) => {
          resolver.current = resolve;
          setPending(options);
        })
      }
    >
      {children}
      <Dialog
        open={!!pending}
        title={pending?.title || 'Подтверждение'}
        onClose={() => finish(false)}
      >
        <p>{pending?.description || 'Подтвердите выполнение действия.'}</p>
        <div className="ui-actions">
          <button type="button" className="secondary" onClick={() => finish(false)}>
            Отмена
          </button>
          <button type="button" onClick={() => finish(true)}>
            Подтвердить
          </button>
        </div>
      </Dialog>
    </ConfirmContext.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmContext);
export function EditHeading({ back = '/profile' }: { back?: string }) {
  return (
    <Link className="text-button" to={back}>
      ← Назад
    </Link>
  );
}
export function UnsavedChanges({ dirty }: { dirty: boolean }) {
  const confirm = useConfirm(),
    navigate = useNavigate(),
    allowed = useRef(false);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty && !allowed.current) e.preventDefault();
    };
    const link = (e: MouseEvent) => {
      if (
        !dirty ||
        allowed.current ||
        e.button !== 0 ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      const anchor = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
      const target = new URL(anchor.href);
      if (
        target.origin !== location.origin ||
        target.pathname + target.search === location.pathname + location.search
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      void confirm({
        title: 'Оставить несохранённые изменения?',
        description: 'Введённые данные не будут сохранены.',
      }).then((yes) => {
        if (yes) {
          allowed.current = true;
          navigate(target.pathname + target.search + target.hash);
        }
      });
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', link, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', link, true);
    };
  }, [dirty, confirm, navigate]);
  return null;
}
export const EditorContext = createContext<HTMLDivElement | null>(null);
export function EditorForm({
  editorId,
  title,
  children,
  onSubmit,
  ...props
}: FormHTMLAttributes<HTMLFormElement> & { editorId: string; title: string }) {
  const { pathname, search } = useLocation(),
    host = useContext(EditorContext);
  const [dirty, setDirty] = useState(false);
  const base = pathname.split('/edit/')[0]!;
  const selected = pathname === base + '/edit/' + editorId;
  if (!selected)
    return (
      <Link className="text-button" to={base + '/edit/' + editorId + search}>
        {title}
      </Link>
    );
  if (!host) return null;
  return createPortal(
    <div className="editor-screen">
      <UnsavedChanges dirty={dirty} />
      <Link className="text-button" to={base + search}>
        ← Назад
      </Link>
      <h2>{title}</h2>
      <form
        {...props}
        onChange={() => setDirty(true)}
        onSubmit={async (e) => {
          await onSubmit?.(e);
        }}
      >
        {children}
        <Link className="text-button" to={base + search}>
          Отмена
        </Link>
      </form>
    </div>,
    host,
  );
}
