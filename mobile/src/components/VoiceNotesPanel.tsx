import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Network from 'expo-network';
import Slider from '@react-native-community/slider';
import {AudioQuality, IOSOutputFormat, setAudioModeAsync, requestRecordingPermissionsAsync, useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState, type RecordingOptions} from 'expo-audio';
import {uuid} from 'expo';
import {err, useTheme} from './ui';
import {useAppUpdates} from './AppUpdateProvider';
import {useAuth} from '../contexts/AppContext';
import {enqueueOfflineCreates} from '../lib/offlineCreateQueue';
import {supabase} from '../lib/supabase';
import {
  getSignedVoiceAudio,
  processVoiceNote,
  uploadVoiceNoteAudio,
  type VoiceActionItem,
  type VoiceNoteRecord,
} from '../lib/voiceNotesApi';
import {
  loadPendingVoiceNotes,
  persistVoiceRecording,
  removeLocalVoiceRecording,
  removePendingVoiceNote,
  storePendingVoiceNote,
  type PendingVoiceNote,
} from '../lib/voiceNotesQueue';

type Props = {userId: string; recordTrigger?: number};
type NoteTab = 'summary' | 'transcript' | 'actions';
type CalendarDraft = {id: string; task: string; date: string; time: string; duration: string};

const RECORDING_OPTIONS: RecordingOptions = {
  directory: 'document',
  extension: Platform.OS === 'web' ? '.webm' : '.m4a',
  sampleRate: 24000,
  numberOfChannels: 1,
  bitRate: 32000,
  isMeteringEnabled: true,
  android: {
    extension: '.m4a',
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    audioSource: 'voice_communication',
  },
  ios: {
    extension: '.m4a',
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.MEDIUM,
  },
  web: {mimeType: 'audio/webm', bitsPerSecond: 32000},
};

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const remaining = total % 60;
  return [hours, minutes, remaining].map(value => String(value).padStart(2, '0')).join(':');
}

function statusLabel(status: VoiceNoteRecord['status'] | PendingVoiceNote['status']) {
  switch (status) {
    case 'uploading': return 'Uploading';
    case 'transcribing': return 'Transcribing';
    case 'summarizing': return 'Summarizing';
    case 'completed': return 'Completed';
    case 'failed': return 'Failed';
    default: return 'Waiting to sync';
  }
}

function localManilaDateTime(iso: string | null) {
  if (!iso) return {date: '', time: ''};
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return {date: '', time: ''};
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? '';
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  return {date: `${part('year')}-${part('month')}-${part('day')}`, time};
}

function Waveform({values, color, inactiveColor}: {values: number[]; color: string; inactiveColor: string}) {
  return (
    <View accessibilityLabel="Live recording waveform" style={styles.waveform}>
      {values.map((value, index) => (
        <View
          key={index}
          style={{
            width: 4,
            height: 8 + Math.round(value * 38),
            borderRadius: 3,
            backgroundColor: value > 0.05 ? color : inactiveColor,
          }}
        />
      ))}
    </View>
  );
}

