import React, {useEffect} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import Animated, {
  cancelAnimation,
  ReduceMotion,
  interpolateColor,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type {Relay} from '../lib/types';
import type {LightGroupState} from '../lib/liveModel';
import {MotionButton, cardShadowStyle, cardSurfaceStyle, contrastOn, useTheme} from './ui';

const spring = {damping: 18, stiffness: 260, overshootClamping: true, reduceMotion: ReduceMotion.System};

const BUTTON_SIZE = 68;
const TRACK_WIDTH = 92;
const TRACK_HEIGHT = 164;
const TRACK_PADDING = 8;
const THUMB_SIZE = TRACK_WIDTH - TRACK_PADDING * 2;
const THUMB_TRAVEL = TRACK_HEIGHT - TRACK_PADDING * 2 - THUMB_SIZE;

function SpinnerDot({delay, color}: {delay: number; color: string}) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(
      withDelay(
        delay,
        withRepeat(
          withSequence(
            withTiming(1, {duration: 320, reduceMotion: ReduceMotion.System}),
            withTiming(0, {duration: 320, reduceMotion: ReduceMotion.System}),
          ),
          -1,
          false,
        ),
      ),
    );
    return () => cancelAnimation(progress);
  }, [delay, progress]);
  const pulse = useAnimatedStyle(() => ({
    opacity: 0.3 + progress.get() * 0.7,
    transform: [{scale: 0.7 + progress.get() * 0.3}],
  }));
  return <Animated.View style={[local.dot, {backgroundColor: color}, pulse]} />;
}

function DottedSpinner({color = '#000'}: {color?: string}) {
  return (
    <View style={local.spinner}>
      {[0, 130, 260].map(d => (
        <SpinnerDot key={d} delay={d} color={color} />
      ))}
    </View>
  );
}

export const RelayCard = React.memo(function RelayCard({
  relay,
  isOn,
  pending,
  online,
  disabled,
  control,
}: {
  relay: Relay;
  isOn: boolean;
  pending: boolean;
  online: boolean;
  disabled: boolean;
  control: (channel: number, state: boolean) => void;
}) {
  const t = useTheme();
  const isDark = t.scheme === 'dark';
  const progress = useDerivedValue(() => withSpring(isOn ? 1 : 0, spring));
  const state = pending
    ? relay.actual_state === null
      ? 'Pending confirmation'
      : isOn
        ? 'On · awaiting confirmation'
        : 'Off · awaiting confirmation'
    : relay.actual_state === null
      ? 'State unknown'
      : online
        ? isOn
          ? 'On'
          : 'Off'
        : isOn
          ? 'Last reported on'
          : 'Last reported off';
  const busy = disabled || pending || relay.actual_state === null;

  const offButton = isDark ? '#585E68' : '#8C8C8C';
  const onButton = t.accent;
  const iconColor = isOn ? contrastOn(onButton) : isDark ? '#F2F4F7' : '#111111';

  const buttonAnimated = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.get(), [0, 1], [offButton, onButton]),
  }));

  return (
    <View style={[local.cardWrap, cardSurfaceStyle(t, 18), cardShadowStyle(t)]}>
      <Text numberOfLines={1} style={[local.name, {color: t.text}]}>
        {relay.name}
      </Text>
      <Text style={{color: t.muted}}>{state}</Text>
      <MotionButton
        accessibilityLabel={`${relay.name}, ${state}. Turn ${isOn ? 'off' : 'on'}`}
        disabled={busy}
        onPress={() => control(relay.channel, !isOn)}
        style={[local.circleWrap, busy && !pending && local.disabledButton]}
      >
        <Animated.View style={[local.circleButton, buttonAnimated]}>
          {pending ? (
            <DottedSpinner color={iconColor} />
          ) : (
            <Ionicons name="power" color={iconColor} size={32} />
          )}
        </Animated.View>
      </MotionButton>
    </View>
  );
});

export const AllRelaysToggle = React.memo(function AllRelaysToggle({
  state,
  turnAllOn,
  pending,
  disabled,
  onToggle,
}: {
  state: LightGroupState;
  turnAllOn: boolean;
  pending: boolean;
  disabled: boolean;
  onToggle: (state: boolean) => void;
}) {
  const t = useTheme();
  const isDark = t.scheme === 'dark';
  const isOn = state === 'on' || state === 'mixed' || !turnAllOn;
  const progress = useDerivedValue(() => withSpring(isOn ? 1 : 0, spring));
  const busy = disabled || pending;

  const offTrack = isDark ? '#585E68' : '#8C8C8C';
  const offLabelColor = isDark ? '#F2F4F7' : '#111111';
  const onLabelColor = contrastOn(t.accent);
  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.get(), [0, 1], [offTrack, t.accent]),
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{translateY: (1 - progress.get()) * THUMB_TRAVEL}],
  }));
  const offTextStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.get(),
  }));
  const onTextStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
  }));

  return (
    <View style={[local.allCard, cardSurfaceStyle(t, 18), cardShadowStyle(t)]}>
      <MotionButton
        accessibilityLabel={`Turn lights ${turnAllOn ? 'on' : 'off'}`}
        disabled={busy}
        onPress={() => onToggle(turnAllOn)}
        style={[local.trackWrap, busy && !pending && local.disabledButton]}
      >
        <Animated.View style={[local.track, trackStyle]}>
          <Animated.View style={[local.trackSlot, local.trackSlotTop, offTextStyle]}>
            <Text style={[local.trackStateText, {color: offLabelColor}]}>OFF</Text>
          </Animated.View>
          <Animated.View style={[local.trackSlot, local.trackSlotBottom, onTextStyle]}>
            <Text style={[local.trackStateText, {color: onLabelColor}]}>ON</Text>
          </Animated.View>
          <Animated.View style={[local.thumb, thumbStyle]} />
        </Animated.View>
      </MotionButton>
      <Text style={[local.allLabel, {color: t.text}]}>Lights</Text>
    </View>
  );
});

const local = StyleSheet.create({
  cardWrap: {
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  name: {fontSize: 15, fontWeight: '700', textAlign: 'center'},
  circleWrap: {borderRadius: BUTTON_SIZE / 2},
  circleButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  allCard: {
    flex: 1,
    alignSelf: 'stretch',
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  trackWrap: {borderRadius: TRACK_WIDTH / 2},
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_WIDTH / 2,
    padding: TRACK_PADDING,
    position: 'relative',
  },
  trackSlot: {
    position: 'absolute',
    left: TRACK_PADDING,
    right: TRACK_PADDING,
    height: THUMB_TRAVEL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackSlotTop: {top: TRACK_PADDING},
  trackSlotBottom: {bottom: TRACK_PADDING},
  trackStateText: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 1,
  },
  thumb: {
    position: 'absolute',
    top: TRACK_PADDING,
    left: TRACK_PADDING,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
    elevation: 3,
  },
  allLabel: {fontSize: 14, fontWeight: '600', textAlign: 'center'},
  disabledButton: {opacity: 0.5},
  spinner: {flexDirection: 'row', alignItems: 'center', gap: 3},
  dot: {width: 5, height: 5, borderRadius: 3},
});
