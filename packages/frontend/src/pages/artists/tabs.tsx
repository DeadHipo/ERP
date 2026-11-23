import { useQuery } from '@tanstack/react-query';
import type { ArtistDetail } from '@erp/shared/api-responses';
import { ownerQueries } from '../../api/queries/owners';
import { settlementQueries } from '../../api/queries/settlements';
import { AuditTable } from '../../components/AuditTable';
import { EntityLink } from '../../components/EntityLink';
import { QueryView } from '../../components/PageState';
import { StatusChip } from '../../components/StatusChip';
import { formatDateTime } from '../../lib/datetime';
import { fmt, ru } from '../../i18n/ru';
import { OperationsGrid } from '../operations/OperationsGrid';
import { ArtistTracks } from './ArtistTracks';
import { Section, SimpleTable, Td } from '../owners/components/Fact';

const t = ru.money.artist;

/**
 * P12 Сплиты и участия (D-281): the tracks of the pseudonym in one table with the split history in a panel
 * (`ArtistTracks`), then its merges.
 */
export function ArtistRulesTab(props: { detail: ArtistDetail }) {
  const d = props.detail;
  return (
    <div className="flex flex-col gap-4" data-testid="rules-tab">
      <ArtistTracks detail={d} />
      {d.merges.length > 0 ? (
        <Section title={t.rules.merges} testId="artist-merges">
          <ul className="list-disc pl-5 text-sm">
            {d.merges.map((m) => (
              <li key={`${m.fromId}-${m.at}`} data-testid={`artist-merge-${m.fromId}`}>
                {fmt(t.rules.mergeLine, { from: m.fromId, into: m.intoId, reason: m.reason, at: formatDateTime(m.at) })}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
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
export function ArtistOperationsTab(props: { artistId: string; labelId?: string }) {
  const query = useQuery(settlementQueries.operations({ artistId: props.artistId, ...(props.labelId ? { label: props.labelId } : {}) }));
  return (
    <div className="flex flex-col gap-3" data-testid="operations-tab">
      <p className="text-sm text-muted">{t.operations.note}</p>
      <QueryView query={query} isEmpty={(d) => d.length === 0} emptyMessage={t.operations.empty}>
        {(rows) => <OperationsGrid rows={rows} showOwner={false} />}
      </QueryView>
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
