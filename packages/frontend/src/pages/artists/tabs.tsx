import { useState } from 'react';
import { bookQuery, useBook } from '../../lib/book';
import { useQuery } from '@tanstack/react-query';
import type { ArtistBalance, ArtistDetail } from '@erp/shared/api-responses';
import { ownerQueries } from '../../api/queries/owners';
import { settlementQueries } from '../../api/queries/settlements';
import { AuditTable } from '../../components/AuditTable';
import { EntityLink } from '../../components/EntityLink';
import { QueryView } from '../../components/PageState';
import { StatusChip } from '../../components/StatusChip';
import { formatCount } from '../../lib/money';
import { ru } from '../../i18n/ru';
import { ActionButton } from '../../components/ActionButton';
import { useWriteLabel } from '../../lib/label';
import { CreateOperationDialog } from '../operations/CreateOperationDialog';
import { OperationsGrid } from '../operations/OperationsGrid';
import { ArtistTracks } from './ArtistTracks';
import { Money } from '../../components/Money';
import { Fact, Section, SimpleTable, Td } from '../owners/components/Fact';

const t = ru.money.artist;

/**
 * P12 Сплиты и участия (D-281): the tracks of the pseudonym in one table with the split history in a panel
 * (`ArtistTracks`).
 */
export function ArtistRulesTab(props: { detail: ArtistDetail }) {
  const d = props.detail;
  return (
    <div className="flex flex-col gap-4" data-testid="rules-tab">
      <ArtistTracks detail={d} />
    </div>
  );
}

