import React, {useEffect, useState} from 'react';
import {ActivityIndicator, StyleSheet, Text, View} from 'react-native';
import {Image as ExpoImage} from 'expo-image';
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {useTheme, withAlpha} from './ui';
import {exerciseMotion, type Exercise} from '../lib/workoutCatalog';

const ARM_LEN = 36;
const LEG_LEN = 42;
const FREE_EXERCISE_DB_BASE = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises';

function FallbackStickDemo({exercise, large}: {exercise: Exercise; large: boolean}) {
  const t = useTheme();
  const phase = useSharedValue(0);
  const motion = exerciseMotion(exercise.slug);

  const jump = motion === 'jump';
  const squat = motion === 'squat';
  const push = motion === 'push';
  const reach = motion === 'reach';
  const brace = motion === 'brace';

  const halfCycleMs = jump ? 480 : push || squat ? 850 : reach ? 950 : 1200;

  useEffect(() => {
    phase.set(0);
    phase.set(
      withRepeat(
        withSequence(
          withTiming(1, {duration: halfCycleMs, easing: Easing.inOut(Easing.sin), reduceMotion: ReduceMotion.System}),
          withTiming(0, {duration: halfCycleMs, easing: Easing.inOut(Easing.sin), reduceMotion: ReduceMotion.System}),
        ),
        -1,
        false,
      ),
    );
    return () => cancelAnimation(phase);
  }, [halfCycleMs, motion, phase]);

  const figureStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const y = jump
      ? interpolate(p, [0, 1], [0, -18])
      : squat
        ? interpolate(p, [0, 1], [0, 18])
        : push
          ? interpolate(p, [0, 1], [16, 28])
          : brace
            ? interpolate(p, [0, 1], [0, -3])
            : interpolate(p, [0, 1], [0, -4]);

    const rot = push
      ? interpolate(p, [0, 1], [76, 82])
      : squat
        ? interpolate(p, [0, 1], [0, 10])
        : reach
          ? interpolate(p, [0, 1], [-4, 6])
          : 0;

    const scale = brace ? interpolate(p, [0, 1], [1, 1.05]) : 1;

    return {
      transform: [{translateY: y}, {rotate: `${rot}deg`}, {scale}],
    };
  });

  const leftArmStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const deg = jump
      ? interpolate(p, [0, 1], [18, 148])
      : reach
        ? interpolate(p, [0, 1], [24, 152])
        : squat
          ? interpolate(p, [0, 1], [14, 72])
          : push
            ? interpolate(p, [0, 1], [-58, -88])
            : interpolate(p, [0, 1], [16, 28]);
    return {
      transform: [{rotate: `${deg}deg`}, {translateY: ARM_LEN / 2}],
    };
  });

  const rightArmStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const deg = jump
      ? interpolate(p, [0, 1], [-18, -148])
      : reach
        ? interpolate(p, [0, 1], [-24, -152])
        : squat
          ? interpolate(p, [0, 1], [-14, -72])
          : push
            ? interpolate(p, [0, 1], [-58, -88])
            : interpolate(p, [0, 1], [-16, -28]);
    return {
      transform: [{rotate: `${deg}deg`}, {translateY: ARM_LEN / 2}],
    };
  });

  const leftLegStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const deg = jump
      ? interpolate(p, [0, 1], [8, 28])
      : squat
        ? interpolate(p, [0, 1], [8, 32])
        : push
          ? interpolate(p, [0, 1], [4, 6])
          : interpolate(p, [0, 1], [8, 14]);
    return {
      transform: [{rotate: `${deg}deg`}, {translateY: LEG_LEN / 2}],
    };
  });

  const rightLegStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const deg = jump
      ? interpolate(p, [0, 1], [-8, -28])
      : squat
        ? interpolate(p, [0, 1], [-8, -32])
        : push
          ? interpolate(p, [0, 1], [-4, -6])
          : interpolate(p, [0, 1], [-8, -14]);
    return {
      transform: [{rotate: `${deg}deg`}, {translateY: LEG_LEN / 2}],
    };
  });

  const shadowStyle = useAnimatedStyle(() => {
    const p = phase.get();
    const scaleX = jump ? interpolate(p, [0, 1], [1, 0.68]) : squat ? interpolate(p, [0, 1], [0.9, 1.15]) : 1;
    const opacity = jump ? interpolate(p, [0, 1], [0.45, 0.2]) : 0.4;
    return {
      opacity,
      transform: [{scaleX}],
    };
  });

  const motionCue = jump
    ? 'Move with rhythm'
    : squat
      ? 'Lower with control'
      : push
        ? 'Press and return'
        : reach
          ? 'Reach and release'
          : 'Brace and breathe';

  return (
    <View
      style={[
        styles.canvas,
        large && styles.largeCanvas,
        {backgroundColor: t.soft, borderColor: t.line},
      ]}
    >
      <Animated.View style={[styles.floor, {backgroundColor: withAlpha(t.accent, 0.4)}, shadowStyle]} />
      <Animated.View style={[styles.figure, figureStyle]}>
        <View style={[styles.head, {backgroundColor: t.accent}]} />
        <View style={[styles.torso, {backgroundColor: t.accent}]} />
        <Animated.View style={[styles.limb, styles.arm, styles.leftArm, {backgroundColor: t.accent}, leftArmStyle]} />
        <Animated.View style={[styles.limb, styles.arm, styles.rightArm, {backgroundColor: t.accent}, rightArmStyle]} />
        <Animated.View style={[styles.limb, styles.leg, styles.leftLeg, {backgroundColor: t.accent}, leftLegStyle]} />
        <Animated.View style={[styles.limb, styles.leg, styles.rightLeg, {backgroundColor: t.accent}, rightLegStyle]} />
      </Animated.View>
      <Text style={[styles.cue, {color: t.muted}]}>{motionCue}</Text>
    </View>
  );
}

