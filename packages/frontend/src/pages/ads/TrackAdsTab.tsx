import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useLabel, useWriteLabel } from '../../lib/label';
import { useOwnLabels } from '../../components/LabelSwitch';
import { adQueries } from '../../api/queries/ads';
import { ActionButton } from '../../components/ActionButton';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { QueryView } from '../../components/PageState';
import { useAllowed } from '../../lib/abilities';
import { fmt, ru } from '../../i18n/ru';
import { Section, SimpleTable, Td } from '../owners/components/Fact';
import { CreateAdDialog } from './AdDialogs';
import { AdPartsTable } from './AdPartsTable';
import { RecoupTermsTable } from './RecoupDialogs';

const t = ru.ads;
const e = t.entity;
const LIMIT = 200;

/**
 * P6 «Реклама» (D-342): who recovers what of the advertising of this ISRC (`POST /money/ads/query`, `isrcs: [isrc]`,
 * grain `artist,isrc,month`, one month or all) — a click on the percent opens the no-recoup rule of that pseudonym —,
 * then the expenses of the track (`GET /ads?isrc=`) and its rules with their history (`GET /ads/recoup-terms?isrc=`).
 */
export function TrackAdsTab(props: { isrc: string }) {
  const { labelId } = useLabel(); // the label view: the records the label pays (D-169)
  const write = useWriteLabel();
  const own = useOwnLabels();
  const ownNames = new Map(own.map((l) => [l.id, l.name]));
  const [creating, setCreating] = useState(false);
  const [month, setMonth] = useState('');
  const list = useQuery(adQueries.list({ isrc: props.isrc, ...(labelId ? { label: labelId } : {}), limit: LIMIT }));
  const months = [...new Set((list.data?.items ?? []).map((a) => a.month))].sort().reverse();
  const money = useQuery(adQueries.money({ isrcs: [props.isrc], grain: 'artist,isrc,month', ...(month ? { from: month, to: month } : {}) }, labelId));
  const termsAllowed = useAllowed('GET /ads/recoup-terms');
  const terms = useQuery({ ...adQueries.terms({ isrc: props.isrc, includeCancelled: 'true', limit: 500 }), enabled: termsAllowed });
  return (
    <div className="flex flex-col gap-4" data-testid="track-ads">
      <Section
        title={e.money}
        testId="track-ads-money"
        toolbar={
          <label className="flex items-center gap-2 text-sm">
            {e.month}
            <select
              data-testid="field-track-ads-month"
              className="rounded-lg border border-border bg-transparent p-1"
              value={month}
              onChange={(ev) => setMonth(ev.target.value)}
            >
              <option value="">{e.allMonths}</option>
              {months.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        }
      >
        <QueryView query={money} money isEmpty={(d) => d.rows.length === 0} emptyMessage={e.moneyEmpty}>
          {(d) => <AdPartsTable data={d} testId="track-ads-table" editable />}
        </QueryView>
      </Section>
      <Section
        title={e.expenses}
        testId="entity-ads"
        toolbar={
          <ActionButton name="create-ad" op="POST /ads/apply" isDisabled={write.closed} reason={write.closed ? write.reason : undefined} onPress={() => setCreating(true)}>
            {t.create.open}
          </ActionButton>
        }
      >
        <QueryView query={list} money isEmpty={(d) => d.count === 0} emptyMessage={e.empty}>
          {(d) => (
            <>
              <SimpleTable head={[e.cols.month, e.cols.amount, e.cols.status, e.cols.payer, e.cols.artists, e.cols.unrecovered]} testId="entity-ads-table">
                {d.items.map((a) => (
                  <tr key={a.id} data-testid={`entity-ad-${a.id}`}>
                    <Td>
                      <EntityLink kind="ad" id={a.id} label={a.month} />
                    </Td>
                    <Td col="amount">
                      <Money value={a.amount} />
                    </Td>
                    <Td>{a.allocation ? t.status[a.allocation.status] : t.inactive}</Td>
                    <Td col="payer">{a.allocation?.ourLabelName ?? ownNames.get(a.labelId) ?? a.labelId}</Td>
                    <Td>
                      <span className="flex flex-col text-xs">
                        {(a.allocation?.parts ?? []).map((p) => (
                          <span key={p.artistId}>
                            <EntityLink kind="artist" id={p.artistId} label={p.pseudonym} /> · <Money value={p.recovered} />
                          </span>
                        ))}
                      </span>
                    </Td>
                    <Td col="unrecovered">
                      <Money value={a.allocation?.unrecovered} />
                    </Td>
                  </tr>
                ))}
              </SimpleTable>
              <div className="text-sm">
                {d.items.length < d.count ? `${fmt(e.more, { shown: d.items.length, n: d.count })} ` : null}
                <Link className="text-accent hover:underline" to={`/ads?tab=expenses&isrc=${props.isrc}`} data-testid="entity-ads-all">
                  {e.all}
                </Link>
              </div>
            </>
          )}
        </QueryView>
      </Section>
      {termsAllowed ? (
        <Section title={e.terms} testId="track-ads-terms">
          <QueryView query={terms} money>
            {(d) => <RecoupTermsTable terms={d.items} testId="track-terms-table" hide="isrc" />}
          </QueryView>
        </Section>
      ) : null}
      {creating ? <CreateAdDialog onClose={() => setCreating(false)} isrc={props.isrc} /> : null}
    </div>
  );
}
