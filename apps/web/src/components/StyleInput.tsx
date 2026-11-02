import { useEffect, useId, useMemo, useState } from 'react';
import { STYLE_SUGGESTIONS } from '@batidj/core';
import { completeStyle, suggestStyles } from '../styleSuggest';

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

/**
 * Comma-separated styles with suggestions, grouped by family, for whichever style is being typed
 * (the first or any after a comma). Arrows move through them, Enter or a click takes one, Escape
 * closes the list.
 */
export function StyleInput({ value, onChange, placeholder }: Props) {
  const id = useId();
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const groups = useMemo(() => suggestStyles(value, STYLE_SUGGESTIONS), [value]);
  const options = useMemo(() => groups.flatMap((g) => g.styles), [groups]);
  const shown = open && options.length > 0;
  const optionId = (i: number) => `${id}-option-${i}`;

  useEffect(() => {
    if (active >= 0)
      document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  });

  const pick = (style: string) => {
    onChange(completeStyle(value, style));
    setActive(-1);
    setOpen(true);
  };

  let index = 0;
  return (
    <div className="combo">
      <input
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 ? optionId(active) : undefined}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(options.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter' && shown && active >= 0) {
            e.preventDefault();
            pick(options[active] as string);
          } else if (e.key === 'Escape' && shown) {
            e.preventDefault();
            setOpen(false);
          } else if (e.key === 'Tab') {
            setOpen(false);
          }
        }}
      />
      {shown && (
        <div className="combo-list" role="listbox" id={listId} aria-label="Estilos sugeridos">
          {groups.map((group) => (
            <div key={group.family} role="group" aria-label={group.family}>
              <div className="combo-group" aria-hidden="true">
                {group.family}
              </div>
              {group.styles.map((style) => {
                const i = index++;
                return (
                  <div
                    key={style}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    className={i === active ? 'combo-option active' : 'combo-option'}
                    onMouseDown={(e) => {
                      // Keep the focus in the field.
                      e.preventDefault();
                      pick(style);
                    }}
                    onMouseEnter={() => setActive(i)}
                  >
                    {style}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
