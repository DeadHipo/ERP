import { useBook } from '../lib/book';
import { ru } from '../i18n/ru';
import { SelectField } from './fields/SelectField';

const ALL_BOOKS = 'all';

/**
 * The book switch of the header (D-425), beside the label switch and only for a label with several books:
 * «Все книги / 0to8 / 0to8 new». Every money read of a page carries the chosen book (`?book=`); under «Все книги» the
 * pages show each book apart and the total, and a money write asks for the book.
 */
export function BookSwitch() {
  const { bookId, books, multi, setBook } = useBook();
  if (!multi) return null;
  return (
    <div className="flex items-center gap-2" data-testid="book-switch" data-book={bookId} title={ru.shell.book.help}>
      <span className="text-sm text-muted">{ru.shell.book.label}</span>
      <div className="w-36">
        <SelectField
          name="book"
          label=""
          value={bookId || ALL_BOOKS}
          onChange={(v) => setBook(v === ALL_BOOKS ? '' : v)}
          options={[{ id: ALL_BOOKS, label: ru.shell.book.all }, ...books.map((b) => ({ id: b.id, label: b.name }))]}
        />
      </div>
    </div>
  );
}
