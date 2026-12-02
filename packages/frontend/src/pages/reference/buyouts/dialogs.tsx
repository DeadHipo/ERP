import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { buyoutItemSpec } from '@erp/shared/api-schemas';
import type { BuyoutDeal } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { useAction } from '../../../api/queries/core';
import { ownerQueries } from '../../../api/queries/owners';
import { ActionButton } from '../../../components/ActionButton';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormDialog } from '../../../components/FormDialog';
import { useOwnLabels } from '../../../components/LabelSwitch';
import { DateField } from '../../../components/fields/DateField';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { SelectField } from '../../../components/fields/SelectField';
import { TextField } from '../../../components/fields/TextField';
import { BUYOUT_FROM_START } from '../../../lib/buyouts';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.buyouts;
const d = t.dialog;
type ItemSpec = z.input<typeof buyoutItemSpec>;
type Warning = { code: 'no_split' | 'seller_not_in_split'; isrc: string };
const NO_LABEL = '__none__';

/** The success toast of a write that adds items: the text and every warning of the backend (no_split, seller_not_in_split). */
const withWarnings = (text: string, warnings: readonly Warning[]) =>
  [text, ...warnings.map((w) => fmt(t.warnings[w.code], { isrc: w.isrc }))].join('. ');

/** A document of the deal: a typed search of the documents of kind «выкуп» (the backend checks the owner). */
function DealDocumentPicker(props: { value: string | null; onChange: (id: string | null) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <EntityPicker name="buyout-document" label={d.document} kind="documents" value={props.value} onChange={(id) => props.onChange(id)} accept={(i) => i.kind === 'buyout'} />
      <span className="text-xs text-muted">{d.documentHint}</span>
    </div>
  );
}

/** The buying own label of a deal (optional). */
function BuyerLabelField(props: { value: string; onChange: (v: string) => void }) {
  const own = useOwnLabels();
  return (
    <SelectField
      name="buyout-buyer-label"
      label={d.buyerLabel}
      value={props.value || NO_LABEL}
      onChange={(v) => props.onChange(v === NO_LABEL ? '' : v)}
      options={[{ id: NO_LABEL, label: d.noBuyerLabel }, ...own.map((l) => ({ id: l.id, label: l.name }))]}
    />
  );
}

/** The buyout date shared by the items added, and the «с самого начала» checkbox (start 1970-01-01). */
function DatesFields(props: { date: string; setDate: (v: string) => void; fromStart: boolean; setFromStart: (v: boolean) => void }) {
  return (
    <>
      <DateField name="buyout-date" label={d.buyoutDate} value={props.date} onChange={props.setDate} isRequired />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" data-testid="field-buyout-from-start" checked={props.fromStart} onChange={(e) => props.setFromStart(e.currentTarget.checked)} />
        {d.fromStart}
      </label>
    </>
  );
}

/** One item of the add form: the ISRC is picked (or fixed), the seller is a pseudonym of the owner of the deal. */
type Row = { key: string; isrc: string | null; artistId: string | null; points: string };
const emptyRow = (n: number, isrc: string | null = null): Row => ({ key: `r${n}`, isrc, artistId: null, points: '' });

const specOf = (row: Row, date: string, fromStart: boolean): ItemSpec => ({
  isrc: row.isrc ?? '',
  artistId: row.artistId ?? '',
  boughtPoints: row.points.trim() === '' ? null : row.points.trim(),
  buyoutDate: date,
  startDate: fromStart ? BUYOUT_FROM_START : null,
});

