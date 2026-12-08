import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AdView } from '@erp/shared/api-responses';
import { adQueries } from '../../api/queries/ads';
import { ActionButton } from '../../components/ActionButton';
import { AuditTable } from '../../components/AuditTable';
import { useBreadcrumbLabel } from '../../components/breadcrumb-label';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { PageHeader } from '../../components/PageHeader';
import { QueryView } from '../../components/PageState';
import { useOwnLabels } from '../../components/LabelSwitch';
import { formatDateTime } from '../../lib/datetime';
import { fmt, ru } from '../../i18n/ru';
import { isNonZero, percentText } from './recoup-view';
import { Fact, Section, SimpleTable, Td } from '../owners/components/Fact';
import { DeactivateAdDialog, EditAdDialog } from './AdDialogs';

const t = ru.ads;
const d = t.detail;

type Part = NonNullable<AdView['allocation']>['parts'][number];

/** Why a part is charged so (SPEC R5): «списывается», «no-recoup N %», «выкуплено», «ждёт владельца» (several may hold). */
function partReasons(p: Part): { code: 'charged' | 'term' | 'bought' | 'noOwner'; text: string }[] {
  const out: { code: 'charged' | 'term' | 'bought' | 'noOwner'; text: string }[] = [];
  if (p.termId) out.push({ code: 'term', text: fmt(d.reasons.term, { percent: percentText(p.percent) }) });
  else if (isNonZero(p.recovered)) out.push({ code: 'charged', text: d.reasons.charged });
  if (isNonZero(p.bought)) out.push({ code: 'bought', text: d.reasons.bought });
  if (p.noOwner) out.push({ code: 'noOwner', text: d.reasons.noOwner });
  return out;
}

/** P22 «Расход» `/ads/:id`: one record, who bears it, and who changed it. */
export function AdPage() {
  const id = useParams().id ?? '';
  const query = useQuery(adQueries.detail(id));
  const name = query.data ? `${query.data.month} · ${query.data.isrc ?? '—'}` : id;
  useBreadcrumbLabel(name);
  return (
    <div data-testid="ad-page">
      <QueryView query={query} money>
        {(ad) => <AdCard ad={ad} title={name} />}
      </QueryView>
    </div>
  );
}

function Text(props: { testId: string; label: string; children: React.ReactNode }) {
  return (
    <Fact testId={props.testId} label={props.label}>
      {props.children}
    </Fact>
  );
}

