import { useState } from 'react';
import type { Book, LabelListItem } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { ActionButton } from '../../../components/ActionButton';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormDialog } from '../../../components/FormDialog';
import { TextField } from '../../../components/fields/TextField';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.reference.labels.books;

type Dialog = { kind: 'create' } | { kind: 'rename'; book: Book } | { kind: 'cabinet'; book: Book } | { kind: 'remove'; book: Book; account: string };

/** A new book of the label: a name and, optionally, its first cabinet (a Believe account of the label). */
function CreateBookDialog(props: { label: LabelListItem; onClose: () => void }) {
  const [name, setName] = useState('');
  const [cabinet, setCabinet] = useState('');
  const run = useAction(() => api.labels.createBook(props.label.id, { name: name.trim(), ...(cabinet.trim() ? { cabinets: [cabinet.trim()] } : {}) }), {
    invalidate: 'all',
    success: () => fmt(t.created, { name: name.trim() }),
  });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.create}
      subtitle={t.createHint}
      footer={
        <ActionButton name="book-submit" op="POST /labels/:id/books" isPending={run.isPending} isDisabled={name.trim() === ''} reason={ru.actions.hints.fillFields} onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}>
          {t.create}
        </ActionButton>
      }
    >
      <TextField name="book-name" label={t.name} value={name} onChange={setName} isRequired />
      <TextField name="book-cabinet" label={t.firstCabinet} value={cabinet} onChange={setCabinet} />
    </FormDialog>
  );
}

function RenameBookDialog(props: { book: Book; onClose: () => void }) {
  const [name, setName] = useState(props.book.name);
  const run = useAction(() => api.labels.renameBook(props.book.id, { name: name.trim() }), { invalidate: 'all', success: () => fmt(t.renamed, { name: name.trim() }) });
  const filled = name.trim() !== '' && name.trim() !== props.book.name;
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.rename}
      footer={
        <ActionButton name="book-rename-submit" op="PATCH /labels/books/:id" isPending={run.isPending} isDisabled={!filled} reason={ru.actions.hints.fillFields} onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}>
          {t.rename}
        </ActionButton>
      }
    >
      <TextField name="book-name" label={t.name} value={name} onChange={setName} isRequired />
    </FormDialog>
  );
}

function AddCabinetDialog(props: { book: Book; onClose: () => void }) {
  const [account, setAccount] = useState('');
  const run = useAction(() => api.labels.addBookCabinet(props.book.id, { account: account.trim() }), {
    invalidate: 'all',
    success: () => fmt(t.cabinetAdded, { account: account.trim(), book: props.book.name }),
  });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={fmt(t.addCabinetTo, { book: props.book.name })}
      subtitle={t.cabinetHint}
      footer={
        <ActionButton name="cabinet-submit" op="POST /labels/books/:id/cabinets" isPending={run.isPending} isDisabled={account.trim() === ''} reason={ru.actions.hints.fillFields} onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}>
          {t.addCabinet}
        </ActionButton>
      }
    >
      <TextField name="book-cabinet" label={ru.reference.labels.accountField} value={account} onChange={setAccount} isRequired />
    </FormDialog>
  );
}

function RemoveCabinetDialog(props: { book: Book; account: string; onClose: () => void }) {
  const run = useAction(() => api.labels.removeBookCabinet(props.book.id, props.account), {
    invalidate: 'all',
    success: () => fmt(t.cabinetRemoved, { account: props.account, book: props.book.name }),
  });
  return (
    <ConfirmDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.removeCabinet}
      lines={[fmt(t.removeLines.cabinet, { account: props.account, book: props.book.name }), t.removeLines.files]}
      isPending={run.isPending}
      confirmLabel={t.removeCabinet}
      onConfirm={() => run.mutate(undefined, { onSettled: props.onClose })}
    />
  );
}

/**
 * P17 «Книги» (D-425): the books of the label and the cabinets (Believe accounts) of each. A book is all the finances:
 * accruals, operations, payouts, advertising, holds; nothing nets between books, so a new book starts at zero.
 */
export function Books(props: { label: LabelListItem }) {
  const l = props.label;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  return (
    <section data-testid="label-books">
      <div className="mb-2 flex items-center gap-3">
        <h2 className="text-sm font-medium">{t.title}</h2>
        <ActionButton name="add-book" op="POST /labels/:id/books" variant="secondary" onPress={() => setDialog({ kind: 'create' })}>
          {t.create}
        </ActionButton>
      </div>
      <p className="mb-2 text-xs text-muted">{t.hint}</p>
      <ul className="flex flex-col gap-2">
        {l.books.map((b) => (
          <li key={b.id} data-testid={`book-${b.name}`} data-book-id={b.id} data-main={String(b.isMain)} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
            <span className="font-medium">{b.name}</span>
            {b.isMain ? <span className="text-xs text-muted">{t.main}</span> : null}
            <span className="text-muted">{t.cabinets}:</span>
            {b.cabinets.length === 0 ? <span className="text-muted">{t.noCabinets}</span> : null}
            {b.cabinets.map((acc) => (
              <span key={acc} data-testid={`cabinet-${b.name}-${acc}`} className="flex items-center gap-1 rounded border border-border px-2 py-0.5">
                {acc}
                <ActionButton name={`remove-cabinet-${b.name}-${acc}`} op="POST /labels/books/:id/cabinets/:account/remove" variant="tertiary" compact onPress={() => setDialog({ kind: 'remove', book: b, account: acc })}>
                  {t.removeCabinet}
                </ActionButton>
              </span>
            ))}
            <ActionButton name={`add-cabinet-${b.name}`} op="POST /labels/books/:id/cabinets" variant="secondary" compact onPress={() => setDialog({ kind: 'cabinet', book: b })}>
              {t.addCabinet}
            </ActionButton>
            <ActionButton name={`rename-book-${b.name}`} op="PATCH /labels/books/:id" variant="tertiary" compact onPress={() => setDialog({ kind: 'rename', book: b })}>
              {t.rename}
            </ActionButton>
          </li>
        ))}
      </ul>
      {dialog?.kind === 'create' ? <CreateBookDialog label={l} onClose={close} /> : null}
      {dialog?.kind === 'rename' ? <RenameBookDialog book={dialog.book} onClose={close} /> : null}
      {dialog?.kind === 'cabinet' ? <AddCabinetDialog book={dialog.book} onClose={close} /> : null}
      {dialog?.kind === 'remove' ? <RemoveCabinetDialog book={dialog.book} account={dialog.account} onClose={close} /> : null}
    </section>
  );
}
