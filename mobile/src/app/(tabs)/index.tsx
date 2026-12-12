import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import Animated, {FadeIn, FadeInDown, ReduceMotion} from 'react-native-reanimated';
import {router} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {useDevice} from '../../contexts/DeviceContext';
import {supabase} from '../../lib/supabase';
import {Card, MotionButton, Skeleton, cardShadowStyle, cardSurfaceStyle, useTheme} from '../../components/ui';
import {Screen} from '../../components/Screen';
import {Clock} from '../../components/Clock';
import {AllRelaysToggle, RelayCard} from '../../components/RelayCard';
import {displayTime12, kindName, manilaDateTime} from '../../lib/automation';
import {commandExpiryCutoff, getLightControls} from '../../lib/liveModel';

const modules = [
  {id: 'calendar', title: 'Calendar', detail: 'Events & attendance', icon: 'calendar-outline', onPress: () => router.push('/calendar')},
  {id: 'workout', title: 'Workout', detail: 'Routines & logs', icon: 'barbell-outline', onPress: () => router.push({pathname: '/calendar', params: {section: 'workout'}})},
  {id: 'salary', title: 'Salary', detail: 'Cutoff & pay', icon: 'wallet-outline', onPress: () => router.push({pathname: '/calendar', params: {section: 'salary'}})},
  {id: 'notes', title: 'Notes', detail: 'Lists & ideas', icon: 'document-text-outline', onPress: () => router.push('/notes')},
  {id: 'automation', title: 'Schedules', detail: 'Room timers', icon: 'flash-outline', onPress: () => router.push({pathname: '/calendar', params: {section: 'automation'}})},
  {id: 'notifications', title: 'Notifications', detail: 'Reminders & logs', icon: 'notifications-outline', onPress: () => router.push({pathname: '/activity', params: {section: 'notifications'}})},
] as const;
const entrance = FadeInDown.duration(220).reduceMotion(ReduceMotion.System);
const statusEntrance = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

function HomeLoadingSkeleton() {
  const t = useTheme();
  const {clockMode} = useAuth();
  const card = {...cardSurfaceStyle(t), ...cardShadowStyle(t)};

  const tileSkeletons = (count: number) => Array.from({length: count}, (_, index) => (
    <View key={index} style={[home.tile, card]}>
      <Skeleton width={19} height={19} radius={6}/>
      <Skeleton width="66%" height={15}/>
      <Skeleton width="48%" height={12}/>
    </View>
  ));

  return (
    <View style={home.dashboard} accessibilityLabel="Loading home dashboard">
      <Card>
        <View style={{gap: 14}}>
          <View style={{alignItems: 'center', gap: 4}}>
            <Skeleton width={118} height={12}/>
            <Skeleton width={142} height={15}/>
          </View>
          {clockMode === 'digital' ? (
            <View style={{minHeight: 142, alignItems: 'center', justifyContent: 'center', gap: 4}}>
              <Skeleton width={208} height={68} radius={10}/>
              <Skeleton width={92} height={13}/>
            </View>
          ) : (
            <View style={{alignItems: 'center', justifyContent: 'center', paddingVertical: 4}}>
              <Skeleton width={220} height={220} radius={110}/>
            </View>
          )}
        </View>
      </Card>

      <View style={[home.row, card]}>
        <Skeleton width={21} height={21} radius={11}/>
        <View style={home.grow}>
          <Skeleton width="46%" height={15}/>
          <Skeleton width="34%" height={12}/>
        </View>
        <Skeleton width={64} height={24} radius={12}/>
      </View>

      <View style={home.relayRow}>
        <View style={home.relayList}>
          {[0, 1].map(key => (
            <View key={key} style={[home.relaySkeletonCard, card]}>
              <Skeleton width="72%" height={15}/>
              <Skeleton width={68} height={68} radius={34}/>
            </View>
          ))}
        </View>
        <View style={[home.allRelaySkeletonCard, card]}>
          <Skeleton width={92} height={164} radius={46}/>
          <Skeleton width={42} height={14}/>
        </View>
      </View>

      <View style={home.section}>
        <Skeleton width={72} height={12}/>
        <View style={home.grid}>{tileSkeletons(6)}</View>
      </View>

      <View style={[home.row, card]}>
        <Skeleton width={20} height={20} radius={6}/>
        <View style={home.grow}>
          <Skeleton width={104} height={15}/>
          <Skeleton width="78%" height={12}/>
        </View>
        <Skeleton width={64} height={14}/>
      </View>

      <View style={[home.row, card]}>
        <Skeleton width={19} height={19} radius={6}/>
        <View style={home.grow}>
          <Skeleton width={126} height={15}/>
          <Skeleton width="72%" height={12}/>
        </View>
      </View>
    </View>
  );
}

