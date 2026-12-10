import type { ReactNode } from 'react';
import {
  Blocks,
  Gauge,
  Library,
  LogOut,
  PenLine,
  Users,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { GhostButton } from '../components/ui';
import ClientsSection from './Clients';
import DraftsSection from './Drafts';
import IntegrationsSection from './Integrations';
import ThresholdsSection from './Thresholds';
import WritersSection from './Writers';

export const SECTIONS = [
  { id: 'clients', label: 'Clients', icon: Library },
  { id: 'thresholds', label: 'Thresholds', icon: Gauge },
  { id: 'drafts', label: 'Drafts', icon: PenLine },
  { id: 'writers', label: 'Writers', icon: Users },
  { id: 'integrations', label: 'Integrations', icon: Blocks },
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

const SECTION_VIEWS: Record<SectionId, ReactNode> = {
  clients: <ClientsSection />,
  thresholds: <ThresholdsSection />,
  drafts: <DraftsSection />,
  writers: <WritersSection />,
  integrations: <IntegrationsSection />,
};

export default function Workspace({ section, onNavigate }: { section: SectionId; onNavigate: (s: SectionId) => void }) {
  const { logout } = useAuth();

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-line bg-paper/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <div className="flex items-baseline gap-3">
            <span className="font-serif text-xl font-semibold tracking-tight">EQ</span>
            <span className="hidden text-xs tracking-wide text-ink-faint uppercase sm:inline">
              Editorial Quality
            </span>
          </div>
          <GhostButton onClick={logout}><LogOut size={14} /> Disconnect</GhostButton>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-6 pb-0">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => onNavigate(id)}
              className={
                section === id
                  ? 'flex items-center gap-1.5 border-b-2 border-accent px-3 py-2.5 text-sm font-medium text-accent'
                  : 'flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2.5 text-sm text-ink-soft hover:text-ink'
              }
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        {SECTION_VIEWS[section]}
      </main>
    </div>
  );
}
