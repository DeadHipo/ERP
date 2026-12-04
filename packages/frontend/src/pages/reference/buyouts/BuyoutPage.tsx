import { useCallback, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Chip } from '@heroui/react';
import type { ColDef } from 'ag-grid-community';
import type { BuyoutDeal, BuyoutItem } from '@erp/shared/api-responses';
import type { BuyoutDealState, BuyoutItemState } from '@erp/shared/buyouts';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { useCachedTrack, useTracks } from '../../../api/queries/tracks';
import { ActionButton } from '../../../components/ActionButton';
import { useBreadcrumbLabel } from '../../../components/breadcrumb-label';
import { EntityCard } from '../../../components/EntityCard';
import { EntityLink } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { QueryView } from '../../../components/PageState';
import { StatusChip } from '../../../components/StatusChip';
import { TrackName } from '../../../components/TrackName';
import { DataGrid } from '../../../components/grid/DataGrid';
import { useOwnLabels } from '../../../components/LabelSwitch';
import { dayText, fromStart } from '../../../lib/buyouts';
import { formatDateTime } from '../../../lib/datetime';
import { fmt, ru } from '../../../i18n/ru';
import { centsToText } from '../../owners/components/cents';
import { Closing } from './Closing';
import { AddItemsDialog, CancelDialog, EditDealDialog } from './dialogs';

const t = ru.buyouts;
type Open = { kind: 'edit' } | { kind: 'add' } | { kind: 'cancel' } | { kind: 'cancel-item'; item: BuyoutItem } | null;

const DEAL_COLOR: Record<BuyoutDealState, 'success' | 'warning' | 'danger' | 'default'> = {
  active: 'success',
  waiting_document: 'warning',
  inactive_document: 'danger',
  cancelled: 'default',
};

const ITEM_CLASS: Record<BuyoutItemState, string> = {
  active: 'text-success',
  waiting_document: 'text-warning',
  inactive_document: 'text-danger',
  seller_not_in_split: 'text-warning',
  no_split: 'text-warning',
  cancelled: 'text-muted',
};

/**
 * P39 the card of a buyout deal `/buyouts/:id` (D-322; the look of the track card P6, D-333): the header with the owner,
 * the state, the document and the counts; the tabs «Позиции» (a grid as P38: the track named by the directory, the
 * seller, the points, the dates, the computed state; the change, the items, the cancels above it) and «Цена» (the
 * operations of kind «выкуп» citing the document) and «Закрытие» (D-335: what was paid to the sellers for the bought
 * tracks before the buyout, closed by a frozen amount per seller and book).
 */
export function BuyoutPage() {
  const { id = '' } = useParams();
  const deal = useQuery(buyoutQueries.deal(id));
  useBreadcrumbLabel(deal.data ? (deal.data.ownerName ?? deal.data.ownerId) : undefined);
  return (
    <div data-testid="buyout-page">
      <QueryView query={deal}>{(data) => <DealCard deal={data} />}</QueryView>
    </div>
  );
}

