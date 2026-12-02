import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { BuyoutDeal, BuyoutItem } from '@erp/shared/api-responses';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { PageHeader } from '../../../components/PageHeader';
import { QueryView } from '../../../components/PageState';
import { StatusChip } from '../../../components/StatusChip';
import { useOwnLabels } from '../../../components/LabelSwitch';
import { dayText, fromStart } from '../../../lib/buyouts';
import { formatDateTime } from '../../../lib/datetime';
import { fmt, ru } from '../../../i18n/ru';
import { centsToText } from '../../owners/components/cents';
import { AddItemsDialog, CancelDialog, EditDealDialog } from './dialogs';

const t = ru.buyouts;
type Open = { kind: 'edit' } | { kind: 'add' } | { kind: 'cancel' } | { kind: 'cancel-item'; item: BuyoutItem } | null;

/**
 * P39 the card of a buyout deal `/buyouts/:id` (D-322): the owner, the document, the state, the items with their
 * computed states, the price (the operations of kind «выкуп» citing the document); the change, the items, the cancels.
 */
export function BuyoutPage() {
  const { id = '' } = useParams();
  const deal = useQuery(buyoutQueries.deal(id));
  return (
    <div data-testid="buyout-page">
      <Link to="/buyouts" className="mb-2 inline-block text-sm text-accent underline">
        {t.card.back}
      </Link>
      <QueryView query={deal}>{(data) => <DealCard deal={data} />}</QueryView>
    </div>
  );
}

function DealCard({ deal }: { deal: BuyoutDeal }) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const own = useOwnLabels();
  const live = deal.state !== 'cancelled';
  const labelName = deal.buyerLabelId ? (own.find((l) => l.id === deal.buyerLabelId)?.name ?? deal.buyerLabelId) : '—';
  return (
    <div data-testid="buyout-deal" data-state={deal.state} className="flex flex-col gap-4">
      <PageHeader
        title={`${t.card.title} · ${deal.ownerName ?? deal.ownerId}`}
        subtitle={t.dealState[deal.state]}
        toolbar={
          live ? (
            <>
              <ActionButton name="edit-buyout" op="PATCH /buyouts/:id" variant="secondary" onPress={() => setOpen({ kind: 'edit' })}>
                {t.edit}
              </ActionButton>
              <ActionButton name="add-buyout-items" op="POST /buyouts/:id/items" onPress={() => setOpen({ kind: 'add' })}>
                {t.addItems}
              </ActionButton>
              <ActionButton name="cancel-buyout" op="POST /buyouts/:id/cancel" variant="danger" onPress={() => setOpen({ kind: 'cancel' })}>
                {t.cancel}
              </ActionButton>
            </>
          ) : null
        }
      />
      <dl className="grid max-w-3xl grid-cols-[12rem_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">{t.card.owner}</dt>
        <dd>
          <EntityLink kind="owner" id={deal.ownerId} label={deal.ownerName ?? deal.ownerId} />
        </dd>
        <dt className="text-muted">{t.card.buyerLabel}</dt>
        <dd>{labelName}</dd>
        <dt className="text-muted">{t.card.document}</dt>
        <dd data-testid="buyout-document" className="flex items-center gap-1">
          {deal.documentId ? (
            <>
              <EntityLink kind="document" id={deal.documentId} label={deal.documentTitle ?? deal.documentId} />
              {deal.documentStatus ? <StatusChip kind="documentStatus" value={deal.documentStatus} /> : null}
            </>
          ) : (
            t.noDocument
          )}
        </dd>
        <dt className="text-muted">{t.card.note}</dt>
        <dd>{deal.note ?? '—'}</dd>
        <dt className="text-muted">{t.card.created}</dt>
        <dd>
          {formatDateTime(deal.createdAt)} · {deal.createdBy}
        </dd>
      </dl>
      {deal.cancelledAt ? (
        <p className="text-sm text-danger" data-testid="buyout-cancelled">
          {fmt(t.card.cancelled, { at: formatDateTime(deal.cancelledAt), by: deal.cancelledBy ?? '', reason: deal.cancelReason ?? '' })}
        </p>
      ) : null}
      <section>
        <h2 className="mb-2 text-sm font-medium">{t.card.items}</h2>
        {deal.items.length === 0 ? (
          <p className="text-sm text-muted" data-testid="buyout-no-items">
            {t.card.noItems}
          </p>
        ) : (
          <SimpleTable
            testId="buyout-items"
            headers={[t.itemCols.isrc, t.itemCols.title, t.itemCols.pseudonym, t.itemCols.points, t.itemCols.split, t.itemCols.buyoutDate, t.itemCols.startDate, t.itemCols.state, t.itemCols.source, t.itemCols.actions]}
          >
            {deal.items.map((item) => (
              <tr key={item.id} data-testid={`buyout-item-${item.id}`} data-state={item.state} data-isrc={item.isrc} className="border-t border-border">
                <Td col="isrc">
                  <EntityLink kind="isrc" id={item.isrc} label={item.isrc} />
                </Td>
                <Td col="title">{item.title ?? '—'}</Td>
                <Td col="pseudonym">
                  <EntityLink kind="artist" id={item.artistId} label={item.pseudonym} />
                </Td>
                <Td col="points">{item.boughtPoints ?? t.wholeShare}</Td>
                <Td col="split">{item.splitPercent === null ? '—' : `${item.splitPercent} %`}</Td>
                <Td col="buyoutDate">{dayText(item.buyoutDate)}</Td>
                <Td col="startDate">{fromStart(item.startDate) ? t.fromStart : dayText(item.startDate)}</Td>
                <Td col="state">
                  {t.itemState[item.state]}
                  {item.cancelReason ? <span className="block text-xs text-muted">{item.cancelReason}</span> : null}
                </Td>
                <Td col="source">{t.source[item.source]}</Td>
                <Td>
                  {item.state !== 'cancelled' && live ? (
                    <ActionButton
                      name={`cancel-buyout-item-${item.id}`}
                      op="POST /buyouts/items/:id/cancel"
                      compact
                      variant="secondary"
                      onPress={() => setOpen({ kind: 'cancel-item', item })}
                    >
                      {t.cancelItem}
                    </ActionButton>
                  ) : null}
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-sm font-medium">{t.card.price}</h2>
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
        <p className="mt-1 text-sm" data-testid="buyout-price-total">
          {t.cols.price}: <Money value={centsToText(deal.priceCents)} />
        </p>
      </section>
      {open?.kind === 'edit' ? <EditDealDialog deal={deal} onClose={close} /> : null}
      {open?.kind === 'add' ? <AddItemsDialog deal={deal} onClose={close} /> : null}
      {open?.kind === 'cancel' ? <CancelDialog target={{ kind: 'deal', deal }} onClose={close} /> : null}
      {open?.kind === 'cancel-item' ? (
        <CancelDialog target={{ kind: 'item', itemId: open.item.id, what: `${open.item.isrc} · ${open.item.pseudonym}` }} onClose={close} />
      ) : null}
    </div>
  );
}
