import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Drawer } from '@heroui/react';
import { ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { HiddenRacDialogAnchor } from '../HiddenRacDialogAnchor';
import { ru } from '../../i18n/ru';

/**
 * The preview panel of a row (D-263) as an overlay: about half of the screen from the right (the whole width on a
 * narrow one) over a dimmed page. Esc, a click on the dimmed page and the close button close it. `children` is
 * the panel of the open record; while the overlay slides out, the last one stays inside.
 */
export function PreviewOverlay(props: { open: boolean; onClose: () => void; label: string; children: ReactNode | null }) {
  // the panel stays inside while the overlay slides out
  const last = useRef<ReactNode | null>(null);
  if (props.children) last.current = props.children;
  return (
    <Drawer isOpen={props.open} onOpenChange={(open) => (open ? null : props.onClose())}>
      <HiddenRacDialogAnchor />
      <Drawer.Backdrop variant="opaque">
        <Drawer.Content placement="right">
          <Drawer.Dialog
            aria-label={props.label}
            data-testid="preview-panel"
            className="overflow-y-auto"
            style={{ width: 'min(100vw, max(36rem, 50vw))', maxWidth: 'none' }}
          >
            {props.children ?? last.current}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  );
}

/**
 * The frame of a preview panel (D-263): the heading, the previous / next record of the list (‹ ›, and ↑ / ↓ while
 * the panel is shown), the close button, a link to the full card; the body is the kind's own. `kind` and
 * `id` name the record (`data-preview="<kind>:<id>"`).
 */
export function EntityPanel(props: {
  kind: string;
  id: string;
  heading: ReactNode;
  cardHref: string;
  onClose: () => void;
  /** The previous / next record of the list on the screen; absent at its ends. */
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  children: ReactNode;
}) {
  const t = ru.common.preview;
  const { onPrev, onNext } = props;
  // ↑ / ↓ anywhere while the panel is shown (the focus starts on the dialog itself), not inside a field
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [role="listbox"]')) return;
      if (e.key === 'ArrowUp' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowDown' && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onPrev, onNext]);
  const iconButton = 'rounded-md p-1 text-muted hover:bg-default hover:text-foreground disabled:pointer-events-none disabled:opacity-40';
  return (
    <div className="flex flex-col gap-4" data-preview={`${props.kind}:${props.id}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">{props.heading}</div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className={iconButton} data-testid="preview-prev" aria-label={t.prev} disabled={!onPrev} onClick={onPrev}>
            <ChevronLeftIcon className="size-5" />
          </button>
          <button type="button" className={iconButton} data-testid="preview-next" aria-label={t.next} disabled={!onNext} onClick={onNext}>
            <ChevronRightIcon className="size-5" />
          </button>
          <button type="button" className={iconButton} data-testid="preview-close" aria-label={t.close} onClick={props.onClose}>
            <XMarkIcon className="size-5" />
          </button>
        </div>
      </div>
      <Link to={props.cardHref} className="text-sm text-accent hover:underline" data-testid="preview-card-link">
        {t.toCard} →
      </Link>
      {props.children}
    </div>
  );
}
