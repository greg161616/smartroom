import React from 'react';
import {Pressable, View, useWindowDimensions} from 'react-native';
import {Tabs, Redirect, useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useAuth} from '../../contexts/AppContext';
import {DeviceProvider} from '../../contexts/DeviceContext';
import {useTheme} from '../../components/ui';
import {StartupSkeleton} from '../../components/Screen';
import {ReminderService} from '../../components/ReminderService';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const TAB_ICONS: Record<string, {active: IconName; inactive: IconName; label: string}> = {
  index: {active: 'home', inactive: 'home-outline', label: 'Home'},
  notes: {active: 'document-text', inactive: 'document-text-outline', label: 'Notes'},
  workout: {active: 'barbell', inactive: 'barbell-outline', label: 'Workout'},
  salary: {active: 'wallet', inactive: 'wallet-outline', label: 'Salary'},
  calendar: {active: 'calendar', inactive: 'calendar-outline', label: 'Calendar'},
  activity: {active: 'time', inactive: 'time-outline', label: 'Activity'},
  settings: {active: 'settings', inactive: 'settings-outline', label: 'Settings'},
};

type TabBarProps = {
  state: {index: number; routes: {key: string; name: string; params?: object}[]};
  navigation?: {
    emit?: (e: {type: 'tabPress'; target: string; canPreventDefault: boolean}) => {defaultPrevented: boolean};
    navigate?: (name: string, params?: object) => void;
  };
};

function FloatingTabBar({state, navigation}: TabBarProps) {
  const t = useTheme();
  const {isDark} = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();

  const bottomOffset = Math.max(insets.bottom, 14);
  const barWidth = Math.min(360, Math.max(210, width - 24));
  const visibleRoutes = state.routes.filter(route => route.name !== 'schedules');
  const buttonWidth = Math.min(48, (barWidth - 16) / Math.max(1, visibleRoutes.length));

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        bottom: bottomOffset,
        left: 0,
        right: 0,
        alignItems: 'center',
      }}
    >
      <View
        style={{
          width: barWidth,
          height: 52,
          borderRadius: 26,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-evenly',
          paddingHorizontal: 8,
          backgroundColor: t.soft,
          borderWidth: 1,
          borderColor: t.line,
          shadowColor: '#000000',
          shadowOpacity: isDark ? 0.35 : 0.12,
          shadowRadius: 16,
          shadowOffset: {width: 0, height: 8},
          elevation: 8,
        }}
      >
        {visibleRoutes.map(route => {
          const focused = state.routes[state.index]?.key === route.key;
          const meta = TAB_ICONS[route.name] ?? {active: 'ellipse', inactive: 'ellipse-outline', label: route.name};
          const color = focused ? t.accent : t.muted;

          const onPress = () => {
            const event = navigation?.emit?.({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event?.defaultPrevented) {
              if (navigation?.navigate) {
                navigation.navigate(route.name, route.params);
              } else {
                router.navigate((route.name === 'index' ? '/' : `/${route.name}`) as never);
              }
            }
          };

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={meta.label}
              accessibilityState={{selected: focused}}
              onPress={onPress}
              style={{
                width: buttonWidth,
                height: 38,
                borderRadius: 19,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: focused ? t.activeSurface : 'transparent',
              }}
            >
              <Ionicons name={focused ? meta.active : meta.inactive} color={color} size={22} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export default function Layout() {
  const {session, ready, background} = useAuth();
  const t = useTheme();
  if (!ready) return <StartupSkeleton />;
  if (!session) return <Redirect href='/login' />;

  const sceneBackground = background?.kind === 'image' ? 'transparent' : t.bg;

  return (
    <DeviceProvider key={session.user.id}>
      <Tabs
        tabBar={props => <FloatingTabBar {...(props as unknown as TabBarProps)} />}
        screenOptions={{
          headerShown: false,
          sceneStyle: {backgroundColor: sceneBackground},
        }}
      >
        <Tabs.Screen name="index" options={{title: 'Home'}} />
        <Tabs.Screen name="schedules" options={{href: null}} />
        <Tabs.Screen name="notes" options={{title: 'Notes'}} />
        <Tabs.Screen name="workout" options={{title: 'Workout'}} />
        <Tabs.Screen name="salary" options={{title: 'Salary'}} />
        <Tabs.Screen name="calendar" options={{title: 'Calendar'}} />
        <Tabs.Screen name="activity" options={{title: 'Activity'}} />
        <Tabs.Screen name="settings" options={{title: 'Settings'}} />
      </Tabs>
      <ReminderService />
    </DeviceProvider>
  );
}
