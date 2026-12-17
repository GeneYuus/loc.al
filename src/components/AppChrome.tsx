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
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { SyncToastProvider } from "@/components/SyncToastProvider";
import { TopBar, type TopBarShortcutsHandle } from "@/components/TopBar";
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts";
import type { ChannelSummary } from "@/lib/types";

export interface ChromePageOverride {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  defaultChannelId?: string | null;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

interface AppChromeContextValue {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  defaultChannelId: string | null;
  onChannelCreated?: (channel: ChannelSummary) => void;
  setSearchBinding: (
    binding: { query: string; onChange: (query: string) => void } | null
  ) => void;
  setDefaultChannelId: (channelId: string | null) => void;
  registerChannelCreatedHandler: (
    handler: (channel: ChannelSummary) => void
  ) => () => void;
  openNewChannel: () => void;
  openArenaConnect: () => void;
}

const AppChromeContext = createContext<AppChromeContextValue | null>(null);

export function useAppChrome(): AppChromeContextValue {
  const ctx = useContext(AppChromeContext);
  if (!ctx) {
    return {
      defaultChannelId: null,
      setSearchBinding: () => {},
      setDefaultChannelId: () => {},
      registerChannelCreatedHandler: () => () => {},
      openNewChannel: () => {},
      openArenaConnect: () => {},
    };
  }
  return ctx;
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
  const { setSearchBinding } = useAppChrome();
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

/**
 * Persistent root chrome shell mounted ONCE inside `src/app/layout.tsx`.
 * Keeps `<TopBar />` mounted continuously across route transitions so search state,
 * unread notification TTL cache, and menus survive navigation with zero remount lag.
 */
export function AppChrome({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { authenticated } = useAuth();
  const topBarShortcutsRef = useRef<TopBarShortcutsHandle | null>(null);

  const [searchBinding, setSearchBindingState] = useState<{
    query: string;
    onChange: (query: string) => void;
  } | null>(null);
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

  const setSearchBinding = useCallback(
    (binding: { query: string; onChange: (query: string) => void } | null) => {
      setSearchBindingState(binding);
    },
    []
  );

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
      searchQuery: searchBinding?.query,
      onSearchChange: searchBinding?.onChange,
      defaultChannelId,
      onChannelCreated: hasChannelCreatedListener
        ? dispatchChannelCreated
        : undefined,
      setSearchBinding,
      setDefaultChannelId,
      registerChannelCreatedHandler,
      openNewChannel,
      openArenaConnect,
    }),
    [
      searchBinding,
      defaultChannelId,
      hasChannelCreatedListener,
      dispatchChannelCreated,
      setSearchBinding,
      registerChannelCreatedHandler,
      openNewChannel,
      openArenaConnect,
    ]
  );

  return (
    <AppChromeContext.Provider value={value}>
      <TopBar
        shortcutsRef={topBarShortcutsRef}
        searchQuery={searchBinding?.query}
        onSearchChange={searchBinding?.onChange}
        defaultChannelId={defaultChannelId}
        onChannelCreated={
          hasChannelCreatedListener ? dispatchChannelCreated : undefined
        }
      />
      {children}
      <SyncToastProvider />
    </AppChromeContext.Provider>
  );
}
