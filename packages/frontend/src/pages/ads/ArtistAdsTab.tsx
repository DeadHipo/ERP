import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ArtistDetail } from '@erp/shared/api-responses';
import { adQueries } from '../../api/queries/ads';
import { useTracks } from '../../api/queries/tracks';
import { ActionButton } from '../../components/ActionButton';
import { Money } from '../../components/Money';
import { QueryView } from '../../components/PageState';
import { TrackName } from '../../components/TrackName';
import { useAllowed } from '../../lib/abilities';
import { ru } from '../../i18n/ru';
import { Fact, Section, SimpleTable, Td } from '../owners/components/Fact';
import { AdPartsTable } from './AdPartsTable';
import { ArtistAddTermsDialog, RecoupTermsTable } from './RecoupDialogs';

const t = ru.ads;
const a = t.artist;
const LIMIT = 500;

/**
 * P12 «Реклама» (D-342): the tracks with advertising where the pseudonym has a split row (`GET /ads/catalog?artistId=`),
 * what the advertising charges it (`POST /money/ads/query`, `artistIds: [id]`, by track or by month; its total is the
 * `adsCharged` of its balance, shown beside it from the balance answer), and its no-recoup rules with «Добавить».
 */
export function ArtistAdsTab(props: { detail: ArtistDetail; labelId: string; balanceCharged: string | undefined }) {
  const id = props.detail.artist.id;
  const label = props.labelId ? { label: props.labelId } : {};
  const [byMonth, setByMonth] = useState(false);
  const [adding, setAdding] = useState(false);
  const catalog = useQuery(adQueries.catalog({ ...label, artistId: id, sort: 'spend', dir: 'desc', limit: LIMIT }));
  const tracks = useTracks((catalog.data?.items ?? []).map((x) => x.isrc));
  const money = useQuery(adQueries.money({ artistIds: [id], grain: byMonth ? 'artist,isrc,month' : 'artist,isrc' }, props.labelId));
  const termsAllowed = useAllowed('GET /ads/recoup-terms');
  const terms = useQuery({ ...adQueries.terms({ artistId: id, includeCancelled: 'true', limit: 500 }), enabled: termsAllowed });
  return (
    <div className="flex flex-col gap-4" data-testid="artist-ads">
      <Section
        title={a.money}
        testId="artist-ads-money"
        toolbar={
          <ActionButton name="artist-ads-grain" op="POST /money/ads/query" write={false} variant="secondary" onPress={() => setByMonth((v) => !v)}>
            {byMonth ? a.byTrack : a.byMonth}
          </ActionButton>
        }
      >
        <QueryView query={money} money>
          {(d) => (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-6">
                <Fact testId="artist-ads-total" label={a.total} value={d.totals.charged} strong />
                <Fact testId="artist-ads-balance" label={a.balance} value={props.balanceCharged ?? null} />
              </div>
              {d.rows.length === 0 ? (
                <span className="text-sm text-muted">{a.moneyEmpty}</span>
              ) : byMonth ? (
                <AdPartsTable data={d} testId="artist-ads-months" showIsrc />
              ) : (
                <SimpleTable head={[t.tracks.cols.track, t.parts.part, t.parts.charged, t.parts.unrecovered]} testId="artist-ads-tracks-money">
                  {d.rows.map((r) => (
                    <tr key={r.isrc ?? ''} data-testid={`artist-ads-money-${r.isrc ?? ''}`}>
                      <Td>{r.isrc ? <TrackName isrc={r.isrc} track={tracks.track(r.isrc)} /> : null}</Td>
                      <Td col="part">
                        <Money value={r.part ?? r.spend} />
                      </Td>
                      <Td col="charged">
                        <Money value={r.charged} />
                      </Td>
                      <Td col="unrecovered">
                        <Money value={r.unrecovered} />
                      </Td>
                    </tr>
                  ))}
                </SimpleTable>
              )}
            </div>
          )}
        </QueryView>
      </Section>
      <Section title={a.tracks} testId="artist-ads-tracks">
        <QueryView query={catalog} money isEmpty={(d) => d.items.length === 0} emptyMessage={a.tracksEmpty}>
          {(d) => (
            <SimpleTable head={[t.tracks.cols.track, t.tracks.cols.months, t.tracks.cols.spend, t.tracks.cols.terms, t.tracks.cols.expenses]}>
              {d.items.map((x) => (
                <tr key={x.isrc} data-testid={`artist-ads-track-${x.isrc}`}>
                  <Td>
                    <TrackName isrc={x.isrc} track={tracks.track(x.isrc)} />
                  </Td>
                  <Td col="months">{x.firstMonth === x.lastMonth ? x.firstMonth : `${x.firstMonth} — ${x.lastMonth}`}</Td>
                  <Td col="spend">
                    <Money value={x.spend} />
                  </Td>
                  <Td col="terms">{x.terms}</Td>
                  <Td col="expenses">{x.expenses}</Td>
                </tr>
              ))}
            </SimpleTable>
          )}
        </QueryView>
      </Section>
      {termsAllowed ? (
        <Section
          title={a.terms}
          testId="artist-recoup"
          toolbar={
            <ActionButton name="add-recoup-terms" op="POST /ads/recoup-terms/apply" onPress={() => setAdding(true)}>
              {a.add}
            </ActionButton>
          }
        >
          <QueryView query={terms} money>
            {(d) => <RecoupTermsTable terms={d.items} testId="artist-terms-table" hide="artist" />}
          </QueryView>
        </Section>
      ) : null}
      {adding ? <ArtistAddTermsDialog detail={props.detail} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
