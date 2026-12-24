import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { adExpenseInput } from '@erp/shared/api-schemas';
import type { AdsPreview, AdView } from '@erp/shared/api-responses';
import * as api from '../../api/client';
import { adQueries } from '../../api/queries/ads';
import { useAction } from '../../api/queries/core';
import { ActionButton } from '../../components/ActionButton';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useOwnLabels } from '../../components/LabelSwitch';
import { QueryView } from '../../components/PageState';
import { FormDialog } from '../../components/FormDialog';
import { TextField } from '../../components/fields/TextField';
import { formatMoney } from '../../lib/money';
import { LabelField, useLabelChoice } from '../../components/fields/LabelField';
import { BookField } from '../../components/fields/BookField';
import { useBookChoice, useBooksOf } from '../../lib/book';

import { fmt, ru } from '../../i18n/ru';
import { SimpleTable, Td } from '../owners/components/Fact';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { parseBatch } from './parse-batch';

const t = ru.ads;
const AMOUNT = /^\d+(\.\d{1,12})?$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISRC = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;

const expenseLine = (ad: AdView) => fmt(t.edit.lines.expense, { month: ad.month, isrc: ad.isrc, amount: formatMoney(ad.amount) });

type AdItem = z.input<typeof adExpenseInput>;

/**
 * The preview → apply of expenses (D-342): «Проверить» (`POST /ads/preview`, nothing written) says per row what it
 * charges to the artists and leaves unrecovered, and its hints; «Записать» (`POST /ads/apply`) writes the same items,
 * all or nothing. Changed items need a new preview.
 */
function useAdsApply(
  items: readonly AdItem[],
  opts: { ready: boolean; selectable?: boolean; onDone: () => void; success: (n: number) => string },
) {
  const key = JSON.stringify(items);
  const [preview, setPreview] = useState<{ key: string; result: AdsPreview; picks: boolean[] } | null>(null);
  const check = useAction(() => api.ads.preview({ items: [...items] }), { invalidate: 'reference' });
  const fresh = preview?.key === key ? preview : null;
  // D-343: with `selectable` a row of the preview is sent only when checked; a repeat (`same_as`) or an error starts unchecked
  const picks = opts.selectable ? (fresh?.picks ?? []) : items.map(() => true);
  const chosen = items.filter((_, i) => picks[i] === true);
  const save = useAction(() => api.ads.apply({ items: chosen }), {
    invalidate: 'all',
    success: (r) => opts.success(r.created.length),
    // the world changed since the preview (a row is refused now): the toast says so and the preview is dropped
    handled: (e) => {
      if (e.code === 'ads_invalid') setPreview(null);
      return false;
    },
  });
  const firstPicks = (r: AdsPreview) => r.rows.map((x) => x.class === 'new' && !x.warnings.some((w) => w.code === 'same_as'));
  const current = fresh ? fresh.result : null;
  const pickedError = current ? current.rows.some((x, i) => picks[i] === true && x.class === 'error') : false;
  const saveReason = !current
    ? t.create.previewNeeded
    : opts.selectable
      ? pickedError
        ? t.create.previewErrors
        : chosen.length === 0
          ? t.create.nothing
          : undefined
      : current.totals.errors > 0
        ? t.create.previewErrors
        : undefined;
  return {
    current,
    picks,
    setPick: (i: number, on: boolean) => setPreview((p) => (p ? { ...p, picks: p.picks.map((v, j) => (j === i ? on : v)) } : p)),
    previewButton: (
      <ActionButton
        name="ad-preview"
        op="POST /ads/preview"
        variant="secondary"
        isPending={check.isPending}
        isDisabled={!opts.ready}
        reason={ru.actions.hints.fillFields}
        onPress={() => check.mutate(undefined, { onSuccess: (r) => setPreview({ key, result: r, picks: firstPicks(r) }) })}
      >
        {t.create.preview}
      </ActionButton>
    ),
    saveButton: (name: string) => (
      <ActionButton
        name={name}
        op="POST /ads/apply"
        isPending={save.isPending}
        isDisabled={saveReason !== undefined}
        reason={saveReason}
        onPress={() => save.mutate(undefined, { onSuccess: opts.onDone })}
      >
        {t.create.submit}
      </ActionButton>
    ),
  };
}

