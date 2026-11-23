import { useSearchParams } from 'react-router-dom';
import { ActionButton } from '../../../components/ActionButton';
import { SelectField } from '../../../components/fields/SelectField';
import { fmt, ru } from '../../../i18n/ru';
import { useUrlParam } from '../../catalog/components/url';
import { toInt } from '../shared';

const t = ru.reference.splits;
const SIZES = ['50', '100', '500'];

/** Server paging of a list page: `limit`/`offset` in the URL, the previous/next buttons and the range text. */
export function usePaging() {
  const [limit] = useUrlParam('limit');
  const [offset, setOffset] = useUrlParam('offset');
  const [, setParams] = useSearchParams();
  const size = SIZES.includes(limit) ? limit : '50';
  // the size and the first page in one update of the URL (D-262): two updates in a row start from the same URL, and
  // the second drops the first
  const setSize = (v: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v === '50') next.delete('limit');
        else next.set('limit', v);
        next.delete('offset');
        return next;
      },
      { replace: true },
    );
  return {
    size,
    offset: offset === '' ? '0' : offset,
    setSize,
    setOffset: (v: string) => setOffset(v === '0' ? '' : v),
  };
}

export function Pager(props: {
  total: number;
  shown: number;
  size: string;
  offset: string;
  setOffset: (v: string) => void;
  setSize: (v: string) => void;
  testId: string;
}) {
  const size = toInt(props.size);
  const offset = toInt(props.offset);
  const from = props.shown === 0 ? 0 : offset + 1;
  const to = offset + props.shown;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm" data-testid={props.testId}>
      <ActionButton
        name="page-prev"
        write={false}
        variant="secondary"
        isDisabled={offset === 0}
        onPress={() => props.setOffset(String(offset > size ? offset - size : 0))}
      >
        {t.prev}
      </ActionButton>
      <span data-testid="page-range">{fmt(t.range, { from, to })}</span>
      <ActionButton
        name="page-next"
        write={false}
        variant="secondary"
        isDisabled={to >= props.total}
        onPress={() => props.setOffset(String(offset + size))}
      >
        {t.next}
      </ActionButton>
      <div className="w-32">
        <SelectField
          name="page-size"
          label={t.perPage}
          value={props.size}
          onChange={props.setSize}
          options={SIZES.map((s) => ({ id: s, label: s }))}
        />
      </div>
    </div>
  );
}
