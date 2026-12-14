import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {cancelAnimation, clamp, type SharedValue, useAnimatedStyle, useSharedValue, withSpring, withTiming} from 'react-native-reanimated';
import {GestureDetector, GestureHandlerRootView, usePanGesture, useSimultaneousGestures, useTapGesture} from 'react-native-gesture-handler';
import {scheduleOnRN} from 'react-native-worklets';
import {Image as ExpoImage} from 'expo-image';
import {CameraView, useCameraPermissions} from 'expo-camera';
import type {CameraType} from 'expo-camera';
import {Ionicons} from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import {useTheme, err} from './ui';
import MomentSocial, {MOMENT_REACTIONS, type MomentReactionSummary, type ReactionKey, toggleMomentReaction} from './MomentSocial';
import {supabase} from '../lib/supabase';
import {momentsApi, uploadMomentImage} from '../lib/momentsApi';
import {useAppUpdates} from './AppUpdateProvider';
import {
  discardComposerImage,
  loadPendingMoments,
  PendingMoment,
  persistMomentImage,
  removePendingMoment,
  storePendingMoment,
} from '../lib/momentsQueue';

const PAGE_SIZE = 36;
const MAX_COMPRESSED_BYTES = 300 * 1024;
const MAX_STORED_BYTES = 2 * 1024 * 1024;
const PEEK_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_PEEK_MOMENTS = 5;
const MOMENTS_PEEK_BOTTOM =290;
const REACTION_PICKER_WIDTH = 270;
const REACTION_PICKER_HEIGHT = 74;
const REACTION_PICKER_SLOT = 51;
type MomentFlashMode = 'off' | 'on';

type MomentRecord = {
  id: string;
  user_id: string;
  posted_by: string | null;
  object_key: string;
  caption: string;
  file_size: number;
  mime_type: string;
  is_favorite: boolean;
  captured_at: string;
  created_at: string;
  updated_at: string;
};

type GalleryMoment = {
  id: string;
  postedBy?: string | null;
  createdAt?: string;
  caption: string;
  capturedAt: string;
  isFavorite: boolean;
  fileSize: number;
  mimeType: string;
  objectKey?: string;
  viewUrl?: string;
  localUri?: string;
  status: 'uploaded' | PendingMoment['status'];
  progress?: number;
  error?: string;
  updatedAt?: string;
};

type GalleryRow = {key: string; label: string; items: GalleryMoment[]};
type UploadUrlResult = {momentId: string; objectKey: string; uploadKey: string; uploadUrl?: string; alreadyUploaded?: boolean};
type VerifyResult = {moment: MomentRecord; viewUrl: string; viewExpiresAt: number};
type ViewUrlsResult = {urls: Record<string, {url: string; expiresAt: number}>};

function createUuid() {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function localDateKey(value: string) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateLabel(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function timeLabel(value: string) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function recordToGallery(record: MomentRecord, viewUrl: string): GalleryMoment {
  return {
    id: record.id,
    postedBy: record.posted_by,
    createdAt: record.created_at,
    caption: record.caption,
    capturedAt: record.captured_at,
    isFavorite: record.is_favorite,
    fileSize: record.file_size,
    mimeType: record.mime_type,
    objectKey: record.object_key,
    viewUrl,
    status: 'uploaded',
    updatedAt: record.updated_at,
  };
}

async function compressedFileSize(uri: string) {
  if (Platform.OS === 'web') {
    const response = await fetch(uri);
    if (!response.ok) throw new Error('Could not inspect the compressed image.');
    return (await response.blob()).size;
  }
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || !info.size) throw new Error('Could not inspect the compressed image.');
  return info.size;
}

async function compressImage(uri: string, originalWidth: number, originalHeight: number) {
  const sourceWidth = originalWidth || originalHeight || 1600;
  const sourceHeight = originalHeight || sourceWidth;
  const cropSize = Math.min(sourceWidth, sourceHeight);
  const crop = {
    originX: Math.floor((sourceWidth - cropSize) / 2),
    originY: Math.floor((sourceHeight - cropSize) / 2),
    width: cropSize,
    height: cropSize,
  };
  let width = Math.min(cropSize, 1600);
  let candidateUri = '';
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const quality = Math.max(0.42, 0.84 - attempt * 0.08);
    const actions = [{crop}, {resize: {width: Math.round(width)}}];
    const result = await ImageManipulator.manipulateAsync(uri, actions, {
      compress: quality,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    let size: number;
    try {
      size = await compressedFileSize(result.uri);
    } catch (error) {
      await discardComposerImage(result.uri);
      throw error;
    }
    if (candidateUri && candidateUri !== result.uri) await discardComposerImage(candidateUri);
    candidateUri = result.uri;
    if (size <= MAX_COMPRESSED_BYTES) return {uri: result.uri, fileSize: size};
    width = Math.max(1, Math.round(width * 0.82));
  }
  await discardComposerImage(candidateUri);
  throw new Error('Could not compress this photo below 300 KB. Choose a smaller image and try again.');
}

type MomentImageProps = {
  item?: GalleryMoment;
  userId: string;
  refreshViewUrl: (item: GalleryMoment) => void;
};

function MomentCardImage({item, userId, refreshViewUrl}: MomentImageProps) {
  const uri = item?.localUri || item?.viewUrl;
  if (!item || !uri) return null;
  return (
    <ExpoImage
      source={{uri, cacheKey: `moment-${userId}-${item.id}`}}
      recyclingKey={item.id}
      style={StyleSheet.absoluteFill}
      contentFit="cover"
      cachePolicy="disk"
      onError={() => {
        if (item.status === 'uploaded') void refreshViewUrl(item);
      }}
    />
  );
}

function MomentStack({items, userId, capturing, refreshViewUrl}: {
  items: GalleryMoment[];
  userId: string;
  capturing: boolean;
  refreshViewUrl: (item: GalleryMoment) => void;
}) {
  const t = useTheme();
  const cards = items.slice(0, MAX_PEEK_MOMENTS).reverse();
  return (
    <View style={StyleSheet.absoluteFill}>
      {cards.length === 0 ? (
        <View style={[styles.peekCard, {backgroundColor: t.soft, borderColor: t.line, right: 0, top: 8, transform: [{rotate: '-12deg'}]}]}>
          <View style={styles.peekIconSlot}>
            {capturing ? <ActivityIndicator color={t.text} size="small" /> : <Ionicons name="camera" size={22} color={t.text} />}
          </View>
        </View>
      ) : cards.map((item, index) => {
        const depth = cards.length - index - 1;
        return (
          <View key={item.id} style={[styles.peekCard, {
            backgroundColor: t.soft,
            borderColor: t.line,
            right: depth * 5,
            top: 8 + depth * 3,
            transform: [{rotate: depth === 0 ? '-12deg' : depth % 2 === 0 ? '5deg' : '-4deg'}],
            zIndex: cards.length - depth,
          }]}>
            <MomentCardImage item={item} userId={userId} refreshViewUrl={refreshViewUrl} />
          </View>
        );
      })}
    </View>
  );
}

function MomentGridIcon() {
  return (
    <View style={styles.momentGridIcon}>
      {[0, 1, 2, 3].map(square => <View key={square} style={styles.momentGridSquare} />)}
    </View>
  );
}

function DeckCard({index, size, travel, progress, ...imageProps}: MomentImageProps & {
  index: number;
  size: number;
  travel: number;
  progress: SharedValue<number>;
}) {
  const t = useTheme();
  const pose = useAnimatedStyle(() => {
    const offset = index - progress.get();
    const behind = clamp(offset, 0, 1);
    const leaving = clamp(offset, -1, 0);
    return {
      opacity: offset <= -1 || offset > 1 ? 0 : 1,
      transform: [
        {translateX: leaving * travel},
        {translateY: -behind * size * 0.05},
        {rotate: `${behind * 7 + leaving * 14}deg`},
      ],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.expandedCard, {
      borderRadius: size * 0.12, borderColor: t.text, backgroundColor: t.soft,
    }, pose]}>
      <MomentCardImage {...imageProps} />
    </Animated.View>
  );
}

type ReactionPoint = {left: string; top: string; dx: number; dy: number};
const REACTION_POINTS: ReactionPoint[] = [
  {left: '14%', top: '18%', dx: -18, dy: -34},
  {left: '70%', top: '17%', dx: 19, dy: -42},
  {left: '82%', top: '53%', dx: 35, dy: -16},
  {left: '14%', top: '65%', dx: -32, dy: -16},
  {left: '45%', top: '38%', dx: 0, dy: -56},
];

function ReactionParticle({emoji, progress, point}: {
  emoji: string;
  progress: SharedValue<number>;
  point: ReactionPoint;
}) {
  const animatedStyle = useAnimatedStyle(() => {
    const amount = progress.get();
    return {
      opacity: 1 - amount,
      transform: [
        {translateX: point.dx * amount},
        {translateY: point.dy * amount},
        {scale: 0.6 + Math.min(amount * 4, 1) * 0.5},
      ],
    };
  });
  return (
    <Animated.Text style={[styles.reactionParticle, {left: point.left, top: point.top}, animatedStyle]}>
      {emoji}
    </Animated.Text>
  );
}

function ReactionBurst({emoji}: {emoji: string}) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(withTiming(1, {duration: 900}));
    return () => cancelAnimation(progress);
  }, [progress]);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {REACTION_POINTS.map((point, index) => (
        <ReactionParticle key={index} emoji={emoji} progress={progress} point={point} />
      ))}
    </View>
  );
}

