import { useQuery } from '@tanstack/react-query';
import {
  Cpu,
  FileText,
  MessageSquare,
  Plug,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import * as React from 'react';
import { Badge, Input } from '@/components/ui';
import { globalSearch, updateSettings } from '@/lib/api-connections';
import { cn } from '@/lib/utils';
import { PROTOCOL_LABELS } from '@/lib/workbench-utils';
import { type WorkbenchTab, useWorkbenchStore } from '@/stores/workbench-store';

interface SearchResultEntry {
  key: string;
  group: string;
  label: string;
  subtitle?: string;
  badge?: string;
  tab: WorkbenchTab;
  onSelect: () => void;
}

export function GlobalSearchModal() {
  const open = useWorkbenchStore((s) => s.searchModalOpen);
  const setOpen = useWorkbenchStore((s) => s.setSearchModalOpen);
  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab);
  const setActiveSelection = useWorkbenchStore((s) => s.setActiveSelection);
  const setActiveConfigurationId = useWorkbenchStore((s) => s.setActiveConfigurationId);
  const setOpenChatOnModels = useWorkbenchStore((s) => s.setOpenChatOnModels);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState(0);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 140);
    return () => window.clearTimeout(timer);
  }, [query]);

  React.useEffect(() => {
    if (!open) {
      setQuery('');
      setDebouncedQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const searchQuery = useQuery({
    queryKey: ['global-search', debouncedQuery],
    queryFn: ({ signal }) => globalSearch(debouncedQuery, signal),
    enabled: open,
    staleTime: 10_000,
  });

  const entries = React.useMemo<SearchResultEntry[]>(() => {
    const data = searchQuery.data;
    if (!data) return [];
    const list: SearchResultEntry[] = [];

    for (const model of data.models) {
      list.push({
        key: `model:${model.id}`,
        group: 'Models',
        label: model.modelKey,
        subtitle: model.displayName !== model.modelKey ? model.displayName : undefined,
        badge: model.source,
        tab: 'models',
        onSelect: () => {
          setActiveSelection(model.providerId, model.modelKey);
          void updateSettings({ activeProviderId: model.providerId, activeModelKey: model.modelKey });
          setActiveTab('models');
          pushToast({ type: 'info', title: 'Selected model', message: model.modelKey });
        },
      });
    }

    for (const provider of data.providers) {
      list.push({
        key: `provider:${provider.id}`,
        group: 'Providers',
        label: provider.name,
        subtitle: provider.baseUrl,
        badge: PROTOCOL_LABELS[provider.protocol],
        tab: 'config',
        onSelect: () => {
          setActiveTab('config');
        },
      });
    }

    for (const conv of data.conversations) {
      list.push({
        key: `conv:${conv.id}`,
        group: 'Conversations',
        label: conv.title,
        subtitle: conv.modelKey ?? 'No model bound',
        badge: `${conv.messageCount} msgs`,
        tab: 'models',
        onSelect: () => {
          if (conv.providerId && conv.modelKey) {
            setActiveSelection(conv.providerId, conv.modelKey);
          }
          setOpenChatOnModels(true);
          setActiveTab('models');
        },
      });
    }

    for (const prompt of data.prompts) {
      list.push({
        key: `prompt:${prompt.id}`,
        group: 'Prompts',
        label: prompt.title,
        subtitle: prompt.description ?? prompt.userPrompt.slice(0, 72),
        badge: prompt.category,
        tab: 'config',
        onSelect: () => {
          setActiveTab('config');
        },
      });
    }

    for (const config of data.configurations) {
      list.push({
        key: `config:${config.id}`,
        group: 'Configurations',
        label: config.name,
        subtitle: config.modelKey ?? config.description ?? undefined,
        badge: config.isDefault ? 'Default' : 'Profile',
        tab: 'config',
        onSelect: () => {
          setActiveConfigurationId(config.id);
          if (config.providerId && config.modelKey) {
            setActiveSelection(config.providerId, config.modelKey);
          }
          setActiveTab('config');
        },
      });
    }

    return list;
  }, [
    searchQuery.data,
    setActiveSelection,
    setActiveTab,
    setActiveConfigurationId,
    setOpenChatOnModels,
    pushToast,
  ]);

  React.useEffect(() => {
    setActiveIndex(0);
  }, [entries.length]);

  const handleSelectEntry = (entry: SearchResultEntry) => {
    entry.onSelect();
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (entries.length === 0 ? 0 : (prev + 1) % entries.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length,
      );
      return;
    }
    if (e.key === 'Enter' && entries[activeIndex]) {
      e.preventDefault();
      handleSelectEntry(entries[activeIndex]);
    }
  };

  if (!open) return null;

  const groupIcon = (group: string) => {
    switch (group) {
      case 'Models':
        return <Cpu className="h-3.5 w-3.5 text-accent" />;
      case 'Providers':
        return <Plug className="h-3.5 w-3.5 text-success" />;
      case 'Conversations':
        return <MessageSquare className="h-3.5 w-3.5 text-cyan-signal" />;
      case 'Prompts':
        return <FileText className="h-3.5 w-3.5 text-warning" />;
      default:
        return <SlidersHorizontal className="h-3.5 w-3.5 text-fg-secondary" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 backdrop-blur-[1px] pt-[12vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Global Command Search"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-border-strong bg-surface shadow-2xl"
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
          <Search className="h-4 w-4 text-fg-muted shrink-0" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models, providers, conversations, prompts, configurations..."
            className="border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
            autoFocus
          />
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close search"
            className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {searchQuery.isLoading ? (
            <div className="px-3 py-8 text-center text-xs text-fg-muted">
              Searching workbench index...
            </div>
          ) : searchQuery.isError ? (
            <div className="px-3 py-6 text-center text-xs text-danger">
              Search failed: {(searchQuery.error as Error).message}
            </div>
          ) : entries.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-fg-muted">
              {debouncedQuery
                ? `No matches found for "${debouncedQuery}".`
                : 'Type to search models, providers, conversations, prompts, and configurations.'}
            </div>
          ) : (
            <div className="space-y-1">
              {entries.map((entry, idx) => {
                const selected = idx === activeIndex;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => handleSelectEntry(entry)}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer',
                      selected ? 'bg-accent-soft text-fg' : 'hover:bg-elevated',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {groupIcon(entry.group)}
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-fg">{entry.label}</div>
                        {entry.subtitle ? (
                          <div className="truncate font-mono text-[11px] text-fg-muted">
                            {entry.subtitle}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge variant="default" className="text-[10px]">
                        {entry.group}
                      </Badge>
                      {entry.badge ? (
                        <Badge variant="mono" className="text-[10px]">
                          {entry.badge}
                        </Badge>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border bg-elevated px-3.5 py-2 text-[11px] text-fg-muted">
          <span>Use ↑↓ to navigate, Enter to jump, Esc to close</span>
          <span className="font-mono">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
