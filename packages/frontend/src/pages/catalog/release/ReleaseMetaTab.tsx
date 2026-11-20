import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { releaseMetaSchema, releasePlatformSchema } from '@erp/shared/api-responses';
import { RELEASE_TYPES, type ReleaseType } from '@erp/shared/release-types';
import { TRACK_PLATFORMS, TRACK_PLATFORM_STATUSES, type TrackPlatform } from '@erp/shared/track-platforms';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { releaseQueries } from '../../../api/queries/releases';
import { ActionButton } from '../../../components/ActionButton';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormDialog } from '../../../components/FormDialog';
import { QueryView } from '../../../components/PageState';
import { SelectField } from '../../../components/fields/SelectField';
import { TextField } from '../../../components/fields/TextField';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { fmt, ru } from '../../../i18n/ru';
import { formatDateTime, formatLocalDateTime } from '../../../lib/datetime';
import { toInt } from '../../reference/shared';
import { platformName } from '../track/MetaTab';

const t = ru.catalog.release.meta;
const tm = ru.catalog.track.meta;
const types = ru.catalog.releases.types;
type Meta = z.output<typeof releaseMetaSchema>;
type Platform = z.output<typeof releasePlatformSchema>;

const NONE = 'none';
const platformOptions = TRACK_PLATFORMS.map((p) => ({ id: p, label: tm.platformNames[p] }));
const typeOptions = [{ id: NONE, label: tm.none }, ...RELEASE_TYPES.map((r) => ({ id: r, label: types[r] ?? r }))];
const orNull = (v: string) => (v.trim() === '' ? null : v.trim());
const typeName = (v: string | null) => (v ? (types[v] ?? v) : null);
/** «12» → 12; '' → null; anything else → undefined (not a track count). */
const countOf = (text: string): number | null | undefined => {
  const s = text.trim();
  if (s === '') return null;
  if (!/^\d{1,4}$/.test(s)) return undefined;
  const n = toInt(s);
  return n >= 1 && n <= 1000 ? n : undefined;
};

/**
 * P8 «Мета» (D-275): the release meta (D-265: the title as given, artists, type, track count, date, cover) and what
 * each platform holds of the release, the mirror of the track's tab (D-238). Read by every user (D-266); the writes
 * follow the UPC rule on the server. Navigation, not money.
 */
export function ReleaseMetaTab({ upc }: { upc: string }) {
  const query = useQuery(releaseQueries.meta(upc));
  const [editing, setEditing] = useState(false);
  const [platform, setPlatform] = useState<Platform | 'new' | null>(null);
  const [removing, setRemoving] = useState<Platform | null>(null);
  return (
    <div className="flex flex-col gap-6" data-testid="release-meta">
      <p className="text-xs text-muted">{t.hint}</p>
      <QueryView query={query}>
        {(d) => (
          <>
            <section className="flex flex-col gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-medium">{t.title}</h2>
                <ActionButton name="edit-release-meta" op="PATCH /releases/:upc/meta" variant="secondary" onPress={() => setEditing(true)}>
                  {tm.edit}
                </ActionButton>
              </div>
              {d.meta ? <MetaFacts meta={d.meta} /> : <p className="text-sm text-muted">{tm.empty}</p>}
            </section>
            <section className="flex flex-col gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-medium">{tm.platforms}</h2>
                <ActionButton name="add-release-platform" op="POST /releases/:upc/platforms" variant="secondary" onPress={() => setPlatform('new')}>
                  {tm.addPlatform}
                </ActionButton>
              </div>
              {d.platforms.length === 0 ? (
                <p className="text-sm text-muted">{tm.noPlatforms}</p>
              ) : (
                <SimpleTable
                  testId="release-platforms"
                  headers={[t.cols.platform, t.cols.link, t.cols.title, t.cols.type, t.cols.trackCount, t.cols.date, t.cols.status, t.cols.source, t.cols.actions]}
                >
                  {d.platforms.map((p) => (
                    <tr key={p.id} data-testid={`release-platform-${p.id}`} data-platform={p.platform} data-status={p.status}>
                      <Td col="platform">{platformName(p.platform)}</Td>
                      <Td col="link">
                        {p.url ? (
                          <a className="text-accent hover:underline" href={p.url} target="_blank" rel="noreferrer">
                            {tm.open}
                          </a>
                        ) : (
                          tm.none
                        )}
                      </Td>
                      <Td col="title">{p.title ?? tm.none}</Td>
                      <Td col="type">{typeName(p.releaseType) ?? tm.none}</Td>
                      <Td col="trackCount">{p.trackCount ?? tm.none}</Td>
                      <Td col="date">{p.releaseDate ? formatLocalDateTime(p.releaseDate) : tm.none}</Td>
                      <Td col="status">{tm.statuses[p.status]}</Td>
                      <Td col="source">{p.source}</Td>
                      <Td>
                        <span className="flex gap-2">
                          <ActionButton name={`edit-release-platform-${p.id}`} op="PATCH /releases/platforms/:id" variant="secondary" compact onPress={() => setPlatform(p)}>
                            {tm.edit}
                          </ActionButton>
                          <ActionButton name={`remove-release-platform-${p.id}`} op="POST /releases/platforms/:id/remove" variant="tertiary" compact onPress={() => setRemoving(p)}>
                            {tm.removePlatform}
                          </ActionButton>
                        </span>
                      </Td>
                    </tr>
                  ))}
                </SimpleTable>
              )}
            </section>
            {editing ? <MetaDialog upc={upc} meta={d.meta} onClose={() => setEditing(false)} /> : null}
            {platform ? <PlatformDialog upc={upc} platform={platform === 'new' ? null : platform} onClose={() => setPlatform(null)} /> : null}
            {removing ? <RemovePlatform platform={removing} onClose={() => setRemoving(null)} /> : null}
          </>
        )}
      </QueryView>
    </div>
  );
}