function DealCard({ deal }: { deal: BuyoutDeal }) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const onCancelItem = useCallback((item: BuyoutItem) => setOpen({ kind: 'cancel-item', item }), []);
  const own = useOwnLabels();
  const live = deal.state !== 'cancelled';
  const labelName = deal.buyerLabelId ? (own.find((l) => l.id === deal.buyerLabelId)?.name ?? deal.buyerLabelId) : '—';
  const liveItems = deal.items.filter((i) => i.state !== 'cancelled');
  const pseudonyms = new Set(liveItems.map((i) => i.artistId)).size;
  return (
    <div data-testid="buyout-deal" data-state={deal.state}>
      <EntityCard
        title={<span data-testid="buyout-title">{deal.ownerName ?? deal.ownerId}</span>}
        chips={
          <Chip size="sm" variant="soft" color={DEAL_COLOR[deal.state]} data-testid="buyout-state">
            {t.dealState[deal.state]}
          </Chip>
        }
        subtitle={
          <div className="flex flex-col gap-1">
            <span>
              {t.card.title} · {t.card.owner}: <EntityLink kind="owner" id={deal.ownerId} label={deal.ownerName ?? deal.ownerId} /> ·{' '}
              {t.card.buyerLabel}: {labelName}
            </span>
            <span data-testid="buyout-document" className="flex flex-wrap items-center gap-1">
              {t.card.document}:{' '}
              {deal.documentId ? (
                <>
                  <EntityLink kind="document" id={deal.documentId} label={deal.documentTitle ?? deal.documentId} />
                  {deal.documentStatus ? <StatusChip kind="documentStatus" value={deal.documentStatus} /> : null}
                </>
              ) : (
                t.noDocument
              )}
            </span>
            <span>
              {t.card.created}: {formatDateTime(deal.createdAt)} · {deal.createdBy}
            </span>
            {deal.note ? <span data-testid="buyout-note">{deal.note}</span> : null}
            {deal.cancelledAt ? (
              <span className="text-danger" data-testid="buyout-cancelled">
                {fmt(t.card.cancelled, { at: formatDateTime(deal.cancelledAt), by: deal.cancelledBy ?? '', reason: deal.cancelReason ?? '' })}
              </span>
            ) : null}
          </div>
        }
        headline={
          <div className="flex gap-6" data-testid="buyout-totals">
            <Kpi col="items" label={t.card.kpiItems}>
              {liveItems.length}
            </Kpi>
            <Kpi col="pseudonyms" label={t.card.kpiPseudonyms}>
              {pseudonyms}
            </Kpi>
            <Kpi col="price" label={t.card.kpiPrice}>
              <Money value={centsToText(deal.priceCents)} />
            </Kpi>
          </div>
        }
        defaultTab="items"
        tabs={[
          {
            id: 'items',
            label: t.card.tabs.items,
            content: (
              <div className="flex flex-col gap-3">
                {live ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionButton name="add-buyout-items" op="POST /buyouts/:id/items" onPress={() => setOpen({ kind: 'add' })}>
                      {t.addItems}
                    </ActionButton>
                    <ActionButton name="edit-buyout" op="PATCH /buyouts/:id" variant="secondary" onPress={() => setOpen({ kind: 'edit' })}>
                      {t.edit}
                    </ActionButton>
                    <ActionButton name="cancel-buyout" op="POST /buyouts/:id/cancel" variant="danger" onPress={() => setOpen({ kind: 'cancel' })}>
                      {t.cancel}
                    </ActionButton>
                  </div>
                ) : null}
                <Items deal={deal} live={live} onCancel={onCancelItem} />
              </div>
            ),
          },
          { id: 'price', label: t.card.tabs.price, content: <Price deal={deal} /> },
          { id: 'closing', label: t.card.tabs.closing, content: <Closing deal={deal} live={live} /> },
        ]}
      />
      {open?.kind === 'edit' ? <EditDealDialog deal={deal} onClose={close} /> : null}
      {open?.kind === 'add' ? <AddItemsDialog deal={deal} onClose={close} /> : null}
      {open?.kind === 'cancel' ? <CancelDialog target={{ kind: 'deal', deal }} onClose={close} /> : null}
      {open?.kind === 'cancel-item' ? (
        <CancelDialog target={{ kind: 'item', itemId: open.item.id, what: `${open.item.isrc} · ${open.item.pseudonym}` }} onClose={close} />
      ) : null}
    </div>
  );
}

function Kpi({ col, label, children }: { col: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-end" data-col={col}>
      <span className="text-xs text-muted">{label}</span>
      <span className="text-lg font-semibold">{children}</span>
    </div>
  );
}

/** As the grid of P38 (D-332): no column filters, the cells centred. */
const LOOK: ColDef<BuyoutItem> = { filter: false, cellStyle: { display: 'flex', alignItems: 'center' } };
const c = t.itemCols;