export default function Home() {
  const t = useTheme();
  const {isDark, theme, session} = useAuth();
  const {canAccess} = useWorkspace();
  const iotAllowed = canAccess('iot');
  const [profileName, setProfileName] = useState<{userId: string; name: string; error: string} | null>(null);
  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    const loadDisplayName = async () => {
      try {
        const {data, error: loadError} = await supabase.from('profiles')
          .select('display_name')
          .eq('id', userId)
          .maybeSingle();
        if (!active) return;
        if (loadError) {
          setProfileName({userId, name: '', error: 'Your profile name could not be loaded.'});
          return;
        }
        setProfileName({userId, name: data?.display_name?.trim() ?? '', error: ''});
      } catch {
        if (active) setProfileName({userId, name: '', error: 'Your profile name could not be loaded.'});
      }
    };
    void loadDisplayName();
    return () => {
      active = false;
    };
  }, [userId]);
  const currentProfileName = profileName?.userId === userId ? profileName : null;
  const displayName = currentProfileName?.name ?? '';
  const profileError = currentProfileName?.error ?? '';
  const room = useDevice(s => s.data?.room.name ?? 'My Room');
  const deviceName = useDevice(s => s.data?.device.name);
  const relays = useDevice(s => s.data?.relays);
  const commands = useDevice(s => s.data?.commands);
  const gestureEnabled = useDevice(s => s.data?.settings.gesture_enabled);
  const online = useDevice(s => s.online);
  const cloudReady = useDevice(s => s.cloudReady);
  const disabled = useDevice(s => s.disabled);
  const control = useDevice(s => s.control);
  const expiryCutoff = useDevice(s => commandExpiryCutoff(s.data?.commands, s.now));
  const next = useDevice(s => s.data?.schedules
    .filter(schedule => schedule.enabled && Date.parse(schedule.run_at) > s.now)
    .sort((a, b) => Date.parse(a.run_at) - Date.parse(b.run_at))[0]);
  const {lights, groupState, turnAllOn} = getLightControls(relays ?? [], commands ?? [], expiryCutoff);
  const status = !cloudReady ? 'Unknown' : online ? 'Online' : 'Offline';
  const card = {...cardSurfaceStyle(t),...cardShadowStyle(t)};
  const title = [home.title, {color: t.text}];
  const detail = [home.detail, {color: t.muted}];

  const showDashboard = !iotAllowed || deviceName !== undefined;

  return (
    <Screen title={room} hideUnavailable={!iotAllowed} loadingSkeleton={<HomeLoadingSkeleton/>} header={
      <View style={home.header}>
        <View style={home.grow}>
          <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail" style={[home.room, {color: t.text}]}>
            {displayName ? `Welcome, ${displayName}` : room}
          </Text>
          <Text style={detail}>
            {profileError || (displayName ? room : 'Everything under your control')}
          </Text>
        </View>
        <MotionButton
          accessibilityLabel={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          onPress={() => theme(!isDark)}
          style={home.themeButton}
        >
          <Ionicons name={isDark ? 'sunny-outline' : 'moon-outline'} color={t.muted} size={20}/>
        </MotionButton>
      </View>
    }>
      {showDashboard ? (
        <Animated.View entering={entrance} style={home.dashboard}>
          <Clock/>
          {iotAllowed && deviceName !== undefined ? (
            <>
              <View style={[home.row, card]}>
                <Ionicons name="hardware-chip-outline" color={t.accent} size={21}/>
                <View style={home.grow}>
                  <Text style={title}>Room Controller</Text>
                  <Text style={detail}>{deviceName}</Text>
                </View>
                <Animated.View key={status} entering={statusEntrance} style={[home.badge, {backgroundColor: t.soft}]}>
                  <Text style={[home.badgeText, {color: online ? t.good : t.warn}]}>{status}</Text>
                </Animated.View>
              </View>

              <View style={home.relayRow}>
                <View style={home.relayList}>
                  {lights.map(({relay, isOn, pending}) => (
                    <RelayCard key={relay.id} relay={relay} isOn={isOn === true} pending={pending} online={online}
                      disabled={disabled} control={control}/>
                  ))}
                </View>
                {lights.length > 0 ? (
                  <AllRelaysToggle
                    state={groupState}
                    turnAllOn={turnAllOn}
                    pending={lights.some(light => light.pending)}
                    disabled={disabled}
                    onToggle={state => control(0, state)}
                  />
                ) : null}
              </View>
            </>
          ) : null}

          <View style={home.section}>
            <Text accessibilityRole="header" style={[home.heading, {color: t.muted}]}>MODULES</Text>
            <View style={home.grid}>
              {modules.map(mod => (
                <MotionButton key={mod.id} onPress={mod.onPress} style={[home.tile, card]}>
                  <Ionicons name={mod.icon} size={19} color={t.accent}/>
                  <Text style={title}>{mod.title}</Text>
                  <Text style={detail}>{mod.detail}</Text>
                </MotionButton>
              ))}
            </View>
          </View>

          {iotAllowed && deviceName !== undefined ? (
            <>
              <MotionButton onPress={() => router.push({pathname: '/calendar', params: {section: 'automation'}})} style={[home.row, card]}>
                <Ionicons name="calendar-outline" color={t.accent} size={20}/>
                <View style={home.grow}>
                  <Text style={title}>Next schedule</Text>
                  <Text style={detail}>{next ? `${next.label} · ${kindName(next.kind)}` : 'No upcoming runs'}</Text>
                </View>
                {next ? <Text style={[home.time, {color: t.text}]}>{displayTime12(manilaDateTime(Date.parse(next.run_at)).slice(11))} PHT</Text> : null}
              </MotionButton>

              <View style={[home.row, card]}>
                <Ionicons name="shield-checkmark-outline" color={t.good} size={19}/>
                <View style={home.grow}>
                  <Text style={title}>Offline protection</Text>
                  <Text style={detail}>{gestureEnabled ? 'Local gestures available' : 'Local gestures are disabled'}</Text>
                </View>
              </View>
            </>
          ) : null}
        </Animated.View>
      ) : null}
    </Screen>
  );
}