function AdCard({ ad, title }: { ad: AdView; title: string }) {
  const [dialog, setDialog] = useState<'edit' | 'deactivate' | null>(null);
  const audit = useQuery(adQueries.audit(ad.id));
  const a = ad.allocation;
  const own = useOwnLabels();
  // the payer (D-169) is the label of the record; the income book of the ISRC that month is shown when it differs
  const payer = ad.labelId ? (a?.ourLabelName ?? own.find((l) => l.id === ad.labelId)?.name ?? ad.labelId) : t.noPayer;
  const otherBook = a?.incomeBookLabelName && a.incomeBookLabelId !== ad.labelId ? a.incomeBookLabelName : null;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={title}
        subtitle={d.subtitle}
        toolbar={
          ad.active ? (
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton name="ad-edit" op="PATCH /ads/:id" variant="secondary" onPress={() => setDialog('edit')}>
                {t.edit.open}
              </ActionButton>
              <ActionButton name="ad-deactivate" op="POST /ads/:id/deactivate" variant="danger" onPress={() => setDialog('deactivate')}>
                {t.deactivate.open}
              </ActionButton>
            </div>
          ) : null
        }
      />
      {ad.active ? null : (
        <div className="text-sm text-danger" data-testid="ad-inactive">
          {d.inactive} {ad.deactivatedReason ? `${d.reason}: ${ad.deactivatedReason}` : ''}
        </div>
      )}
      <div className="flex flex-col gap-4">
        <Section title={d.subtitle} testId="ad-facts">
          <Fact testId="ad-amount" label={d.amount} value={ad.amount} strong />
          <Text testId="ad-status" label={d.status}>{a ? t.status[a.status] : t.inactive}</Text>
          <Text testId="ad-label" label={d.label}>
            <span data-label-id={ad.labelId ?? ''} className={ad.labelId ? '' : 'text-danger'}>{payer}</span>
          </Text>
          {otherBook ? (
            <Text testId="ad-income-book" label={d.incomeBook}>
              <span title={d.incomeBookHint}>{otherBook}</span>
            </Text>
          ) : null}
          {ad.comment ? <Text testId="ad-comment" label={d.comment}>{ad.comment}</Text> : null}
          <Text testId="ad-created" label={d.created}>{formatDateTime(ad.createdAt)}</Text>
          {ad.isrc ? <Text testId="ad-isrc" label="ISRC"><EntityLink kind="isrc" id={ad.isrc} /></Text> : null}
        </Section>
        {a ? (
          <Section title={d.parts} testId="ad-parts">
            {a.parts.length === 0 ? (
              <span className="text-sm text-muted">{d.noParts}</span>
            ) : (
              <SimpleTable
                head={[d.partCols.pseudonym, d.partCols.weight, d.partCols.amount, d.partCols.percent, d.partCols.reason, d.partCols.recovered, d.partCols.unrecovered]}
              >
                {a.parts.map((p) => (
                  <tr key={p.artistId} data-testid={`ad-part-${p.artistId}`} data-term-id={p.termId ?? ''} data-no-owner={p.noOwner}>
                    <Td>
                      <EntityLink kind="artist" id={p.artistId} label={p.pseudonym} />
                    </Td>
                    <Td col="weight">{percentText(p.weight)}</Td>
                    <Td col="amount">
                      <Money value={p.amount} />
                    </Td>
                    <Td col="percent">
                      <span className={p.termId ? 'font-medium text-accent' : 'text-muted'}>{percentText(p.percent)} %</span>
                    </Td>
                    <Td col="reason">
                      <span className="flex flex-col text-xs">
                        {partReasons(p).map((r) => (
                          <span key={r.code} data-testid={`ad-part-reason-${r.code}`}>
                            {r.text}
                          </span>
                        ))}
                      </span>
                    </Td>
                    <Td col="recovered">
                      <Money value={p.recovered} />
                    </Td>
                    <Td col="unrecovered">
                      <Money value={p.unrecovered} />
                    </Td>
                  </tr>
                ))}
              </SimpleTable>
            )}
            {a.outside.length > 0 ? (
              <span className="text-xs text-muted" data-testid="ad-outside">
                {fmt(d.outside, { rows: a.outside.map((o) => `${o.pseudonym} (${t.parts.sources[o.source]})`).join(', ') })}
              </span>
            ) : null}
            <Fact testId="ad-unrecovered" label={d.unrecovered} value={a.unrecovered} />
          </Section>
        ) : null}
      </div>
      {a ? (
        <Section title={d.pieces} testId="ad-pieces">
          <span className="text-xs text-muted">{t.bearers.hint}</span>
          {a.pieces.length === 0 ? (
            <span className="text-sm text-muted">{d.noPieces}</span>
          ) : (
            <SimpleTable head={[d.pieceCols.amount, d.pieceCols.cause, d.pieceCols.artist, d.pieceCols.bearer]}>
              {a.pieces.map((x, i) => (
                <tr
                  key={`${x.cause}-${x.artistId ?? ''}-${x.bearer.kind}-${x.bearer.id}-${String(i)}`}
                  data-testid={`ad-piece-${String(i)}`}
                  data-cause={x.cause}
                  data-bearer-kind={x.bearer.kind}
                  data-bearer-id={x.bearer.id}
                  data-artist-id={x.artistId ?? ''}
                >
                  <Td col="amount">
                    <Money value={x.amount} />
                  </Td>
                  <Td col="cause">{t.causes[x.cause]}</Td>
                  <Td col="artist">
                    {x.artistId ? <EntityLink kind="artist" id={x.artistId} label={a.parts.find((p) => p.artistId === x.artistId)?.pseudonym ?? x.artistId} /> : '—'}
                  </Td>
                  <Td col="bearer">
                    {x.bearer.name ?? x.bearer.id} <span className="text-xs text-muted">({t.bearers.kinds[x.bearer.kind]})</span>
                  </Td>
                </tr>
              ))}
            </SimpleTable>
          )}
        </Section>
      ) : null}
      <Section title={d.history} testId="ad-history">
        <QueryView query={audit} isEmpty={(x) => x.items.length === 0} emptyMessage={ru.audit.empty}>
          {(x) => <AuditTable items={x.items} testId="ad-audit" />}
        </QueryView>
      </Section>
      {dialog === 'edit' ? <EditAdDialog ad={ad} onClose={() => setDialog(null)} /> : null}
      {dialog === 'deactivate' ? <DeactivateAdDialog ad={ad} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
