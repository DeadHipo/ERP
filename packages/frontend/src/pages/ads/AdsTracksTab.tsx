import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adQueries } from '../../api/queries/ads';
import { useTracks } from '../../api/queries/tracks';
import { ActionButton } from '../../components/ActionButton';
import { Money } from '../../components/Money';
import { QueryView } from '../../components/PageState';
import { TrackName } from '../../components/TrackName';
import { SearchInput } from '../../components/fields/SearchInput';
import { SelectField } from '../../components/fields/SelectField';
import { fmt, ru } from '../../i18n/ru';
import { useUrlParam } from '../catalog/components/url';
import { toInt } from '../reference/shared';
import { AdPartsTable } from './AdPartsTable';

const t = ru.ads;
const c = t.tracks.cols;
const PAGE = 50;
const SORTS = ['spend', 'isrc', 'title'] as const;
type Sort = (typeof SORTS)[number];
type Period = { from?: string; to?: string };

/**
 * P22 «Треки» (D-342): one page of the ISRCs with expenses (`GET /ads/catalog`: the search by title, pseudonym or ISRC,
 * the sort by the sum of the expenses by default), named by the track directory (`POST /tracks/query`) and with the
 * money of the visible page (`POST /money/ads/query`, grain `isrc`). A row opens its allocation by pseudonym and month
 * (grain `artist,isrc,month` of that ISRC).
 */
export function AdsTracksTab(props: { period: Period; labelId: string }) {
  const [q, setQ] = useUrlParam('q');
  const [sortParam, setSort] = useUrlParam('sort');
  const [offsetParam, setOffset] = useUrlParam('offset');
  const sort: Sort = (SORTS as readonly string[]).includes(sortParam) ? (sortParam as Sort) : 'spend';
  const offset = toInt(offsetParam);
  // the search goes to the server after a pause of typing
  const [asked, setAsked] = useState(q.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAsked(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  // a new period (or payer) starts from the first page: the old offset may lie past the end
  const scopeKey = JSON.stringify([props.period, props.labelId]);
  const seen = useRef(scopeKey);
  useEffect(() => {
    if (seen.current === scopeKey) return;
    seen.current = scopeKey;
    setOffset('');
  }, [scopeKey, setOffset]);
  const label = props.labelId ? { label: props.labelId } : {};
  const page = useQuery(
    adQueries.catalog({ ...label, ...props.period, ...(asked ? { q: asked } : {}), sort, dir: sort === 'spend' ? 'desc' : 'asc', limit: PAGE, offset }),
  );
  const isrcs = useMemo(() => (page.data?.items ?? []).map((x) => x.isrc), [page.data]);
  const tracks = useTracks(isrcs);
  const money = useQuery({ ...adQueries.money({ isrcs: [...isrcs].sort(), grain: 'isrc', ...props.period }, props.labelId), enabled: isrcs.length > 0 });
  const byIsrc = useMemo(() => new Map((money.data?.rows ?? []).map((r) => [r.isrc ?? '', r])), [money.data]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (isrc: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(isrc)) next.delete(isrc);
      else next.add(isrc);
      return next;
    });
  const cell = (isrc: string, col: 'charged' | 'unrecovered') => {
    if (money.isError) return <span className="text-danger">!</span>;
    if (!money.data) return <span className="text-muted" data-testid="money-pending">…</span>;
    return <Money value={byIsrc.get(isrc)?.[col] ?? null} />;
  };
  return (
    <div className="flex flex-col gap-3" data-testid="ads-tracks">
      <div className="flex flex-wrap items-end gap-3">
        <SearchInput
          name="ads-q"
          label={t.tracks.search}
          placeholder={t.tracks.searchHint}
          value={q}
          onChange={(v) => {
            setQ(v);
            setOffset('');
          }}
        />
        <div className="w-56">
          <SelectField
            name="ads-sort"
            label={t.tracks.sort}
            value={sort}
            onChange={(v) => {
              setSort(v === 'spend' ? '' : v);
              setOffset('');
            }}
            options={SORTS.map((s) => ({ id: s, label: t.tracks.sorts[s] }))}
          />
        </div>
      </div>
      <QueryView query={page} money isEmpty={(d) => d.items.length === 0} emptyMessage={t.tracks.empty}>
        {(d) => (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="ads-tracks-table">
                <thead className="text-left text-xs text-muted">
                  <tr>
                    {[c.track, c.months, c.spend, c.charged, c.unrecovered, c.terms, c.expenses, ''].map((h, i) => (
                      <th key={`${h}-${String(i)}`} className="px-2 py-1 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((x) => (
                    <Fragment key={x.isrc}>
                      <tr data-testid={`ads-track-${x.isrc}`} data-open={open.has(x.isrc)} className="border-t border-border">
                        <td className="px-2 py-1">
                          <TrackName isrc={x.isrc} track={tracks.track(x.isrc)} />
                        </td>
                        <td className="px-2 py-1 text-xs text-muted" data-col="months">
                          {x.firstMonth === x.lastMonth ? x.firstMonth : `${x.firstMonth} — ${x.lastMonth}`}
                        </td>
                        <td className="px-2 py-1" data-col="spend">
                          <Money value={x.spend} />
                        </td>
                        <td className="px-2 py-1" data-col="charged">
                          {cell(x.isrc, 'charged')}
                        </td>
                        <td className="px-2 py-1" data-col="unrecovered">
                          {cell(x.isrc, 'unrecovered')}
                        </td>
                        <td className="px-2 py-1" data-col="terms">
                          {x.terms}
                        </td>
                        <td className="px-2 py-1" data-col="expenses">
                          {x.expenses}
                        </td>
                        <td className="px-2 py-1">
                          <ActionButton name="ads-track-expand" op="POST /money/ads/query" write={false} variant="tertiary" compact onPress={() => toggle(x.isrc)}>
                            {open.has(x.isrc) ? t.tracks.collapse : t.tracks.expand}
                          </ActionButton>
                        </td>
                      </tr>
                      {open.has(x.isrc) ? (
                        <tr>
                          <td colSpan={8} className="px-2 pb-3">
                            <TrackParts isrc={x.isrc} period={props.period} labelId={props.labelId} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span data-testid="ads-tracks-count">{fmt(t.tracks.count, { n: d.total })}</span>
              <ActionButton name="page-prev" write={false} variant="secondary" isDisabled={offset === 0} onPress={() => setOffset(offset > PAGE ? String(offset - PAGE) : '')}>
                ‹
              </ActionButton>
              <span className="text-muted">
                {offset + 1}–{offset + d.items.length}
              </span>
              <ActionButton name="page-next" write={false} variant="secondary" isDisabled={offset + d.items.length >= d.total} onPress={() => setOffset(String(offset + PAGE))}>
                ›
              </ActionButton>
            </div>
          </>
        )}
      </QueryView>
    </div>
  );
}

/** An opened row: the allocation of one ISRC by pseudonym and month (its own money request). */
function TrackParts(props: { isrc: string; period: Period; labelId: string }) {
  const query = useQuery(adQueries.money({ isrcs: [props.isrc], grain: 'artist,isrc,month', ...props.period }, props.labelId));
  return (
    <div data-testid={`ads-track-detail-${props.isrc}`}>
      <QueryView query={query} money isEmpty={(d) => d.rows.length === 0} emptyMessage={t.tracks.detailEmpty}>
        {(d) => <AdPartsTable data={d} testId={`ads-track-parts-${props.isrc}`} editable />}
      </QueryView>
    </div>
  );
}
