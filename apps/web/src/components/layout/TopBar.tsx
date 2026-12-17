import { useQuery } from '@tanstack/react-query';
import {
  Cpu,
  Flame,
  Menu,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
  X,
  Zap,
} from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui';
import { getHealth } from '@/lib/api-connections';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { type WorkbenchTab, useWorkbenchStore } from '@/stores/workbench-store';
import { QuickModelSwitcher } from './QuickModelSwitcher';

interface NavTabItem {
  id: WorkbenchTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_TABS: NavTabItem[] = [
  { id: 'tester', label: 'API Tester', icon: Zap },
  { id: 'models', label: 'Models', icon: Cpu },
  { id: 'config', label: 'Config', icon: SlidersHorizontal },
];

export interface TopBarProps {
  activeTab?: WorkbenchTab;
  onSelectTab?: (tab: WorkbenchTab) => void;
}

export function TopBar({ activeTab: propTab, onSelectTab }: TopBarProps) {
  const { theme, toggleTheme } = useUiStore();
  const storeTab = useWorkbenchStore((s) => s.activeTab);
  const setStoreTab = useWorkbenchStore((s) => s.setActiveTab);
  const setSearchModalOpen = useWorkbenchStore((s) => s.setSearchModalOpen);
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const activeTab = propTab ?? storeTab;

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: getHealth,
    refetchInterval: 25_000,
    retry: 1,
  });

  const handleSelect = (tab: WorkbenchTab) => {
    setStoreTab(tab);
    onSelectTab?.(tab);
    setMobileMenuOpen(false);
  };

  return (
    <header className="sticky top-0 z-30 shrink-0 border-b border-border bg-surface/85 backdrop-blur-md supports-[backdrop-filter]:bg-surface/75">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:px-6">
        {/* Left: Brand + 3 Navigation Tabs */}
        <div className="flex min-w-0 items-center gap-3 sm:gap-6">
          <button
            type="button"
            onClick={() => handleSelect('tester')}
            className="flex items-center gap-2.5 text-left cursor-pointer shrink-0"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-accent to-accent-hover text-accent-fg shadow-sm ring-1 ring-accent/30">
              <Flame className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <div className="font-display text-sm font-bold tracking-tight text-fg">
                APITester
              </div>
              <div className="hidden sm:block text-[10px] font-medium text-fg-muted">
                AI API Workbench
              </div>
            </div>
          </button>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1 rounded-lg border border-border bg-elevated p-1"
          >
            {NAV_TABS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer',
                    active
                      ? 'bg-surface text-accent shadow-2xs border border-border'
                      : 'text-fg-secondary hover:text-fg border border-transparent',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-fg-muted')} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right: Active Model Pill, Ctrl+K Search, Theme Toggle, Mobile Menu */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <span
            title={healthQuery.data?.dbReady ? 'Local API Ready' : 'API Status'}
            className={cn(
              'hidden lg:inline-block h-2 w-2 rounded-full shrink-0',
              healthQuery.data?.dbReady
                ? 'bg-success'
                : healthQuery.isError
                  ? 'bg-danger'
                  : 'bg-warning',
            )}
          />

          <QuickModelSwitcher />

          <button
            type="button"
            onClick={() => setSearchModalOpen(true)}
            aria-label="Open global search"
            className="flex h-8 items-center gap-2 rounded-lg border border-border bg-elevated px-2 sm:px-2.5 text-xs text-fg-secondary hover:border-border-strong hover:text-fg transition-colors cursor-pointer shrink-0"
          >
            <Search className="h-3.5 w-3.5 text-fg-muted" />
            <span className="hidden lg:inline">Search...</span>
            <kbd className="hidden lg:inline rounded border border-border bg-surface px-1 py-0.5 text-[10px] text-fg-muted">
              Ctrl+K
            </kbd>
          </button>

          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            title="Toggle color theme"
            className="h-8 w-8 shrink-0"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
            className="h-8 w-8 shrink-0 md:hidden"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      {/* Mobile 3-Tab Dropdown */}
      {mobileMenuOpen ? (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-border bg-surface px-3 py-2 flex items-center gap-1.5 md:hidden"
        >
          {NAV_TABS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer',
                  active
                    ? 'bg-accent-soft text-accent border border-accent/25'
                    : 'bg-elevated text-fg-secondary hover:text-fg border border-border',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}