/** The hints of a preview row (never refusals). */
function Warnings(props: { warnings: AdsPreview['rows'][number]['warnings'] }) {
  const w = t.preview.warnings;
  return (
    <span className="flex flex-col text-xs text-warning">
      {props.warnings.map((x) => (
        <span key={x.code} data-testid={`ad-warning-${x.code}`}>
          {x.code === 'outside_book' ? fmt(w.outside_book, { book: x.bookLabelName ?? '' }) : w[x.code]}
          {x.code === 'same_as' && x.adId ? (
            <>
              {' '}
              <EntityLink kind="ad" id={x.adId} label="→" />
            </>
          ) : null}
        </span>
      ))}
    </span>
  );
}

/**
 * «Добавить расход» (D-340: a fact): ISRC, month, amount, payer, comment → «Проверить» (who is charged what) →
 * «Записать». `isrc` presets the dialog when it opens from a track.
 */
export function CreateAdDialog(props: { onClose: () => void; isrc?: string }) {
  const [isrc, setIsrc] = useState(props.isrc ?? '');
  const [month, setMonth] = useState('');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  // the payer (D-169): every record names the own label whose book it charges; the switch of the header is the default
  const { labelId, setLabelId } = useLabelChoice();
  // D-425: the expense charges one book of the payer (default: the book of the switch, else the main one)
  const book = useBookChoice(labelId);
  const typedIsrc = isrc.trim();
  const items: AdItem[] = [
    {
      isrc: typedIsrc,
      month: month.trim(),
      amount: amount.trim(),
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      labelId,
      ...(book.bookId ? { bookId: book.bookId } : {}),
    },
  ];
  const filled = ISRC.test(typedIsrc) && labelId !== '' && MONTH.test(month.trim()) && AMOUNT.test(amount.trim()) && /[1-9]/.test(amount);
  const flow = useAdsApply(items, {
    ready: filled,
    onDone: props.onClose,
    success: () => fmt(t.create.toast, { amount: AMOUNT.test(amount.trim()) ? formatMoney(amount.trim()) : amount }),
  });
  const row = flow.current?.rows[0];
  const p = t.preview;
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.create.title}
      subtitle={t.create.subtitle}
      footer={
        <>
          {flow.previewButton}
          {flow.saveButton('ad-create-submit')}
        </>
      }
    >
      <TextField name="ad-isrc" label={t.create.isrc} value={isrc} onChange={setIsrc} isRequired />
      <TextField name="ad-month" label={t.create.month} value={month} onChange={setMonth} isRequired placeholder="2026-10" />
      <TextField name="ad-amount" label={t.create.amount} value={amount} onChange={setAmount} isRequired placeholder="40.00" />
      <LabelField name="ad-label" label={t.create.label} value={labelId} onChange={setLabelId} isRequired />
      {book.needed ? <BookField name="ad-book" value={book.bookId} onChange={book.setBookId} books={book.books} /> : null}
      <span className="text-xs text-muted">{t.create.labelHint}</span>
      <TextField name="ad-comment" label={t.create.comment} value={comment} onChange={setComment} />
      {row ? (
        <div className="flex flex-col gap-1 rounded-lg border border-border p-2 text-sm" data-testid="ad-preview" data-class={row.class} data-status={row.status ?? ''}>
          {row.error ? (
            <span className="text-danger" data-testid="ad-preview-error">
              {row.error.message}
            </span>
          ) : (
            <>
              <span>
                {p.status}: {row.status ? t.status[row.status] : '—'}
              </span>
              <span data-col="charged">
                {p.charged}: <Money value={row.charged} />
              </span>
              <span data-col="unrecovered">
                {p.unrecovered}: <Money value={row.unrecovered} />
              </span>
            </>
          )}
          <Warnings warnings={row.warnings} />
        </div>
      ) : null}
    </FormDialog>
  );
}

const PREVIEW_ROWS = 100;

/**
 * «Добавить списком»: pasted lines checked in place (`parse-batch.ts`), then the same preview → apply as one expense:
 * the API's rows say what each line charges and its hints.
 */
