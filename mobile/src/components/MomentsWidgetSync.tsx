import {requireOptionalNativeModule} from 'expo';
import {useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {clearMomentsWidgetCache, fetchLatestMomentsWidgetProps, pruneMomentsWidgetCache, sameMomentsWidgetProps} from '../lib/momentsWidgetCache';
import {subscribeToMomentsWidgetRefresh} from '../lib/momentsWidgetEvents';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import type {MomentsWidgetProps} from '../widgets/momentsWidgetTypes';

type WidgetScope = {
  key: string;
  userId: string;
  ownerId: string;
} | null;

type MomentsWidgetHandle = {
  updateSnapshot: (props: MomentsWidgetProps) => void;
};

const expoWidgetsModule = requireOptionalNativeModule('ExpoWidgets');

export function resolveMomentsWidgetScope(input: {
  ready: boolean;
  userId: string | null;
  workspaceLoading: boolean;
  ownerId: string | null;
  momentsAllowed: boolean;
}): WidgetScope | undefined {
  if (!input.ready) return undefined;
  if (!input.userId || input.workspaceLoading || !input.ownerId || !input.momentsAllowed) return null;
  return {
    key: `${input.userId}:${input.ownerId}`,
    userId: input.userId,
    ownerId: input.ownerId,
  };
}

export default function MomentsWidgetSync() {
  const {session, ready} = useAuth();
  const {workspaceOwnerId, canAccess, loading: workspaceLoading} = useWorkspace();
  const [widget, setWidget] = useState<MomentsWidgetHandle | null>(null);
  const userId = session?.user.id ?? null;
  const momentsAllowed = canAccess('moments');
  const scope = useMemo(() => resolveMomentsWidgetScope({
    ready,
    userId,
    workspaceLoading,
    ownerId: workspaceOwnerId,
    momentsAllowed,
  }), [momentsAllowed, ready, userId, workspaceLoading, workspaceOwnerId]);
  const scopeRef = useRef<string | null | undefined>(undefined);
  const generationRef = useRef(0);

  useEffect(() => {
    if (!expoWidgetsModule) return undefined;
    let active = true;
    void import('../widgets/MomentsWidget')
      .then(({default: loadedWidget}) => {
        if (active) setWidget(loadedWidget);
      })
      .catch(loadError => {
        if (active) console.error('Could not load the native Moments widget.', loadError);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!expoWidgetsModule || !widget || scope === undefined) return undefined;
    const widgetInstance = widget;
    const scopeKey = scope?.key ?? null;
    const changed = scopeRef.current !== scopeKey;
    scopeRef.current = scopeKey;
    const generation = ++generationRef.current;
    let active = true;
    let initialized = !changed && scopeKey !== null;
    let inFlight: Promise<void> | null = null;
    let refreshRequested = false;
    let lastSnapshot: MomentsWidgetProps | null = null;

    const isCurrent = () => active && generationRef.current === generation;
    const synchronize = () => {
      if (!scope || !initialized) return;
      if (inFlight) {
        refreshRequested = true;
        return;
      }
      inFlight = (async () => {
        const next = await fetchLatestMomentsWidgetProps(scope.ownerId, isCurrent);
        if (!next || !isCurrent()) return;
        if (!sameMomentsWidgetProps(lastSnapshot ?? null, next)) {
          widgetInstance.updateSnapshot(next);
          lastSnapshot = next;
        }
        await pruneMomentsWidgetCache(next, isCurrent);
      })().catch(async syncError => {
        if (!isCurrent()) return;
        try {
          await clearMomentsWidgetCache(widgetInstance);
          lastSnapshot = null;
        } catch (clearError) {
          console.error('Could not clear private Moments widget data after a sync failure.', clearError);
        }
        console.error('Could not synchronize the Moments widget.', syncError);
      }).finally(() => {
        inFlight = null;
        if (refreshRequested && isCurrent()) {
          refreshRequested = false;
          synchronize();
        }
      });
    };

    const initialize = async () => {
      if (changed || !scope) {
        await clearMomentsWidgetCache(widgetInstance);
        lastSnapshot = null;
      }
      if (!isCurrent()) return;
      initialized = true;
      synchronize();
    };
    void initialize().catch(initError => {
      if (isCurrent()) console.error('Could not initialize the Moments widget cache.', initError);
    });

    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') synchronize();
    });
    const unsubscribe = subscribeToMomentsWidgetRefresh(synchronize);

    return () => {
      active = false;
      if (generationRef.current === generation) generationRef.current += 1;
      foreground.remove();
      unsubscribe();
    };
  }, [scope, widget]);

  return null;
}
