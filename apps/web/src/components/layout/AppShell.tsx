import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { getSettings } from '@/lib/api-connections';
import { useUiStore } from '@/stores/ui-store';
import { useWorkbenchStore, type WorkbenchTab } from '@/stores/workbench-store';
import { GlobalSearchModal } from './GlobalSearchModal';
import { ToastContainer } from './ToastContainer';
import { TopBar } from './TopBar';

export interface AppShellProps {
  children: React.ReactNode;
  activeTab?: WorkbenchTab;
  onSelectTab?: (tab: WorkbenchTab) => void;
}

export function AppShell({ children, activeTab, onSelectTab }: AppShellProps) {
  const storeTab = useWorkbenchStore((s) => s.activeTab);
  const resolvedTab = activeTab ?? storeTab;
  const setSearchModalOpen = useWorkbenchStore((s) => s.setSearchModalOpen);
  const setActiveSelection = useWorkbenchStore((s) => s.setActiveSelection);
  const setActiveConfigurationId = useWorkbenchStore((s) => s.setActiveConfigurationId);
  const setTheme = useUiStore((s) => s.setTheme);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: getSettings,
    staleTime: 30_000,
    retry: 1,
  });

  const hydratedRef = React.useRef(false);
  React.useEffect(() => {
    if (hydratedRef.current || !settingsQuery.data) return;
    hydratedRef.current = true;
    const s = settingsQuery.data;
    if (s.activeProviderId || s.activeModelKey) {
      setActiveSelection(s.activeProviderId ?? null, s.activeModelKey ?? null);
    }
    if (s.activeConfigurationId) {
      setActiveConfigurationId(s.activeConfigurationId);
    }
    if (s.theme === 'dark' || s.theme === 'light') {
      setTheme(s.theme);
    }
  }, [settingsQuery.data, setActiveSelection, setActiveConfigurationId, setTheme]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchModalOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setSearchModalOpen]);

  return (
    <div className="flex min-h-screen w-full flex-col bg-canvas text-fg">
      <TopBar activeTab={resolvedTab} onSelectTab={onSelectTab} />

      <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-5 sm:px-6 sm:py-6">
        {children}
      </main>

      <GlobalSearchModal />
      <ToastContainer />
    </div>
  );
}