function useReactionHoldGesture({
  enabled,
  screenWidth,
  screenHeight,
  leftInset = 0,
  topInset = 0,
  activeSharedValue,
  simultaneousGesture,
  onStart,
  onHover,
  onEnd,
}: {
  enabled: boolean;
  screenWidth: number;
  screenHeight: number;
  leftInset?: number;
  topInset?: number;
  activeSharedValue?: SharedValue<boolean>;
  simultaneousGesture?: ReturnType<typeof usePanGesture>;
  onStart: (x: number, y: number) => void;
  onHover: (index: number) => void;
  onEnd: (index: number, canceled: boolean) => void;
}) {
  const pickerLeft = useSharedValue(8);
  const pickerTop = useSharedValue(68);
  const hoveredIndex = useSharedValue(-1);
  return usePanGesture({
    enabled,
    activateAfterLongPress: 420,
    maxPointers: 1,
    simultaneousWith: simultaneousGesture,
    onActivate: event => {
      'worklet';
      activeSharedValue?.set(true);
      pickerLeft.set(clamp(event.absoluteX - leftInset - REACTION_PICKER_WIDTH / 2, 8, screenWidth - leftInset - REACTION_PICKER_WIDTH - 8));
      pickerTop.set(clamp(event.absoluteY - topInset - 122, 68, screenHeight - topInset - REACTION_PICKER_HEIGHT - 24));
      hoveredIndex.set(-1);
      scheduleOnRN(onStart, event.absoluteX, event.absoluteY);
    },
    onUpdate: event => {
      'worklet';
      const localX = event.absoluteX - leftInset - pickerLeft.get() - 9;
      const localY = event.absoluteY - topInset - pickerTop.get();
      const next = localX >= 0 && localX <= 252 && localY >= -18 && localY <= REACTION_PICKER_HEIGHT + 12
        ? Math.floor(localX / REACTION_PICKER_SLOT)
        : -1;
      const nextIndex = next >= 0 && next < MOMENT_REACTIONS.length ? next : -1;
      if (nextIndex !== hoveredIndex.get()) {
        hoveredIndex.set(nextIndex);
        scheduleOnRN(onHover, nextIndex);
      }
    },
    onDeactivate: event => {
      'worklet';
      scheduleOnRN(onEnd, hoveredIndex.get(), event.canceled);
    },
  });
}

