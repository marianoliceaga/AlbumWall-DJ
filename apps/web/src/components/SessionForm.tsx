import type { CurveShape, SpecError, SpecField } from '@batidj/core';
import type { Catalog } from '../api';
import { errorsFor, hasSources, type FormState } from '../form';
import { FieldErrors } from './FieldErrors';
import { SegmentEditor } from './SegmentEditor';
import { StyleInput } from './StyleInput';

const CATALOG_LABELS: Record<Catalog, string> = {
  audius: 'Audius',
  archive: 'Internet Archive (licencias libres)',
  local: 'Mi carpeta de música',
  synthetic: 'Sintético (pruebas, sin audio)',
};

interface Props {
  form: FormState;
  onChange: (form: FormState) => void;
  onSubmit: () => void;
  errors: SpecError[];
  availableCatalogs: Catalog[];
  /** Playlists found in the music folder. */
  playlists: { id: string; name: string }[];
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
  playlists,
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
        <StyleInput
          value={form.styles}
          onChange={(styles) => set('styles', styles)}
          placeholder="p. ej. deep house, nu disco"
        />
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
              checked={!form.playlistOnly && form.catalogs.includes(catalog)}
              disabled={form.playlistOnly}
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
        {(playlists.length > 0 || form.playlistOnly) && (
          <label className="check">
            <input
              type="checkbox"
              checked={form.playlistOnly}
              onChange={(e) => set('playlistOnly', e.target.checked)}
            />
            Solo mis playlists
          </label>
        )}
        {form.playlistOnly && (
          <div className="playlists">
            {playlists.map(({ id, name }) => (
              <label key={id} className="check" title={id}>
                <input
                  type="checkbox"
                  checked={form.playlists.includes(id)}
                  onChange={(e) =>
                    set(
                      'playlists',
                      e.target.checked
                        ? [...form.playlists, id]
                        : form.playlists.filter((p) => p !== id),
                    )
                  }
                />
                {name}
              </label>
            ))}
            <small className="hint">
              Suenan ordenadas por BPM y tonalidad. Deja vacío el rango de BPM para seguir el tempo
              de la playlist. Los estilos la filtran, y el resto de la carpeta solo entra si no
              encaja ninguna o se acaban.
            </small>
          </div>
        )}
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
          disabled={busy || !hasSources(form)}
        >
          {applyLabel ?? 'Aplicar cambios'}
        </button>
      )}
      <button
        type="submit"
        className={onApply ? 'secondary' : 'primary'}
        disabled={busy || !hasSources(form)}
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
