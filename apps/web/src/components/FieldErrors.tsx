import type { SpecError } from '@batidj/core';

interface Props {
  errors: SpecError[];
  /** Replaces the offending part of the field with the suggestion. */
  onFix?: (error: SpecError) => void;
}

export function FieldErrors({ errors, onFix }: Props) {
  if (errors.length === 0) return null;
  return (
    <ul className="field-errors" role="alert">
      {errors.map((error, i) => (
        <li key={i}>
          {error.position !== undefined && (
            <span className="muted">Posición {error.position + 1}: </span>
          )}
          {error.message}
          {error.suggestion !== undefined && (
            <>
              {' '}
              {onFix && error.position !== undefined ? (
                <button type="button" className="link-button" onClick={() => onFix(error)}>
                  Usar «{error.suggestion}»
                </button>
              ) : (
                <span>¿Quisiste decir «{error.suggestion}»?</span>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