/** «Новая сделка» (`POST /buyouts`): the owner, the buying label, the document and the note; items are added on the card. */
export function CreateDealDialog(props: { onClose: (dealId?: string) => void }) {
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [labelId, setLabelId] = useState('');
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const run = useAction(
    () =>
      api.buyouts.create({
        ownerId: ownerId ?? '',
        ...(labelId ? { buyerLabelId: labelId } : {}),
        ...(documentId ? { documentId } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    { invalidate: 'all', success: () => d.created },
  );
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={d.createTitle}
      subtitle={d.createSubtitle}
      footer={
        <ActionButton
          name="buyout-create-submit"
          op="POST /buyouts"
          isDisabled={!ownerId}
          reason={ru.actions.hints.fillFields}
          isPending={run.isPending}
          onPress={() => run.mutate(undefined, { onSuccess: (deal) => props.onClose(deal.id) })}
        >
          {d.submit}
        </ActionButton>
      }
    >
      <EntityPicker name="buyout-owner" label={d.owner} kind="owners" value={ownerId} onChange={(id) => setOwnerId(id)} />
      <BuyerLabelField value={labelId} onChange={setLabelId} />
      <DealDocumentPicker value={documentId} onChange={setDocumentId} />
      <TextField name="buyout-note" label={d.note} value={note} onChange={setNote} />
    </FormDialog>
  );
}

/** «Изменить» (`PATCH /buyouts/:id`): the document (or none again), the note and the buying label; only what changed is sent. */
export function EditDealDialog(props: { deal: BuyoutDeal; onClose: () => void }) {
  const deal = props.deal;
  const [documentId, setDocumentId] = useState<string | null>(deal.documentId);
  const [clear, setClear] = useState(false);
  const [note, setNote] = useState(deal.note ?? '');
  const [labelId, setLabelId] = useState(deal.buyerLabelId ?? '');
  const nextDocument = clear ? null : documentId;
  const patch = {
    ...(nextDocument !== deal.documentId ? { documentId: nextDocument } : {}),
    ...(note.trim() !== (deal.note ?? '') ? { note: note.trim() || null } : {}),
    ...(labelId !== (deal.buyerLabelId ?? '') ? { buyerLabelId: labelId || null } : {}),
  };
  const run = useAction(() => api.buyouts.update(deal.id, patch), { invalidate: 'all', success: () => d.saved });
  const changed = Object.keys(patch).length > 0;
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={d.editTitle}
      footer={
        <ActionButton
          name="buyout-edit-submit"
          op="PATCH /buyouts/:id"
          isDisabled={!changed}
          reason={d.nothingChanged}
          isPending={run.isPending}
          onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}
        >
          {d.submit}
        </ActionButton>
      }
    >
      <BuyerLabelField value={labelId} onChange={setLabelId} />
      {clear ? null : <DealDocumentPicker value={documentId} onChange={setDocumentId} />}
      {deal.documentId ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" data-testid="field-buyout-clear-document" checked={clear} onChange={(e) => setClear(e.currentTarget.checked)} />
          {d.clearDocument}
        </label>
      ) : null}
      <TextField name="buyout-note" label={d.note} value={note} onChange={setNote} />
    </FormDialog>
  );
}

/** «Добавить позиции» (`POST /buyouts/:id/items`): rows of ISRC, a pseudonym of the owner and points; one buyout date. */
export function AddItemsDialog(props: { deal: BuyoutDeal; onClose: () => void }) {
  const owner = useQuery(ownerQueries.detail(props.deal.ownerId));
  const sellers = (owner.data?.artists ?? []).map((a) => ({ id: a.id, label: a.pseudonym }));
  const [rows, setRows] = useState<Row[]>([emptyRow(0)]);
  const [counter, setCounter] = useState(1);
  const [date, setDate] = useState('');
  const [fromStart, setFromStart] = useState(false);
  const patch = (key: string, p: Partial<Row>) => setRows((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const run = useAction(() => api.buyouts.addItems(props.deal.id, { items: rows.map((r) => specOf(r, date, fromStart)) }), {
    invalidate: 'all',
    success: (res) => withWarnings(fmt(d.added, { n: rows.length }), res.warnings),
  });
  const filled = date !== '' && rows.length > 0 && rows.every((r) => r.isrc && r.artistId);
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={d.itemsTitle}
      subtitle={d.itemsSubtitle}
      footer={
        <ActionButton
          name="buyout-items-submit"
          op="POST /buyouts/:id/items"
          isDisabled={!filled}
          reason={ru.actions.hints.fillFields}
          isPending={run.isPending}
          onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}
        >
          {d.addSubmit}
        </ActionButton>
      }
    >
      <div className="flex flex-col gap-2" data-testid="field-buyout-items">
        {rows.map((row, i) => (
          <div key={row.key} className="grid grid-cols-1 gap-2 rounded-lg border border-border p-2" data-testid={`buyout-row-${i}`}>
            <EntityPicker name={`buyout-isrc-${i}`} label={d.isrc} kind="tracks" value={row.isrc} onChange={(id) => patch(row.key, { isrc: id })} />
            <SelectField name={`buyout-seller-${i}`} label={d.seller} value={row.artistId} onChange={(v) => patch(row.key, { artistId: v })} options={sellers} />
            <TextField name={`buyout-points-${i}`} label={d.points} value={row.points} onChange={(v) => patch(row.key, { points: v })} />
            <div>
              <ActionButton name={`buyout-remove-row-${i}`} write={false} variant="tertiary" onPress={() => setRows((xs) => xs.filter((x) => x.key !== row.key))}>
                {d.removeRow}
              </ActionButton>
            </div>
          </div>
        ))}
        <div>
          <ActionButton
            name="buyout-add-row"
            write={false}
            variant="secondary"
            onPress={() => {
              setRows((xs) => [...xs, emptyRow(counter)]);
              setCounter((c) => c + 1);
            }}
          >
            {d.addRow}
          </ActionButton>
        </div>
      </div>
      <DatesFields date={date} setDate={setDate} fromStart={fromStart} setFromStart={setFromStart} />
    </FormDialog>
  );
}

