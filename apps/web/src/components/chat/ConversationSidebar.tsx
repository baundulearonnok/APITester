import type { Conversation } from '@apitester/shared';
import {
  Check,
  Download,
  FileJson,
  FileText,
  MessageSquarePlus,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import * as React from 'react';
import { Button, Input } from '@/components/ui';
import { cn } from '@/lib/utils';

export interface ConversationSidebarProps {
  conversations: Conversation[];
  activeConversationId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onCreateConversation: () => void;
  onRenameConversation: (id: string, title: string) => void;
  onDeleteConversation: (id: string) => void;
  onExportConversation: (id: string, format: 'markdown' | 'json') => void;
  isLoading?: boolean;
}

export function ConversationSidebar({
  conversations,
  activeConversationId,
  searchQuery,
  onSearchChange,
  onSelectConversation,
  onCreateConversation,
  onRenameConversation,
  onDeleteConversation,
  onExportConversation,
  isLoading,
}: ConversationSidebarProps) {
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [draftTitle, setDraftTitle] = React.useState('');

  const startRename = (conv: Conversation, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(conv.id);
    setDraftTitle(conv.title);
  };

  const commitRename = (id: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed) {
      onRenameConversation(id, trimmed);
    }
    setEditingId(null);
  };

  return (
    <aside
      aria-label="Conversation history"
      className="flex h-full w-64 shrink-0 flex-col border-r border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-fg-secondary">
          Sessions
        </span>
        <Button
          variant="secondary"
          size="sm"
          onClick={onCreateConversation}
          title="New session (Ctrl+Shift+N)"
          aria-label="New chat session"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          New
        </Button>
      </div>

      <div className="border-b border-border p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search sessions..."
            aria-label="Search conversations"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {isLoading ? (
          <div className="px-2.5 py-4 text-xs text-fg-muted">Loading sessions...</div>
        ) : conversations.length === 0 ? (
          <div className="px-2.5 py-6 text-center text-xs text-fg-muted">
            {searchQuery ? 'No matching sessions.' : 'No saved sessions yet.'}
          </div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConversationId;
            const isEditing = editingId === conv.id;

            return (
              <div
                key={conv.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectConversation(conv.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isEditing) {
                    onSelectConversation(conv.id);
                  }
                }}
                className={cn(
                  'group flex flex-col gap-1 rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer',
                  isActive
                    ? 'border-accent/40 bg-accent-soft/40 text-fg'
                    : 'border-transparent hover:border-border hover:bg-elevated text-fg-secondary',
                )}
              >
                {isEditing ? (
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Input
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(conv.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      autoFocus
                      aria-label="Rename conversation title"
                      className="h-6 px-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => commitRename(conv.id)}
                      aria-label="Save title"
                      className="rounded p-1 text-success hover:bg-surface"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      aria-label="Cancel rename"
                      className="rounded p-1 text-fg-muted hover:bg-surface"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="truncate text-xs font-medium text-fg">
                      {conv.title}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => startRename(conv, e)}
                        title="Rename session"
                        aria-label={`Rename ${conv.title}`}
                        className="rounded p-1 text-fg-muted hover:bg-surface hover:text-fg"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onExportConversation(conv.id, 'markdown');
                        }}
                        title="Export Markdown"
                        aria-label={`Export ${conv.title} as Markdown`}
                        className="rounded p-1 text-fg-muted hover:bg-surface hover:text-fg"
                      >
                        <FileText className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onExportConversation(conv.id, 'json');
                        }}
                        title="Export JSON"
                        aria-label={`Export ${conv.title} as JSON`}
                        className="rounded p-1 text-fg-muted hover:bg-surface hover:text-fg"
                      >
                        <FileJson className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteConversation(conv.id);
                        }}
                        title="Delete session"
                        aria-label={`Delete ${conv.title}`}
                        className="rounded p-1 text-fg-muted hover:bg-surface hover:text-danger"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-fg-muted tabular-nums">
                  <span className="truncate font-mono">
                    {conv.modelKey || 'Unassigned'}
                  </span>
                  <span>{conv.messageCount} msgs</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {activeConversationId && (
        <div className="border-t border-border p-2 flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="flex-1 text-[11px]"
            onClick={() => onExportConversation(activeConversationId, 'markdown')}
          >
            <Download className="h-3 w-3" />
            Export MD
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1 text-[11px]"
            onClick={() => onExportConversation(activeConversationId, 'json')}
          >
            <FileJson className="h-3 w-3" />
            Export JSON
          </Button>
        </div>
      )}
    </aside>
  );
}
