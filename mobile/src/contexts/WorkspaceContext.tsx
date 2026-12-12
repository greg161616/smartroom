import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useAuth} from './AppContext';
import {supabase} from '../lib/supabase';

export type PrivateModule = 'iot' | 'salary' | 'notes' | 'calendar' | 'workouts' | 'moments' | 'activity' | 'other';

export type SmartRoomWorkspace = {
  owner_id: string;
  display_name: string;
  is_owner: boolean;
  modules: PrivateModule[];
};

type WorkspaceState = {
  workspaceOwnerId: string | null;
  workspaceName: string;
  isWorkspaceOwner: boolean;
  workspaces: SmartRoomWorkspace[];
  loading: boolean;
  error: string;
  canAccess: (module: PrivateModule) => boolean;
  switchWorkspace: (ownerId: string) => Promise<void>;
  refreshWorkspaces: (background?: boolean) => Promise<void>;
};

const WorkspaceContext = createContext<WorkspaceState>({
  workspaceOwnerId: null,
  workspaceName: '',
  isWorkspaceOwner: false,
  workspaces: [],
  loading: true,
  error: '',
  canAccess: () => false,
  switchWorkspace: async () => {},
  refreshWorkspaces: async () => {},
});

export function WorkspaceProvider({children}: {children: React.ReactNode}) {
  const {session, ready} = useAuth();
  const userId = session?.user.id ?? null;
  const [workspaces, setWorkspaces] = useState<SmartRoomWorkspace[]>([]);
  const [selectedOwnerId, setSelectedOwnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const requestVersion = useRef(0);

  const refreshWorkspaces = useCallback(async (background = false) => {
    const version = ++requestVersion.current;
    if (!userId) throw new Error('Sign in to load a workspace.');
    try {
      const {data, error: loadError} = await supabase.rpc('list_smartroom_workspaces');
      if (loadError) throw loadError;
      if (!Array.isArray(data)) throw new Error('Workspace list was invalid.');
      const next = data as SmartRoomWorkspace[];
      if (version !== requestVersion.current) return;
      if (next.some(item => !item.owner_id || !Array.isArray(item.modules))) {
        throw new Error('Workspace list was incomplete.');
      }
      if (!next.length) {
        setWorkspaces([]);
        setSelectedOwnerId(null);
        setLoadedUserId(userId);
        setError('No workspace is available for this account.');
        return;
      }

      const savedOwnerId = await AsyncStorage.getItem(`smartroom-workspace:${userId}`);
      const selected = next.find(item => item.owner_id === savedOwnerId) ?? next[0];
      if (version !== requestVersion.current) return;
      setWorkspaces(next);
      setSelectedOwnerId(selected.owner_id);
      setLoadedUserId(userId);
      setError('');
    } catch (loadError) {
      if (version !== requestVersion.current) return;
      setError(loadError instanceof Error ? loadError.message : 'Workspaces could not be loaded.');
      if (!background) {
        setWorkspaces([]);
        setSelectedOwnerId(null);
        setLoadedUserId(userId);
      }
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (!ready || !userId) return;
    const timer = setTimeout(() => void refreshWorkspaces(), 0);
    return () => clearTimeout(timer);
  }, [ready, refreshWorkspaces, userId]);

  useEffect(() => {
    if (!ready || !userId) return undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refreshWorkspaces(true);
    });
    const interval = setInterval(() => void refreshWorkspaces(true), 30_000);
    return () => {
      subscription.remove();
      clearInterval(interval);
    };
  }, [ready, refreshWorkspaces, userId]);

  useEffect(() => {
    if (!ready || !userId) return undefined;
    const channel = supabase.channel(`workspace-access:${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'household_module_access',
        filter: `member_id=eq.${userId}`,
      }, () => void refreshWorkspaces(true))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'notification_share_members',
        filter: `member_id=eq.${userId}`,
      }, () => void refreshWorkspaces(true))
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [ready, refreshWorkspaces, userId]);

  const switchWorkspace = useCallback(async (ownerId: string) => {
    const workspace = workspaces.find(item => item.owner_id === ownerId);
    if (!workspace || !userId) throw new Error('That workspace is unavailable.');
    await AsyncStorage.setItem(`smartroom-workspace:${userId}`, ownerId);
    setSelectedOwnerId(ownerId);
  }, [userId, workspaces]);

  const selected = workspaces.find(item => item.owner_id === selectedOwnerId) ?? null;
  const canAccess = useCallback((module: PrivateModule) =>
    Boolean(selected && (selected.is_owner || selected.modules.includes(module))), [selected]);
  const isLoading = loading || loadedUserId !== userId;

  const value = useMemo<WorkspaceState>(() => ({
    workspaceOwnerId: isLoading ? null : selected?.owner_id ?? null,
    workspaceName: selected?.display_name ?? '',
    isWorkspaceOwner: selected?.is_owner ?? false,
    workspaces,
    loading: isLoading,
    error,
    canAccess,
    switchWorkspace,
    refreshWorkspaces,
  }), [selected, workspaces, isLoading, error, canAccess, switchWorkspace, refreshWorkspaces]);

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  return useContext(WorkspaceContext);
}