export function BatchAdDialog(props: { onClose: () => void }) {
  const b = t.batch;
  const [text, setText] = useState('');
  const { labelId, setLabelId } = useLabelChoice(); // the payer of every line (D-169)
  const book = useBookChoice(labelId); // D-425: and its book
  const rows = parseBatch(text);
  const good = rows.filter((r) => r.error === null);
  const bad = rows.filter((r) => r.error !== null);
  const items: AdItem[] = good.map((r) => ({
    isrc: r.isrc,
    month: r.month,
    amount: r.amount,
    ...(r.comment ? { comment: r.comment } : {}),
    labelId,
    ...(book.bookId ? { bookId: book.bookId } : {}),
  }));
  // D-343: the lines with an error are shown and never sent; the rest is previewed, a repeat unchecked
  const flow = useAdsApply(items, {
    selectable: true,
    ready: good.length > 0 && labelId !== '',
    onDone: props.onClose,
    success: (n) => fmt(b.toast, { created: n }),
  });
  const answer = flow.current;
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={b.title}
      subtitle={b.subtitle}
      footer={
        <>
          {flow.previewButton}
          {flow.saveButton('ad-batch-submit')}
        </>
      }
    >
      <LabelField name="ad-batch-label" label={b.label} value={labelId} onChange={setLabelId} isRequired />
      {book.needed ? <BookField name="ad-batch-book" value={book.bookId} onChange={book.setBookId} books={book.books} /> : null}
      <label className="flex flex-col gap-1 text-sm">
        {b.text}
        <textarea
          data-testid="field-ad-batch"
          className="min-h-32 rounded-lg border border-border bg-transparent p-2 font-mono text-xs"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'QZTST2600001;2026-10;40.00;промо'}
        />
      </label>
      {rows.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          <span data-testid="ad-batch-counts">
            {fmt(b.good, { n: good.length })} · <span className={bad.length > 0 ? 'text-danger' : ''}>{fmt(b.bad, { n: bad.length })}</span>
          </span>
          {answer ? (
            <span
              data-testid="ad-batch-preview-totals"
              data-new={answer.totals.new}
              data-errors={answer.totals.errors}
              data-warnings={answer.totals.warnings}
            >
              {fmt(t.preview.newRows, { n: answer.totals.new })} · {fmt(t.preview.errors, { n: answer.totals.errors })} · {t.preview.charged}:{' '}
              <span data-col="charged">
                <Money value={answer.totals.charged} />
              </span>{' '}
              · {t.preview.unrecovered}:{' '}
              <span data-col="unrecovered">
                <Money value={answer.totals.unrecovered} />
              </span>
            </span>
          ) : null}
          <SimpleTable head={[b.cols.send, b.cols.line, b.cols.isrc, b.cols.month, b.cols.amount, b.cols.error, b.cols.charged, b.cols.unrecovered]} testId="ad-batch-preview">
            {[...bad, ...good].slice(0, PREVIEW_ROWS).map((r) => {
              // the answer row of a good line: the items are the good lines in order
              const at = r.error === null ? good.indexOf(r) : -1;
              const res = at >= 0 && answer ? answer.rows[at] : undefined;
              return (
                <tr key={r.line} data-testid={`ad-batch-row-${r.line}`} data-class={res?.class ?? ''} data-picked={res ? String(flow.picks[at] === true) : ''}>
                  <Td>
                    {res ? (
                      <input
                        type="checkbox"
                        data-testid={`ad-batch-pick-${r.line}`}
                        aria-label={b.cols.send}
                        checked={flow.picks[at] === true}
                        onChange={(e) => flow.setPick(at, e.target.checked)}
                      />
                    ) : null}
                  </Td>
                  <Td>{r.line}</Td>
                  <Td>{r.isrc}</Td>
                  <Td>{r.month}</Td>
                  <Td>{r.amount}</Td>
                  <Td>
                    {r.error ? <span className="text-danger">{b.errors[r.error]}</span> : res?.error ? <span className="text-danger">{res.error.message}</span> : b.ok}
                    {res ? <Warnings warnings={res.warnings} /> : null}
                  </Td>
                  <Td col="charged">{res ? <Money value={res.charged} /> : null}</Td>
                  <Td col="unrecovered">{res ? <Money value={res.unrecovered} /> : null}</Td>
                </tr>
              );
            })}
          </SimpleTable>
        </div>
      ) : null}
    </FormDialog>
  );
}

/**
 * «Изменить» (D-340): the payer (D-169) and the comment, the only changes of a fact → a confirmation that says the
 * balances are recalculated → `PATCH /ads/:id` (the payer is sent only when it changed).
 */
