import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './lib/auth';
import Login from './sections/Login';
import Workspace from './sections/Workspace';
import type { SectionId } from './sections/Workspace';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});

function Shell() {
  const { token } = useAuth();
  const [section, setSection] = useState<SectionId>('clients');

  if (!token) return <Login />;
  return <Workspace section={section} onNavigate={setSection} />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </QueryClientProvider>
  );
}
