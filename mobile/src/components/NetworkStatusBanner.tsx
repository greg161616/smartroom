import React, {createContext, useContext, useEffect, useState} from 'react';
import {Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import * as Network from 'expo-network';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from './ui';

const NetworkStatusContext = createContext<boolean | null>(null);

function hasInternet(state: Network.NetworkState) {
  return state.isConnected === true && state.isInternetReachable !== false;
}

export function NetworkStatusProvider({children}: {children: React.ReactNode}) {
  const [offline, setOffline] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void Network.getNetworkStateAsync()
      .then(state => {
        if (active) setOffline(!hasInternet(state));
      })
      .catch(() => {
        if (active) setOffline(true);
      });
    const subscription = Network.addNetworkStateListener(state => {
      setOffline(!hasInternet(state));
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return <NetworkStatusContext.Provider value={offline}>{children}</NetworkStatusContext.Provider>;
}

export function useNetworkStatus() {
  return useContext(NetworkStatusContext);
}

export function NetworkStatusBanner() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const offline = useNetworkStatus();

  if (offline !== true) return null;

  return (
    <View pointerEvents="box-none" style={{position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000, elevation: 1000}}>
      <View
        accessibilityRole="alert"
        style={{
          position: 'absolute',
          top: insets.top + 8,
          left: 16,
          right: 16,
          minHeight: 46,
          paddingHorizontal: 14,
          paddingVertical: 10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 9,
          borderWidth: 1,
          borderColor: t.warn,
          borderRadius: 14,
          backgroundColor: t.card,
          shadowColor: '#000000',
          shadowOpacity: 0.18,
          shadowRadius: 12,
          shadowOffset: {width: 0, height: 5},
          elevation: 8,
        }}
      >
        <Ionicons name="cloud-offline-outline" size={18} color={t.warn}/>
        <Text style={{color: t.text, fontSize: 13, fontWeight: '700', flexShrink: 1}}>
          No internet · Using saved data where available
        </Text>
      </View>
    </View>
  );
}