export function EditAdDialog(props: { ad: AdView; onClose: () => void }) {
  const ad = props.ad;
  const own = useOwnLabels();
  const [labelId, setLabelId] = useState(ad.labelId);
  // D-425: the book the expense charges; its own book until another is chosen
  const books = useBooksOf(labelId);
  const [pickedBook, setPickedBook] = useState(ad.bookId ?? '');
  const bookId = books.some((x) => x.id === pickedBook) ? pickedBook : (books.find((x) => x.isMain)?.id ?? '');
  const bookChanged = bookId !== '' && bookId !== (ad.bookId ?? '');
  const [comment, setComment] = useState(ad.comment);
  const [confirm, setConfirm] = useState(false);
  const labelChanged = labelId !== '' && labelId !== ad.labelId;
  const commentChanged = comment.trim() !== ad.comment;
  const nameOf = (id: string) => own.find((l) => l.id === id)?.name ?? id;
  const run = useAction(
    () => api.ads.update(ad.id, { ...(labelChanged || bookChanged ? { labelId, ...(bookId ? { bookId } : {}) } : {}), ...(commentChanged ? { comment: comment.trim() } : {}) }),
    { invalidate: 'all', success: () => t.edit.toast },
  );
  const filled = labelId !== '' && (labelChanged || bookChanged || commentChanged);
  return (
    <>
      <FormDialog
        isOpen
        onOpenChange={(o) => (o ? null : props.onClose())}
        title={t.edit.title}
        footer={
          <ActionButton
            name="ad-edit-submit" op="PATCH /ads/:id"
            isDisabled={!filled}
            reason={filled ? undefined : ru.actions.hints.fillFields}
            isPending={run.isPending}
            onPress={() => setConfirm(true)}
          >
            {t.edit.submit}
          </ActionButton>
        }
      >
        <div className="text-sm">{expenseLine(ad)}</div>
        <LabelField name="ad-edit-label" label={t.edit.label} value={labelId} onChange={setLabelId} isRequired />
        {books.length > 1 ? <BookField name="ad-edit-book" value={bookId} onChange={setPickedBook} books={books} /> : null}
        <span className="text-xs text-muted">{t.create.labelHint}</span>
        <TextField name="ad-edit-comment" label={t.create.comment} value={comment} onChange={setComment} />
      </FormDialog>
      <ConfirmDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={t.edit.confirmTitle}
        lines={[
          expenseLine(ad),
          ...(labelChanged ? [fmt(t.edit.lines.label, { from: nameOf(ad.labelId), to: nameOf(labelId) })] : []),
          ...(commentChanged ? [comment.trim()] : []),
          t.edit.lines.recalc,
        ]}
        isPending={run.isPending}
        onConfirm={() => run.mutate(undefined, { onSuccess: props.onClose, onSettled: () => setConfirm(false) })}
      />
    </>
  );
}

/**
 * The edit dialog of a P21 row (`adOutsideBook`, D-169): the row carries only `adId`, so the record
 * is read (`GET /ads/:id`) and `EditAdDialog` opens on it; while it loads the dialog shows the state of the read.
 */
export function EditAdByIdDialog(props: { adId: string; onClose: () => void }) {
  const query = useQuery(adQueries.detail(props.adId));
  if (query.data) return <EditAdDialog ad={query.data} onClose={props.onClose} />;
  return (
    <FormDialog isOpen onOpenChange={(o) => (o ? null : props.onClose())} title={t.edit.title}>
      <QueryView query={query} money>
        {() => null}
      </QueryView>
    </FormDialog>
  );
}

/** «Отменить»: a reason, then `POST /ads/:id/deactivate`. */
export function DeactivateAdDialog(props: { ad: AdView; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const run = useAction(() => api.ads.deactivate(props.ad.id, { reason: reason.trim() }), {
    invalidate: 'all',
    success: () => t.deactivate.toast,
  });
  return (
    <>
      <FormDialog
        isOpen
        onOpenChange={(o) => (o ? null : props.onClose())}
        title={t.deactivate.title}
        footer={
          <ActionButton
            name="ad-deactivate-submit" op="POST /ads/:id/deactivate"
            variant="danger"
            isDisabled={reason.trim() === ''}
            isPending={run.isPending}
            onPress={() => setConfirm(true)}
          >
            {t.deactivate.submit}
          </ActionButton>
        }
      >
        <div className="text-sm">{expenseLine(props.ad)}</div>
        <TextField name="ad-deactivate-reason" label={t.deactivate.reason} value={reason} onChange={setReason} isRequired />
      </FormDialog>
      <ConfirmDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={t.deactivate.title}
        lines={[
          expenseLine(props.ad),
          fmt(t.deactivate.lines.reason, { reason: reason.trim() }),
          t.deactivate.lines.irreversible,
        ]}
        isPending={run.isPending}
        onConfirm={() => run.mutate(undefined, { onSuccess: props.onClose, onSettled: () => setConfirm(false) })}
      />
    </>
  );
}
