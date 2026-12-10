import { useState } from 'react';
import { ClientPicker } from '../lib/client-picker';
import {
  useBlogArticles,
  useBlogCategories,
  useBlogTags,
} from '../lib/integration-hooks';
import { Card, ErrorNote, Spinner } from '../components/ui';

export default function IntegrationsSection() {
  const [clientKey, setClientKey] = useState('');
  const blogCategories = useBlogCategories(clientKey);
  const blogTags = useBlogTags(clientKey);
  const blogArticles = useBlogArticles(clientKey);

  return (
    <div className="space-y-6">
      <Card title="Integrations" subtitle="Live checks of the services EQ talks to — all scoped to one client.">
        <div className="max-w-md">
          <ClientPicker value={clientKey} onChange={setClientKey} />
        </div>
      </Card>

      {clientKey && (
        <>
          <Card
            title="Blog lists"
            subtitle="Live categories, tags and recent articles on the client's Calliope blog — the pick lists used at ship time and the interlink pool."
          >
            <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wider text-ink-faint uppercase">
                  Categories ({blogCategories.categories.length})
                </h3>
                {blogCategories.isLoading ? (
                  <Spinner label="Loading…" />
                ) : blogCategories.error ? (
                  <ErrorNote message={blogCategories.error.message} />
                ) : blogCategories.categories.length === 0 ? (
                  <p className="text-xs text-ink-faint">None</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {blogCategories.categories.map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="truncate text-ink">{c.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-ink-faint">{c.slug}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wider text-ink-faint uppercase">
                  Tags ({blogTags.tags.length})
                </h3>
                {blogTags.isLoading ? (
                  <Spinner label="Loading…" />
                ) : blogTags.error ? (
                  <ErrorNote message={blogTags.error.message} />
                ) : blogTags.tags.length === 0 ? (
                  <p className="text-xs text-ink-faint">None</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {blogTags.tags.map((t) => (
                      <div key={t.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="truncate text-ink">{t.name}</span>
                        {t.slug && <span className="shrink-0 font-mono text-[11px] text-ink-faint">{t.slug}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wider text-ink-faint uppercase">
                  Recent articles ({blogArticles.articles.length})
                </h3>
                {blogArticles.isLoading ? (
                  <Spinner label="Loading…" />
                ) : blogArticles.error ? (
                  <ErrorNote message={blogArticles.error.message} />
                ) : blogArticles.articles.length === 0 ? (
                  <p className="text-xs text-ink-faint">None</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {blogArticles.articles.slice(0, 10).map((p) => (
                      <div key={p.id} className="text-sm">
                        <span className="text-ink">{p.title || p.slug || p.id}</span>
                      </div>
                    ))}
                    {blogArticles.articles.length > 10 && (
                      <p className="text-xs text-ink-faint">+{blogArticles.articles.length - 10} more</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
