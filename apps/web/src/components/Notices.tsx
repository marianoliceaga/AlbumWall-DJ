interface Props {
  title: string;
  items: string[];
  tone?: 'info' | 'warning';
}

export function Notices({ title, items, tone = 'info' }: Props) {
  if (items.length === 0) return null;
  return (
    <section className={`card notices ${tone}`} aria-label={title}>
      <h2>
        {tone === 'warning' && (
          <span className="status-icon" aria-hidden="true">
            !
          </span>
        )}
        {title}
      </h2>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
