import { SearchField } from '@heroui/react';

/**
 * The search above a table (D-278): HeroUI `SearchField` with the loupe and the clear button, no visible label; the
 * placeholder says what can be searched, the label is for screen readers (`aria-label`). Esc clears. It grows with the
 * row up to `max-w-md`. `data-testid="field-<name>"` sits on the input, like `TextField`.
 */
export function SearchInput(props: { name: string; label: string; placeholder: string; value: string; onChange: (value: string) => void }) {
  return (
    <SearchField name={props.name} aria-label={props.label} value={props.value} onChange={props.onChange} fullWidth className="w-full max-w-md">
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input data-testid={`field-${props.name}`} placeholder={props.placeholder} />
        <SearchField.ClearButton data-testid={`field-${props.name}-clear`} />
      </SearchField.Group>
    </SearchField>
  );
}