/** The cancel of a deal or of one item (`POST /buyouts/:id/cancel`, `POST /buyouts/items/:id/cancel`): a reason is required. */
export function CancelDialog(props: { target: { kind: 'deal'; deal: BuyoutDeal } | { kind: 'item'; itemId: string; what: string }; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const target = props.target;
  const run = useAction(
    () => (target.kind === 'deal' ? api.buyouts.cancel(target.deal.id, { reason: reason.trim() }) : api.buyouts.cancelItem(target.itemId, { reason: reason.trim() })),
    { invalidate: 'all', success: () => (target.kind === 'deal' ? d.cancelled : d.itemCancelled) },
  );
  const what = target.kind === 'deal' ? `${target.deal.ownerName ?? target.deal.ownerId} · ${target.deal.items.filter((i) => i.state !== 'cancelled').length}` : target.what;
  return (
    <ConfirmDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={target.kind === 'deal' ? d.cancelTitle : d.cancelItemTitle}
      lines={[...d.cancelLines(what)]}
      blockedReason={reason.trim() === '' ? ru.actions.hints.fillFields : undefined}
      isPending={run.isPending}
      onConfirm={() => run.mutate(undefined, { onSuccess: props.onClose })}
    >
      <TextField name="cancel-reason" label={d.reason} value={reason} onChange={setReason} isRequired />
    </ConfirmDialog>
  );
}

/**
 * «Выкуп» of the Rules tab of a track (P6): one item on this ISRC, a seller picked from the rows of its splits; a new deal
 * of the seller's owner (`POST /buyouts` with the item) or an item of a live deal of that owner (`POST /buyouts/:id/items`).
 */
export function TrackBuyoutDialog(props: {
  isrc: string;
  sellers: readonly { artistId: string; pseudonym: string; ownerId: string | null }[];
  onClose: () => void;
}) {
  const r = t.rules;
  const [artistId, setArtistId] = useState<string | null>(null);
  const seller = props.sellers.find((s) => s.artistId === artistId);
  const ownerId = seller?.ownerId ?? null;
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const deals = useQuery({ ...buyoutQueries.list(ownerId ? { ownerId } : {}), enabled: ownerId !== null });
  const live = (deals.data?.items ?? []).filter((x) => x.state !== 'cancelled');
  const [dealId, setDealId] = useState<string | null>(null);
  const [points, setPoints] = useState('');
  const [date, setDate] = useState('');
  const [fromStart, setFromStart] = useState(false);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const item = specOf({ key: 'x', isrc: props.isrc, artistId, points }, date, fromStart);
  const run = useAction(
    async () => {
      const res =
        mode === 'new'
          ? await api.buyouts.create({ ownerId: ownerId ?? '', ...(documentId ? { documentId } : {}), items: [item] })
          : await api.buyouts.addItems(dealId ?? '', { items: [item] });
      return withWarnings(mode === 'new' ? d.created : fmt(d.added, { n: 1 }), res.warnings);
    },
    { invalidate: 'all', success: (text) => text },
  );
  const filled = artistId !== null && ownerId !== null && date !== '' && (mode === 'new' || dealId !== null);
  const reason = artistId !== null && ownerId === null ? r.noOwner : mode === 'existing' && live.length === 0 && ownerId ? r.noDeals : ru.actions.hints.fillFields;
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={r.title}
      subtitle={r.subtitle}
      footer={
        <ActionButton
          name="buyout-submit"
          op={mode === 'new' ? 'POST /buyouts' : 'POST /buyouts/:id/items'}
          isDisabled={!filled}
          reason={reason}
          isPending={run.isPending}
          onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}
        >
          {r.submit}
        </ActionButton>
      }
    >
      <div className="text-sm">
        ISRC <b>{props.isrc}</b>
      </div>
      <SelectField
        name="buyout-seller"
        label={r.seller}
        value={artistId}
        onChange={setArtistId}
        options={props.sellers.map((s) => ({ id: s.artistId, label: s.pseudonym }))}
      />
      <SelectField
        name="buyout-mode"
        label={r.mode}
        value={mode}
        onChange={(v) => setMode(v === 'existing' ? 'existing' : 'new')}
        options={[
          { id: 'new', label: r.modeNew },
          { id: 'existing', label: r.modeExisting },
        ]}
      />
      {mode === 'existing' ? (
        <SelectField
          name="buyout-deal"
          label={r.deal}
          value={dealId}
          onChange={setDealId}
          options={live.slice(0, 50).map((x) => ({ id: x.id, label: `${x.createdAt.slice(0, 10)} · ${t.dealState[x.state]} · ${x.documentTitle ?? t.noDocument}` }))}
        />
      ) : (
        <DealDocumentPicker value={documentId} onChange={setDocumentId} />
      )}
      <TextField name="buyout-points" label={d.points} value={points} onChange={setPoints} />
      <DatesFields date={date} setDate={setDate} fromStart={fromStart} setFromStart={setFromStart} />
    </FormDialog>
  );
}
