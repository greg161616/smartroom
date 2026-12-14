const refreshListeners = new Set<() => void>();

export function requestMomentsWidgetRefresh() {
  refreshListeners.forEach(listener => listener());
}

export function subscribeToMomentsWidgetRefresh(listener: () => void) {
  refreshListeners.add(listener);
  return () => refreshListeners.delete(listener);
}
