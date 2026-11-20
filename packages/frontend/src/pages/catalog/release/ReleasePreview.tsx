import type { ReactNode } from 'react';
import { displayReleaseTitleOf, pageRegistryRow } from '@erp/shared/release-title';
import { useMasterRows } from '../../../api/queries/money';
import { useReleases } from '../../../api/queries/releases';
import { useTracks } from '../../../api/queries/tracks';
import { ArtistLinks } from '../../../components/ArtistLinks';
import { Cover } from '../../../components/Cover';
import { entityPath } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { CReasonList } from '../../../components/CReasonList';
import { TrackName } from '../../../components/TrackName';
import { EntityPanel } from '../../../components/preview/EntityPanel';
import { MonthsMoneyBlock } from '../../../components/money-blocks/MonthsMoneyBlock';
import { formatLocalDateTime } from '../../../lib/datetime';
import { useLabel } from '../../../lib/label';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.catalog.releases;
const p = ru.catalog.preview;
const m = ru.catalog.money;

/**
 * The preview panel of a release (D-273, P7), the mirror of `TrackPreview`: the release of the directory (cover, title,
 * type and date, pseudonyms, the registry row of the page's label, the tracks named by the track directory) and its
 * master money by report month with the totals: one `POST /money/master/query` of this UPC at the grain `month`.
 */
export function ReleasePreview({
  upc,
  onClose,
  onPrev,
  onNext,
}: {
  upc: string;
  onClose: () => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}) {
  const { labelId } = useLabel();
  const releases = useReleases([upc]);
  const release = releases.release(upc);
  const tracks = useTracks(release?.isrcs ?? []);
  const byMonth = useMasterRows({ kind: 'release', upc }, 'month');
  const of = (ids: readonly string[] | null | undefined) => (ids ?? []).flatMap((id) => releases.artist(id) ?? []);
  const title = release ? (displayReleaseTitleOf(release, labelId || null) ?? upc) : upc;
  const row = release ? pageRegistryRow(release.registry, labelId || null) : null;
  const type = release?.meta?.releaseType ? (t.types[release.meta.releaseType] ?? release.meta.releaseType) : null;
  const date = release?.meta?.releaseDate ?? row?.releasedAt ?? null;
  const totals = byMonth.data?.totals;
  return (
    <EntityPanel
      kind="release"
      id={upc}
      cardHref={entityPath('upc', upc)}
      onClose={onClose}
      onPrev={onPrev}
      onNext={onNext}
      heading={
        <div className="flex items-start gap-3">
          <Cover url={release?.meta?.coverUrl} size="md" testid="preview-cover" />
          <div className="min-w-0">
            <div className="truncate font-medium" data-testid="preview-title" title={title}>
              {title}
            </div>
            <div className="truncate text-xs text-muted">{[date ? formatLocalDateTime(date) : null, type, upc].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
      }
    >
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <Row label={p.artists}>
          {release === undefined ? null : (
            <ArtistLinks artists={of(release?.artists)} participants={of(release?.participants)} reportName={release?.reportArtist ?? undefined} wrap />
          )}
        </Row>
        <Row label={t.previewDate}>{date ? formatLocalDateTime(date) : '—'}</Row>
        <Row label={t.previewRegistry}>
          <span data-testid="preview-registry" data-value={row ? 'true' : 'false'}>
            {row ? `${row.labelName} · ${row.trackCount ?? '—'}` : t.notInRegistry}
          </span>
        </Row>
        <Row label={p.months}>
          {byMonth.data
            ? byMonth.data.rows.length > 0
              ? fmt(p.monthsCount, { n: byMonth.data.rows.length, from: byMonth.data.rows[0]?.month ?? '', to: byMonth.data.rows.at(-1)?.month ?? '' })
              : p.noMoney
            : null}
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
        <h3 className="mb-2 text-sm font-medium">{t.previewTracks}</h3>
        <ul className="flex flex-col gap-1.5" data-testid="preview-tracks">
          {(release?.isrcs ?? []).map((isrc) => (
            <li key={isrc} data-testid={`preview-track-${isrc}`}>
              <TrackName isrc={isrc} track={tracks.track(isrc)} />
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium">{p.byMonth}</h3>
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
