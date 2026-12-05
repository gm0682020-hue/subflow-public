import { useState } from 'preact/hooks';
import type { AdminUiCopy } from '../api/client.js';
import { Field } from '../components/Field.js';

export function DocsTab(props: { uiCopy: AdminUiCopy }) {
  const { docs } = props.uiCopy;
  const [query, setQuery] = useState('');
  const [activeSectionId, setActiveSectionId] = useState<string>('all');

  const q = query.trim().toLowerCase();
  const visibleSections = docs.sections
    .filter((sec) => activeSectionId === 'all' || sec.id === activeSectionId)
    .map((sec) => {
      if (!q) return sec;
      const secMatch =
        sec.title.toLowerCase().includes(q) || sec.summary.toLowerCase().includes(q);
      const matchedItems = sec.items.filter(
        (it) =>
          it.name.toLowerCase().includes(q) ||
          it.meaning.toLowerCase().includes(q) ||
          it.example.toLowerCase().includes(q),
      );
      if (secMatch && matchedItems.length === 0) return sec;
      if (matchedItems.length > 0) return { ...sec, items: matchedItems };
      return null;
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="stack-xs">
          <strong>{docs.title}</strong>
          <p class="muted">{docs.subtitle}</p>
        </div>
      </div>

      <section class="card">
        <Field label={docs.searchPlaceholder} tip={docs.subtitle}>
          <input
            class="input"
            placeholder={docs.searchPlaceholder}
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </Field>
        <div class="tabs">
          <button
            type="button"
            class={`btn btn-sm ${activeSectionId === 'all' ? 'btn-primary' : ''}`}
            onClick={() => setActiveSectionId('all')}
          >
            {props.uiCopy.tooltips.docsAllSectionsLabel}
          </button>
          {docs.sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              class={`btn btn-sm ${activeSectionId === sec.id ? 'btn-primary' : ''}`}
              onClick={() => setActiveSectionId(sec.id)}
            >
              {sec.title}
            </button>
          ))}
        </div>
      </section>

      {visibleSections.map((sec) => (
        <section key={sec.id} class="card">
          <strong>{sec.title}</strong>
          <p class="muted">{sec.summary}</p>
          <div class="grid">
            {sec.items.map((item) => (
              <div key={item.name} class="card">
                <strong>{item.name}</strong>
                <p>{item.meaning}</p>
                <p class="muted">{item.example}</p>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
