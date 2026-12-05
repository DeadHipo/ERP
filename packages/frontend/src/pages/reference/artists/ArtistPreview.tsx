import { useMemo, type ReactNode } from 'react';
import type { MasterQueryBody } from '@erp/shared/api-schemas';
import { useMasterRows } from '../../../api/queries/money';
import { useTracks } from '../../../api/queries/tracks';
import { CReasonList } from '../../../components/CReasonList';
import { EntityLink, entityPath } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { QueryView } from '../../../components/PageState';
import { TrackName } from '../../../components/TrackName';
import { EntityPanel } from '../../../components/preview/EntityPanel';
import { compareDecimal } from '../../../lib/money';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.reference.artists;

/**
 * The panel of a pseudonym on P11 (D-337): its master royalty for the period and the sublabel of the page, as the
 * totals and track by track. One money request, `POST /money/master/query` (scope artists = this pseudonym, grain
 * `artist,isrc`); the tracks are named by the track directory; the rows are the answer's, the largest first, and the
 * totals are the answer's (nothing is added here).
 */
export function ArtistPreview(props: {
  artist: { id: string; pseudonym: string; owner: { id: string; name: string } | null };
  period: MasterQueryBody['period'];
  sublabelId: string;
  onClose: () => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}) {
  const { artist } = props;
  const money = useMasterRows({ kind: 'artists', ids: [artist.id] }, 'artist,isrc', {
    period: props.period,
    ...(props.sublabelId ? { sublabelId: props.sublabelId } : {}),
  });
  const rows = useMemo(
    () => [...(money.data?.rows ?? [])].sort((a, b) => compareDecimal(b.sums.net, a.sums.net) || ((a.isrc ?? '') < (b.isrc ?? '') ? -1 : 1)),
    [money.data],
  );
  const tracks = useTracks(rows.map((r) => r.isrc ?? ''));
  const totals = money.data?.totals;
  return (
    <EntityPanel
      kind="artist"
      id={artist.id}
      cardHref={entityPath('artist', artist.id)}
      onClose={props.onClose}
      onPrev={props.onPrev}
      onNext={props.onNext}
      heading={
        <div className="min-w-0">
          <div className="truncate font-medium" data-testid="preview-title" title={artist.pseudonym}>
            {artist.pseudonym}
          </div>
          <div className="truncate text-xs text-muted">
            {artist.owner ? <EntityLink kind="owner" id={artist.owner.id} label={artist.owner.name} /> : ru.reference.common.none}
          </div>
        </div>
      }
    >
      {totals ? (
        <div className="grid grid-cols-3 gap-2" data-testid="preview-totals">
          <Kpi label={t.cols.total} col="net" value={totals.net} />
          <Kpi label={t.cols.earned} col="B" value={totals.B} />
          <Kpi label={t.cols.waiting} col="C" value={totals.C}>
            <CReasonList byReason={totals.cByReason} />
          </Kpi>
        </div>
      ) : null}
      <section>
        <h3 className="mb-2 text-sm font-medium">{fmt(t.byTrack, { n: rows.length })}</h3>
        <QueryView query={money} money isEmpty={(d) => d.rows.length === 0} emptyMessage={t.noMoney}>
          {() => (
            <SimpleTable testId="preview-tracks" headers={[t.track, t.cols.total, t.cols.earned, t.cols.waiting]}>
              {rows.map((r) => (
                <tr key={r.isrc} data-testid={`preview-track-${r.isrc ?? ''}`} className="border-t border-border">
                  <Td col="track">
                    <TrackName isrc={r.isrc ?? ''} track={tracks.track(r.isrc ?? '')} />
                  </Td>
                  <Td col="net" className="font-medium">
                    <Money value={r.sums.net} />
                  </Td>
                  <Td col="B">
                    <Money value={r.sums.B} />
                  </Td>
                  <Td col="C">
                    <Money value={r.sums.C} />
                  </Td>
                </tr>
              ))}
            </SimpleTable>
          )}
        </QueryView>
      </section>
    </EntityPanel>
  );
}

function Kpi({ label, col, value, children }: { label: string; col: string; value: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-border p-2.5" data-col={col}>
      <div className="text-xs text-muted">{label}</div>
      <div className="text-base font-medium">
        <Money value={value} />
      </div>
      {children}
    </div>
  );
}