export function WorkoutDemo({exercise, large = false}: {exercise: Exercise; large?: boolean}) {
  const t = useTheme();
  const sourceId = exercise.source_id?.trim() || '';
  const [frame, setFrame] = useState<0 | 1>(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFrame(0);
    setLoaded(false);
    setFailed(false);
  }, [sourceId]);

  useEffect(() => {
    if (!sourceId || failed) return;
    const interval = setInterval(() => {
      setFrame(current => (current === 0 ? 1 : 0));
    }, 900);
    return () => clearInterval(interval);
  }, [failed, sourceId]);

  if (!sourceId || failed) {
    return <FallbackStickDemo exercise={exercise} large={large} />;
  }

  const frame0Url = `${FREE_EXERCISE_DB_BASE}/${encodeURIComponent(sourceId)}/0.jpg`;
  const frame1Url = `${FREE_EXERCISE_DB_BASE}/${encodeURIComponent(sourceId)}/1.jpg`;

  return (
    <View
      style={[
        styles.canvas,
        large && styles.largeCanvas,
        {backgroundColor: '#FFFFFF', borderColor: t.line},
      ]}
    >
      <ExpoImage
        source={{uri: frame0Url, cacheKey: `fedb-${sourceId}-0`}}
        style={[styles.demoImage, {opacity: frame === 0 ? 1 : 0}]}
        contentFit="contain"
        cachePolicy="disk"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
      <ExpoImage
        source={{uri: frame1Url, cacheKey: `fedb-${sourceId}-1`}}
        style={[styles.demoImage, {opacity: frame === 1 ? 1 : 0}]}
        contentFit="contain"
        cachePolicy="disk"
        onError={() => setFailed(true)}
      />
      {!loaded ? (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator color={t.accent} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    height: 156,
    width: '100%',
    borderWidth: 1,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  largeCanvas: {height: 230, maxWidth: 560, alignSelf: 'center'},
  demoImage: {...StyleSheet.absoluteFill},
  loadingOverlay: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center'},
  floor: {position: 'absolute', bottom: 28, width: 96, height: 4, borderRadius: 2},
  figure: {width: 140, height: 112, alignItems: 'center', justifyContent: 'flex-start'},
  head: {position: 'absolute', top: 2, width: 18, height: 18, borderRadius: 9},
  torso: {position: 'absolute', top: 22, width: 12, height: 44, borderRadius: 6},
  limb: {position: 'absolute', width: 7, borderRadius: 4},
  arm: {top: 26 - ARM_LEN / 2, height: ARM_LEN},
  leftArm: {left: 59},
  rightArm: {right: 59},
  leg: {top: 63 - LEG_LEN / 2, height: LEG_LEN},
  leftLeg: {left: 63},
  rightLeg: {right: 63},
  cue: {position: 'absolute', bottom: 8, fontSize: 11, fontWeight: '700'},
});
