import type { Book } from '@erp/shared/api-responses';
import { ru } from '../../i18n/ru';
import { SelectField } from './SelectField';

/**
 * The select of a book of a label (`field-<name>`, D-425): shown by a dialog only when its label has several books
 * (`useBookChoice().needed`); the money of the record lands in that book alone.
 */
export function BookField(props: { name: string; label?: string; value: string; onChange: (bookId: string) => void; books: readonly Book[] }) {
  return (
    <SelectField
      name={props.name}
      label={props.label ?? ru.shell.book.field}
      value={props.value || null}
      onChange={props.onChange}
      isRequired
      options={props.books.map((b) => ({ id: b.id, label: b.name }))}
    />
  );
}