function MetaFacts({ meta }: { meta: Meta }) {
  const fact = (key: string, label: string, value: React.ReactNode) => (
    <div key={key} data-testid={`release-meta-${key}`} className="flex gap-2">
      <span className="w-56 text-muted">{label}</span>
      <span>{value ?? tm.none}</span>
    </div>
  );
  return (
    <div className="flex gap-6">
      {meta.coverUrl ? <img data-testid="release-meta-cover" src={meta.coverUrl} alt="" className="h-32 w-32 rounded-lg object-cover" /> : null}
      <div className="flex flex-col gap-1 text-sm">
        {fact('title', t.fields.title, meta.title)}
        {fact('artists', t.fields.artists, meta.artists)}
        {fact('releaseType', t.fields.releaseType, typeName(meta.releaseType))}
        {fact('trackCount', t.fields.trackCount, meta.trackCount)}
        {fact('releaseDate', t.fields.releaseDate, meta.releaseDate ? formatLocalDateTime(meta.releaseDate) : null)}
        {fact('primaryPlatform', t.fields.primaryPlatform, meta.primaryPlatform ? platformName(meta.primaryPlatform) : null)}
        <span className="text-xs text-muted">{fmt(tm.updated, { at: formatDateTime(meta.updatedAt), by: meta.updatedBy })}</span>
      </div>
    </div>
  );
}

function MetaDialog({ upc, meta, onClose }: { upc: string; meta: Meta | null; onClose: () => void }) {
  const [title, setTitle] = useState(meta?.title ?? '');
  const [artists, setArtists] = useState(meta?.artists ?? '');
  const [releaseType, setReleaseType] = useState(meta?.releaseType ?? NONE);
  const [trackCount, setTrackCount] = useState(meta?.trackCount === null || meta?.trackCount === undefined ? '' : String(meta.trackCount));
  const [releaseDate, setReleaseDate] = useState(meta?.releaseDate ?? '');
  const [coverUrl, setCoverUrl] = useState(meta?.coverUrl ?? '');
  const [primary, setPrimary] = useState(meta?.primaryPlatform ?? NONE);
  const count = countOf(trackCount);
  const run = useAction(
    () =>
      api.releases.setMeta(upc, {
        title: orNull(title),
        artists: orNull(artists),
        releaseType: releaseType === NONE ? null : (releaseType as ReleaseType),
        trackCount: count ?? null,
        releaseDate: orNull(releaseDate),
        coverUrl: orNull(coverUrl),
        primaryPlatform: primary === NONE ? null : (primary as TrackPlatform),
      }),
    { invalidate: 'reference', success: () => tm.saved },
  );
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : onClose())}
      title={fmt(t.editTitle, { upc })}
      footer={
        <ActionButton
          name="release-meta-submit"
          op="PATCH /releases/:upc/meta"
          isPending={run.isPending}
          isDisabled={count === undefined}
          reason={t.trackCountBad}
          onPress={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          {ru.common.save}
        </ActionButton>
      }
    >
      <TextField name="release-meta-title" label={t.fields.title} value={title} onChange={setTitle} />
      <TextField name="release-meta-artists" label={t.fields.artists} value={artists} onChange={setArtists} />
      <SelectField name="release-meta-type" label={t.fields.releaseType} value={releaseType} onChange={setReleaseType} options={typeOptions} />
      <TextField name="release-meta-track-count" label={t.fields.trackCount} value={trackCount} onChange={setTrackCount} error={count === undefined ? t.trackCountBad : undefined} />
      <TextField name="release-meta-release-date" label={t.fields.releaseDate} type="date" value={releaseDate} onChange={setReleaseDate} />
      <TextField name="release-meta-cover-url" label={t.fields.coverUrl} value={coverUrl} onChange={setCoverUrl} placeholder="https://…" />
      <SelectField name="release-meta-primary-platform" label={t.fields.primaryPlatform} value={primary} onChange={setPrimary} options={[{ id: NONE, label: tm.none }, ...platformOptions]} />
    </FormDialog>
  );
}

