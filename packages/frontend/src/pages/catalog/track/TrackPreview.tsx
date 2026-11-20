import type { ReactNode } from 'react';
import { useMasterRows } from '../../../api/queries/money';
import { useTracks } from '../../../api/queries/tracks';
import { ArtistLinks } from '../../../components/ArtistLinks';
import { Cover } from '../../../components/Cover';
import { EntityLink, entityPath } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { CReasonList } from '../../../components/CReasonList';
import { EntityPanel } from '../../../components/preview/EntityPanel';
import { MonthsMoneyBlock } from '../../../components/money-blocks/MonthsMoneyBlock';
import { displayTitle } from '../../../lib/track-title';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.catalog.preview;
const m = ru.catalog.money;

/**
 * The preview panel of a track (D-263, P5): the track of the directory (cover, title, version, pseudonyms and
 * participants, catalog label, UPCs) and its master money by report month with the totals: one money request,
 * `POST /money/master/query` of this ISRC at the grain `month` (the totals are the answer's, nothing is added here).
 */
export function TrackPreview({
  isrc,
  onClose,
  onPrev,
  onNext,
}: {
  isrc: string;
  onClose: () => void;
  /** The previous / next track of the list on the screen (D-263). */
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}) {
  const tracks = useTracks([isrc]);
  const track = tracks.track(isrc);
  const byMonth = useMasterRows({ kind: 'isrcs', isrcs: [isrc] }, 'month');
  const of = (ids: readonly string[] | null | undefined) => (ids ?? []).flatMap((id) => tracks.artist(id) ?? []);
  const title = track ? (displayTitle(track) ?? isrc) : isrc;
  const totals = byMonth.data?.totals;
  return (
    <EntityPanel
      kind="track"
      id={isrc}
      cardHref={entityPath('isrc', isrc)}
      onClose={onClose}
      onPrev={onPrev}
      onNext={onNext}
      heading={
        <div className="flex items-start gap-3">
          <Cover url={track?.meta?.coverUrl} size="md" testid="preview-cover" />
          <div className="min-w-0">
            <div className="truncate font-medium" data-testid="preview-title" title={title}>
              {title}
            </div>
            <div className="truncate text-xs text-muted">{[track?.meta?.version, isrc].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
      }
    >
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <Row label={t.artists}>
          {track === undefined ? null : <ArtistLinks artists={of(track?.artists)} participants={of(track?.participants)} reportName={track?.reportArtist ?? undefined} wrap />}
        </Row>
        <Row label={t.catalogLabel}>{track?.catalogLabel?.name ?? ru.catalog.catalogLabel.none}</Row>
        <Row label={t.upcs}>
          <span className="flex flex-col">
            {(track?.upcs ?? []).map((u) => (
              <EntityLink key={u} kind="upc" id={u} />
            ))}
          </span>
        </Row>
        <Row label={t.months}>
          {byMonth.data ? (byMonth.data.rows.length > 0 ? fmt(t.monthsCount, { n: byMonth.data.rows.length, from: byMonth.data.rows[0]?.month ?? '', to: byMonth.data.rows.at(-1)?.month ?? '' }) : t.noMoney) : null}
        </Row>
      </dl>
      {totals ? (
        <div className="grid grid-cols-2 gap-2" data-testid="preview-totals">
          <Kpi label={m.net} col="net" value={totals.net} />
          <Kpi label={m.ours} col="ours" value={totals.ours} />
          <Kpi label={m.B} col="B" value={totals.B} />
          <Kpi label={m.C} col="C" value={totals.C}>
            <CReasonList byReason={totals.cByReason} />
          </Kpi>
        </div>
      ) : null}
      <section>
        <h3 className="mb-2 text-sm font-medium">{t.byMonth}</h3>
        <MonthsMoneyBlock prefix="preview" query={byMonth} />
      </section>
    </EntityPanel>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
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
