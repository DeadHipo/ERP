import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adQueries } from '../../api/queries/ads';
import { QueryView } from '../../components/PageState';
import { EntityPicker } from '../../components/fields/EntityPicker';
import { TextField } from '../../components/fields/TextField';
import { fmt, ru } from '../../i18n/ru';
import { BearerSelect, RecoupTermsTable } from './RecoupDialogs';

const t = ru.ads.terms;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
/** One page of the rules (the API cap). */
const LIMIT = 500;

/**
 * P22 «No-recoup» (D-342): the rules (`GET /ads/recoup-terms`) filtered by pseudonym, ISRC, bearer sublabel and the
 * month they act in; «Закрыть» and «Отменить» of a row go through the preview.
 */
export function RecoupTermsTab() {
  const [artistId, setArtistId] = useState<string | null>(null);
  const [isrc, setIsrc] = useState('');
  const [bearer, setBearer] = useState<string | null>(null);
  const [at, setAt] = useState('');
  const [cancelled, setCancelled] = useState(false);
  const typedIsrc = isrc.trim().replace(/[-\s]/g, '').toUpperCase();
  const query = useQuery(
    adQueries.terms({
      ...(artistId ? { artistId } : {}),
      ...(ISRC.test(typedIsrc) ? { isrc: typedIsrc } : {}),
      ...(bearer ? { bearerSublabelId: bearer } : {}),
      ...(MONTH.test(at.trim()) ? { at: at.trim() } : {}),
      ...(cancelled ? { includeCancelled: 'true' as const } : {}),
      limit: LIMIT,
    }),
  );
  const f = t.filters;
  return (
    <div className="flex flex-col gap-3" data-testid="ads-terms">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64">
          <EntityPicker name="terms-artist" label={f.artist} kind="artists" value={artistId} onChange={(id) => setArtistId(id)} />
        </div>
        <div className="w-48">
          <TextField name="terms-isrc" label={f.isrc} value={isrc} onChange={setIsrc} />
        </div>
        <div className="w-56">
          <BearerSelect name="terms-bearer" label={f.bearer} value={bearer} onChange={setBearer} anyLabel={f.anyBearer} />
        </div>
        <div className="w-48">
          <TextField name="terms-at" label={f.at} value={at} onChange={setAt} placeholder="2026-03" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" data-testid="field-terms-cancelled" checked={cancelled} onChange={(e) => setCancelled(e.target.checked)} />
          {f.cancelled}
        </label>
      </div>
      <QueryView query={query} money>
        {(d) => (
          <>
            <span className="text-sm text-muted" data-testid="ads-terms-count">
              {fmt(t.count, { n: d.total })}
            </span>
            <RecoupTermsTable terms={d.items} testId="ads-terms-table" />
          </>
        )}
      </QueryView>
    </div>
  );
}