function PlatformDialog({ upc, platform, onClose }: { upc: string; platform: Platform | null; onClose: () => void }) {
  const [name, setName] = useState(platform?.platform ?? 'spotify');
  const [platformId, setPlatformId] = useState(platform?.platformId ?? '');
  const [url, setUrl] = useState(platform?.url ?? '');
  const [title, setTitle] = useState(platform?.title ?? '');
  const [artists, setArtists] = useState(platform?.artists ?? '');
  const [releaseType, setReleaseType] = useState(platform?.releaseType ?? NONE);
  const [trackCount, setTrackCount] = useState(platform?.trackCount === null || platform?.trackCount === undefined ? '' : String(platform.trackCount));
  const [coverUrl, setCoverUrl] = useState(platform?.coverUrl ?? '');
  const [status, setStatus] = useState<string>(platform?.status ?? 'found');
  const count = countOf(trackCount);
  const body = {
    platform: name as TrackPlatform,
    platformId: orNull(platformId),
    url: orNull(url),
    title: orNull(title),
    artists: orNull(artists),
    releaseType: releaseType === NONE ? null : (releaseType as ReleaseType),
    trackCount: count ?? null,
    coverUrl: orNull(coverUrl),
    status: status as (typeof TRACK_PLATFORM_STATUSES)[number],
  };
  const run = useAction(() => (platform ? api.releases.updatePlatform(platform.id, body) : api.releases.addPlatform(upc, body)), {
    invalidate: 'reference',
    success: () => (platform ? tm.platformSaved : tm.platformAdded),
  });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : onClose())}
      title={tm.platformTitle}
      footer={
        <ActionButton
          name="release-platform-submit"
          op={platform ? 'PATCH /releases/platforms/:id' : 'POST /releases/:upc/platforms'}
          isPending={run.isPending}
          isDisabled={count === undefined}
          reason={t.trackCountBad}
          onPress={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          {ru.common.save}
        </ActionButton>
      }
    >
      <SelectField name="release-platform-platform" label={tm.platformFields.platform} value={name} onChange={setName} options={platformOptions} />
      <TextField name="release-platform-id" label={tm.platformFields.platformId} value={platformId} onChange={setPlatformId} />
      <TextField name="release-platform-url" label={t.url} value={url} onChange={setUrl} placeholder="https://…" />
      <TextField name="release-platform-title" label={t.fields.title} value={title} onChange={setTitle} />
      <TextField name="release-platform-artists" label={t.fields.artists} value={artists} onChange={setArtists} />
      <SelectField name="release-platform-type" label={t.fields.releaseType} value={releaseType} onChange={setReleaseType} options={typeOptions} />
      <TextField name="release-platform-track-count" label={t.fields.trackCount} value={trackCount} onChange={setTrackCount} error={count === undefined ? t.trackCountBad : undefined} />
      <TextField name="release-platform-cover-url" label={t.fields.coverUrl} value={coverUrl} onChange={setCoverUrl} placeholder="https://…" />
      <SelectField
        name="release-platform-status"
        label={tm.platformFields.status}
        value={status}
        onChange={setStatus}
        options={TRACK_PLATFORM_STATUSES.map((s) => ({ id: s, label: tm.statuses[s] }))}
      />
    </FormDialog>
  );
}

function RemovePlatform({ platform, onClose }: { platform: Platform; onClose: () => void }) {
  const run = useAction(() => api.releases.removePlatform(platform.id), { invalidate: 'reference', success: () => tm.platformRemoved });
  return (
    <ConfirmDialog
      isOpen
      onOpenChange={(o) => (o ? null : onClose())}
      title={tm.removeTitle}
      lines={[fmt(tm.removeLine, { platform: platformName(platform.platform), title: platform.title ?? platform.url ?? platform.platformId ?? '' })]}
      confirmLabel={tm.removePlatform}
      isPending={run.isPending}
      onConfirm={() => run.mutate(undefined, { onSettled: onClose })}
    />
  );
}