export default function VoiceNotesPanel({userId, recordTrigger = 0}: Props) {
  const t = useTheme();
  const {session} = useAuth();
  const {setReloadBlocker} = useAppUpdates();
  const recorder = useAudioRecorder(RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 180);
  const player = useAudioPlayer(null, {updateInterval: 250});
  const playerStatus = useAudioPlayerStatus(player);
  const [records, setRecords] = useState<VoiceNoteRecord[]>([]);
  const [pending, setPending] = useState<PendingVoiceNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(false);
  const [screenError, setScreenError] = useState('');
  const [recordingState, setRecordingState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [working, setWorking] = useState(false);
  const [waveValues, setWaveValues] = useState<number[]>(Array.from({length: 32}, () => 0));
  const [detail, setDetail] = useState<VoiceNoteRecord | null>(null);
  const [detailPending, setDetailPending] = useState<PendingVoiceNote | null>(null);
  const [tab, setTab] = useState<NoteTab>('summary');
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editTranscript, setEditTranscript] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [calendarTask, setCalendarTask] = useState<CalendarDraft | null>(null);
  const [calendarReminder, setCalendarReminder] = useState(false);
  const [savingCalendar, setSavingCalendar] = useState(false);
  const [syncingCount, setSyncingCount] = useState(0);
  const syncing = useRef(new Set<string>());
  const activePlayerId = useRef<string | null>(null);
  const mounted = useRef(true);
  const onlineRef = useRef(false);
  const audioMimeType = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
  const audioExtension = Platform.OS === 'web' ? 'webm' : 'm4a';

  const refreshRecords = useCallback(async () => {
    const {data, error} = await supabase.from('voice_notes').select('*').eq('user_id', userId).order('created_at', {ascending: false});
    if (error) throw error;
    if (mounted.current) setRecords((data ?? []) as VoiceNoteRecord[]);
  }, [userId]);

  const upsertRecord = useCallback((record: VoiceNoteRecord) => {
    setRecords(current => current.some(item => item.id === record.id)
      ? current.map(item => item.id === record.id ? record : item)
      : [record, ...current]);
  }, []);

  const replacePending = useCallback((item: PendingVoiceNote) => {
    setPending(current => current.map(existing => existing.id === item.id ? item : existing));
  }, []);

  const syncOne = useCallback(async (initialItem: PendingVoiceNote) => {
    if (syncing.current.has(initialItem.id) || !initialItem.localUri) return;
    syncing.current.add(initialItem.id);
    setSyncingCount(syncing.current.size);
    let item: PendingVoiceNote = {...initialItem, status: 'uploading', error: undefined};
    replacePending(item);
    try {
      const {data: existing, error: readError} = await supabase.from('voice_notes')
        .select('id,status,transcript,audio_path')
        .eq('id', item.id)
        .eq('user_id', userId)
        .maybeSingle();
      if (readError) throw readError;

      let row = existing as Pick<VoiceNoteRecord, 'id' | 'status' | 'transcript' | 'audio_path'> | null;
      if (row?.status === 'completed') {
        await removePendingVoiceNote(userId, item);
        if (mounted.current) {
          setPending(current => current.filter(entry => entry.id !== item.id));
          await refreshRecords();
        }
        return;
      }

      if (!row) {
        const {data, error} = await supabase.from('voice_notes').insert({
          id: item.id,
          user_id: userId,
          title: item.title,
          audio_path: item.audioPath,
          audio_mime_type: item.mimeType,
          duration: item.duration,
          status: 'uploading',
          created_at: item.createdAt,
        }).select('*').single();
        if (error) throw error;
        const inserted = data as VoiceNoteRecord;
        row = inserted;
        if (mounted.current) upsertRecord(inserted);
      }

      if (!item.uploaded) {
        setScreenError('');
        await uploadVoiceNoteAudio(userId, item, () => undefined);
        item = {...item, uploaded: true};
        await storePendingVoiceNote(userId, item);
        replacePending(item);
        const {error} = await supabase.from('voice_notes').update({status: 'queued', error_message: null})
          .eq('id', item.id).eq('user_id', userId);
        if (error) throw error;
      } else if (row.status === 'uploading') {
        const {error} = await supabase.from('voice_notes').update({status: 'queued', error_message: null})
          .eq('id', item.id).eq('user_id', userId);
        if (error) throw error;
      }

      const processingStatus = row.transcript.trim() ? 'summarizing' : 'transcribing';
      setRecords(current => current.map(record => record.id === item.id
        ? {...record, status: processingStatus}
        : record));
      let keepPolling = true;
      const statusPoller = (async () => {
        for (let attempt = 0; attempt < 50 && keepPolling; attempt += 1) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          if (!keepPolling || !mounted.current) return;
          const {data, error} = await supabase.from('voice_notes').select('*')
            .eq('id', item.id).eq('user_id', userId).maybeSingle();
          if (error) {
            setScreenError(`Could not refresh processing status: ${err(error)}`);
            return;
          }
          if (!data) return;
          const updated = data as VoiceNoteRecord;
          upsertRecord(updated);
          if (updated.status === 'completed' || updated.status === 'failed') return;
        }
      })();
      let result: Awaited<ReturnType<typeof processVoiceNote>>;
      try {
        result = await processVoiceNote(userId, item.id);
      } finally {
        keepPolling = false;
        await statusPoller;
      }
      if (result.inProgress) {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          const {data, error} = await supabase.from('voice_notes').select('*')
            .eq('id', item.id).eq('user_id', userId).single();
          if (error) throw error;
          const updated = data as VoiceNoteRecord;
          if (mounted.current) upsertRecord(updated);
          if (updated.status === 'completed') break;
          if (updated.status === 'failed') throw new Error(updated.error_message || 'Voice note processing failed. Retry this note.');
          if (attempt === 99) throw new Error('Voice note processing is still in progress. Try refreshing in a moment.');
        }
      }
      await removePendingVoiceNote(userId, item);
      if (mounted.current) {
        setPending(current => current.filter(entry => entry.id !== item.id));
        await refreshRecords();
        setScreenError('');
      }
    } catch (error) {
      const message = err(error);
      item = {...item, status: 'failed', error: message};
      try {
        await storePendingVoiceNote(userId, item);
        replacePending(item);
      } catch (storageError) {
        if (mounted.current) setScreenError(`${message} Local retry state could not be saved: ${err(storageError)}`);
      }
      if (mounted.current) {
        setScreenError(message);
        const {data: currentRow, error: statusReadError} = await supabase.from('voice_notes').select('status')
          .eq('id', item.id).eq('user_id', userId).maybeSingle();
        if (statusReadError) {
          setScreenError(`${message} Could not inspect processing status: ${err(statusReadError)}`);
        } else if (currentRow?.status === 'uploading') {
          const {error: updateError} = await supabase.from('voice_notes').update({
            status: 'failed',
            error_message: message,
          }).eq('id', item.id).eq('user_id', userId);
          if (updateError) setScreenError(`${message} Could not save the failed status: ${err(updateError)}`);
        }
        try {
          await refreshRecords();
        } catch (refreshError) {
          setScreenError(`${message} Could not refresh voice notes: ${err(refreshError)}`);
        }
      }
    } finally {
      syncing.current.delete(initialItem.id);
      setSyncingCount(syncing.current.size);
    }
  }, [refreshRecords, replacePending, upsertRecord, userId]);

  useEffect(() => {
    setReloadBlocker(
      'voice-notes',
      recordingState !== 'idle' || working || syncingCount > 0 || savingEdit || regenerating || savingCalendar,
    );
    return () => setReloadBlocker('voice-notes', false);
  }, [recordingState, working, syncingCount, savingEdit, regenerating, savingCalendar, setReloadBlocker]);

  const retryQueue = useCallback(() => {
    if (!online) return;
    for (const item of pending) {
      if (item.status === 'queued' && item.localUri) void syncOne(item);
    }
  }, [online, pending, syncOne]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let networkInitialized = false;
    const handleNetworkState = (state: Network.NetworkState) => {
      const connected = state.isConnected === true && state.isInternetReachable !== false;
      const reconnected = networkInitialized && !onlineRef.current && connected;
      onlineRef.current = connected;
      setOnline(connected);
      if (reconnected) {
        setPending(current => current.map(item => item.status === 'failed' && item.localUri
          ? {...item, status: 'queued', error: undefined}
          : item));
        void refreshRecords().catch(error => {
          if (active) setScreenError(`Could not refresh voice notes after reconnecting: ${err(error)}`);
        });
      }
    };
    const initialize = async () => {
      const localQueue = loadPendingVoiceNotes(userId).then(items => {
        if (active) setPending(items);
      }).catch(error => {
        if (active) setScreenError(`Could not load saved offline voice notes: ${err(error)}`);
      }).finally(() => {
        if (active) setLoading(false);
      });
      void localQueue;
      try {
        const state = await Network.getNetworkStateAsync();
        if (!active) return;
        const connected = state.isConnected === true && state.isInternetReachable !== false;
        onlineRef.current = connected;
        setOnline(connected);
        networkInitialized = true;
        if (connected) {
          try {
            await refreshRecords();
          } catch (error) {
            if (active) setScreenError(`Could not load cloud voice notes: ${err(error)}`);
          }
        }
      } catch (error) {
        if (active) setScreenError(`Could not check network status: ${err(error)}`);
      }
    };
    const subscription = Network.addNetworkStateListener(state => {
      handleNetworkState(state);
    });
    void initialize();
    return () => {
      active = false;
      mounted.current = false;
      subscription.remove();
      player.pause();
    };
  }, [player, refreshRecords, userId]);

  useEffect(() => {
    const timer = setTimeout(retryQueue, 0);
    return () => clearTimeout(timer);
  }, [retryQueue]);

  useEffect(() => {
    if (recordingState === 'idle') return;
    const timer = setInterval(() => {
      const raw = recorder.getStatus().metering ?? -60;
      const level = Math.max(0, Math.min(1, (raw + 60) / 60));
      setWaveValues(current => [...current.slice(1), level]);
    }, 180);
    return () => clearInterval(timer);
  }, [recorder, recordingState]);

  const startRecording = useCallback(async () => {
    if (working || recordingState !== 'idle') return;
    setWorking(true);
    setScreenError('');
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error('Microphone access is required. Allow microphone access in device settings and try again.');
      await setAudioModeAsync({allowsRecording: true, playsInSilentMode: true});
      await recorder.prepareToRecordAsync();
      recorder.record();
      setWaveValues(Array.from({length: 32}, () => 0));
      setRecordingState('recording');
    } catch (error) {
      setScreenError(err(error));
      Alert.alert('Could not start recording', err(error));
    } finally {
      setWorking(false);
    }
  }, [recorder, recordingState, working]);

  const lastTriggerRef = useRef(0);
  useEffect(() => {
    if (recordTrigger > 0 && recordTrigger !== lastTriggerRef.current) {
      lastTriggerRef.current = recordTrigger;
      void startRecording();
    }
  }, [recordTrigger, startRecording]);

  const pauseResume = () => {
    if (recordingState === 'recording') {
      recorder.pause();
      setRecordingState('paused');
    } else if (recordingState === 'paused') {
      recorder.record();
      setRecordingState('recording');
    }
  };

  const cancelRecording = async () => {
    if (working) return;
    setWorking(true);
    let stopped = false;
    try {
      const uriBeforeStop = recorder.uri;
      await recorder.stop();
      stopped = true;
      const uri = uriBeforeStop ?? recorder.uri;
      if (uri) await removeLocalVoiceRecording(userId, 'discarded-recording', uri, uri);
      setRecordingState('idle');
      await setAudioModeAsync({allowsRecording: false, playsInSilentMode: true});
    } catch (error) {
      setScreenError(`Could not discard the recording: ${err(error)}`);
    } finally {
      if (stopped) setRecordingState('idle');
      setWorking(false);
    }
  };

  const stopAndSaveRecording = async () => {
    if (working || recordingState === 'idle') return;
    setWorking(true);
    let stopped = false;
    let savedItem: PendingVoiceNote | null = null;
    try {
      const noteId = uuid.v4();
      const duration = Math.max(1, Math.round(recorderState.durationMillis / 1000));
      const uriBeforeStop = recorder.uri;
      await recorder.stop();
      stopped = true;
      const uri = uriBeforeStop ?? recorder.uri;
      if (!uri) throw new Error('The audio recorder did not provide a saved recording.');
      const saved = await persistVoiceRecording(userId, noteId, uri);
      const createdAt = new Date().toISOString();
      const item: PendingVoiceNote = {
        id: noteId,
        title: `Voice note · ${new Date(createdAt).toLocaleString()}`,
        localUri: saved.localUri,
        localRef: saved.localRef,
        audioPath: `${userId}/${noteId}/recording.${audioExtension}`,
        mimeType: audioMimeType,
        fileSize: saved.fileSize,
        duration,
        createdAt,
        uploaded: false,
        status: 'queued',
      };
      savedItem = item;
      await storePendingVoiceNote(userId, item);
      setPending(current => [item, ...current]);
      setRecordingState('idle');
      await setAudioModeAsync({allowsRecording: false, playsInSilentMode: true});
    } catch (error) {
      const message = err(error);
      const failedItem = savedItem;
      if (failedItem) {
        setPending(current => [failedItem, ...current.filter(item => item.id !== failedItem.id)]);
        setScreenError(`${message} The recording remains available until the app closes.`);
      } else {
        setScreenError(message);
      }
      if (stopped) {
        setRecordingState('idle');
        try {
          await setAudioModeAsync({allowsRecording: false, playsInSilentMode: true});
        } catch (modeError) {
          setScreenError(`${message} Could not restore audio playback mode: ${err(modeError)}`);
        }
      }
      Alert.alert('Could not save voice note', message);
    } finally {
      setWorking(false);
    }
  };

  const openDetail = (record: VoiceNoteRecord | null, local: PendingVoiceNote | null) => {
    setDetail(record);
    setDetailPending(local);
    setTab('summary');
    setEditTitle(record?.title ?? local?.title ?? 'Voice note');
    setEditSummary(record?.summary ?? '');
    setEditTranscript(record?.transcript ?? '');
    activePlayerId.current = null;
    player.pause();
  };

  const saveEdits = async () => {
    if (!detail && !detailPending) return;
    setSavingEdit(true);
    try {
      if (detail) {
        const {data, error} = await supabase.from('voice_notes').update({
          title: editTitle.trim() || 'Voice note',
          summary: editSummary,
          transcript: editTranscript,
        }).eq('id', detail.id).eq('user_id', userId).select('*').single();
        if (error) throw error;
        const updated = data as VoiceNoteRecord;
        setDetail(updated);
        setRecords(current => current.map(item => item.id === updated.id ? updated : item));
      }
      if (detailPending) {
        const updated = {...detailPending, title: editTitle.trim() || 'Voice note'};
        await storePendingVoiceNote(userId, updated);
        setDetailPending(updated);
        replacePending(updated);
      }
      Alert.alert('Saved', 'Voice note changes were saved.');
    } catch (error) {
      Alert.alert('Could not save voice note', err(error));
    } finally {
      setSavingEdit(false);
    }
  };

  const regenerateSummary = async () => {
    if (!detail || !['completed', 'failed'].includes(detail.status) || !detail.transcript.trim() || regenerating) return;
    setRegenerating(true);
    setDetail(current => current ? {...current, status: 'summarizing', error_message: null} : current);
    setRecords(current => current.map(item => item.id === detail.id
      ? {...item, status: 'summarizing', error_message: null}
      : item));
    try {
      const result = await processVoiceNote(userId, detail.id, true);
      let updated: VoiceNoteRecord | null = null;
      for (let attempt = 0; attempt < (result.inProgress ? 100 : 1); attempt += 1) {
        const {data, error} = await supabase.from('voice_notes').select('*')
          .eq('id', detail.id).eq('user_id', userId).single();
        if (error) throw error;
        updated = data as VoiceNoteRecord;
        if (updated.status === 'completed') break;
        if (updated.status === 'failed') {
          throw new Error(updated.error_message || 'Summary regeneration failed. Retry this note.');
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
      if (!updated || updated.status !== 'completed') {
        throw new Error('Summary regeneration is still in progress. Try refreshing in a moment.');
      }
      const completedNote = updated;
      setDetail(completedNote);
      setRecords(current => current.map(item => item.id === completedNote.id ? completedNote : item));
      setEditTitle(completedNote.title);
      setEditSummary(completedNote.summary);
      setTab('summary');
    } catch (error) {
      Alert.alert('Could not regenerate summary', err(error));
      try {
        await refreshRecords();
        const {data, error: readError} = await supabase.from('voice_notes').select('*')
          .eq('id', detail.id).eq('user_id', userId).single();
        if (readError) throw readError;
        setDetail(data as VoiceNoteRecord);
      } catch (refreshError) {
        Alert.alert('Could not refresh voice note', err(refreshError));
      }
    } finally {
      setRegenerating(false);
    }
  };

  const playNote = async () => {
    const noteId = detail?.id ?? detailPending?.id;
    const localUri = detailPending?.localUri;
    const audioPath = detail?.audio_path;
    if (!noteId || (!localUri && !audioPath)) {
      Alert.alert('Audio unavailable', 'This voice note has no playable audio file.');
      return;
    }
    try {
      await setAudioModeAsync({allowsRecording: false, playsInSilentMode: true});
      if (playerStatus.playing && activePlayerId.current === noteId) {
        player.pause();
        return;
      }
      if (activePlayerId.current !== noteId) {
        const source = localUri ?? (audioPath ? await getSignedVoiceAudio(audioPath) : null);
        if (!source) throw new Error('Could not find audio for playback.');
        player.replace(source);
        activePlayerId.current = noteId;
      }
      player.play();
    } catch (error) {
      Alert.alert('Could not play voice note', err(error));
    }
  };

  const seekPlayback = async (position: number) => {
    const duration = playerStatus.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    await player.seekTo(Math.max(0, Math.min(duration, position)));
  };

  const copyCurrentText = async () => {
    const value = tab === 'summary'
      ? [editTitle, editSummary].filter(Boolean).join('\n\n')
      : tab === 'transcript'
        ? editTranscript
        : (detail?.action_items ?? []).map(action => `• ${action.task}${action.deadline_text || action.due_at ? ` — ${action.deadline_text || action.due_at}` : ''}`).join('\n');
    if (!value.trim()) {
      Alert.alert('Nothing to copy', 'This voice note does not have text in this tab yet.');
      return;
    }
    try {
      await Clipboard.setStringAsync(value);
      Alert.alert('Copied', `${tab === 'summary' ? 'Summary' : tab === 'transcript' ? 'Transcript' : 'Action items'} copied to clipboard.`);
    } catch (error) {
      Alert.alert('Could not copy text', err(error));
    }
  };

  const shareCurrentText = async () => {
    const value = tab === 'summary'
      ? [editTitle, editSummary].filter(Boolean).join('\n\n')
      : tab === 'transcript'
        ? editTranscript
        : (detail?.action_items ?? []).map(action => `• ${action.task}${action.deadline_text || action.due_at ? ` — ${action.deadline_text || action.due_at}` : ''}`).join('\n');
    if (!value.trim()) {
      Alert.alert('Nothing to share', 'This voice note does not have text in this tab yet.');
      return;
    }
    try {
      await Share.share({message: value});
    } catch (error) {
      Alert.alert('Could not share voice note', err(error));
    }
  };

  const deleteNote = (record: VoiceNoteRecord | null, local: PendingVoiceNote | null) => {
    const noteId = record?.id ?? local?.id;
    if (!noteId) return;
    Alert.alert('Delete voice note?', 'The note and its stored audio will be permanently deleted.', [
      {text: 'Cancel', style: 'cancel'},
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              if (record?.audio_path) {
                const {error} = await supabase.storage.from('voice-notes').remove([record.audio_path]);
                if (error) throw error;
              }
              if (record) {
                const {error} = await supabase.from('voice_notes').delete().eq('id', record.id).eq('user_id', userId);
                if (error) throw error;
              }
              if (local) await removePendingVoiceNote(userId, local);
              setRecords(current => current.filter(item => item.id !== noteId));
              setPending(current => current.filter(item => item.id !== noteId));
              setDetail(null);
              setDetailPending(null);
            } catch (error) {
              Alert.alert('Could not delete voice note', err(error));
            }
          })();
        },
      },
    ]);
  };

  const openCalendarDraft = (action: VoiceActionItem) => {
    const due = localManilaDateTime(action.due_at);
    setCalendarTask({id: uuid.v4(), task: action.task, date: due.date, time: due.time, duration: '30'});
    setCalendarReminder(false);
  };

  const createCalendarEvent = async () => {
    if (!detail || !calendarTask || !userId) return;
    const parsedDate = new Date(`${calendarTask.date}T00:00:00Z`);
    const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(calendarTask.date)
      && Number.isFinite(parsedDate.getTime())
      && parsedDate.toISOString().slice(0, 10) === calendarTask.date;
    const timeValid = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(calendarTask.time);
    const duration = Number(calendarTask.duration);
    if (!dateValid || !timeValid || !Number.isInteger(duration) || duration < 1 || duration > 1440) {
      Alert.alert('Check schedule details', 'Enter a valid date, time, and duration between 1 and 1440 minutes.');
      return;
    }
    setSavingCalendar(true);
    const start = new Date(`${calendarTask.date}T${calendarTask.time}:00+08:00`);
    const end = new Date(start.getTime() + duration * 60_000);
    const eventId = calendarTask.id;
    try {
      if (!online) {
        const accountUserId = session?.user.id;
        if (!accountUserId) throw new Error('A signed-in workspace is required to save this event offline.');
        const now = new Date().toISOString();
        const eventPayload = {
          id: eventId,
          owner_id: userId,
          title: calendarTask.task.slice(0, 120),
          description: `Created from voice note: ${detail.title}`,
          event_type: 'Reminder',
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          all_day: false,
          recurrence: 'none',
          recurrence_until: null,
          color: '#F59E0B',
          timezone: 'Asia/Manila',
          created_at: now,
          updated_at: now,
        };
        const offlineChanges: Parameters<typeof enqueueOfflineCreates>[2] = [
          {kind: 'calendar_event', payload: eventPayload},
        ];
        if (calendarReminder) {
          offlineChanges.push({kind: 'event_reminder', payload: {
            id: uuid.v4(),
            owner_id: userId,
            event_id: eventId,
            offset_minutes: 15,
            enabled: true,
          }});
        }
        await enqueueOfflineCreates(accountUserId, userId, offlineChanges);
        setCalendarTask(null);
        Alert.alert('Saved offline', 'The event will sync when internet returns.');
        return;
      }
      const {error} = await supabase.from('calendar_events').upsert({
        id: eventId,
        owner_id: userId,
        title: calendarTask.task.slice(0, 120),
        description: `Created from voice note: ${detail.title}`,
        event_type: 'Reminder',
        start_at: start.toISOString(),
        end_at: end.toISOString(),
        all_day: false,
        timezone: 'Asia/Manila',
      }, {onConflict: 'id'});
      if (error) throw error;
      if (calendarReminder) {
        const {error: reminderError} = await supabase.from('event_reminders').upsert({
          owner_id: userId,
          event_id: eventId,
          offset_minutes: 15,
          enabled: true,
        }, {onConflict: 'event_id'});
        if (reminderError) {
          Alert.alert('Event created; reminder failed', err(reminderError));
          return;
        }
      }
      setCalendarTask(null);
      Alert.alert('Added to calendar', calendarReminder ? 'The event and 15-minute reminder were saved.' : 'The event was saved.');
    } catch (error) {
      Alert.alert('Could not add calendar event', err(error));
    } finally {
      setSavingCalendar(false);
    }
  };

  const combinedRecords = useMemo(() => {
    const cloudIds = new Set(records.map(record => record.id));
    return [
      ...records.map(record => ({record, local: pending.find(item => item.id === record.id) ?? null})),
      ...pending.filter(item => !cloudIds.has(item.id)).map(local => ({record: null, local})),
    ];
  }, [pending, records]);

  return (
    <View style={[styles.panel, {backgroundColor: t.card, borderColor: t.line}]}>
      <View style={styles.panelHeader}>
        <View style={{flex: 1, gap: 3}}>
          <Text style={[styles.panelTitle, {color: t.text}]}>AI Voice Notes</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Start voice recording"
          disabled={working || recordingState !== 'idle'}
          onPress={() => void startRecording()}
          style={[styles.recordButton, {backgroundColor: t.accent, opacity: working ? 0.6 : 1}]}
        >
          {working ? <ActivityIndicator size="small" color={t.bg} /> : <Ionicons name="mic" size={18} color={t.bg} />}
          <Text style={{color: t.bg, fontWeight: '700'}}>Record</Text>
        </Pressable>
      </View>

      {screenError && online ? (
        <View style={[styles.errorBox, {backgroundColor: t.soft, borderColor: t.line}]}>
          <Text style={{color: t.bad, flex: 1, fontSize: 12}}>{screenError}</Text>
          <Pressable onPress={() => setScreenError('')}><Ionicons name="close" size={18} color={t.muted} /></Pressable>
        </View>
      ) : null}
      {!online && pending.length > 0 ? <Text style={{color: t.warn, fontSize: 12}}>Offline recordings are saved on this device and will retry when internet returns.</Text> : null}
      {loading ? <ActivityIndicator color={t.accent} /> : null}
      {!loading && combinedRecords.length === 0 ? (
        <Text style={{color: t.muted, fontSize: 12}}>No voice notes recorded yet.</Text>
      ) : null}
      {combinedRecords.map(({record, local}) => {
        const id = record?.id ?? local?.id;
        const title = record?.title ?? local?.title ?? 'Voice note';
        const status = record?.status ?? local?.status ?? 'queued';
        const summary = record?.summary;
        return (
          <Pressable key={id} onPress={() => openDetail(record, local)} style={[styles.recordCard, {borderColor: t.line}]}>
            <View style={{flex: 1, gap: 4}}>
              <Text numberOfLines={1} style={{color: t.text, fontWeight: '700'}}>{title}</Text>
              <Text numberOfLines={2} style={{color: t.muted, fontSize: 12}}>{summary || (online ? record?.error_message : null) || statusLabel(status)}</Text>
            </View>
            <Text style={{color: status === 'failed' ? t.bad : status === 'completed' ? t.good : t.muted, fontSize: 11}}>
              {statusLabel(status)}
            </Text>
          </Pressable>
        );
      })}

      <Modal visible={recordingState !== 'idle'} animationType="slide" onRequestClose={() => void cancelRecording()}>
        <View style={[styles.modalScreen, {backgroundColor: t.bg}]}>
          <View style={styles.modalHeader}>
            <Pressable accessibilityLabel="Close recording" onPress={() => void cancelRecording()}>
              <Ionicons name="close" size={24} color={t.text} />
            </Pressable>
            <Text style={{color: t.text, fontSize: 17, fontWeight: '700'}}>New voice note</Text>
            <View style={{width: 24}} />
          </View>
          <View style={styles.recordCenter}>
            <View style={styles.liveIndicator}>
              <View style={[styles.liveDot, {backgroundColor: recordingState === 'recording' ? t.bad : t.warn}]} />
              <Text style={{color: t.text, fontWeight: '700'}}>{recordingState === 'recording' ? 'Recording' : 'Paused'}</Text>
            </View>
            <Text accessibilityLiveRegion="polite" style={[styles.duration, {color: t.text}]}>
              {formatDuration(recorderState.durationMillis / 1000)}
            </Text>
            <Waveform values={waveValues} color={t.accent} inactiveColor={t.line} />
            <Text style={{color: t.muted, textAlign: 'center', lineHeight: 20}}>
              Background recording depends on the platform and device. Microphone processing also depends on the device.
            </Text>
            {recorderState.fileSize > 23_000_000 ? (
              <Text style={{color: t.warn, textAlign: 'center'}}>Approaching the 25 MB transcription limit. Stop and save this segment.</Text>
            ) : null}
          </View>
          <View style={styles.recordActions}>
            <Pressable accessibilityRole="button" onPress={() => void cancelRecording()} style={[styles.roundAction, {borderColor: t.line}]}>
              <Ionicons name="trash-outline" size={22} color={t.bad} />
              <Text style={{color: t.bad, fontWeight: '600'}}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={pauseResume} style={[styles.roundAction, {backgroundColor: t.soft, borderColor: t.line}]}>
              <Ionicons name={recordingState === 'recording' ? 'pause' : 'play'} size={22} color={t.text} />
              <Text style={{color: t.text, fontWeight: '600'}}>{recordingState === 'recording' ? 'Pause' : 'Resume'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={working} onPress={() => void stopAndSaveRecording()} style={[styles.roundAction, {backgroundColor: t.accent, borderColor: t.accent, opacity: working ? 0.6 : 1}]}>
              {working ? <ActivityIndicator size="small" color={t.bg} /> : <Ionicons name="stop" size={22} color={t.bg} />}
              <Text style={{color: t.bg, fontWeight: '700'}}>Save</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={!!detail || !!detailPending} animationType="slide" onRequestClose={() => {setDetail(null); setDetailPending(null);}}>
        <View style={[styles.modalScreen, {backgroundColor: t.bg}]}>
          <View style={[styles.modalHeader, {borderBottomColor: t.line, borderBottomWidth: StyleSheet.hairlineWidth}]}>
            <Pressable accessibilityLabel="Close voice note" onPress={() => {player.pause(); setDetail(null); setDetailPending(null);}}>
              <Ionicons name="close" size={24} color={t.text} />
            </Pressable>
            <Text numberOfLines={1} style={{color: t.text, fontSize: 16, fontWeight: '700', flex: 1, textAlign: 'center'}}>
              {detail?.status === 'completed' ? 'Voice note' : statusLabel(detail?.status ?? detailPending?.status ?? 'queued')}
            </Text>
            <Pressable accessibilityLabel="Delete voice note" onPress={() => deleteNote(detail, detailPending)}>
              <Ionicons name="trash-outline" size={21} color={t.bad} />
            </Pressable>
          </View>
          <View style={styles.detailTools}>
            <Pressable accessibilityRole="button" onPress={() => void playNote()} style={[styles.toolButton, {backgroundColor: t.soft, borderColor: t.line}]}>
              <Ionicons name={playerStatus.playing ? 'pause' : 'play'} size={18} color={t.accent} />
              <Text style={{color: t.text, fontWeight: '600'}}>{playerStatus.playing ? 'Pause audio' : 'Play audio'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => void copyCurrentText()} style={[styles.toolButton, {backgroundColor: t.soft, borderColor: t.line}]}>
              <Ionicons name="copy-outline" size={18} color={t.accent} />
              <Text style={{color: t.text, fontWeight: '600'}}>Copy</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => void shareCurrentText()} style={[styles.toolButton, {backgroundColor: t.soft, borderColor: t.line}]}>
              <Ionicons name="share-outline" size={18} color={t.accent} />
              <Text style={{color: t.text, fontWeight: '600'}}>Share</Text>
            </Pressable>
          </View>
          {(detail?.audio_path || detailPending?.localUri) ? (
            <View style={styles.playbackControls}>
              <Text style={{color: t.muted, fontSize: 11}}>{formatDuration(playerStatus.currentTime)}</Text>
              <Slider
                accessibilityLabel="Seek through voice note audio"
                style={styles.playbackSlider}
                minimumValue={0}
                maximumValue={Math.max(playerStatus.duration, 1)}
                value={Math.min(playerStatus.currentTime, playerStatus.duration || 0)}
                minimumTrackTintColor={t.accent}
                maximumTrackTintColor={t.line}
                thumbTintColor={t.accent}
                onSlidingComplete={position => void seekPlayback(position)}
              />
              <Text style={{color: t.muted, fontSize: 11}}>{formatDuration(playerStatus.duration)}</Text>
            </View>
          ) : null}
          <View style={styles.tabRow}>
            {(['summary', 'transcript', 'actions'] as NoteTab[]).map(item => (
              <Pressable key={item} onPress={() => setTab(item)} style={[styles.tabButton, {borderColor: tab === item ? t.accent : t.line}]}>
                <Text style={{color: tab === item ? t.accent : t.muted, fontWeight: '700'}}>
                  {item === 'summary' ? 'Summary' : item === 'transcript' ? 'Transcript' : 'Action Items'}
                </Text>
              </Pressable>
            ))}
          </View>
          <ScrollView contentContainerStyle={styles.detailContent} keyboardShouldPersistTaps="handled">
            <TextInput value={editTitle} onChangeText={setEditTitle} editable={online} placeholder="Title" placeholderTextColor={t.muted}
              style={[styles.editTitle, {color: t.text, borderColor: t.line}]} maxLength={200} />
            {tab === 'summary' ? (
              <>
                <Text style={[styles.sectionLabel, {color: t.text}]}>Executive summary</Text>
                <TextInput value={editSummary} onChangeText={setEditSummary} editable={online} placeholder="Summary will appear after processing."
                  placeholderTextColor={t.muted} multiline textAlignVertical="top"
                  style={[styles.editText, {color: t.text, backgroundColor: t.soft, borderColor: t.line}]} />
                {detail?.key_points?.length ? (
                  <>
                    <Text style={[styles.sectionLabel, {color: t.text}]}>Key points</Text>
                    {detail.key_points.map((point, index) => <Text key={`${index}-${point}`} style={{color: t.text, lineHeight: 21}}>• {point}</Text>)}
                  </>
                ) : null}
                {detail?.important_details?.length ? (
                  <>
                    <Text style={[styles.sectionLabel, {color: t.text}]}>Important details</Text>
                    {detail.important_details.map((item, index) => <Text key={`${index}-${item}`} style={{color: t.text, lineHeight: 21}}>• {item}</Text>)}
                  </>
                ) : null}
                {detail?.deadlines?.length ? (
                  <>
                    <Text style={[styles.sectionLabel, {color: t.text}]}>Mentioned deadlines</Text>
                    {detail.deadlines.map((deadline, index) => <Text key={`${index}-${deadline.text}`} style={{color: t.muted}}>• {deadline.text}</Text>)}
                  </>
                ) : null}
                {detail?.tags?.length ? <Text style={{color: t.muted}}>Tags: {detail.tags.join(' · ')}</Text> : null}
              </>
            ) : tab === 'transcript' ? (
              <>
                <Text style={[styles.sectionLabel, {color: t.text}]}>Full transcript</Text>
                <TextInput value={editTranscript} onChangeText={setEditTranscript} editable={online}
                  placeholder={detail?.status === 'completed' ? 'Transcript is empty.' : 'Transcript will appear after recording is processed.'}
                  placeholderTextColor={t.muted} multiline textAlignVertical="top"
                  style={[styles.editText, {color: t.text, backgroundColor: t.soft, borderColor: t.line, minHeight: 300}]} />
                {detail?.language ? <Text style={{color: t.muted}}>Detected language: {detail.language}</Text> : null}
              </>
            ) : (
              <>
                <Text style={[styles.sectionLabel, {color: t.text}]}>Action items</Text>
                {detail?.action_items?.length ? detail.action_items.map((action, index) => (
                  <View key={`${index}-${action.task}`} style={[styles.actionCard, {borderColor: t.line}]}>
                    <View style={{flex: 1, gap: 4}}>
                      <Text style={{color: t.text, lineHeight: 20}}>{action.task}</Text>
                      {action.deadline_text || action.due_at ? (
                        <Text style={{color: t.muted, fontSize: 12}}>{action.deadline_text || action.due_at}</Text>
                      ) : null}
                    </View>
                    <Pressable disabled={!online} onPress={() => openCalendarDraft(action)} style={[styles.scheduleButton, {borderColor: t.line, opacity: online ? 1 : 0.5}]}>
                      <Ionicons name="calendar-outline" size={16} color={t.accent} />
                      <Text style={{color: t.accent, fontWeight: '700', fontSize: 12}}>Schedule</Text>
                    </Pressable>
                  </View>
                )) : <Text style={{color: t.muted}}>No action items were identified in this recording.</Text>}
              </>
            )}
            {online && (detail?.error_message || detailPending?.error) ? (
              <Text style={{color: t.bad}}>{detail?.error_message ?? detailPending?.error}</Text>
            ) : null}
          </ScrollView>
          <View style={[styles.detailFooter, {borderTopColor: t.line}]}>
            {!online ? <Text style={{color: t.warn, fontSize: 12}}>Connect to edit or retry this voice note.</Text> : null}
            {online ? <>
            {(detail?.status === 'failed' || detailPending?.status === 'failed') && !detail?.transcript.trim() ? (
              <Pressable onPress={() => {
                const item = detailPending ?? pending.find(entry => entry.id === detail?.id);
                if (!item) {
                  Alert.alert('Cannot retry', 'The local recording is unavailable.');
                  return;
                }
                const retry = {...item, status: 'queued' as const, error: undefined};
                void storePendingVoiceNote(userId, retry).then(() => {
                  replacePending(retry);
                  setDetailPending(retry);
                }).catch(error => Alert.alert('Could not retry', err(error)));
              }}>
                <Text style={{color: t.accent, fontWeight: '700'}}>Retry processing</Text>
              </Pressable>
            ) : null}
            {(detail?.status === 'completed' || detail?.status === 'failed') && detail.transcript.trim() ? (
              <Pressable onPress={() => void regenerateSummary()} disabled={regenerating} style={[styles.regenerateButton, {borderColor: t.line}]}>
                {regenerating ? <ActivityIndicator size="small" color={t.accent} /> : <Ionicons name="refresh" size={16} color={t.accent} />}
                <Text style={{color: t.accent, fontWeight: '700'}}>{detail.status === 'failed' ? 'Retry summary' : 'Regenerate'}</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => void saveEdits()} disabled={savingEdit || regenerating} style={[styles.saveButton, {backgroundColor: t.accent}]}>
              {savingEdit ? <ActivityIndicator size="small" color={t.bg} /> : <Text style={{color: t.bg, fontWeight: '700'}}>Save changes</Text>}
            </Pressable>
            </> : null}
          </View>
        </View>
      </Modal>

      <Modal visible={!!calendarTask} transparent animationType="fade" onRequestClose={() => setCalendarTask(null)}>
        <View style={styles.dialogBackdrop}>
          <View style={[styles.calendarDialog, {backgroundColor: t.bg, borderColor: t.line}]}>
            <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Add task to calendar?</Text>
            <Text style={{color: t.muted, lineHeight: 20}}>{calendarTask?.task}</Text>
            <TextInput value={calendarTask?.date ?? ''} onChangeText={date => setCalendarTask(current => current ? {...current, date} : current)}
              placeholder="Date (YYYY-MM-DD)" placeholderTextColor={t.muted} style={[styles.calendarInput, {color: t.text, borderColor: t.line}]} />
            <TextInput value={calendarTask?.time ?? ''} onChangeText={time => setCalendarTask(current => current ? {...current, time} : current)}
              placeholder="Time (24-hour, HH:MM)" placeholderTextColor={t.muted} style={[styles.calendarInput, {color: t.text, borderColor: t.line}]} />
            <TextInput value={calendarTask?.duration ?? '30'} onChangeText={duration => setCalendarTask(current => current ? {...current, duration} : current)}
              placeholder="Duration in minutes" keyboardType="number-pad" placeholderTextColor={t.muted}
              style={[styles.calendarInput, {color: t.text, borderColor: t.line}]} />
            <View style={styles.reminderRow}>
              <Text style={{color: t.text, flex: 1}}>Also add a 15-minute reminder</Text>
              <Switch value={calendarReminder} onValueChange={setCalendarReminder} trackColor={{true: t.accent}} />
            </View>
            <Text style={{color: t.muted, fontSize: 12}}>Nothing is added until you confirm. Times use Asia/Manila.</Text>
            <View style={styles.dialogActions}>
              <Pressable onPress={() => setCalendarTask(null)}><Text style={{color: t.muted, fontWeight: '700'}}>Cancel</Text></Pressable>
              <Pressable onPress={() => void createCalendarEvent()} disabled={savingCalendar} style={[styles.saveButton, {backgroundColor: t.accent}]}>
                {savingCalendar ? <ActivityIndicator size="small" color={t.bg} /> : <Text style={{color: t.bg, fontWeight: '700'}}>Confirm event</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {borderWidth: 1, borderRadius: 16, padding: 14, gap: 12, marginTop: 14},
  panelHeader: {flexDirection: 'row', alignItems: 'center', gap: 10},
  panelTitle: {fontSize: 17, fontWeight: '800'},
  recordButton: {minHeight: 42, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  errorBox: {borderWidth: 1, borderRadius: 10, padding: 9, flexDirection: 'row', alignItems: 'flex-start', gap: 8},
  recordCard: {borderWidth: 1, borderRadius: 12, padding: 11, flexDirection: 'row', alignItems: 'center', gap: 9},
  modalScreen: {flex: 1, paddingTop: Platform.OS === 'web' ? 16 : 54},
  modalHeader: {minHeight: 52, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10},
  recordCenter: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, gap: 24},
  liveIndicator: {flexDirection: 'row', alignItems: 'center', gap: 8},
  liveDot: {width: 10, height: 10, borderRadius: 5},
  duration: {fontSize: 46, fontWeight: '300', fontVariant: ['tabular-nums']},
  waveform: {height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, width: '100%'},
  recordActions: {paddingHorizontal: 20, paddingTop: 15, paddingBottom: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around'},
  roundAction: {minWidth: 84, minHeight: 74, paddingHorizontal: 12, borderWidth: 1, borderRadius: 16, alignItems: 'center', justifyContent: 'center', gap: 5},
  detailTools: {flexDirection: 'row', gap: 7, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10},
  toolButton: {minHeight: 40, flex: 1, borderWidth: 1, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 6},
  playbackControls: {flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 18},
  playbackSlider: {flex: 1, height: 36},
  tabRow: {flexDirection: 'row', gap: 8, paddingHorizontal: 18, paddingVertical: 8},
  tabButton: {flex: 1, minHeight: 40, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center'},
  detailContent: {padding: 18, gap: 12, paddingBottom: 35},
  editTitle: {fontSize: 23, fontWeight: '700', paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth},
  sectionLabel: {fontSize: 15, fontWeight: '700', marginTop: 7},
  editText: {minHeight: 130, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 15, lineHeight: 22},
  actionCard: {borderWidth: 1, borderRadius: 12, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8},
  scheduleButton: {borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 4},
  regenerateButton: {minHeight: 42, borderWidth: 1, borderRadius: 11, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5},
  detailFooter: {borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 18, paddingVertical: 12, paddingBottom: 22, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  saveButton: {minHeight: 42, paddingHorizontal: 15, borderRadius: 11, alignItems: 'center', justifyContent: 'center'},
  dialogBackdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 18},
  calendarDialog: {borderWidth: 1, borderRadius: 18, padding: 18, gap: 12},
  calendarInput: {minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 11},
  reminderRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  dialogActions: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6},
});
