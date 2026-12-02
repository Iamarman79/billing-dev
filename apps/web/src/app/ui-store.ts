import { create } from 'zustand';

/** Transient UI state only (TRD: Zustand for limited UI state; never server data). */
interface UiState {
  readonly mobileNavOpen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly setMobileNavOpen: (open: boolean) => void;
  readonly toggleSidebar: () => void;
}

export const useUiStore = create<UiState>()((set) => ({
  mobileNavOpen: false,
  sidebarCollapsed: false,
  setMobileNavOpen: (open) => {
    set({ mobileNavOpen: open });
  },
  toggleSidebar: () => {
    set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed }));
  },
}));
