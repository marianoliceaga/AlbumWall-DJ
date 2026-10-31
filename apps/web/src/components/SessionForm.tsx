import type { CurveShape, SpecError, SpecField } from '@batidj/core';
import type { Catalog } from '../api';
import { errorsFor, type FormState } from '../form';
import { FieldErrors } from './FieldErrors';
import { SegmentEditor } from './SegmentEditor';

const STYLE_SUGGESTIONS = [
  'cumbia villera',
  'cumbia argentina',
  'cumbia colombiana',
  'reggaeton',
  'trap latino',
  'trap',
  'hip hop',
  'rap',
  'house',
  'deep house',
  'tech house',
  'progressive house',
  'tribal house',
  'acid house',
  'afro house',
  'techno',
  'melodic techno',
  'minimal techno',
  'hypnotic techno',
  'acid techno',
  'salsa',
  'merengue',
  'pop',
  'rock',
  'funk',
  'disco',
  'nu disco',
  'trance',
  'drum and bass',
  'dubstep',
  'latin',
  'downtempo',
  'lo-fi',
];

const CATALOG_LABELS: Record<Catalog, string> = {
  audius: 'Audius',
  local: 'Mi carpeta de música',
  synthetic: 'Sintético (pruebas, sin audio)',
};

interface Props {
  form: FormState;
  onChange: (form: FormState) => void;
  onSubmit: () => void;
  errors: SpecError[];
  availableCatalogs: Catalog[];
  busy: boolean;
  /** Present once a session exists: applies the form to what has not played yet. */
  onApply?: () => void;
  applyLabel?: string;
}

