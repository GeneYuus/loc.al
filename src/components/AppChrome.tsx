"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { SyncToastProvider } from "@/components/SyncToastProvider";
import { TopBar, type TopBarShortcutsHandle } from "@/components/TopBar";
import { UploadProgressToast } from "@/components/UploadProgressToast";
import { useHasFullscreenOverlay } from "@/hooks/use-floating-layer";
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts";
import { dismissAllFloatingLayers } from "@/lib/floating-layer";
import {
  getInitialDocumentPathname,
  runGlobalPageRefreshSync,
} from "@/lib/page-refresh-sync";
import type { ChannelSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ChromePageOverride {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  defaultChannelId?: string | null;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

interface AppChromeSearchBinding {
  query: string;
  onChange: (query: string) => void;
}

interface AppChromeSearchContextValue {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
}

interface AppChromeSearchActionsValue {
  setSearchBinding: (binding: AppChromeSearchBinding | null) => void;
}

interface AppChromeContextValue {
  defaultChannelId: string | null;
  onChannelCreated?: (channel: ChannelSummary) => void;
  setDefaultChannelId: (channelId: string | null) => void;
  registerChannelCreatedHandler: (
    handler: (channel: ChannelSummary) => void
  ) => () => void;
  openNewChannel: () => void;
  openArenaConnect: () => void;
}

const AppChromeContext = createContext<AppChromeContextValue | null>(null);
const AppChromeSearchContext = createContext<AppChromeSearchContextValue>({});
const AppChromeSearchActionsContext =
  createContext<AppChromeSearchActionsValue>({
    setSearchBinding: () => {},
  });

export function useAppChrome(): AppChromeContextValue {
  const ctx = useContext(AppChromeContext);
  if (!ctx) {
    return {
      defaultChannelId: null,
      setDefaultChannelId: () => {},
      registerChannelCreatedHandler: () => () => {},
      openNewChannel: () => {},
      openArenaConnect: () => {},
    };
  }
  return ctx;
}

export function useAppChromeSearch(): AppChromeSearchContextValue {
  return useContext(AppChromeSearchContext);
}

/**
 * Isolated provider for page-bound search query state so typing in SearchWorkspace
 * only re-renders TopBarSearchBox, never AppChrome or sibling consumers.
 */
function AppChromeSearchProvider({ children }: { children: React.ReactNode }) {
  const [searchBinding, setSearchBindingState] =
    useState<AppChromeSearchBinding | null>(null);

  const setSearchBinding = useCallback(
    (binding: AppChromeSearchBinding | null) => {
      setSearchBindingState(binding);
    },
    []
  );

  const searchActions = useMemo<AppChromeSearchActionsValue>(
    () => ({ setSearchBinding }),
    [setSearchBinding]
  );

  const searchValue = useMemo<AppChromeSearchContextValue>(
    () => ({
      searchQuery: searchBinding?.query,
      onSearchChange: searchBinding?.onChange,
    }),
    [searchBinding]
  );

  return (
    <AppChromeSearchActionsContext.Provider value={searchActions}>
      <AppChromeSearchContext.Provider value={searchValue}>
        {children}
      </AppChromeSearchContext.Provider>
    </AppChromeSearchActionsContext.Provider>
  );
}

/**
 * Registers page-scoped defaultChannelId for the persistent TopBar's AddBlockModal.
 */
export function useChromeChannelContext(channelId: string | null | undefined): void {
  const { setDefaultChannelId } = useAppChrome();
  const normalized = channelId ?? null;
  useEffect(() => {
    setDefaultChannelId(normalized);
    return () => {
      setDefaultChannelId(null);
    };
  }, [normalized, setDefaultChannelId]);
}

/**
 * Subscribes a page to newly created channels from the persistent TopBar.
 */
export function useChromeChannelCreated(
  handler: ((channel: ChannelSummary) => void) | undefined
): void {
  const { registerChannelCreatedHandler } = useAppChrome();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  const hasHandler = Boolean(handler);

  useEffect(() => {
    if (!hasHandler) return;
    return registerChannelCreatedHandler((channel) => {
      handlerRef.current?.(channel);
    });
  }, [hasHandler, registerChannelCreatedHandler]);
}

/**
 * Binds a page's controlled search query (e.g. SearchWorkspace) into the persistent TopBar.
 */
export function useChromeSearchBinding(
  query: string,
  onChange: (next: string) => void
): void {
  const { setSearchBinding } = useContext(AppChromeSearchActionsContext);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const stableOnChange = useCallback((next: string) => {
    onChangeRef.current(next);
  }, []);

  useEffect(() => {
    setSearchBinding({ query, onChange: stableOnChange });
  }, [query, stableOnChange, setSearchBinding]);

  useEffect(() => {
    return () => {
      setSearchBinding(null);
    };
  }, [setSearchBinding]);
}

const UnifiedToastStack = React.memo(function UnifiedToastStack() {
  const hasFullscreenOverlay = useHasFullscreenOverlay();

  return (
    <div
      data-toast-stack="true"
      data-fullscreen-clearance={hasFullscreenOverlay ? "true" : "false"}
      className={cn(
        "pointer-events-none fixed z-[77] flex flex-col gap-2 min-[521px]:bottom-5 min-[521px]:right-5 min-[521px]:items-end max-[520px]:inset-x-4 max-[520px]:items-center",
        hasFullscreenOverlay
          ? "max-[520px]:top-[calc(env(safe-area-inset-top)+60px)]"
          : "max-[520px]:top-[calc(env(safe-area-inset-top)+12px)]"
      )}
    >
      <UploadProgressToast embedded />
      <SyncToastProvider embedded />
    </div>
  );
});

/**
 * Persistent root chrome shell mounted ONCE inside `src/app/layout.tsx`.
 * Keeps `<TopBar />` mounted continuously across route transitions so search state,
 * unread notification TTL cache, and menus survive navigation with zero remount lag.
 */
export function AppChrome({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { authenticated, loading: authLoading, arenaConnection } = useAuth();
  const topBarShortcutsRef = useRef<TopBarShortcutsHandle | null>(null);
  const bootRefreshTriggeredRef = useRef(false);

  useEffect(() => {
    getInitialDocumentPathname(pathname);
  }, [pathname]);

  useEffect(() => {
    if (authLoading || bootRefreshTriggeredRef.current) return;
    if (!authenticated || !arenaConnection?.connected) return;
    bootRefreshTriggeredRef.current = true;
    const controller = new AbortController();
    void runGlobalPageRefreshSync({
      authenticated,
      arenaConnected: Boolean(arenaConnection?.connected),
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [authLoading, authenticated, arenaConnection?.connected]);

  useEffect(() => {
    dismissAllFloatingLayers();
  }, [pathname]);

  const [defaultChannelId, setDefaultChannelId] = useState<string | null>(null);
  const channelCreatedListenersRef = useRef<
    Set<(channel: ChannelSummary) => void>
  >(new Set());
  const [hasChannelCreatedListener, setHasChannelCreatedListener] =
    useState(false);

  const handleShortcutNavigate = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  const handleShortcutFocusSearch = useCallback(
    () => topBarShortcutsRef.current?.focusSearch() ?? false,
    []
  );

  const handleShortcutOpenAddBlock = useCallback(() => {
    topBarShortcutsRef.current?.openAddBlock();
  }, []);

  const openNewChannel = useCallback(() => {
    topBarShortcutsRef.current?.openNewChannel();
  }, []);

  const openArenaConnect = useCallback(() => {
    topBarShortcutsRef.current?.openArenaConnect();
  }, []);

  useGlobalShortcuts({
    onNavigate: handleShortcutNavigate,
    onFocusSearch: handleShortcutFocusSearch,
    onOpenAddBlock: handleShortcutOpenAddBlock,
    canOpenAddBlock: authenticated,
  });

  const registerChannelCreatedHandler = useCallback(
    (handler: (channel: ChannelSummary) => void) => {
      channelCreatedListenersRef.current.add(handler);
      setHasChannelCreatedListener(channelCreatedListenersRef.current.size > 0);
      return () => {
        channelCreatedListenersRef.current.delete(handler);
        setHasChannelCreatedListener(
          channelCreatedListenersRef.current.size > 0
        );
      };
    },
    []
  );

  const dispatchChannelCreated = useCallback((channel: ChannelSummary) => {
    for (const listener of channelCreatedListenersRef.current) {
      listener(channel);
    }
  }, []);

  const value = useMemo<AppChromeContextValue>(
    () => ({
      defaultChannelId,
      onChannelCreated: hasChannelCreatedListener
        ? dispatchChannelCreated
        : undefined,
      setDefaultChannelId,
      registerChannelCreatedHandler,
      openNewChannel,
      openArenaConnect,
    }),
    [
      defaultChannelId,
      hasChannelCreatedListener,
      dispatchChannelCreated,
      registerChannelCreatedHandler,
      openNewChannel,
      openArenaConnect,
    ]
  );

  return (
    <AppChromeContext.Provider value={value}>
      <AppChromeSearchProvider>
        <TopBar
          shortcutsRef={topBarShortcutsRef}
          defaultChannelId={defaultChannelId}
          onChannelCreated={
            hasChannelCreatedListener ? dispatchChannelCreated : undefined
          }
        />
        {children}
      </AppChromeSearchProvider>
      <UnifiedToastStack />
    </AppChromeContext.Provider>
  );
}
