import { useState } from 'react';
import { PenLine, RefreshCw, Trash2, X } from 'lucide-react';
import { useClients, useSaveClient, useDeleteClient } from '../lib/hooks';
import { handleAuthError } from '../lib/auth';
import type { ClientConfig, SetClientConfigInput } from '../lib/types';
import {
  Card,
  ConfirmDialog,
  DangerButton,
  ErrorNote,
  Field,
  GhostButton,
  inputCls,
  PrimaryButton,
  Spinner,
} from '../components/ui';

export default function ClientsSection() {
  const clientsQuery = useClients();
  const save = useSaveClient();
  const del = useDeleteClient();
  handleAuthError(save.error);
  handleAuthError(del.error);

  const [editing, setEditing] = useState<ClientConfig | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [deleting, setDeleting] = useState<ClientConfig | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [clientKey, setClientKey] = useState('');
  const [blogUuid, setBlogUuid] = useState('');
  const [domain, setDomain] = useState('');
  const [llmProvider, setLlmProvider] = useState('');
  const [llmModel, setLlmModel] = useState('');
  const [llmBaseUrl, setLlmBaseUrl] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [cerberusAppId, setCerberusAppId] = useState('');
  const [cerberusAppSecret, setCerberusAppSecret] = useState('');

  function openForm(client: ClientConfig | null) {
    setEditing(client);
    setFormError(null);
    setClientKey(client?.clientKey ?? '');
    setBlogUuid(client?.blogUuid ?? '');
    setDomain(client?.domain ?? '');
    setLlmProvider(client?.llm?.provider ?? '');
    setLlmModel(client?.llm?.model ?? '');
    setLlmBaseUrl(client?.llm?.baseUrl ?? '');
    setLlmApiKey('');
    setCerberusAppId(client?.cerberusApp?.appId ?? '');
    setCerberusAppSecret('');
    setShowForm(true);
  }

  async function handleSave() {
    setFormError(null);
    if (!clientKey.trim()) {
      setFormError('Client key is required.');
      return;
    }
    if (!editing && !domain.trim()) {
      setFormError('Domain is required for a new client.');
      return;
    }

    const input: SetClientConfigInput = { clientKey: clientKey.trim() };
    if (blogUuid.trim()) input.blogUuid = blogUuid.trim();
    if (domain.trim()) input.domain = domain.trim();
    if (llmProvider || llmModel || llmBaseUrl || llmApiKey) {
      input.llm = {
        provider: llmProvider.trim() || undefined,
        model: llmModel.trim() || undefined,
        baseUrl: llmBaseUrl.trim() || undefined,
        apiKey: llmApiKey.trim() || undefined,
      };
    }
    if (cerberusAppId || cerberusAppSecret) {
      input.cerberusApp = {
        appId: cerberusAppId.trim() || undefined,
        appSecret: cerberusAppSecret.trim() || undefined,
      };
    }

    try {
      if (!editing || connectionChanged(editing)) await save.mutateAsync(input);
      setShowForm(false);
    } catch {
      // save.error surfaces on the card
    }
  }

  /** Whether anything differs from the stored client (a typed secret always counts). */
  function connectionChanged(client: ClientConfig): boolean {
    const differs = (value: string, stored: string | null | undefined) => value.trim() !== (stored ?? '');
    return (
      differs(blogUuid, client.blogUuid) ||
      differs(domain, client.domain) ||
      differs(llmProvider, client.llm?.provider) ||
      differs(llmModel, client.llm?.model) ||
      differs(llmBaseUrl, client.llm?.baseUrl) ||
      !!llmApiKey.trim() ||
      differs(cerberusAppId, client.cerberusApp?.appId) ||
      !!cerberusAppSecret.trim()
    );
  }

  const clients = clientsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <Card
        title="Clients"
        subtitle="EQ ↔ Calliope blog links. Each client carries the Cerberus app EQ calls Calliope as to read the blog's authors and ship drafts back to it."
        action={<PrimaryButton onClick={() => openForm(null)}><PenLine size={14} /> New client</PrimaryButton>}
      >
        {clientsQuery.isLoading ? (
          <Spinner label="Loading clients…" />
        ) : clientsQuery.error ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-danger">{(clientsQuery.error as Error).message}</p>
            <GhostButton onClick={() => void clientsQuery.refetch()}><RefreshCw size={14} /> Retry</GhostButton>
          </div>
        ) : clients.length === 0 ? (
          <p className="text-sm text-ink-soft">
            No clients configured yet. Create one to link a Calliope blog to EQ.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs tracking-wide text-ink-faint uppercase">
                  <th className="py-2 pr-4 font-medium">Client</th>
                  <th className="py-2 pr-4 font-medium">Domain</th>
                  <th className="py-2 pr-4 font-medium">Blog</th>
                  <th className="py-2 pr-4 font-medium">LLM</th>
                  <th className="py-2 pr-4 font-medium">Cerberus app</th>
                  <th className="py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.clientKey} className="border-b border-line/60 last:border-0">
                    <td className="py-3 pr-4 font-semibold text-ink">{c.clientKey}</td>
                    <td className="py-3 pr-4 text-ink-soft">{c.domain}</td>
                    <td className="py-3 pr-4">
                      <span className="font-mono text-[11px] text-ink-faint">{c.blogUuid.slice(0, 8)}…</span>
                    </td>
                    <td className="py-3 pr-4 text-ink-soft">
                      {c.llm ? `${c.llm.provider}${c.llm.model ? ` · ${c.llm.model}` : ''}` : 'Default'}
                    </td>
                    <td className="py-3 pr-4 text-ink-soft">{c.cerberusApp?.appId ?? 'Default'}</td>
                    <td className="py-3 text-right whitespace-nowrap">
                      <GhostButton onClick={() => openForm(c)}><PenLine size={13} /> Edit</GhostButton>{' '}
                      <DangerButton onClick={() => setDeleting(c)}><Trash2 size={13} /> Delete</DangerButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ErrorNote message={del.error ? (del.error as Error).message : null} />
      </Card>

      {showForm && (
        <Card
          title={editing ? `Edit client “${editing.clientKey}”` : 'New client'}
          subtitle="Secrets are stored encrypted and never returned; leave a secret blank to keep the stored value."
          action={<GhostButton onClick={() => setShowForm(false)}><X size={14} /> Close</GhostButton>}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Client key *">
              <input value={clientKey} onChange={(e) => setClientKey(e.target.value)} disabled={!!editing} className={inputCls} placeholder="acme" />
            </Field>
            <Field label="Domain *">
              <input value={domain} onChange={(e) => setDomain(e.target.value)} className={inputCls} placeholder="acme.com" />
            </Field>
            <Field label="Calliope blog ID">
              <input value={blogUuid} onChange={(e) => setBlogUuid(e.target.value)} className={inputCls} />
            </Field>
            <Field label="LLM provider">
              <input value={llmProvider} onChange={(e) => setLlmProvider(e.target.value)} className={inputCls} placeholder="anthropic" />
            </Field>
            <Field label="LLM model">
              <input value={llmModel} onChange={(e) => setLlmModel(e.target.value)} className={inputCls} placeholder="claude-sonnet-5" />
            </Field>
            <Field label="LLM base URL">
              <input value={llmBaseUrl} onChange={(e) => setLlmBaseUrl(e.target.value)} className={inputCls} />
            </Field>
            <Field label="LLM API key">
              <input type="password" value={llmApiKey} onChange={(e) => setLlmApiKey(e.target.value)} className={inputCls} placeholder={editing?.llm?.apiKeySet ? 'Stored — leave blank to keep' : ''} />
            </Field>
            <Field label="Cerberus app ID">
              <input value={cerberusAppId} onChange={(e) => setCerberusAppId(e.target.value)} className={inputCls} />
              <p className="mt-1 text-[11px] text-ink-faint">
                The app EQ calls Calliope as; it needs the content:write scope. Blank uses the deployment default.
              </p>
            </Field>
            <Field label="Cerberus app secret">
              <input type="password" value={cerberusAppSecret} onChange={(e) => setCerberusAppSecret(e.target.value)} className={inputCls} placeholder={editing?.cerberusApp?.appSecretSet ? 'Stored — leave blank to keep' : ''} />
            </Field>
          </div>
          <div className="mt-6 flex items-center gap-3">
            <PrimaryButton onClick={() => void handleSave()} disabled={save.isPending}>
              {save.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create client'}
            </PrimaryButton>
            {formError && <p className="text-xs text-danger">{formError}</p>}
          </div>
          <ErrorNote message={save.error ? (save.error as Error).message : null} />
        </Card>
      )}

      <ConfirmDialog
        open={!!deleting}
        title={`Delete client “${deleting?.clientKey ?? ''}”?`}
        body={
          <p>
            Jobs already created keep their blog, but{' '}
            <span className="font-semibold text-ink">new calls for this client will fail</span>. This
            cannot be undone.
          </p>
        }
        confirmLabel="Delete client"
        requireTyped={deleting?.clientKey}
        busy={del.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          del.mutate(deleting.clientKey, { onSuccess: () => setDeleting(null) });
        }}
      />
    </div>
  );
}