export function SessionForm({
  form,
  onChange,
  onSubmit,
  errors,
  availableCatalogs,
  busy,
  onApply,
  applyLabel,
}: Props) {
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    onChange({ ...form, [key]: value });
  const fieldErrors = (field: SpecField) => errorsFor(errors, field);
  const general = errorsFor(errors, 'spec');

  return (
    <form
      className="session-form card"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <h2>Sesión</h2>

      <label className="field">
        <span>Estilos</span>
        <input
          list="style-suggestions"
          value={form.styles}
          onChange={(e) => set('styles', e.target.value)}
          placeholder="p. ej. deep house, nu disco"
        />
        <datalist id="style-suggestions">
          {STYLE_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <small className="hint">Uno o varios, separados por comas.</small>
      </label>

      <fieldset className="field">
        <legend>Rango de BPM</legend>
        <div className="inline">
          <input
            aria-label="BPM mínimo"
            inputMode="decimal"
            value={form.bpmMin}
            onChange={(e) => set('bpmMin', e.target.value)}
            placeholder="mín."
            size={5}
          />
          <span aria-hidden="true">–</span>
          <input
            aria-label="BPM máximo"
            inputMode="decimal"
            value={form.bpmMax}
            onChange={(e) => set('bpmMax', e.target.value)}
            placeholder="máx."
            size={5}
          />
        </div>
        <small className="hint">Opcional. Ninguna pista saldrá de este rango.</small>
        <FieldErrors errors={fieldErrors('bpm')} />
      </fieldset>

      <fieldset className="field">
        <legend>Duración</legend>
        <div className="segmented" role="radiogroup" aria-label="Cómo se define la duración">
          {(
            [
              ['duration', 'Total'],
              ['plan', 'Por tramos'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className={form.mode === mode ? 'selected' : ''}>
              <input
                type="radio"
                name="mode"
                checked={form.mode === mode}
                onChange={() => set('mode', mode)}
              />
              {label}
            </label>
          ))}
        </div>
        {form.mode === 'duration' ? (
          <>
            <div className="inline">
              <input
                aria-label="Duración total"
                value={form.duration}
                onChange={(e) => set('duration', e.target.value)}
                size={8}
              />
              <select
                aria-label="Forma de la curva"
                value={form.shape}
                onChange={(e) => set('shape', e.target.value as CurveShape)}
              >
                <option value="asc">Subiendo</option>
                <option value="flat">Estable</option>
                <option value="desc">Bajando</option>
                <option value="wave">En ondas</option>
              </select>
            </div>
            <small className="hint">
              Ej.: 60m o 90m; «inf» = continua. La forma se aplica al rango de BPM.
            </small>
            <FieldErrors errors={fieldErrors('duration')} />
          </>
        ) : (
          <>
            <SegmentEditor text={form.plan} onChange={(plan) => set('plan', plan)} />
            <label className="field">
              <span>Como texto</span>
              <input
                value={form.plan}
                onChange={(e) => set('plan', e.target.value)}
                spellCheck={false}
              />
            </label>
            <FieldErrors
              errors={fieldErrors('plan')}
              onFix={(error) => {
                if (error.position === undefined || error.suggestion === undefined) return;
                const end = error.position + (error.length ?? 1);
                set(
                  'plan',
                  form.plan.slice(0, error.position) + error.suggestion + form.plan.slice(end),
                );
              }}
            />
          </>
        )}
      </fieldset>

      <fieldset className="field">
        <legend>Fuentes</legend>
        {availableCatalogs.map((catalog) => (
          <label key={catalog} className="check">
            <input
              type="checkbox"
              checked={form.catalogs.includes(catalog)}
              onChange={(e) =>
                set(
                  'catalogs',
                  e.target.checked
                    ? [...form.catalogs, catalog]
                    : form.catalogs.filter((c) => c !== catalog),
                )
              }
            />
            {CATALOG_LABELS[catalog]}
          </label>
        ))}
      </fieldset>

      <details className="advanced">
        <summary>Ajustes avanzados</summary>
        <div className="grid">
          <label className="field">
            <span>Fundido entre pistas</span>
            <input
              value={form.crossfade}
              onChange={(e) => set('crossfade', e.target.value)}
              size={6}
            />
            <small className="hint">p. ej. 8s; 0 = una tras otra.</small>
            <FieldErrors errors={fieldErrors('crossfade')} />
          </label>
          <label className="field">
            <span>Tolerancia de BPM (%)</span>
            <input
              value={form.tolerance}
              onChange={(e) => set('tolerance', e.target.value)}
              size={4}
            />
            <FieldErrors errors={fieldErrors('bpmTolerance')} />
          </label>
          <label className="field">
            <span>Recorte máximo por pista</span>
            <input value={form.trim} onChange={(e) => set('trim', e.target.value)} size={6} />
            <small className="hint">Para cuadrar los tramos a ±10 s (p. ej. 45s).</small>
            <FieldErrors errors={fieldErrors('trim')} />
          </label>
          <label className="field">
            <span>Semilla</span>
            <input
              value={form.seed}
              onChange={(e) => set('seed', e.target.value)}
              placeholder="aleatoria"
              size={10}
            />
            <FieldErrors errors={fieldErrors('seed')} />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.halftime}
              onChange={(e) => set('halftime', e.target.checked)}
            />
            Admitir pistas a mitad o doble tempo
          </label>
        </div>
      </details>

      <FieldErrors errors={[...general, ...fieldErrors('styles'), ...fieldErrors('shape')]} />
      {onApply && (
        <button
          type="button"
          className="primary"
          onClick={onApply}
          disabled={busy || form.catalogs.length === 0}
        >
          {applyLabel ?? 'Aplicar cambios'}
        </button>
      )}
      <button
        type="submit"
        className={onApply ? 'secondary' : 'primary'}
        disabled={busy || form.catalogs.length === 0}
      >
        {onApply ? 'Generar una sesión nueva' : 'Generar sesión'}
      </button>
      {onApply && (
        <p className="hint">
          «Aplicar cambios» conserva lo que ya ha sonado y las pistas fijadas; «Generar una sesión
          nueva» empieza de cero.
        </p>
      )}
    </form>
  );
}