const home = StyleSheet.create({
  header: {width: '100%', maxWidth: 600, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingTop: 8, gap: 12},
  themeButton: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  room: {fontSize: 26, fontWeight: '700', letterSpacing: -0.6, marginBottom: 2},
  dashboard: {gap: 10, width: '100%', maxWidth: 564, alignSelf: 'center'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 16},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  relayRow: {flexDirection: 'row', alignItems: 'stretch', gap: 8},
  relayList: {flex: 1, gap: 8},
  relaySkeletonCard: {paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', gap: 10},
  allRelaySkeletonCard: {flex: 1, alignSelf: 'stretch', paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', gap: 12},
  tile: {flexBasis: '46%', flexGrow: 1, minHeight: 80, padding: 12, gap: 5, borderRadius: 14},
  badge: {paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20},
  badgeText: {fontSize: 11, fontWeight: '700'},
  section: {gap: 8},
  grow: {flex: 1, minWidth: 0, gap: 3},
  heading: {fontSize: 12, fontWeight: '600', letterSpacing: 0.5},
  title: {fontSize: 15, fontWeight: '700'},
  detail: {fontSize: 12, lineHeight: 16},
  time: {fontSize: 13, fontWeight: '700', flexShrink: 1},
  disabled: {opacity: 0.55},
});
