import * as React from 'react';
import { AppShell } from '@/components/layout';
import { updateSettings } from '@/lib/api-connections';
import { useWorkbenchStore, type WorkbenchTab } from '@/stores/workbench-store';

const ApiTesterPage = React.lazy(() =>
  import('@/pages/ApiTesterPage').then((m) => ({ default: m.ApiTesterPage })),
);
const ModelsPage = React.lazy(() =>
  import('@/pages/ModelsPage').then((m) => ({ default: m.ModelsPage })),
);
const ConfigPage = React.lazy(() =>
  import('@/pages/ConfigPage').then((m) => ({ default: m.ConfigPage })),
);

function PageSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading workspace"
      className="space-y-4 animate-pulse"
    >
      <div className="h-24 rounded-xl border border-border bg-surface p-5">
        <div className="h-4 w-48 rounded bg-elevated" />
        <div className="mt-3 h-3 w-80 rounded bg-elevated" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[0, 1, 2].map((idx) => (
          <div key={idx} className="h-28 rounded-xl border border-border bg-surface p-4">
            <div className="h-3 w-24 rounded bg-elevated" />
            <div className="mt-3 h-6 w-20 rounded bg-elevated" />
          </div>
        ))}
      </div>
      <div className="h-64 rounded-xl border border-border bg-surface p-5">
        <div className="h-4 w-36 rounded bg-elevated" />
        <div className="mt-4 space-y-2.5">
          <div className="h-9 rounded-lg bg-elevated" />
          <div className="h-9 rounded-lg bg-elevated" />
          <div className="h-9 rounded-lg bg-elevated" />
        </div>
      </div>
    </div>
  );
}

export function App() {
  const activeTab = useWorkbenchStore((s) => s.activeTab);
  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab);
  const activeProviderId = useWorkbenchStore((s) => s.activeProviderId);
  const activeModelKey = useWorkbenchStore((s) => s.activeModelKey);
  const activeConfigurationId = useWorkbenchStore((s) => s.activeConfigurationId);
  const compareLaunchModels = useWorkbenchStore((s) => s.compareLaunchModels);
  const clearCompareLaunchModels = useWorkbenchStore((s) => s.clearCompareLaunchModels);
  const setOpenChatOnModels = useWorkbenchStore((s) => s.setOpenChatOnModels);
  const setActiveSelection = useWorkbenchStore((s) => s.setActiveSelection);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const handleNavigate = React.useCallback(
    (tab: WorkbenchTab) => {
      if (tab !== 'models') {
        if (compareLaunchModels.length > 0) {
          clearCompareLaunchModels();
        }
        setOpenChatOnModels(false);
      }
      setActiveTab(tab);
    },
    [clearCompareLaunchModels, compareLaunchModels.length, setActiveTab, setOpenChatOnModels],
  );

  const handleSelectActiveModel = React.useCallback(
    (providerId: string, modelKey: string) => {
      setActiveSelection(providerId, modelKey);
      void updateSettings({
        activeProviderId: providerId,
        activeModelKey: modelKey,
      }).catch(() => undefined);
    },
    [setActiveSelection],
  );

  const handleNotify = React.useCallback(
    (notification: {
      type: 'success' | 'warning' | 'error' | 'info';
      title: string;
      message?: string;
    }) => {
      pushToast(notification);
    },
    [pushToast],
  );

  const renderActivePage = () => {
    switch (activeTab) {
      case 'tester':
        return <ApiTesterPage onNavigate={handleNavigate} />;
      case 'models':
        return (
          <ModelsPage
            activeProviderId={activeProviderId}
            activeModelKey={activeModelKey}
            activeConfigurationId={activeConfigurationId}
            initialMode={compareLaunchModels.length >= 2 ? 'compare' : 'chat'}
            initialCompareTargets={
              compareLaunchModels.length >= 2 ? compareLaunchModels : undefined
            }
            onSelectActiveModel={handleSelectActiveModel}
            onOpenTester={() => handleNavigate('tester')}
            onNavigate={handleNavigate}
            onNotify={handleNotify}
          />
        );
      case 'config':
        return (
          <ConfigPage
            activeProviderId={activeProviderId}
            activeModelKey={activeModelKey}
            activeConfigurationId={activeConfigurationId}
            onSelectActiveModel={handleSelectActiveModel}
            onOpenTester={() => handleNavigate('tester')}
            onNavigate={handleNavigate}
            onNotify={handleNotify}
          />
        );
    }
  };

  return (
    <AppShell activeTab={activeTab} onSelectTab={handleNavigate}>
      <React.Suspense fallback={<PageSkeleton />}>{renderActivePage()}</React.Suspense>
    </AppShell>
  );
}