function Items({ deal, live, onCancel }: { deal: BuyoutDeal; live: boolean; onCancel: (item: BuyoutItem) => void }) {
  const isrcs = useMemo(() => [...new Set(deal.items.map((i) => i.isrc))].sort(), [deal.items]);
  useTracks(isrcs);
  const columns = useMemo<ColDef<BuyoutItem>[]>(
    () =>
      (
        [
          {
            colId: 'track',
            headerName: c.title,
            minWidth: 260,
            flex: 2,
            valueGetter: (p) => p.data?.isrc,
            cellRenderer: (p: { data?: BuyoutItem }) => (p.data ? <TrackCell isrc={p.data.isrc} title={p.data.title} /> : null),
          },
          {
            colId: 'pseudonym',
            headerName: c.pseudonym,
            minWidth: 140,
            valueGetter: (p) => p.data?.pseudonym,
            cellRenderer: (p: { data?: BuyoutItem }) =>
              p.data ? <EntityLink kind="artist" id={p.data.artistId} label={p.data.pseudonym} /> : null,
          },
          {
            colId: 'points',
            headerName: c.points,
            maxWidth: 130,
            valueGetter: (p) => p.data?.boughtPoints ?? t.wholeShare,
            cellRenderer: (p: { data?: BuyoutItem }) => (p.data ? <span data-col="points">{p.data.boughtPoints ?? t.wholeShare}</span> : null),
          },
          {
            colId: 'split',
            headerName: c.split,
            maxWidth: 140,
            valueGetter: (p) => p.data?.splitPercent,
            cellRenderer: (p: { data?: BuyoutItem }) =>
              p.data ? <span data-col="split">{p.data.splitPercent === null ? '—' : `${p.data.splitPercent} %`}</span> : null,
          },
          {
            colId: 'buyoutDate',
            headerName: c.buyoutDate,
            maxWidth: 140,
            valueGetter: (p) => p.data?.buyoutDate,
            cellRenderer: (p: { data?: BuyoutItem }) => (p.data ? <span data-col="buyoutDate">{dayText(p.data.buyoutDate)}</span> : null),
          },
          {
            colId: 'startDate',
            headerName: c.startDate,
            maxWidth: 160,
            valueGetter: (p) => p.data?.startDate,
            cellRenderer: (p: { data?: BuyoutItem }) =>
              p.data ? <span data-col="startDate">{fromStart(p.data.startDate) ? t.fromStart : dayText(p.data.startDate)}</span> : null,
          },
          {
            colId: 'state',
            headerName: c.state,
            minWidth: 170,
            valueGetter: (p) => (p.data ? t.itemState[p.data.state] : ''),
            cellRenderer: (p: { data?: BuyoutItem }) =>
              p.data ? (
                <span data-col="state" className="flex min-w-0 flex-col leading-tight">
                  <span className={ITEM_CLASS[p.data.state]}>{t.itemState[p.data.state]}</span>
                  {p.data.cancelReason ? <span className="truncate text-xs text-muted">{p.data.cancelReason}</span> : null}
                </span>
              ) : null,
          },
          {
            colId: 'source',
            headerName: c.source,
            maxWidth: 120,
            valueGetter: (p) => (p.data ? t.source[p.data.source] : ''),
          },
          {
            colId: 'actions',
            headerName: '',
            minWidth: 130,
            maxWidth: 130,
            sortable: false,
            cellRenderer: (p: { data?: BuyoutItem }) =>
              p.data && p.data.state !== 'cancelled' && live ? (
                <ActionButton
                  name={`cancel-buyout-item-${p.data.id}`}
                  op="POST /buyouts/items/:id/cancel"
                  compact
                  variant="secondary"
                  onPress={() => p.data && onCancel(p.data)}
                >
                  {t.cancelItem}
                </ActionButton>
              ) : null,
          },
        ] satisfies ColDef<BuyoutItem>[]
      ).map((col) => ({ ...LOOK, ...col })),
    [live, onCancel],
  );
  if (deal.items.length === 0)
    return (
      <p className="text-sm text-muted" data-testid="buyout-no-items">
        {t.card.noItems}
      </p>
    );
  return (
    <div data-testid="buyout-items">
      <DataGrid
        rowData={deal.items}
        columnDefs={columns}
        getRowId={(r) => r.id}
        rowTestId={(r) => `buyout-item-${r.id}`}
        rowAttributes={(r) => ({ 'data-state': r.state, 'data-isrc': r.isrc })}
        gridStateKey="items"
        rowHeight={60}
      />
    </div>
  );
}

function TrackCell({ isrc, title }: { isrc: string; title: string | null }) {
  return <TrackName isrc={isrc} track={useCachedTrack(isrc)} fallbackTitle={title} />;
}

function Price({ deal }: { deal: BuyoutDeal }) {
  return (
    <section className="flex flex-col gap-2">
      <p className="text-sm text-muted">{t.card.price}</p>
      {deal.priceOperations.length === 0 ? (
        <p className="text-sm text-muted" data-testid="buyout-no-price">
          {t.card.noPrice}
        </p>
      ) : (
        <SimpleTable testId="buyout-price" headers={[t.priceCols.date, t.priceCols.amount, t.priceCols.comment]}>
          {deal.priceOperations.map((op) => (
            <tr key={op.id} data-testid={`buyout-price-${op.id}`} className="border-t border-border">
              <Td col="date">{dayText(op.date)}</Td>
              <Td col="amount">
                <Money value={centsToText(op.amountCents)} />
              </Td>
              <Td col="comment">{op.comment}</Td>
            </tr>
          ))}
        </SimpleTable>
      )}
      <p className="text-sm" data-testid="buyout-price-total">
        {t.cols.price}: <Money value={centsToText(deal.priceCents)} />
      </p>
    </section>
  );
}