/** P12 Документы: the documents the splits, rows, participations, contracts and rules cite, and the contracts naming the pseudonym (read-only; actions live on P13 and P10). */
export function ArtistDocumentsTab(props: { detail: ArtistDetail }) {
  const d = props.detail;
  const titleOf = (id: string) => d.documents.find((x) => x.id === id)?.title ?? id;
  const c = ru.money.documents.cols;
  return (
    <div className="flex flex-col gap-4" data-testid="documents-tab">
      <Section title={t.documents.documents}>
        {d.documents.length === 0 ? (
          <span className="text-sm text-muted">{t.documents.empty}</span>
        ) : (
          <SimpleTable head={[c.title, c.kind, c.status]}>
            {d.documents.map((doc) => (
              <tr key={doc.id} data-testid={`document-${doc.id}`}>
                <Td>
                  <EntityLink kind="document" id={doc.id} label={doc.title} />
                </Td>
                <Td>
                  <StatusChip kind="documentKind" value={doc.kind} />
                </Td>
                <Td>
                  <StatusChip kind="documentStatus" value={doc.status} />
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
      <Section title={t.documents.contracts}>
        {d.contracts.length === 0 ? (
          <span className="text-sm text-muted">{t.documents.contractsEmpty}</span>
        ) : (
          <SimpleTable head={[c.number, c.document]}>
            {d.contracts.map((x) => (
              <tr key={x.id} data-testid={`contract-${x.id}`}>
                <Td>{x.number ?? '—'}</Td>
                <Td>
                  <EntityLink kind="document" id={x.documentId} label={titleOf(x.documentId)} />
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
    </div>
  );
}

/** P12 Операции: the operations tied to the pseudonym (`GET /settlements/operations?artistId=`): advances, deductions, credits. */
export function ArtistOperationsTab(props: { artistId: string; ownerId: string | null; labelId?: string }) {
  const { bookId } = useBook(); // D-425: the operations of the book of the view
  const query = useQuery(settlementQueries.operations({ artistId: props.artistId, ...(props.labelId ? { label: props.labelId } : {}), ...bookQuery(bookId) }));
  // D-364: an operation is recorded on the page of its pseudonym; the owner (the legal side) gives the documents
  const [open, setOpen] = useState(false);
  const owner = useQuery({ ...ownerQueries.detail(props.ownerId ?? ''), enabled: open && props.ownerId !== null });
  const write = useWriteLabel(); // an operation is written under a label (D-168): closed under «Все»
  const closed = props.ownerId === null ? t.money.pay.noOwner : write.closed ? write.reason : undefined;
  return (
    <div className="flex flex-col gap-3" data-testid="operations-tab">
      <div className="flex flex-wrap items-center gap-3">
        <ActionButton name="create-operation" op="POST /settlements/operations" isDisabled={closed !== undefined} reason={closed} onPress={() => setOpen(true)}>
          {ru.money.actions.create}
        </ActionButton>
        <p className="text-sm text-muted">{t.operations.note}</p>
      </div>
      <QueryView query={query} isEmpty={(d) => d.length === 0} emptyMessage={t.operations.empty}>
        {(rows) => <OperationsGrid rows={rows} showOwner={false} />}
      </QueryView>
      {open && owner.data ? <CreateOperationDialog detail={owner.data} artistId={props.artistId} existing={query.data ?? []} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** P12 История: the audit trail of writes that touched the pseudonym (`GET /audit?entityId=`). */
export function ArtistHistoryTab(props: { artistId: string }) {
  const query = useQuery(ownerQueries.audit(props.artistId));
  return (
    <div data-testid="history-tab">
      <QueryView query={query} isEmpty={(d) => d.items.length === 0} emptyMessage={ru.audit.empty}>
        {(data) => <AuditTable items={data.items} />}
      </QueryView>
    </div>
  );
}

/**
 * P12 Паблишинг (D-289): the publishing that lands on this pseudonym (the split of a song, or its confirmed ISRCs):
 * the sums of all time and the lines of the period, as the owner's tab shows its own. Every number is the backend's.
 */
export function ArtistPublishingTab(props: { balance: ArtistBalance }) {
  const m = props.balance;
  const b = ru.money.balance;
  return (
    <div className="flex flex-col gap-4" data-testid="publishing-tab">
      <Section title={t.money.publishingTotals} testId="artist-publishing-totals">
        <Fact testId="publishing-earned" label={t.money.publishingEarned} value={m.total.publishingEarned} strong />
        <Fact testId="publishing-waiting" label={t.money.publishingWaiting} value={m.total.publishingWaiting} />
        <p className="text-xs text-muted">{t.money.publishingNote}</p>
      </Section>
      <Section title={b.publishingLines}>
        {m.publishing.length === 0 ? (
          <span className="text-sm text-muted" data-testid="publishing-empty">{t.money.publishingEmpty}</span>
        ) : (
          <SimpleTable head={[b.period, b.workTitle, b.amount, b.percent, b.category, b.reason]}>
            {m.publishing.map((x, i) => (
              <tr key={`${x.period}-${x.workTitle}-${i}`} data-testid="publishing-line" data-period={x.period}>
                <Td col="period">{x.period}</Td>
                <Td col="workTitle">{x.workTitle}</Td>
                <Td col="amount">
                  <Money value={x.amount} />
                </Td>
                <Td>{x.percent} %</Td>
                <Td col="category">{x.category}</Td>
                <Td>{x.reason ? (ru.reasons[x.reason as keyof typeof ru.reasons] ?? x.reason) : ''}</Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
    </div>
  );
}

/**
 * P12 Выплаты (D-290): what was paid on this pseudonym: the counted payouts by year (the backend's sums) and the
 * payout operations tied to it, newest first.
 */
export function ArtistPayoutsTab(props: { balance: ArtistBalance; labelId?: string }) {
  const m = props.balance;
  const p = t.money.payouts;
  const { bookId } = useBook(); // D-425: the payouts of the book of the view
  const query = useQuery(settlementQueries.operations({ artistId: m.artistId, ...(props.labelId ? { label: props.labelId } : {}), ...bookQuery(bookId) }));
  return (
    <div className="flex flex-col gap-4" data-testid="payouts-tab">
      <Section title={p.byYear} testId="artist-payouts-by-year">
        <Fact testId="payouts-total" label={p.total} value={m.settlement.total.paid} strong />
        {m.paidByYear.length === 0 ? (
          <span className="text-sm text-muted" data-testid="payouts-empty">{p.empty}</span>
        ) : (
          <SimpleTable head={[p.year, p.count, p.amount]}>
            {m.paidByYear.map((y) => (
              <tr key={y.year} data-testid={`payouts-year-${y.year}`}>
                <Td col="year">{y.year}</Td>
                <Td col="count">{formatCount(y.count)}</Td>
                <Td col="amount">
                  <Money value={y.amount} />
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
        <p className="mt-2 text-xs text-muted">{p.note}</p>
      </Section>
      <Section title={p.list}>
        <QueryView query={query} isEmpty={(d) => d.filter((o) => o.kind === 'payout').length === 0} emptyMessage={p.empty}>
          {(rows) => <OperationsGrid rows={rows.filter((o) => o.kind === 'payout')} showOwner={false} />}
        </QueryView>
      </Section>
    </div>
  );
}
