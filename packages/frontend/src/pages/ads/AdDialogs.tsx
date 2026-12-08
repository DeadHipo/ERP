import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdView } from '@erp/shared/api-responses';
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
import { fmt, ru } from '../../i18n/ru';
import { SimpleTable, Td } from '../owners/components/Fact';
import { parseBatch } from './parse-batch';

const t = ru.ads;
const AMOUNT = /^\d+(\.\d{1,12})?$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISRC = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;

const expenseLine = (ad: AdView) => fmt(t.edit.lines.expense, { month: ad.month, isrc: ad.isrc, amount: formatMoney(ad.amount) });

/**
 * «Добавить расход» (D-340: a fact): ISRC, month, amount, payer, comment → ConfirmDialog → `POST /ads`. `isrc` presets
 * the dialog when it opens from a track.
 */
export function CreateAdDialog(props: { onClose: () => void; isrc?: string }) {
  const [isrc, setIsrc] = useState(props.isrc ?? '');
  const [month, setMonth] = useState('');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [confirm, setConfirm] = useState(false);
  // the payer (D-169): every record names the own label whose book it charges; the switch of the header is the default
  const { labelId, setLabelId, labelName } = useLabelChoice();
  const typedIsrc = isrc.trim();
  const run = useAction(
    () =>
      api.ads.apply({
        items: [
          {
            isrc: typedIsrc,
            month: month.trim(),
            amount: amount.trim(),
            ...(comment.trim() ? { comment: comment.trim() } : {}),
            labelId,
          },
        ],
      }),
    {
      invalidate: 'all',
      success: (r) => fmt(t.create.toast, { amount: formatMoney(r.created[0]?.amount ?? amount.trim()) }),
    },
  );
  const filled = ISRC.test(typedIsrc) && labelId !== '' && MONTH.test(month.trim()) && AMOUNT.test(amount.trim()) && /[1-9]/.test(amount);
  return (
    <>
      <FormDialog
        isOpen
        onOpenChange={(o) => (o ? null : props.onClose())}
        title={t.create.title}
        subtitle={t.create.subtitle}
        footer={
          <ActionButton
            name="ad-create-submit" op="POST /ads/apply"
            isDisabled={!filled}
            reason={filled ? undefined : ru.actions.hints.fillFields}
            isPending={run.isPending}
            onPress={() => setConfirm(true)}
          >
            {t.create.submit}
          </ActionButton>
        }
      >
        <TextField name="ad-isrc" label={t.create.isrc} value={isrc} onChange={setIsrc} isRequired />
        <TextField name="ad-month" label={t.create.month} value={month} onChange={setMonth} isRequired placeholder="2026-10" />
        <TextField name="ad-amount" label={t.create.amount} value={amount} onChange={setAmount} isRequired placeholder="40.00" />
        <LabelField name="ad-label" label={t.create.label} value={labelId} onChange={setLabelId} isRequired />
        <span className="text-xs text-muted">{t.create.labelHint}</span>
        <TextField name="ad-comment" label={t.create.comment} value={comment} onChange={setComment} />
      </FormDialog>
      <ConfirmDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={t.create.confirmTitle}
        lines={[
          fmt(t.create.lines.isrc, { isrc: typedIsrc.toUpperCase() }),
          fmt(t.create.lines.month, { month: month.trim() }),
          fmt(t.create.lines.amount, { amount: AMOUNT.test(amount.trim()) ? formatMoney(amount.trim()) : amount }),
          fmt(t.create.lines.label, { label: labelName }),
        ]}
        isPending={run.isPending}
        onConfirm={() => run.mutate(undefined, { onSuccess: props.onClose, onSettled: () => setConfirm(false) })}
      />
    </>
  );
}

const PREVIEW_ROWS = 100;

/** «Добавить списком»: pasted lines checked in place → ConfirmDialog → one `POST /ads`. */
export function BatchAdDialog(props: { onClose: () => void }) {
  const b = t.batch;
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState(false);
  const { labelId, setLabelId, labelName } = useLabelChoice(); // the payer of every line (D-169)
  const rows = parseBatch(text);
  const good = rows.filter((r) => r.error === null);
  const bad = rows.filter((r) => r.error !== null);
  const run = useAction(
    () =>
      api.ads.apply({
        items: good.map((r) => ({
          isrc: r.isrc,
          month: r.month,
          amount: r.amount,
          ...(r.comment ? { comment: r.comment } : {}),
          labelId,
        })),
      }),
    {
      invalidate: 'all',
      success: (r) => fmt(b.toast, { created: r.created.length, skipped: 0 }),
    },
  );
  const ready = good.length > 0 && bad.length === 0 && labelId !== '';
  return (
    <>
      <FormDialog
        isOpen
        onOpenChange={(o) => (o ? null : props.onClose())}
        title={b.title}
        subtitle={b.subtitle}
        footer={
          <ActionButton
            name="ad-batch-submit" op="POST /ads/apply"
            isDisabled={!ready}
            reason={ready ? undefined : ru.actions.hints.fillFields}
            isPending={run.isPending}
            onPress={() => setConfirm(true)}
          >
            {b.submit}
          </ActionButton>
        }
      >
        <LabelField name="ad-batch-label" label={b.label} value={labelId} onChange={setLabelId} isRequired />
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
            <SimpleTable head={[b.cols.line, b.cols.isrc, b.cols.month, b.cols.amount, b.cols.error]} testId="ad-batch-preview">
              {[...bad, ...good].slice(0, PREVIEW_ROWS).map((r) => (
                <tr key={r.line} data-testid={`ad-batch-row-${r.line}`}>
                  <Td>{r.line}</Td>
                  <Td>{r.isrc}</Td>
                  <Td>{r.month}</Td>
                  <Td>{r.amount}</Td>
                  <Td>{r.error ? <span className="text-danger">{b.errors[r.error]}</span> : b.ok}</Td>
                </tr>
              ))}
            </SimpleTable>
          </div>
        ) : null}
      </FormDialog>
      <ConfirmDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={b.confirmTitle}
        lines={[fmt(b.lines.count, { n: good.length }), fmt(b.lines.label, { label: labelName }), b.lines.effect]}
        isPending={run.isPending}
        onConfirm={() => run.mutate(undefined, { onSuccess: props.onClose, onSettled: () => setConfirm(false) })}
      />
    </>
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
  const [comment, setComment] = useState(ad.comment);
  const [confirm, setConfirm] = useState(false);
  const labelChanged = labelId !== '' && labelId !== ad.labelId;
  const commentChanged = comment.trim() !== ad.comment;
  const nameOf = (id: string) => own.find((l) => l.id === id)?.name ?? id;
  const run = useAction(
    () => api.ads.update(ad.id, { ...(labelChanged ? { labelId } : {}), ...(commentChanged ? { comment: comment.trim() } : {}) }),
    { invalidate: 'all', success: () => t.edit.toast },
  );
  const filled = labelId !== '' && (labelChanged || commentChanged);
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