function ReactionHoverPicker({visible, left, top, hoveredIndex}: {
  visible: boolean;
  left: number;
  top: number;
  hoveredIndex: number;
}) {
  if (!visible) return null;
  return (
    <View pointerEvents="none" style={[styles.reactionPicker, {left, top}]} accessibilityLabel="Choose a reaction">
      {MOMENT_REACTIONS.map((reaction, index) => {
        const hovered = index === hoveredIndex;
        return (
          <View key={reaction.key} style={[styles.reactionPickerButton, hovered && styles.reactionPickerButtonHovered]}>
            <Text style={[styles.reactionPickerEmoji, hovered && styles.reactionPickerEmojiHovered]}>{reaction.emoji}</Text>
            {hovered ? <Text style={styles.reactionPickerLabel}>{reaction.label}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

function MomentPosterBadge({name}: {name: string}) {
  if (!name) return null;
  return (
    <View pointerEvents="none" style={styles.momentPosterBadge}>
      <Text numberOfLines={1} style={styles.momentPosterName}>{name}</Text>
    </View>
  );
}

function MomentReactionBadges({reactions}: {reactions: MomentReactionSummary[]}) {
  if (!reactions.length) return null;
  return (
    <View pointerEvents="none" style={styles.momentReactionBadges}>
      {reactions.map(reaction => (
        <View key={reaction.key} style={styles.momentReactionBadge}>
          <Text style={styles.momentReactionEmoji}>{reaction.emoji}</Text>
          <Text style={styles.momentReactionCount}>{reaction.count}</Text>
        </View>
      ))}
    </View>
  );
}

function MomentDeck({items, index, size, userId, screenHeight, topInset, refreshViewUrl, onSelect, onReactionStart, onReactionHover, onReactionEnd, reactionBurstEmoji, reactionBurstKey, posterName, reactionSummary}: {
  items: GalleryMoment[];
  index: number;
  size: number;
  userId: string;
  screenHeight: number;
  topInset: number;
  refreshViewUrl: MomentImageProps['refreshViewUrl'];
  onSelect: (index: number) => void;
  onReactionStart: (x: number, y: number) => void;
  onReactionHover: (index: number) => void;
  onReactionEnd: (index: number, canceled: boolean) => void;
  reactionBurstEmoji: string | null;
  reactionBurstKey: number;
  posterName: string;
  reactionSummary: MomentReactionSummary[];
}) {
  const {width} = useWindowDimensions();
  const travel = (width + size) / 2 + size * 0.15;
  const cameraIndex = items.length;
  const progress = useSharedValue(index);
  const start = useSharedValue(index);
  const reactionActive = useSharedValue(false);
  useEffect(() => () => cancelAnimation(progress), [progress]);

  function animateToPhoto(target: number) {
    'worklet';
    if (target === index) return;
    progress.set(withTiming(target, {duration: 220}, finished => {
      if (finished) scheduleOnRN(onSelect, target);
    }));
  }
  const pan = usePanGesture({
    enabled: items.length > 0,
    activeOffsetX: [-8, 8],
    failOffsetY: [-18, 18],
    onBegin: () => {
      'worklet';
      reactionActive.set(false);
    },
    onActivate: () => {
      'worklet';
      cancelAnimation(progress);
      start.set(progress.get());
    },
    onUpdate: event => {
      'worklet';
      if (reactionActive.get()) return;
      progress.set(clamp(start.get() - event.translationX / travel, Math.max(0, index - 1), Math.min(cameraIndex, index + 1)));
    },
    onDeactivate: event => {
      'worklet';
      if (reactionActive.get()) {
        progress.set(withSpring(index, {stiffness: 280, damping: 30, overshootClamping: true}));
        return;
      }
      const projected = (start.get() - index) * travel - event.translationX - event.velocityX * 0.15;
      const step = !event.canceled && Math.abs(projected) > size * 0.25 ? Math.sign(projected) : 0;
      const target = clamp(index + step, 0, cameraIndex);
      progress.set(withSpring(target, {stiffness: 280, damping: 30, overshootClamping: true}));
      if (target !== index) scheduleOnRN(onSelect, target);
    },
  });
  const reactionGesture = useReactionHoldGesture({
    enabled: items[index]?.status === 'uploaded',
    screenWidth: width,
    screenHeight,
    topInset,
    activeSharedValue: reactionActive,
    simultaneousGesture: pan,
    onStart: (x, y) => {
      reactionActive.set(true);
      onReactionStart(x, y);
    },
    onHover: onReactionHover,
    onEnd: (reactionIndex, canceled) => {
      if (reactionIndex >= 0 && !canceled) onReactionEnd(reactionIndex, false);
      else onReactionEnd(-1, true);
    },
  });
  const tap = useTapGesture({
    enabled: items.length > 0,
    requireToFail: [pan, reactionGesture],
    maxDistance: 8,
    onActivate: () => {
      'worklet';
      animateToPhoto(index + 1);
    },
  });

  const cardIndices = items.length === 0
    ? [1, 0] // The empty viewer shows two placeholder cards.
    : [index + 1, index, index - 1].filter(i => i >= 0 && i < items.length);
  const viewerGesture = useSimultaneousGestures(pan, tap);

  return (
    <GestureHandlerRootView style={styles.viewerContent}>
      <GestureDetector gesture={viewerGesture} touchAction="none">
        <View style={styles.deckStage} accessible accessibilityRole="adjustable"
          accessibilityLabel="Recent photos"
          accessibilityHint={items[index]?.status === 'uploaded' ? 'Hold the photo to react' : undefined}
          accessibilityValue={{text: items.length ? `Photo ${index + 1} of ${items.length}` : 'No new shared photos'}}
          accessibilityActions={[{name: 'increment', label: index + 1 === cameraIndex ? 'Open camera' : 'Next photo'}, {name: 'decrement', label: 'Previous photo'}]}
          onAccessibilityAction={({nativeEvent}) => {
            const step = nativeEvent.actionName === 'increment' ? 1 : nativeEvent.actionName === 'decrement' ? -1 : 0;
            const target = clamp(index + step, 0, cameraIndex);
            animateToPhoto(target);
          }}>
          <GestureDetector gesture={reactionGesture}>
            <View style={{width: size, height: size, position: 'relative'}}>
              {cardIndices.map(i => (
                <DeckCard key={items[i]?.id ?? `empty-${i}`} item={items[i]} index={i} size={size}
                  travel={travel} progress={progress} userId={userId} refreshViewUrl={refreshViewUrl} />
              ))}
              {reactionBurstEmoji ? <ReactionBurst key={reactionBurstKey} emoji={reactionBurstEmoji} /> : null}
              {items[index] && (
                <>
                  <MomentPosterBadge name={posterName} />
                  <MomentReactionBadges reactions={reactionSummary} />
                </>
              )}
            </View>
          </GestureDetector>
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

function MomentReactionPressable({
  item,
  screenWidth,
  screenHeight,
  size,
  leftInset = 0,
  topInset = 0,
  accessibilityLabel,
  onPress,
  onReactionStart,
  onReactionHover,
  onReactionEnd,
  children,
}: {
  item: GalleryMoment;
  screenWidth: number;
  screenHeight: number;
  size?: number;
  leftInset?: number;
  topInset?: number;
  accessibilityLabel: string;
  onPress: () => void;
  onReactionStart: (item: GalleryMoment, x: number, y: number) => void;
  onReactionHover: (index: number) => void;
  onReactionEnd: (index: number, canceled: boolean) => void;
  children: React.ReactNode;
}) {
  const gesture = useReactionHoldGesture({
    enabled: item.status === 'uploaded',
    screenWidth,
    screenHeight,
    leftInset,
    topInset,
    onStart: (x, y) => {
      onReactionStart(item, x, y);
    },
    onHover: onReactionHover,
    onEnd: onReactionEnd,
  });
  const tap = useTapGesture({
    enabled: true,
    requireToFail: [gesture],
    maxDistance: 8,
    onActivate: () => {
      'worklet';
      scheduleOnRN(onPress);
    },
  });
  const combinedGesture = useSimultaneousGestures(gesture, tap);

  return (
    <GestureDetector gesture={combinedGesture}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={item.status === 'uploaded' ? 'Hold the photo, then drag to a reaction' : undefined}
        accessibilityActions={[{name: 'activate', label: accessibilityLabel}]}
        onAccessibilityAction={({nativeEvent}) => {
          if (nativeEvent.actionName === 'activate') onPress();
        }}
        style={size
          ? {width: size, height: size}
          : {width: screenWidth, flex: 1, alignItems: 'center', justifyContent: 'center'}}
      >
        {children}
      </View>
    </GestureDetector>
  );
}

export default function MomentsTab({
  galleryVisible,
  onCloseGallery,
  onOpenGallery,
  onMomentPosted,
  cameraTrigger = 0,
}: {
  galleryVisible: boolean;
  onCloseGallery: () => void;
  onOpenGallery: () => void;
  onMomentPosted: () => void;
  cameraTrigger?: number;
}) {
  const {setReloadBlocker} = useAppUpdates();
  const t = useTheme();
  const {background, session} = useAuth();
  const {workspaceOwnerId, canAccess} = useWorkspace();
  const userId = workspaceOwnerId;
  const viewerId = session?.user.id ?? '';
  const momentsAllowed = canAccess('moments');
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const {width: windowWidth, height: windowHeight} = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const gridWidth = Math.max(180, Math.min(windowWidth, 760) - 36);
  const tileSize = (gridWidth - 16) / 3;
  const viewerPhotoSize = Math.max(200, Math.min(windowWidth - 56, windowHeight - 240, 340));
  const viewerPhotoWidth = viewerPhotoSize;
  const viewerPhotoHeight = viewerPhotoSize;
  const cameraPreviewSize = Math.max(220, Math.min(windowWidth - 32, windowHeight * 0.56 || windowWidth - 32, 460));
  const [cameraBounds, setCameraBounds] = useState({width: 0, height: 0});
  const captureFlightProgress = useSharedValue(0);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [moments, setMoments] = useState<GalleryMoment[]>([]);
  const [peekMoments, setPeekMoments] = useState<GalleryMoment[]>([]);
  const [peekSessionMoments, setPeekSessionMoments] = useState<GalleryMoment[]>([]);
  const [pending, setPending] = useState<PendingMoment[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState('');
  const [cameraVisible, setCameraVisible] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<CameraType>('back');
  const [flashMode, setFlashMode] = useState<MomentFlashMode>('off');
  const [captureFlightUri, setCaptureFlightUri] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [takingPhoto, setTakingPhoto] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const canTakePhoto = cameraReady && !cameraError && !capturing;
  const [viewerScope, setViewerScope] = useState<'all' | 'peek'>('all');
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [reactionPickerMomentId, setReactionPickerMomentId] = useState<string | null>(null);
  const [reactionPickerContext, setReactionPickerContext] = useState<'gallery' | 'viewer' | null>(null);
  const [reactionPickerPosition, setReactionPickerPosition] = useState({left: 8, top: 68});
  const [hoveredReactionIndex, setHoveredReactionIndex] = useState(-1);
  const [socialByMomentId, setSocialByMomentId] = useState<Record<string, {
    posterName: string;
    reactions: MomentReactionSummary[];
  }>>({});
  const [reactionSelectionBusy, setReactionSelectionBusy] = useState(false);
  const [reactionBurst, setReactionBurst] = useState<{momentId: string; emoji: string; key: number} | null>(null);
  const viewerListRef = useRef<FlatList<GalleryMoment>>(null);
  const pendingAdvanceFrom = useRef<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<GalleryMoment | null>(null);
  const [busyAction, setBusyAction] = useState('');
  const [uploadingCount, setUploadingCount] = useState(0);
  const loadingRef = useRef(false);
  const cameraRef = useRef<CameraView>(null);
  const captureFlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactionBurstTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactionBurstSequence = useRef(0);
  const socialRequestRef = useRef(0);
  const captureUploadTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const offsetRef = useRef(0);
  const hasMoreRef = useRef(true);
  const pendingRef = useRef<PendingMoment[]>([]);
  const uploadLocksRef = useRef(new Set<string>());
  const urlRefreshLocksRef = useRef(new Set<string>());
  const generationRef = useRef(0);
  const requestGenerationRef = useRef(0);
  const viewedMomentIdsRef = useRef(new Set<string>());
  const captureFlightStyle = useAnimatedStyle(() => {
    const cardSize = 64;
    const startLeft = Math.max(0, (cameraBounds.width - cardSize) / 2);
    const startTop = Math.max(0, (cameraBounds.height - cardSize) / 2);
    const targetLeft = Math.max(0, cameraBounds.width - cardSize - 12);
    const progress = captureFlightProgress.get();
    return {
      opacity: 1 - progress * 0.2,
      transform: [
        {translateX: (targetLeft - startLeft) * progress},
        {translateY: (6 - startTop) * progress},
        {scale: 1 - progress * 0.55},
      ],
    };
  }, [cameraBounds.height, cameraBounds.width]);

  const updatePending = useCallback((id: string, changes: Partial<PendingMoment>) => {
    setPending(current => {
      const next = current.map(item => item.id === id ? {...item, ...changes} : item);
      pendingRef.current = next;
      return next;
    });
  }, []);

  const loadPeekMoments = useCallback(async () => {
    if (!userId || !momentsAllowed) return;
    try {
      const {data, error: feedError} = await supabase.rpc('list_unseen_moments', {
        p_owner_id: userId,
        p_limit: MAX_PEEK_MOMENTS,
      });
      if (feedError) throw feedError;
      const records = (data ?? []) as MomentRecord[];
      const urls: Record<string, {url: string; expiresAt: number}> = {};
      for (let index = 0; index < records.length; index += 60) {
        const batch = records.slice(index, index + 60);
        const signed = await momentsApi<ViewUrlsResult>('/api/moments/view-urls', {
          ownerId: userId,
          objectKeys: batch.map(record => record.object_key),
        });
        Object.assign(urls, signed.urls);
      }
      setPeekMoments(records.map(record =>
        recordToGallery(record, urls[record.object_key]?.url ?? ''),
      ));
    } catch (loadError) {
      setError(`Could not load new shared moments: ${err(loadError)}`);
    }
  }, [momentsAllowed, userId]);

  useEffect(() => {
    const expiresAt = peekMoments.reduce((earliest, moment) => {
      if (!moment.createdAt) return earliest;
      const timestamp = Date.parse(moment.createdAt);
      return Number.isFinite(timestamp) ? Math.min(earliest, timestamp + PEEK_DURATION_MS) : earliest;
    }, Number.POSITIVE_INFINITY);
    if (!Number.isFinite(expiresAt)) return undefined;
    const timeout = setTimeout(() => {
      const now = Date.now();
      setPeekMoments(current => current.filter(moment => {
        if (!moment.createdAt) return true;
        const timestamp = Date.parse(moment.createdAt);
        return !Number.isFinite(timestamp) || timestamp + PEEK_DURATION_MS > now;
      }));
    }, Math.max(0, expiresAt - Date.now() + 10));
    return () => clearTimeout(timeout);
  }, [peekMoments]);

  const uploadPending = useCallback(async (item: PendingMoment) => {
    if (!userId || !momentsAllowed || uploadLocksRef.current.has(item.id)) return;
    if (item.createdBy && item.createdBy !== viewerId) {
      const error = 'Sign in with the account that created this pending moment before uploading it.';
      updatePending(item.id, {status: 'failed', error});
      try {
        await storePendingMoment(userId, {...item, status: 'failed', error});
      } catch (storageError) {
        setError(`Could not save the pending moment owner: ${err(storageError)}`);
      }
      return;
    }
    const generation = generationRef.current;
    uploadLocksRef.current.add(item.id);
    setUploadingCount(uploadLocksRef.current.size);
    updatePending(item.id, {status: 'uploading', progress: 0, error: undefined});
    try {
      const upload = await momentsApi<UploadUrlResult>('/api/moments/upload-url', {
        ownerId: userId,
        momentId: item.id,
        mimeType: item.mimeType,
        fileSize: item.fileSize,
      });
      if (upload.momentId !== item.id || !upload.objectKey || !upload.uploadKey) {
        throw new Error('The server returned an invalid upload reservation.');
      }
      if (!upload.alreadyUploaded) {
        if (!upload.uploadUrl) throw new Error('The server did not return an image upload URL.');
        if (!item.localUri) throw new Error('The locally queued image could not be found.');
        await uploadMomentImage(upload.uploadUrl, item.localUri, item.mimeType, progress => {
          if (generation === generationRef.current) updatePending(item.id, {progress});
        });
      }
      const verified = await momentsApi<VerifyResult>('/api/moments/verify', {
        ownerId: userId,
        momentId: item.id,
        objectKey: upload.objectKey,
        uploadKey: upload.uploadKey,
        mimeType: item.mimeType,
        fileSize: item.fileSize,
        caption: item.caption,
        capturedAt: item.capturedAt,
      });
      if (generation !== generationRef.current) return;
      const uploaded = recordToGallery(verified.moment, verified.viewUrl);
      offsetRef.current += 1;
      setMoments(current => [uploaded, ...current.filter(moment => moment.id !== uploaded.id)]
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)));
      onMomentPosted();
      try {
        await removePendingMoment(userId, item);
      } catch (cleanupError) {
        setError(`Moment uploaded, but its local queued copy could not be removed: ${err(cleanupError)}`);
        if (Platform.OS === 'web' && item.localUri.startsWith('blob:')) URL.revokeObjectURL(item.localUri);
      }
      setPending(current => {
        const next = current.filter(entry => entry.id !== item.id);
        pendingRef.current = next;
        return next;
      });
    } catch (uploadError) {
      if (generation !== generationRef.current) return;
      const message = err(uploadError);
      const failed: PendingMoment = {...item, status: 'failed', progress: 0, error: message};
      updatePending(item.id, {status: 'failed', progress: 0, error: message});
      try {
        await storePendingMoment(userId, failed);
      } catch (storageError) {
        setError(`Upload failed and its retry state could not be saved: ${err(storageError)}`);
      }
    } finally {
      uploadLocksRef.current.delete(item.id);
      setUploadingCount(uploadLocksRef.current.size);
    }
  }, [momentsAllowed, onMomentPosted, updatePending, userId, viewerId]);

  useEffect(() => {
    setReloadBlocker('moments-upload', takingPhoto || capturing || uploadingCount > 0);
    return () => setReloadBlocker('moments-upload', false);
  }, [capturing, setReloadBlocker, takingPhoto, uploadingCount]);

  const loadPage = useCallback(async (reset = false) => {
    if (!userId || !momentsAllowed) return;
    if (reset && loadingRef.current) {
      requestGenerationRef.current += 1;
      loadingRef.current = false;
    }
    if (loadingRef.current || (!reset && !hasMoreRef.current)) return;
    loadingRef.current = true;
    const requestGeneration = requestGenerationRef.current;
    const start = reset ? 0 : offsetRef.current;
    setError('');
    if (reset) setRefreshing(true);
    else setLoading(true);
    try {
      const query = supabase
        .from('moments')
        .select('id,user_id,posted_by,object_key,caption,file_size,mime_type,is_favorite,captured_at,created_at,updated_at')
        .eq('user_id', userId)
        .order('captured_at', {ascending: false})
        .order('created_at', {ascending: false});
      const {data, error: queryError} = await query.range(start, start + PAGE_SIZE - 1);
      if (queryError) throw queryError;
      const records = (data ?? []) as MomentRecord[];
      const signed = records.length
        ? await momentsApi<ViewUrlsResult>('/api/moments/view-urls', {
          ownerId: userId,
          objectKeys: records.map(record => record.object_key),
        })
        : {urls: {}};
      const page = records.map(record => recordToGallery(record, signed.urls[record.object_key]?.url ?? ''));
      if (requestGeneration !== requestGenerationRef.current) return;
      setMoments(current => {
        if (reset) return page;
        const merged = new Map(current.map(moment => [moment.id, moment]));
        page.forEach(moment => merged.set(moment.id, moment));
        return [...merged.values()].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
      });
      offsetRef.current = start + records.length;
      hasMoreRef.current = records.length === PAGE_SIZE;
      setHasMore(records.length === PAGE_SIZE);
    } catch (loadError) {
      if (requestGeneration === requestGenerationRef.current) setError(`Could not load moments: ${err(loadError)}`);
    } finally {
      if (requestGeneration === requestGenerationRef.current) {
        loadingRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [momentsAllowed, userId]);

  useEffect(() => {
    if (!userId || !viewerId || !momentsAllowed) return undefined;
    const initialLoad = setTimeout(() => void loadPeekMoments(), 0);
    const channel = supabase.channel(`moments-feed:${userId}:${viewerId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'moments',
        filter: `user_id=eq.${userId}`,
      }, () => { void loadPeekMoments(); })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'moment_views',
        filter: `viewer_id=eq.${viewerId}`,
      }, () => { void loadPeekMoments(); })
      .subscribe(status => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setError('Live Moments updates are unavailable. Refresh to check for new posts.');
        }
      });
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') void loadPeekMoments();
    });
    return () => {
      clearTimeout(initialLoad);
      appState.remove();
      void supabase.removeChannel(channel);
    };
  }, [loadPeekMoments, momentsAllowed, userId, viewerId]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    requestGenerationRef.current += 1;
    loadingRef.current = false;
    offsetRef.current = 0;
    hasMoreRef.current = true;
    if (!userId || !momentsAllowed) return;
    const timeout = setTimeout(() => {
      if (generation === generationRef.current) void loadPage(true);
    }, 0);
    let restoredUris: string[] = [];
    void loadPendingMoments(userId).then(items => {
      if (generation !== generationRef.current) {
        if (Platform.OS === 'web') items.forEach(item => item.localUri.startsWith('blob:') && URL.revokeObjectURL(item.localUri));
        return;
      }
      const attributedItems = items.map(item => ({...item, createdBy: item.createdBy ?? viewerId}));
      restoredUris = attributedItems.map(item => item.localUri).filter(uri => uri.startsWith('blob:'));
      setPending(attributedItems);
      pendingRef.current = attributedItems;
      attributedItems.filter(item => item.status !== 'uploading').forEach(item => void uploadPending(item));
    }).catch(loadError => {
      if (generation === generationRef.current) setError(`Could not restore queued uploads: ${err(loadError)}`);
    });
    return () => {
      clearTimeout(timeout);
      if (Platform.OS === 'web') restoredUris.forEach(uri => URL.revokeObjectURL(uri));
    };
  }, [loadPage, momentsAllowed, uploadPending, userId, viewerId]);

  useEffect(() => {
    if (galleryVisible && userId && momentsAllowed) {
      offsetRef.current = 0;
      hasMoreRef.current = true;
      const timeout = setTimeout(() => {
        void loadPage(true);
        void loadPeekMoments();
      }, 0);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [galleryVisible, loadPage, loadPeekMoments, momentsAllowed, userId]);

  const retryQueued = useCallback(() => {
    pendingRef.current
      .filter(item => item.status !== 'uploading')
      .forEach(item => void uploadPending(item));
  }, [uploadPending]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') retryQueued();
    });
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.addEventListener('online', retryQueued);
    return () => {
      subscription.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.removeEventListener('online', retryQueued);
    };
  }, [retryQueued]);

  const gallery = useMemo(() => {
    const byId = new Map(moments.map(moment => [moment.id, moment]));
    for (const item of pending) {
      // A verified upload can still be in the queue while its local image is being removed.
      if (byId.has(item.id)) continue;
      byId.set(item.id, {
        id: item.id,
        caption: item.caption,
        capturedAt: item.capturedAt,
        isFavorite: false,
        fileSize: item.fileSize,
        mimeType: item.mimeType,
        localUri: item.localUri,
        status: item.status,
        progress: item.progress,
        error: item.error,
      });
    }
    return [...byId.values()].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  }, [moments, pending]);

  const visibleGallery = gallery;
  useEffect(() => {
    if (!galleryVisible || !userId) return undefined;
    const missingMoments = visibleGallery.filter(item =>
      item.status === 'uploaded' && !socialByMomentId[item.id],
    );
    if (!missingMoments.length) return undefined;

    let active = true;
    const requestId = ++socialRequestRef.current;
    void (async () => {
      const nextSocial: typeof socialByMomentId = {};
      for (let offset = 0; offset < missingMoments.length; offset += 100) {
        const batch = missingMoments.slice(offset, offset + 100);
        const ids = batch.map(item => item.id);
        const {data: reactionRows, error: reactionError} = await supabase.from('moment_reactions')
          .select('moment_id,reaction')
          .in('moment_id', ids);
        if (reactionError) throw reactionError;

        const posterIds = [...new Set(batch
          .map(item => item.postedBy)
          .filter((id): id is string => Boolean(id)))];
        const {data: members, error: memberError} = posterIds.length
          ? await supabase.rpc('list_moment_member_names', {p_owner_id: userId, p_member_ids: posterIds})
          : {data: [], error: null};
        if (memberError) throw memberError;
        const memberNames = new Map<string, string>(
          (members ?? []).map((member: {member_id: string; display_name: string}) => [
            member.member_id,
            member.display_name,
          ]),
        );
        const countsByMoment = new Map<string, Map<ReactionKey, number>>();
        ((reactionRows ?? []) as {moment_id: string; reaction: ReactionKey}[]).forEach(row => {
          const counts = countsByMoment.get(row.moment_id) ?? new Map<ReactionKey, number>();
          counts.set(row.reaction, (counts.get(row.reaction) ?? 0) + 1);
          countsByMoment.set(row.moment_id, counts);
        });
        batch.forEach(item => {
          const counts = countsByMoment.get(item.id) ?? new Map<ReactionKey, number>();
          const reactions = MOMENT_REACTIONS
            .map(reaction => ({key: reaction.key, emoji: reaction.emoji, count: counts.get(reaction.key) ?? 0}))
            .filter(reaction => reaction.count > 0)
            .sort((a, b) => b.count - a.count)
            .slice(0, 3);
          const posterName = item.postedBy
            ? memberNames.get(item.postedBy) ?? (item.postedBy === viewerId ? 'You' : 'Household member')
            : 'Former member';
          nextSocial[item.id] = {posterName, reactions};
        });
      }
      if (active && requestId === socialRequestRef.current) {
        setSocialByMomentId(current => ({...current, ...nextSocial}));
      }
    })().catch(loadError => {
      if (active && requestId === socialRequestRef.current) {
        setError(`Could not load Moment reactions: ${err(loadError)}`);
      }
    });

    return () => {
      active = false;
    };
  }, [galleryVisible, socialByMomentId, userId, viewerId, visibleGallery]);
  const showingPeek = viewerScope === 'peek';
  const viewerItems = showingPeek ? peekSessionMoments : visibleGallery;
  const viewerColor = '#FFFFFF';
  const stackSize = Math.min(windowWidth * 0.78, windowHeight * 0.66, 460);

  const groupedRows = useMemo(() => {
    const groups = new Map<string, GalleryMoment[]>();
    visibleGallery.forEach(item => {
      const key = localDateKey(item.capturedAt);
      const entries = groups.get(key) ?? [];
      entries.push(item);
      groups.set(key, entries);
    });
    return [...groups.entries()].map(([key, items]) => ({
      key,
      label: dateLabel(items[0].capturedAt),
      items,
    }));
  }, [visibleGallery]);

  const currentPage = Math.max(0, Math.min(viewerIndex ?? 0, viewerItems.length - 1));
  const viewerItem = viewerIndex === null ? null : viewerItems[currentPage];
  const activeMomentId = viewerItem?.id;
  const viewerReactionPickerVisible = reactionPickerContext === 'viewer'
    && viewerItem?.status === 'uploaded' && reactionPickerMomentId === viewerItem.id;
  const openReactionPicker = useCallback((
    item: GalleryMoment | null,
    x: number,
    y: number,
    context: 'gallery' | 'viewer',
    leftInset = 0,
    topInset = 0,
  ) => {
    if (item?.status !== 'uploaded') return;
    setReactionPickerMomentId(item.id);
    setReactionPickerContext(context);
    setHoveredReactionIndex(-1);
    setReactionPickerPosition({
      left: Math.max(8, Math.min(windowWidth - leftInset - REACTION_PICKER_WIDTH - 8,
        x - leftInset - REACTION_PICKER_WIDTH / 2)),
      top: Math.max(68, Math.min(windowHeight - topInset - REACTION_PICKER_HEIGHT - 24,
        y - topInset - 122)),
    });
  }, [windowHeight, windowWidth]);
  const playReactionBurst = useCallback((momentId: string, emoji: string) => {
    if (reactionBurstTimer.current) clearTimeout(reactionBurstTimer.current);
    const key = ++reactionBurstSequence.current;
    setReactionBurst({momentId, emoji, key});
    reactionBurstTimer.current = setTimeout(() => {
      setReactionBurst(current => current?.key === key ? null : current);
      reactionBurstTimer.current = null;
    }, 1000);
  }, []);
  const selectMomentReaction = useCallback(async (momentId: string, reaction: ReactionKey) => {
    if (!viewerId || reactionSelectionBusy) return;
    setReactionSelectionBusy(true);
    try {
      await toggleMomentReaction(momentId, viewerId, reaction);
      const {data, error: reactionError} = await supabase.from('moment_reactions')
        .select('reaction')
        .eq('moment_id', momentId);
      if (reactionError) throw reactionError;
      const counts = new Map<ReactionKey, number>();
      ((data ?? []) as {reaction: ReactionKey}[]).forEach(item => {
        counts.set(item.reaction, (counts.get(item.reaction) ?? 0) + 1);
      });
      const summary = MOMENT_REACTIONS
        .map(item => ({key: item.key, emoji: item.emoji, count: counts.get(item.key) ?? 0}))
        .filter(item => item.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 3);
      socialRequestRef.current += 1;
      setSocialByMomentId(current => ({
        ...current,
        [momentId]: {...(current[momentId] ?? {posterName: '', reactions: []}), reactions: summary},
      }));
      setReactionPickerMomentId(null);
      setReactionPickerContext(null);
      setHoveredReactionIndex(-1);
      const selectedReaction = MOMENT_REACTIONS.find(item => item.key === reaction);
      if (selectedReaction) playReactionBurst(momentId, selectedReaction.emoji);
    } catch (reactionError) {
      setError(`Could not save your reaction: ${err(reactionError)}`);
      setReactionPickerMomentId(null);
      setReactionPickerContext(null);
    } finally {
      setReactionSelectionBusy(false);
    }
  }, [playReactionBurst, reactionSelectionBusy, viewerId]);
  const saveHoveredReaction = useCallback((index: number, canceled: boolean) => {
    if (canceled || index < 0 || index >= MOMENT_REACTIONS.length) {
      setReactionPickerMomentId(null);
      setReactionPickerContext(null);
      setHoveredReactionIndex(-1);
      return;
    }
    const reaction = MOMENT_REACTIONS[index];
    const momentId = reactionPickerMomentId;
    if (reaction && momentId) void selectMomentReaction(momentId, reaction.key);
  }, [reactionPickerMomentId, selectMomentReaction]);
  const updateReactionSummary = useCallback((momentId: string, items: MomentReactionSummary[]) => {
    socialRequestRef.current += 1;
    setSocialByMomentId(current => ({
      ...current,
      [momentId]: {...(current[momentId] ?? {posterName: '', reactions: []}), reactions: items},
    }));
  }, []);
  const updatePosterLabel = useCallback((momentId: string, name: string) => {
    socialRequestRef.current += 1;
    setSocialByMomentId(current => ({
      ...current,
      [momentId]: {...(current[momentId] ?? {posterName: '', reactions: []}), posterName: name},
    }));
  }, []);
  const updateCurrentReactionSummary = useCallback((items: MomentReactionSummary[]) => {
    if (activeMomentId) updateReactionSummary(activeMomentId, items);
  }, [activeMomentId, updateReactionSummary]);
  const updateCurrentPosterLabel = useCallback((name: string) => {
    if (activeMomentId) updatePosterLabel(activeMomentId, name);
  }, [activeMomentId, updatePosterLabel]);
  const markMomentViewed = useCallback(async (item: GalleryMoment) => {
    if (!viewerId || item.status !== 'uploaded' || item.postedBy === viewerId
      || viewedMomentIdsRef.current.has(item.id)) return;
    viewedMomentIdsRef.current.add(item.id);
    setPeekMoments(current => current.filter(moment => moment.id !== item.id));
    try {
      const {error: viewError} = await supabase.rpc('mark_moment_viewed', {p_moment_id: item.id});
      if (viewError) throw viewError;
    } catch (viewError) {
      viewedMomentIdsRef.current.delete(item.id);
      setError(`Could not save that you viewed the moment: ${err(viewError)}`);
      void loadPeekMoments();
    }
  }, [loadPeekMoments, viewerId]);
  useEffect(() => {
    if (!viewerItem) return undefined;
    const timer = setTimeout(() => void markMomentViewed(viewerItem), 0);
    return () => clearTimeout(timer);
  }, [markMomentViewed, viewerItem]);
  useEffect(() => () => { pendingAdvanceFrom.current = null; }, [viewerItem?.id, viewerScope]);
  const hasPendingUpload = viewerItem != null && viewerItem.status !== 'uploaded';

  const savePhotoImmediately = useCallback(async (uri: string, width: number, height: number) => {
    if (!userId || !viewerId) throw new Error('Sign in to save a moment.');
    let compressedUri = '';
    let queuedItem: PendingMoment | null = null;
    try {
      const compressed = await compressImage(uri, width, height);
      compressedUri = compressed.uri;
      if (compressed.fileSize > MAX_STORED_BYTES) {
        throw new Error('The compressed photo exceeds the 2 MB upload limit.');
      }

      const id = createUuid();
      const persistent = await persistMomentImage(userId, id, compressed.uri);
      const newItem: PendingMoment = {
        id,
        createdBy: viewerId,
        storageRef: persistent.storageRef,
        localUri: persistent.localUri,
        caption: '',
        mimeType: 'image/jpeg',
        fileSize: persistent.fileSize,
        capturedAt: new Date().toISOString(),
        status: 'queued',
        progress: 0,
      };
      queuedItem = newItem;
      await storePendingMoment(userId, newItem);
      setPending(current => {
        const next = [newItem, ...current];
        pendingRef.current = next;
        return next;
      });
      if (captureFlightTimer.current) clearTimeout(captureFlightTimer.current);
      cancelAnimation(captureFlightProgress);
      setCaptureFlightUri(persistent.localUri);
      captureFlightProgress.set(0);
      captureFlightProgress.set(withTiming(1, {duration: 700}));
      captureFlightTimer.current = setTimeout(() => setCaptureFlightUri(null), 740);
      const uploadTimer = setTimeout(() => {
        captureUploadTimers.current.delete(uploadTimer);
        void uploadPending(newItem);
      }, 740);
      captureUploadTimers.current.add(uploadTimer);
    } catch (saveError) {
      const cleanupErrors: string[] = [];
      if (queuedItem) {
        try {
          await removePendingMoment(userId, queuedItem);
        } catch (cleanupError) {
          cleanupErrors.push(err(cleanupError));
        }
      }
      if (compressedUri) {
        try {
          await discardComposerImage(compressedUri);
        } catch (cleanupError) {
          cleanupErrors.push(err(cleanupError));
        }
      }
      throw new Error(`Could not save this moment: ${err(saveError)}${cleanupErrors.length ? `. Cleanup failed: ${cleanupErrors.join('; ')}` : ''}`);
    }

    if (compressedUri) {
      try {
        await discardComposerImage(compressedUri);
      } catch (cleanupError) {
        setError(`Moment saved, but its temporary image could not be removed: ${err(cleanupError)}`);
      }
    }
  }, [captureFlightProgress, uploadPending, userId, viewerId]);

  useEffect(() => () => {
    if (captureFlightTimer.current) clearTimeout(captureFlightTimer.current);
    if (reactionBurstTimer.current) clearTimeout(reactionBurstTimer.current);
    captureUploadTimers.current.forEach(timer => clearTimeout(timer));
    captureUploadTimers.current.clear();
    cancelAnimation(captureFlightProgress);
  }, [captureFlightProgress]);

  const openCamera = useCallback(async () => {
    if (cameraVisible) return;
    setError('');
    setCameraError('');
    setCameraReady(false);
    setCameraVisible(true);
    setViewerIndex(null);
    setReactionPickerMomentId(null);
    try {
      const permission = cameraPermission?.granted ? cameraPermission : await requestCameraPermission();
      if (!permission.granted) {
        setCameraError('Allow camera access in device settings to take an instant photo.');
      }
    } catch (permissionError) {
      setCameraError(err(permissionError));
    }
  }, [cameraPermission, cameraVisible, requestCameraPermission]);

  useEffect(() => {
    if (!cameraVisible || !cameraPermission?.granted || cameraReady || cameraError) return;
    const timer = setTimeout(() => {
      const lens = cameraFacing === 'front' ? 'Front' : 'Rear';
      setCameraError(`${lens} camera did not start. Try switching cameras or reopening the camera.`);
    }, 10_000);
    return () => clearTimeout(timer);
  }, [cameraVisible, cameraPermission?.granted, cameraFacing, cameraReady, cameraError]);

  const lastCameraTriggerRef = useRef(0);
  useEffect(() => {
    if (cameraTrigger > 0 && cameraTrigger !== lastCameraTriggerRef.current) {
      lastCameraTriggerRef.current = cameraTrigger;
      void openCamera();
    }
  }, [cameraTrigger, openCamera]);

  const takeCameraPhoto = async () => {
    if (!cameraRef.current || !canTakePhoto) return;
    setTakingPhoto(true);
    setCapturing(true);
    setError('');
    let capturedUri = '';
    try {
      const photo = await cameraRef.current.takePictureAsync({quality: 1, shutterSound: false});
      if (!photo?.uri) throw new Error('The camera did not return a photo.');
      capturedUri = photo.uri;
      await savePhotoImmediately(photo.uri, photo.width, photo.height);
    } catch (photoError) {
      setError(err(photoError));
    } finally {
      if (capturedUri && Platform.OS !== 'web') {
        try {
          await discardComposerImage(capturedUri);
        } catch (cleanupError) {
          setError(`Photo captured, but its temporary file could not be removed: ${err(cleanupError)}`);
        }
      }
      setTakingPhoto(false);
      setCapturing(false);
    }
  };

  const refreshViewUrl = useCallback(async (item: GalleryMoment) => {
    if (!item.objectKey || urlRefreshLocksRef.current.has(item.id)) return;
    urlRefreshLocksRef.current.add(item.id);
    try {
      const result = await momentsApi<ViewUrlsResult>('/api/moments/view-urls', {ownerId: userId, objectKeys: [item.objectKey]});
      const viewUrl = result.urls[item.objectKey]?.url;
      if (!viewUrl) throw new Error('The server did not return a view URL.');
      const updateViewUrl = (current: GalleryMoment[]) => current.map(moment =>
        moment.id === item.id ? {...moment, viewUrl} : moment,
      );
      setMoments(updateViewUrl);
      setPeekMoments(updateViewUrl);
      setPeekSessionMoments(updateViewUrl);
    } catch (refreshError) {
      setError(`Could not refresh the photo link: ${err(refreshError)}`);
    } finally {
      urlRefreshLocksRef.current.delete(item.id);
    }
  }, [userId]);

  const removeMoment = async () => {
    if (!userId || !deleteTarget || busyAction) return;
    const target = deleteTarget;
    setBusyAction(target.id);
    try {
      if (target.status === 'uploaded') {
        await momentsApi('/api/moments/delete', {ownerId: userId, momentId: target.id}, 'DELETE');
        offsetRef.current = Math.max(0, offsetRef.current - 1);
        setMoments(current => current.filter(moment => moment.id !== target.id));
      } else {
        const queueItem = pending.find(item => item.id === target.id);
        if (queueItem) await removePendingMoment(userId, queueItem);
        setPending(current => {
          const next = current.filter(item => item.id !== target.id);
          pendingRef.current = next;
          return next;
        });
      }
      setDeleteTarget(null);
      setViewerIndex(null);
      setReactionPickerMomentId(null);
    } catch (deleteError) {
      setError(`Could not delete moment: ${err(deleteError)}`);
    } finally {
      setBusyAction('');
    }
  };

  const advanceGalleryPhoto = (index: number) => {
    const next = index + 1;
    if (next === viewerItems.length && hasMore) {
      pendingAdvanceFrom.current = viewerItems[index].id;
      void loadPage();
      return;
    }
    pendingAdvanceFrom.current = null;
    viewerListRef.current?.scrollToOffset({offset: next * windowWidth, animated: true});
  };

  const onViewerScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const {contentOffset, layoutMeasurement} = event.nativeEvent;
    if (viewerIndex === null || !viewerItems.length || layoutMeasurement.width <= 0) return;
    const width = layoutMeasurement.width;
    if (!hasMore && contentOffset.x >= viewerItems.length * width - 1) {
      void openCamera();
      return;
    }
    const page = Math.max(0, Math.min(Math.round(contentOffset.x / width), viewerItems.length - 1));
    if (page !== viewerIndex) {
      setReactionPickerMomentId(null);
      setHoveredReactionIndex(-1);
      setViewerIndex(current => current === null ? null : page);
    }
  };

  const GalleryTile = React.memo(function GalleryTile({item, visibleGallery, tileSize, t, userId, setViewerIndex, refreshViewUrl, social, burstEmoji, burstKey, onReactionStart, onReactionHover, onReactionEnd}: {
    item: GalleryMoment;
    visibleGallery: GalleryMoment[];
    tileSize: number;
    t: any;
    userId: string | undefined;
    setViewerIndex: (index: number) => void;
    refreshViewUrl: (item: GalleryMoment) => void;
    social?: {posterName: string; reactions: MomentReactionSummary[]};
    burstEmoji?: string;
    burstKey?: number;
    onReactionStart: (item: GalleryMoment, x: number, y: number) => void;
    onReactionHover: (index: number) => void;
    onReactionEnd: (index: number, canceled: boolean) => void;
  }) {
    const uri = item.localUri || item.viewUrl || '';
    return (
      <MomentReactionPressable
        item={item}
        screenWidth={windowWidth}
        screenHeight={windowHeight}
        size={tileSize}
        leftInset={insets.left}
        topInset={insets.top}
        accessibilityLabel={`Moment from ${dateLabel(item.capturedAt)} at ${timeLabel(item.capturedAt)}`}
        onReactionStart={onReactionStart}
        onReactionHover={onReactionHover}
        onReactionEnd={onReactionEnd}
        onPress={() => {
          setViewerScope('all');
          setViewerIndex(visibleGallery.findIndex(moment => moment.id === item.id));
        }}
      >
        <View style={[styles.tile, {width: tileSize, height: tileSize, backgroundColor: t.soft}]}>
          {uri ? (
            <ExpoImage
              source={{uri, cacheKey: `moment-${userId}-${item.id}`}}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              cachePolicy="disk"
              recyclingKey={`${userId}-${item.id}`}
              priority="low"
              onError={() => {
                if (item.status === 'uploaded') void refreshViewUrl(item);
              }}
            />
          ) : (
            <View style={styles.tilePlaceholder}>
              <Ionicons name="image-outline" size={25} color={t.muted} />
            </View>
          )}
          {item.status === 'uploading' ? (
            <View style={styles.uploadOverlay}>
              <ActivityIndicator color="#FFFFFF" />
              <Text style={styles.uploadOverlayText}>{item.progress ?? 0}%</Text>
            </View>
          ) : item.status === 'failed' ? (
            <View style={styles.failedOverlay}><Ionicons name="alert-circle" size={23} color="#FFFFFF" /></View>
          ) : null}
          {item.status === 'uploaded' ? (
            <>
              <MomentPosterBadge name={social?.posterName ?? ''} />
              <MomentReactionBadges reactions={social?.reactions ?? []} />
              {burstEmoji ? <ReactionBurst key={`${item.id}-${burstKey}`} emoji={burstEmoji} /> : null}
            </>
          ) : null}
        </View>
      </MomentReactionPressable>
    );
  });

  const renderRow = ({item}: {item: GalleryRow}) => (
    <View style={styles.dateGroup}>
      <Text style={[styles.dateHeading, {color: t.text}]}>{item.label}</Text>
      <View style={styles.tileRow}>{item.items.map(moment => (
        <View key={moment.id}><GalleryTile
          item={moment}
          visibleGallery={visibleGallery}
          tileSize={tileSize}
          t={t}
          userId={userId ?? undefined}
          setViewerIndex={setViewerIndex}
          refreshViewUrl={refreshViewUrl}
          social={socialByMomentId[moment.id]}
          burstEmoji={reactionBurst?.momentId === moment.id ? reactionBurst.emoji : undefined}
          burstKey={reactionBurst?.momentId === moment.id ? reactionBurst.key : undefined}
          onReactionStart={(target, x, y) => openReactionPicker(target, x, y, 'gallery', insets.left, insets.top)}
          onReactionHover={setHoveredReactionIndex}
          onReactionEnd={saveHoveredReaction}
        /></View>
      ))}</View>
    </View>
  );

  if (!userId || !momentsAllowed) return null;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={peekMoments.length
          ? `View ${peekMoments.length} new shared moments`
          : 'Open camera to create a moment'}
        onPress={() => {
          if (peekMoments.length === 0) {
            void openCamera();
            return;
          }
          setPeekSessionMoments(peekMoments);
          setViewerScope('peek');
          setViewerIndex(0);
        }}
        style={styles.peekWrap}
      >
        <MomentStack items={peekMoments} userId={userId}
          capturing={capturing} refreshViewUrl={refreshViewUrl} />
        {peekMoments.length > 0 ? (
          <View style={[styles.peekCount, {backgroundColor: t.accent}]}>
            <Text style={styles.peekCountText}>{peekMoments.length}</Text>
          </View>
        ) : null}
      </Pressable>

      <Modal visible={galleryVisible} animationType="slide" onRequestClose={onCloseGallery}>
        <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.galleryModal, {backgroundColor: screenBg === 'transparent' ? t.bg : screenBg}]}>
          <View style={styles.galleryPage}>
            <View style={styles.actionsRow}>
              <Pressable accessibilityLabel="Close moments gallery" onPress={onCloseGallery} hitSlop={10} style={styles.closeGalleryBtn}>
                <Ionicons name="close" size={24} color={t.text} />
              </Pressable>
              <View style={{flex: 1}}>
                <Text style={[styles.subheading, {color: t.text}]}>Moments</Text>
                <Text style={[styles.helperText, {color: t.muted}]}>Shared workspace memories · all past moments stay in the list</Text>
              </View>
              <View style={styles.actionButtons}>
                {pending.length > 0 ? (
                  <Pressable onPress={retryQueued} style={styles.retryAll}>
                    <Ionicons name="sync-outline" size={16} color={t.accent} />
                    <Text style={{color: t.accent, fontWeight: '700'}}>Retry ({pending.length})</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Open instant camera"
                  disabled={capturing}
                  onPress={() => {
                    onCloseGallery();
                    setTimeout(() => void openCamera(), 150);
                  }}
                  style={[styles.iconAction, {backgroundColor: '#A855F7', borderColor: '#A855F7'}]}
                >
                  <Ionicons name="camera-outline" size={20} color="#FFFFFF" />
                </Pressable>
              </View>
            </View>

            {error ? (
              <View style={[styles.errorBox, {backgroundColor: t.card, borderColor: t.line}]}>
                <Text style={{color: t.bad, flex: 1}}>{error}</Text>
                <Pressable onPress={() => {setError(''); void loadPage(true);}}>
                  <Text style={{color: t.accent, fontWeight: '700'}}>Retry</Text>
                </Pressable>
              </View>
            ) : null}

            {pending.some(item => item.status === 'failed') ? (
              <View style={[styles.queueMessage, {backgroundColor: t.card, borderColor: t.line}]}>
                <Ionicons name="cloud-offline-outline" size={18} color={t.accent} />
                <Text style={[styles.queueMessageText, {color: t.muted}]}>Some uploads failed. Tap Retry to try again.</Text>
              </View>
            ) : null}

            <FlatList
              data={groupedRows}
              keyExtractor={row => row.key}
              renderItem={renderRow}
              contentContainerStyle={[styles.listContent, {paddingBottom: 40}]}
              onEndReached={() => {if (hasMore && !loadingRef.current) void loadPage();}}
              onEndReachedThreshold={0.45}
              refreshing={refreshing}
              onRefresh={() => {
                offsetRef.current = 0;
                hasMoreRef.current = true;
                setHasMore(true);
                void loadPage(true);
              }}
              ListHeaderComponent={loading && moments.length === 0 && pending.length === 0
                ? <ActivityIndicator color={t.accent} style={{marginTop: 32}} />
                : undefined}
              ListEmptyComponent={!loading ? hasMore ? (
                <Pressable onPress={() => void loadPage()} style={[styles.emptyCard, {backgroundColor: t.card, borderColor: t.line}]}>
                  <ActivityIndicator color={t.accent} />
                  <Text style={[styles.helperText, {color: t.muted}]}>Load older moments</Text>
                </Pressable>
              ) : (
                <View style={[styles.emptyCard, {backgroundColor: t.card, borderColor: t.line}]}>
                  <Ionicons name="images-outline" size={34} color={t.accent} />
                  <Text style={[styles.emptyTitle, {color: t.text}]}>No moments saved yet</Text>
                  <Text style={[styles.helperText, {color: t.muted, textAlign: 'center'}]}>
                    Open the photo stack on Notes and tap the camera to capture an instant photo.
                  </Text>
                </View>
              ) : undefined}
              ListFooterComponent={loading && moments.length > 0 ? <ActivityIndicator color={t.accent} style={{padding: 16}} /> : undefined}
            />
            <ReactionHoverPicker
              visible={reactionPickerContext === 'gallery'
                && visibleGallery.some(item => item.id === reactionPickerMomentId && item.status === 'uploaded')}
              left={reactionPickerPosition.left}
              top={reactionPickerPosition.top}
              hoveredIndex={hoveredReactionIndex}
            />
          </View>
        </SafeAreaView>
      </Modal>

      <Modal visible={cameraVisible || viewerIndex !== null} animationType="fade" onRequestClose={() => {
        setCameraVisible(false);
        setCameraReady(false);
        setViewerIndex(null);
        setReactionPickerMomentId(null);
      }}>
        {cameraVisible ? (
          <SafeAreaView
            edges={['top', 'left', 'right', 'bottom']}
            style={styles.cameraScreen}
            onLayout={event => {
              const {width, height} = event.nativeEvent.layout;
              setCameraBounds(current => current.width === width && current.height === height
                ? current
                : {width, height});
            }}
          >
            <View style={styles.cameraTopBar}>
              <Pressable
                accessibilityLabel="Close camera"
                onPress={() => {
                  setCameraVisible(false);
                  setCameraReady(false);
                }}
                hitSlop={12}
              >
                <Ionicons name="close" size={25} color="#FFFFFF" />
              </Pressable>
              <Text style={styles.cameraTitle}>New Instant</Text>
              <View style={styles.cameraTopActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={flashMode === 'on' ? 'Turn flash off' : 'Turn flash on'}
                  accessibilityState={{selected: flashMode === 'on', disabled: cameraFacing === 'front'}}
                  disabled={cameraFacing === 'front'}
                  onPress={() => setFlashMode(current => current === 'on' ? 'off' : 'on')}
                  hitSlop={10}
                  style={styles.cameraTopAction}
                >
                  <Ionicons name={flashMode === 'on' ? 'flash' : 'flash-off'} size={21} color="#FFFFFF" />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Open moments list"
                  onPress={() => {
                    setCameraVisible(false);
                    setCameraReady(false);
                    onOpenGallery();
                  }}
                  hitSlop={10}
                  style={styles.cameraTopAction}
                >
                  <MomentGridIcon />
                </Pressable>
              </View>
            </View>

            <View style={styles.cameraStage}>
              <View style={[styles.cameraPreviewFrame, {width: cameraPreviewSize, height: cameraPreviewSize}]}>
                {cameraPermission?.granted && <CameraView
                  ref={cameraRef}
                  style={StyleSheet.absoluteFill}
                  active={cameraVisible}
                  facing={cameraFacing}
                  flash={flashMode}
                  animateShutter={false}
                  mirror={cameraFacing === 'front'}
                  onCameraReady={() => {
                    setCameraReady(true);
                    setCameraError('');
                  }}
                  onMountError={event => {
                    setCameraError(event.message || 'Could not start this camera. Try switching cameras.');
                  }}
                />}
                {!cameraReady && !cameraError ? (
                  <View style={styles.cameraLoading}>
                    <ActivityIndicator color="#FFFFFF" />
                  </View>
                ) : null}
                {cameraError ? (
                  <View style={styles.cameraErrorOverlay}>
                    <Ionicons name="camera-outline" size={30} color="#FFFFFF" />
                    <Text style={styles.cameraErrorText}>Camera preview is unavailable</Text>
                    <Text style={styles.cameraErrorDetail}>{cameraError}</Text>
                  </View>
                ) : null}
              </View>
            </View>

            <View style={styles.cameraControls}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Take photo"
                disabled={!canTakePhoto}
                onPress={() => void takeCameraPhoto()}
                style={[styles.shutterButton, !canTakePhoto && {opacity: 0.55}]}
              >
                {takingPhoto ? <ActivityIndicator color="#FFFFFF" /> : <Ionicons name="camera" size={30} color="#FFFFFF" />}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Switch camera"
                disabled={!cameraPermission?.granted || capturing || (!cameraReady && !cameraError)}
                onPress={() => {
                  // Android reports readiness for each lens. iOS can keep the same running session.
                  if (Platform.OS === 'android') setCameraReady(false);
                  setCameraError('');
                  setCameraFacing(current => current === 'back' ? 'front' : 'back');
                }}
                style={styles.cameraSideControl}
              >
                <Ionicons name="camera-reverse-outline" size={22} color="#FFFFFF" />
              </Pressable>
            </View>
            {captureFlightUri && cameraBounds.width > 0 && cameraBounds.height > 0 ? (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <Animated.View
                  style={[
                    styles.captureFlight,
                    {
                      left: Math.max(0, (cameraBounds.width - 64) / 2),
                      top: Math.max(0, (cameraBounds.height - 64) / 2),
                    },
                    captureFlightStyle,
                  ]}
                >
                  <ExpoImage
                    source={{uri: captureFlightUri}}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                    cachePolicy="disk"
                  />
                </Animated.View>
              </View>
            ) : null}
          </SafeAreaView>
        ) : (
          <KeyboardAvoidingView
            style={styles.viewerScreen}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            keyboardVerticalOffset={0}
          >
          <SafeAreaView edges={showingPeek ? ['top', 'bottom'] : []} style={styles.viewerScreen}>
            <View style={styles.viewerContent}>
              {showingPeek ? viewerIndex !== null && (
                <MomentDeck key={peekSessionMoments.map(item => item.id).join('-')} items={peekSessionMoments}
                  index={currentPage} size={stackSize} userId={userId} screenHeight={windowHeight} topInset={insets.top} refreshViewUrl={refreshViewUrl}
                  onReactionStart={(x, y) => openReactionPicker(viewerItem, x, y, 'viewer', insets.left, insets.top)}
                  onReactionHover={setHoveredReactionIndex}
                  onReactionEnd={saveHoveredReaction}
                  reactionBurstEmoji={reactionBurst && viewerItem && reactionBurst.momentId === viewerItem.id ? reactionBurst.emoji : null}
                  reactionBurstKey={reactionBurst?.key ?? 0}
                  posterName={viewerItem ? socialByMomentId[viewerItem.id]?.posterName ?? '' : ''}
                  reactionSummary={viewerItem ? socialByMomentId[viewerItem.id]?.reactions ?? [] : []}
                  onSelect={index => {
                    if (peekSessionMoments.length && index === peekSessionMoments.length) void openCamera();
                    else {
                      setReactionPickerMomentId(null);
                      setHoveredReactionIndex(-1);
                      setViewerIndex(current => current === null ? null : index);
                    }
                  }} />
              ) : <FlatList
                ref={viewerListRef}
                data={viewerItems}
                horizontal
                pagingEnabled
                initialScrollIndex={viewerItems.length ? currentPage : undefined}
                getItemLayout={(_, index) => ({length: windowWidth, offset: windowWidth * index, index})}
                keyExtractor={item => item.id}
                onScroll={onViewerScroll}
                onScrollBeginDrag={() => { pendingAdvanceFrom.current = null; }}
                onContentSizeChange={() => {
                  if (viewerItem && pendingAdvanceFrom.current === viewerItem.id && (currentPage + 1 < viewerItems.length || !hasMore)) {
                    advanceGalleryPhoto(currentPage);
                  }
                }}
                scrollEventThrottle={16}
                onEndReached={() => { if (viewerIndex !== null && hasMore) void loadPage(); }}
                onEndReachedThreshold={1}
                ListFooterComponent={viewerItems.length > 0 && !hasMore ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Open camera" onPress={() => void openCamera()}
                    style={{width: windowWidth, flex: 1, alignItems: 'center', justifyContent: 'center'}}>
                    <Ionicons name="camera-outline" size={36} color={viewerColor} />
                  </Pressable>
                ) : undefined}
                showsHorizontalScrollIndicator={false}
                renderItem={({item, index}) => (
                  <MomentReactionPressable
                    item={item}
                    screenWidth={windowWidth}
                    screenHeight={windowHeight}
                    accessibilityLabel={index + 1 === viewerItems.length && !hasMore
                      ? 'Open camera'
                      : `Moment from ${dateLabel(item.capturedAt)} at ${timeLabel(item.capturedAt)}`}
                    onPress={() => advanceGalleryPhoto(index)}
                    onReactionStart={(target, x, y) => openReactionPicker(target, x, y, 'viewer', insets.left, insets.top)}
                    onReactionHover={setHoveredReactionIndex}
                    onReactionEnd={saveHoveredReaction}
                  >
                    {item.localUri || item.viewUrl ? (
                        <View style={[styles.viewerPhotoStage, {width: viewerPhotoWidth, height: viewerPhotoHeight}]}>
                          <View style={[styles.viewerPhotoFrame, {width: viewerPhotoWidth, height: viewerPhotoHeight}]}>
                          <ExpoImage
                            source={{uri: item.localUri || item.viewUrl, cacheKey: `moment-${userId}-${item.id}`}}
                            style={styles.viewerPhoto}
                            contentFit="cover"
                            cachePolicy="disk"
                            onError={() => {
                              if (item.status === 'uploaded') void refreshViewUrl(item);
                            }}
                          />
                            <MomentPosterBadge name={socialByMomentId[item.id]?.posterName ?? ''} />
                            <MomentReactionBadges reactions={socialByMomentId[item.id]?.reactions ?? []} />
                          </View>
                          {reactionBurst && reactionBurst.momentId === item.id ? (
                            <ReactionBurst key={reactionBurst.key} emoji={reactionBurst.emoji} />
                          ) : null}
                        </View>
                    ) : <ActivityIndicator color={t.accent} />}
                  </MomentReactionPressable>
                )}
              />}
              <View style={[styles.viewerHeader, showingPeek && styles.stackToolbar]}>
                <Pressable accessibilityLabel="Close photo viewer" onPress={() => {
                  setViewerIndex(null);
                  setReactionPickerMomentId(null);
                }} hitSlop={12}>
                  <Ionicons name="close" size={27} color={viewerColor} />
                </Pressable>
                {viewerItem ? <Text style={styles.viewerDate}>
                  {dateLabel(viewerItem.capturedAt)} · {timeLabel(viewerItem.capturedAt)}
                </Text> : <View style={{width: 24}} />}
                {viewerItem && (hasPendingUpload || viewerItem.postedBy === viewerId || userId === viewerId) ? (
                  <Pressable accessibilityLabel="Delete moment" onPress={() => setDeleteTarget(viewerItem)} hitSlop={10}>
                    <Ionicons name="trash-outline" size={24} color={viewerColor} />
                  </Pressable>
                ) : <View style={{width: 24}} />}
              </View>
              {showingPeek || hasPendingUpload || viewerItem?.status === 'uploaded' ? (
                <View style={[styles.viewerFooter, showingPeek && styles.stackToolbar]}>
                  {viewerItem?.status === 'uploaded' && viewerId && userId ? (
                    <MomentSocial
                      key={viewerItem.id}
                      momentId={viewerItem.id}
                      viewerId={viewerId}
                      ownerId={userId}
                      postedBy={viewerItem.postedBy ?? null}
                      caption={viewerItem.caption}
                      onReactionSummary={updateCurrentReactionSummary}
                      onPosterName={updateCurrentPosterLabel}
                    />
                  ) : null}
                  <View style={hasPendingUpload ? styles.pendingViewerActions : styles.viewerActions}>
                    {hasPendingUpload ? (
                      <Text style={[styles.viewerStatus, {color: viewerColor}]}>
                        {viewerItem.status === 'uploading' ? `Uploading ${viewerItem.progress ?? 0}%` : viewerItem.error || 'Waiting to upload'}
                      </Text>
                    ) : null}
                    {viewerItem?.status === 'failed' ? (
                      <Pressable onPress={() => {
                        const item = pending.find(entry => entry.id === viewerItem.id);
                        if (item) void uploadPending(item);
                      }}><Text style={[styles.saveButtonText, {color: t.accent}]}>Retry</Text></Pressable>
                    ) : null}
                    {showingPeek ? (
                      <Pressable
                        accessibilityLabel="Take an instant photo"
                        disabled={capturing}
                        onPress={() => void openCamera()}
                        hitSlop={10}
                      >
                        <Ionicons name="camera-outline" size={24} color={viewerColor} />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}
              <ReactionHoverPicker visible={viewerReactionPickerVisible} left={reactionPickerPosition.left}
                top={reactionPickerPosition.top} hoveredIndex={hoveredReactionIndex} />
            </View>
          </SafeAreaView>
          </KeyboardAvoidingView>
        )}
      </Modal>

      <Modal visible={Boolean(deleteTarget)} transparent animationType="fade" onRequestClose={() => setDeleteTarget(null)}>
        <View style={styles.dialogBackdrop}>
          <View style={[styles.dialogCard, {backgroundColor: t.card, borderColor: t.line}]}>
            <Text style={[styles.dialogTitle, {color: t.text}]}>Delete this moment?</Text>
            <Text style={[styles.helperText, {color: t.muted}]}>This photo and its saved copy will be permanently deleted.</Text>
            <View style={styles.dialogActions}>
              <Pressable onPress={() => setDeleteTarget(null)}><Text style={{color: t.muted, fontWeight: '700'}}>Cancel</Text></Pressable>
              <Pressable disabled={Boolean(busyAction)} onPress={() => void removeMoment()}>
                {busyAction === deleteTarget?.id ? <ActivityIndicator color={t.bad} /> : <Text style={{color: t.bad, fontWeight: '700'}}>Delete</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  peekWrap: {
    position: 'absolute',
    right: -14,
    bottom: MOMENTS_PEEK_BOTTOM,
    width: 100,
    height: 100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  peekCount: {position: 'absolute', right: -3, top: -1, minWidth: 22, height: 22, paddingHorizontal: 5, borderRadius: 11, alignItems: 'center', justifyContent: 'center', zIndex: 5},
  peekCountText: {color: '#FFFFFF', fontSize: 10, fontWeight: '800'},
  peekCard: {
    position: 'absolute',
    width: 82,
    height: 82,
    borderRadius: 12,
    borderWidth: 1.5,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: {width: -2, height: 4},
    elevation: 9,
  },
  peekIconSlot: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  galleryModal: {flex: 1},
  galleryPage: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18},
  closeGalleryBtn: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  actionsRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: 6},
  subheading: {fontSize: 17, fontWeight: '700', marginBottom: 3},
  helperText: {fontSize: 12, lineHeight: 18},
  actionButtons: {flexDirection: 'row', gap: 8},
  iconAction: {width: 43, height: 43, borderWidth: 1, borderRadius: 13, alignItems: 'center', justifyContent: 'center'},
  addFab: {position: 'absolute', right: 18, bottom: 82, width: 62, height: 62, borderRadius: 31, alignItems: 'center', justifyContent: 'center', shadowColor: '#000000', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: {width: 0, height: 5}, elevation: 8},
  filterActions: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 47, gap: 8},
  filterChip: {borderWidth: 1, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 6},
  retryAll: {flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 8},
  errorBox: {borderWidth: 1, borderRadius: 12, padding: 11, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 12},
  queueMessage: {borderWidth: 1, borderRadius: 12, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6},
  queueMessageText: {fontSize: 12, lineHeight: 17, flex: 1},
  listContent: {gap: 16, flexGrow: 1},
  dateGroup: {gap: 9},
  dateHeading: {fontSize: 14, fontWeight: '700', marginTop: 8},
  tileRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  tile: {borderRadius: 16, overflow: 'hidden'},
  tilePlaceholder: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  favoriteBadge: {position: 'absolute', right: 7, top: 7, padding: 3, backgroundColor: '#00000066', borderRadius: 14},
  uploadOverlay: {...StyleSheet.absoluteFill, backgroundColor: '#00000080', alignItems: 'center', justifyContent: 'center', gap: 4},
  uploadOverlayText: {color: '#FFFFFF', fontSize: 11, fontWeight: '700'},
  failedOverlay: {...StyleSheet.absoluteFill, backgroundColor: '#00000066', alignItems: 'center', justifyContent: 'center'},
  emptyCard: {flex: 1, minHeight: 210, borderWidth: 1, borderRadius: 18, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 18},
  emptyTitle: {fontSize: 17, fontWeight: '700'},
  cameraScreen: {flex: 1, backgroundColor: '#000000', paddingHorizontal: 18},
  cameraTopBar: {height: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  cameraTopActions: {flexDirection: 'row', alignItems: 'center', gap: 8},
  cameraTopAction: {width: 36, height: 40, alignItems: 'center', justifyContent: 'center'},
  momentGridIcon: {width: 22, height: 22, flexDirection: 'row', flexWrap: 'wrap', gap: 3},
  momentGridSquare: {width: 9, height: 9, borderWidth: 1.5, borderColor: '#FFFFFF', borderRadius: 2},
  cameraTitle: {color: '#FFFFFF', fontSize: 16, fontWeight: '700'},
  cameraStage: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  captureFlight: {position: 'absolute', width: 64, height: 64, borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: '#FFFFFF', zIndex: 20},
  cameraPreviewFrame: {alignSelf: 'center', overflow: 'hidden', borderRadius: 68, borderWidth: 1, borderColor: '#FFFFFF24', backgroundColor: '#17151B'},
  cameraLoading: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: '#00000022'},
  cameraErrorOverlay: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 9, padding: 24, backgroundColor: '#000000'},
  cameraErrorText: {color: '#FFFFFF', fontWeight: '700', textAlign: 'center'},
  cameraErrorDetail: {color: '#B9B3C4', fontSize: 12, textAlign: 'center'},
  cameraControls: {width: 250, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 16, marginBottom: 22},
  cameraSideControl: {position: 'absolute', right: 0, width: 48, height: 48, borderRadius: 24, backgroundColor: '#1A191E', alignItems: 'center', justifyContent: 'center'},
  shutterButton: {width: 76, height: 76, borderRadius: 38, backgroundColor: '#A855F7', alignItems: 'center', justifyContent: 'center'},
  saveButtonText: {color: '#C084FC', fontWeight: '800', fontSize: 15},
  viewerScreen: {flex: 1, backgroundColor: '#050407'},
  viewerContent: {flex: 1},
  deckStage: {flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  expandedCard: {...StyleSheet.absoluteFill, borderWidth: 2, overflow: 'hidden'},
  stackToolbar: {backgroundColor: 'transparent'},
  viewerHeader: {position: 'absolute', top: 0, left: 0, right: 0, minHeight: 72, paddingTop: 20, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#00000055'},
  viewerDate: {color: '#FFFFFF', fontSize: 12, fontWeight: '600'},
  viewerPhotoStage: {position: 'relative', alignItems: 'center', justifyContent: 'center'},
  viewerPhotoFrame: {alignSelf: 'center', overflow: 'hidden', borderRadius: 36, borderWidth: 1, borderColor: '#FFFFFF24', backgroundColor: '#111013'},
  viewerPhoto: {width: '100%', height: '100%'},
  reactionParticle: {position: 'absolute', fontSize: 34, textShadowColor: '#00000099', textShadowOffset: {width: 0, height: 2}, textShadowRadius: 8},
  momentPosterBadge: {position: 'absolute', left: 10, top: 10, maxWidth: '76%', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: '#00000099'},
  momentPosterName: {color: '#FFFFFF', fontSize: 11, fontWeight: '800'},
  momentReactionBadges: {position: 'absolute', left: 10, bottom: 10, flexDirection: 'row', alignItems: 'center', gap: 5},
  momentReactionBadge: {minHeight: 27, minWidth: 39, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14, borderWidth: 1, borderColor: '#FFFFFF55', backgroundColor: '#00000099'},
  momentReactionEmoji: {fontSize: 14},
  momentReactionCount: {color: '#FFFFFF', fontSize: 10, fontWeight: '800'},
  reactionPicker: {position: 'absolute', width: REACTION_PICKER_WIDTH, minHeight: REACTION_PICKER_HEIGHT, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 3, padding: 8, borderRadius: 38, borderWidth: 1, borderColor: '#FFFFFF66', backgroundColor: '#211D27F5', elevation: 18, zIndex: 40},
  reactionPickerButton: {width: 48, height: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 27},
  reactionPickerButtonHovered: {backgroundColor: '#FFFFFF26', transform: [{translateY: -10}, {scale: 1.38}]},
  reactionPickerEmoji: {fontSize: 25},
  reactionPickerEmojiHovered: {fontSize: 30},
  reactionPickerLabel: {position: 'absolute', top: -19, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 9, overflow: 'hidden', color: '#FFFFFF', fontSize: 9, fontWeight: '800', backgroundColor: '#000000CC'},
  viewerFooter: {position: 'absolute', bottom: 0, left: 0, right: 0, maxHeight: 320, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 20, backgroundColor: '#000000B8', gap: 12},
  viewerCaption: {color: '#FFFFFF', fontSize: 15, lineHeight: 21},
  viewerActions: {flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', minHeight: 42},
  pendingViewerActions: {flexDirection: 'row', alignItems: 'center', gap: 18},
  viewerStatus: {color: '#FFFFFF', flex: 1, fontSize: 13},
  dialogBackdrop: {flex: 1, padding: 22, justifyContent: 'center', alignItems: 'center', backgroundColor: '#00000099'},
  dialogCard: {width: '100%', maxWidth: 440, borderWidth: 1, borderRadius: 18, padding: 18, gap: 15},
  dialogTitle: {fontSize: 18, fontWeight: '800'},
  editCaptionInput: {minHeight: 92, maxHeight: 180, borderWidth: 1, borderRadius: 12, padding: 12, textAlignVertical: 'top'},
  dialogActions: {flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 24},
});
