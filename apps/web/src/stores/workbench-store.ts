import { create } from 'zustand';

export type WorkbenchTab = 'tester' | 'models' | 'config';

export type ToastVariant = 'success' | 'warning' | 'error' | 'info';

export interface ToastItem {
  id: string;
  type: ToastVariant;
  title: string;
  message?: string;
  durationMs?: number;
}

export interface CompareLaunchModel {
  providerId: string;
  modelKey: string;
}

export interface WorkbenchStoreState {
  activeTab: WorkbenchTab;
  activeProviderId: string | null;
  activeModelKey: string | null;
  activeConfigurationId: string | null;
  quickConnectOpen: boolean;
  searchModalOpen: boolean;
  openChatOnModels: boolean;
  compareLaunchModels: CompareLaunchModel[];
  toasts: ToastItem[];

  setActiveTab: (tab: WorkbenchTab) => void;
  setActiveProviderId: (providerId: string | null) => void;
  setActiveModelKey: (modelKey: string | null) => void;
  setActiveSelection: (providerId: string | null, modelKey: string | null) => void;
  setActiveConfigurationId: (configurationId: string | null) => void;
  setQuickConnectOpen: (open: boolean) => void;
  setSearchModalOpen: (open: boolean) => void;
  setOpenChatOnModels: (open: boolean) => void;
  setCompareLaunchModels: (models: CompareLaunchModel[]) => void;
  clearCompareLaunchModels: () => void;
  pushToast: (toast: Omit<ToastItem, 'id'>) => string;
  dismissToast: (id: string) => void;
}

function createToastId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `toast_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const useWorkbenchStore = create<WorkbenchStoreState>((set) => ({
  activeTab: 'tester',
  activeProviderId: null,
  activeModelKey: null,
  activeConfigurationId: null,
  quickConnectOpen: false,
  searchModalOpen: false,
  openChatOnModels: false,
  compareLaunchModels: [],
  toasts: [],

  setActiveTab: (activeTab) => set({ activeTab }),
  setActiveProviderId: (activeProviderId) => set({ activeProviderId }),
  setActiveModelKey: (activeModelKey) => set({ activeModelKey }),
  setActiveSelection: (activeProviderId, activeModelKey) =>
    set({ activeProviderId, activeModelKey }),
  setActiveConfigurationId: (activeConfigurationId) => set({ activeConfigurationId }),
  setQuickConnectOpen: (quickConnectOpen) => set({ quickConnectOpen }),
  setSearchModalOpen: (searchModalOpen) => set({ searchModalOpen }),
  setOpenChatOnModels: (openChatOnModels) => set({ openChatOnModels }),
  setCompareLaunchModels: (compareLaunchModels) => set({ compareLaunchModels }),
  clearCompareLaunchModels: () => set({ compareLaunchModels: [] }),

  pushToast: (toast) => {
    const id = createToastId();
    const item: ToastItem = {
      id,
      durationMs: 4500,
      ...toast,
    };
    set((state) => ({
      toasts: [...state.toasts.slice(-4), item],
    }));
    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}));
