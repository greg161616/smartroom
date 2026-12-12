import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import Animated, {FadeInDown, FadeOutDown, useAnimatedStyle, useDerivedValue, withSpring} from 'react-native-reanimated';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useLocalSearchParams, useRouter} from 'expo-router';
import {Image as ExpoImage} from 'expo-image';
import {useAuth} from '../../contexts/AppContext';
import {useWorkspace} from '../../contexts/WorkspaceContext';
import {supabase} from '../../lib/supabase';
import {contrastOn, err, useTheme, withAlpha} from '../../components/ui';
import MomentsTab from '../../components/MomentsTab';
import {momentsApi} from '../../lib/momentsApi';
import VoiceNotesPanel from '../../components/VoiceNotesPanel';

type ChecklistItem = {id: string; text: string; checked: boolean};
type Note = {
  id: string;
  owner_id: string;
  title: string;
  content: string;
  pinned: boolean;
  checklist: ChecklistItem[];
  created_at: string;
  updated_at: string;
};
type Draft = Pick<Note, 'title' | 'content' | 'pinned' | 'checklist'>;
type MomentPreview = {id: string; objectKey: string; url: string; expiresAt: number};
type MomentPreviewUrls = {urls: Record<string, {url: string; expiresAt: number}>};

const emptyDraft: Draft = {
  title: '',
  content: '',
  pinned: false,
  checklist: [],
};
const NOTES_ADD_FAB_BOTTOM = 400;

function draftFromNote(note: Note): Draft {
  return {
    title: note.title,
    content: note.content,
    pinned: note.pinned,
    checklist: note.checklist ?? [],
  };
}

function MomentPeekButton({previews, onPress, onImageError}: {
  previews: MomentPreview[];
  onPress: () => void;
  onImageError: (preview: MomentPreview) => void;
}) {
  const t = useTheme();
  const cards = previews.slice(0, 2);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={previews.length ? 'View all moments' : 'Open camera to create a moment'}
      onPress={onPress}
      style={styles.peekButton}
    >
      <View style={styles.peekStack}>
        {cards.length === 0 ? (
          <>
            {[1, 0].map((offset) => (
              <View
                key={`empty-${offset}`}
                style={[
                  styles.peekCard,
                  {
                    backgroundColor: t.soft,
                    borderColor: t.line,
                    right: offset * 10,
                    top: offset * 4,
                    transform: [{rotate: `${offset * 6}deg`}],
                    zIndex: 2 - offset,
                  },
                ]}
              >
                {offset === 0 ? <Ionicons name="images-outline" size={20} color={t.muted} /> : null}
              </View>
            ))}
          </>
        ) : (
          [...cards].reverse().map((item, index, arr) => {
            const offset = (arr.length - 1 - index);
            return (
              <View
                key={item.id}
                style={[
                  styles.peekCard,
                  {
                    backgroundColor: t.card,
                    borderColor: withAlpha(t.line, 0.9),
                    right: offset * 10,
                    top: offset * 4,
                    transform: [{rotate: `${offset * 6}deg`}],
                    zIndex: index + 1,
                    shadowColor: '#000',
                    shadowOpacity: 0.18,
                    shadowRadius: 3,
                    shadowOffset: {width: -1, height: 1},
                    elevation: 2 + index,
                  },
                ]}
              >
                <ExpoImage
                  source={{uri: item.url, cacheKey: `peek-${item.id}-${item.expiresAt}`}}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  cachePolicy="disk"
                  onError={() => onImageError(item)}
                />
                {index === arr.length - 1 ? (
                  <View style={styles.peekOverlay}>
                    <Ionicons name="images" size={14} color="#FFFFFF" />
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </View>
    </Pressable>
  );
}

function NoteCard({
  note,
  onOpen,
  onDelete,
}: {
  note: Note;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const t = useTheme();
  const doneCount = note.checklist?.filter(item => item.checked).length ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Edit ${note.title || 'Untitled note'}`}
      onPress={onOpen}
      style={[styles.noteCard, {backgroundColor: t.card, borderColor: t.line}]}
    >
      <View style={styles.noteCardHeading}>
        <Text numberOfLines={1} style={[styles.noteTitle, {color: t.text}]}>
          {note.title.trim() || 'Untitled note'}
        </Text>
        <View style={styles.noteActions}>
          {note.pinned ? <Ionicons name="pin" size={16} color={t.accent} /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Delete ${note.title || 'Untitled note'}`}
            hitSlop={8}
            onPress={event => {
              event.stopPropagation();
              onDelete();
            }}
          >
            <Ionicons name="trash-outline" size={18} color={t.muted} />
          </Pressable>
        </View>
      </View>
      {note.content.trim() ? (
        <Text numberOfLines={4} style={[styles.notePreview, {color: t.muted}]}>
          {note.content}
        </Text>
      ) : null}
      <View style={styles.noteMeta}>
        {note.checklist?.length ? (
          <Text style={[styles.metaText, {color: t.muted}]}>
            {doneCount}/{note.checklist.length} checklist
          </Text>
        ) : null}
        <Text style={[styles.metaText, {color: t.muted}]}>
          {new Date(note.updated_at).toLocaleDateString()}
        </Text>
      </View>
    </Pressable>
  );
}

export default function NotesPage() {
  const t = useTheme();
  const router = useRouter();
  const {showMoments} = useLocalSearchParams<{showMoments?: string}>();
  const {background} = useAuth();
  const {workspaceOwnerId, canAccess} = useWorkspace();
  const screenBg = background?.kind === 'image' ? 'transparent' : t.bg;
  const userId = workspaceOwnerId;
  const notesAllowed = canAccess('notes');
  const momentsAllowed = canAccess('moments');
  const [notes, setNotes] = useState<Note[]>([]);
  const [momentPreviews, setMomentPreviews] = useState<MomentPreview[]>([]);
  const [momentPreviewError, setMomentPreviewError] = useState('');
  const [momentsOpen, setMomentsOpen] = useState(false);
  const openMomentsGallery = useCallback(() => setMomentsOpen(true), []);
  const closeMomentsGallery = useCallback(() => {
    setMomentsOpen(false);
    if (showMoments === '1') router.setParams({showMoments: undefined});
  }, [router, showMoments]);
  const [fabOpen, setFabOpen] = useState(false);
  const [recordTrigger, setRecordTrigger] = useState(0);
  const [cameraTrigger, setCameraTrigger] = useState(0);
  const fabProgress = useDerivedValue(() => withSpring(fabOpen ? 1 : 0, {damping: 18, stiffness: 260}));
  const fabIconStyle = useAnimatedStyle(() => ({
    transform: [{rotate: `${fabProgress.get() * 45}deg`}],
  }));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Note | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editorVisible, setEditorVisible] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveAttempt, setSaveAttempt] = useState(0);
  const revisionRef = useRef(0);
  const activeNoteIdRef = useRef<string | null>(null);
  const draftRef = useRef<Draft>(emptyDraft);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const momentPreviewRefreshLocksRef = useRef(new Set<string>());

  useEffect(() => () => {
    activeNoteIdRef.current = null;
  }, []);

  const loadNotes = useCallback(async () => {
    if (!userId) return;
    if (!notesAllowed) {
      setNotes([]);
      setLoading(false);
      return;
    }
    try {
      const {data, error} = await supabase
        .from('notes')
        .select('*')
        .eq('owner_id', userId)
        .order('pinned', {ascending: false})
        .order('updated_at', {ascending: false});
      if (error) throw error;
      setLoadError('');
      setNotes((data ?? []) as Note[]);
    } catch (error) {
      setLoadError(err(error));
    } finally {
      setLoading(false);
    }
  }, [notesAllowed, userId]);

  const refreshMomentPreviewUrl = useCallback(async (preview: MomentPreview) => {
    if (!userId || momentPreviewRefreshLocksRef.current.has(preview.id)) return;
    momentPreviewRefreshLocksRef.current.add(preview.id);
    try {
      const signed = await momentsApi<MomentPreviewUrls>('/api/moments/view-urls', {
        ownerId: userId,
        objectKeys: [preview.objectKey],
      });
      const refreshed = signed.urls[preview.objectKey];
      if (!refreshed?.url) throw new Error('The server did not return a view URL.');
      setMomentPreviews(current => current.map(item => item.id === preview.id
        ? {...item, url: refreshed.url, expiresAt: refreshed.expiresAt}
        : item));
      setMomentPreviewError('');
    } catch (refreshError) {
      setMomentPreviewError(`Could not refresh a moment photo: ${err(refreshError)}`);
    } finally {
      momentPreviewRefreshLocksRef.current.delete(preview.id);
    }
  }, [userId]);

  useEffect(() => {
    if (!userId || !momentsAllowed || momentsOpen) return;
    let active = true;
    async function fetchPreviews(owner: string): Promise<MomentPreview[]> {
      const {data, error} = await supabase
        .from('moments')
        .select('id,object_key')
        .eq('user_id', owner)
        .order('captured_at', {ascending: false})
        .limit(2);
      if (error) throw error;
      const records = (data ?? []) as {id: string; object_key: string}[];
      if (!records.length || !active) return [];
      const signed = await momentsApi<MomentPreviewUrls>('/api/moments/view-urls', {
        ownerId: owner,
        objectKeys: records.map(record => record.object_key),
      });
      return records.map(record => ({
        id: record.id,
        objectKey: record.object_key,
        url: signed.urls[record.object_key]?.url ?? '',
        expiresAt: signed.urls[record.object_key]?.expiresAt ?? 0,
      })).filter(item => item.url);
    }
    void fetchPreviews(userId).then(previews => {
      if (active) {
        setMomentPreviews(previews);
        setMomentPreviewError('');
      }
    }).catch(previewError => {
      if (active) setMomentPreviewError(`Could not load moment photos: ${err(previewError)}`);
    });
    return () => { active = false; };
  }, [momentsAllowed, userId, momentsOpen]);

  useEffect(() => {
    const timeout = setTimeout(() => void loadNotes(), 0);
    return () => clearTimeout(timeout);
  }, [loadNotes]);

  const persistDraft = useCallback((noteId: string, snapshot: Draft, revision: number) => {
    const operation = saveQueueRef.current.catch(() => undefined).then(async () => {
      const {data, error} = await supabase.from('notes')
        .update(snapshot)
        .eq('id', noteId)
        .eq('owner_id', userId)
        .select('*')
        .single();
      if (error) throw error;
      const saved = data as Note;
      setNotes(current => [saved, ...current.filter(note => note.id !== saved.id)]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)
          || Date.parse(b.updated_at) - Date.parse(a.updated_at)));
      if (activeNoteIdRef.current === noteId && revisionRef.current === revision) {
        setSelected(saved);
        setDirty(false);
        setSaveStatus('saved');
      }
    });
    saveQueueRef.current = operation;
    return operation;
  }, [userId]);

  useEffect(() => {
    if (!selected || !dirty || !userId) return;
    const noteId = selected.id;
    const revision = revisionRef.current;
    const snapshot: Draft = {...draft, checklist: draft.checklist.map(item => ({...item}))};
    const timeout = setTimeout(() => {
      void persistDraft(noteId, snapshot, revision).catch(() => {
        if (activeNoteIdRef.current === noteId && revisionRef.current === revision) {
          setSaveStatus('error');
        }
      });
    }, 650);
    return () => clearTimeout(timeout);
  }, [draft, dirty, persistDraft, saveAttempt, selected, userId]);

  const changeDraft = (changes: Partial<Draft>) => {
    revisionRef.current += 1;
    setSaveStatus('saving');
    setDirty(true);
    const next = {...draftRef.current, ...changes};
    draftRef.current = next;
    setDraft(next);
  };

  const openNote = (note: Note) => {
    const nextDraft = draftFromNote(note);
    revisionRef.current += 1;
    activeNoteIdRef.current = note.id;
    draftRef.current = nextDraft;
    setSelected(note);
    setDraft(nextDraft);
    setDirty(false);
    setSaveStatus('idle');
    setEditorVisible(true);
  };

  const createNote = async () => {
    if (!userId) return;
    try {
      const {data, error} = await supabase
        .from('notes')
        .insert({owner_id: userId, title: 'Untitled note'})
        .select('*')
        .single();
      if (error) throw error;
      const note = data as Note;
      setNotes(current => [note, ...current]);
      openNote(note);
    } catch (error) {
      Alert.alert('Could not create note', err(error));
    }
  };

  const closeEditor = async () => {
    if (dirty && selected) {
      const noteId = selected.id;
      try {
        let revision: number;
        do {
          revision = revisionRef.current;
          const snapshot = {...draftRef.current, checklist: draftRef.current.checklist.map(item => ({...item}))};
          await persistDraft(noteId, snapshot, revision);
        } while (revisionRef.current !== revision);
      } catch (error) {
        setSaveStatus('error');
        Alert.alert('Could not save note', err(error));
        return;
      }
    }
    activeNoteIdRef.current = null;
    setEditorVisible(false);
  };

  const deleteNote = (note: Note) => {
    Alert.alert('Delete note?', 'This note will be permanently deleted.', [
      {text: 'Cancel', style: 'cancel'},
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              const {error} = await supabase.from('notes').delete().eq('id', note.id).eq('owner_id', userId);
              if (error) throw error;
              setNotes(current => current.filter(item => item.id !== note.id));
              if (selected?.id === note.id) {
                activeNoteIdRef.current = null;
                setEditorVisible(false);
                setSelected(null);
              }
            } catch (error) {
              Alert.alert('Could not delete note', err(error));
            }
          })();
        },
      },
    ]);
  };

  const addChecklistItem = () => {
    const item = {id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, text: '', checked: false};
    changeDraft({checklist: [...draft.checklist, item]});
  };

  const visibleNotes = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return notes.filter(note => `${note.title} ${note.content}`.toLocaleLowerCase().includes(term))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned)
      || Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }, [notes, search]);
  const visibleMomentPreviews = momentsAllowed ? momentPreviews : [];

  if (!notesAllowed) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: screenBg, justifyContent: 'center', padding: 24}]}>
        <Text style={{color: t.text, fontSize: 18, fontWeight: '700'}}>Notes access is disabled</Text>
        <Text style={{color: t.muted, marginTop: 8}}>Ask the workspace owner to enable this module for your account.</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: screenBg}]}>
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={{flex: 1}}>
            <Text style={[styles.eyebrow, {color: t.accent}]}>SMARTROOM · YOUR SPACE</Text>
            <Text style={[styles.heading, {color: t.text}]}>Notes</Text>
          </View>
          <View style={styles.headerActions}>
            {momentsAllowed ? <MomentPeekButton previews={visibleMomentPreviews} onImageError={preview => void refreshMomentPreviewUrl(preview)} onPress={() => {
              if (visibleMomentPreviews.length === 0) {
                setCameraTrigger(value => value + 1);
                return;
              }
              setMomentsOpen(true);
            }} /> : null}
          </View>
        </View>
        {momentPreviewError ? <Text style={{color: t.bad, fontSize: 12, marginBottom: 8}}>{momentPreviewError}</Text> : null}

        <View style={[styles.searchBox, {backgroundColor: t.soft, borderColor: t.line}]}>
          <Ionicons name="search" size={19} color={t.muted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search your notes"
            placeholderTextColor={t.muted}
            selectionColor={t.accent}
            style={[styles.searchInput, {color: t.text}]}
            returnKeyType="search"
          />
          {search ? <Pressable accessibilityLabel="Clear search" onPress={() => setSearch('')}><Ionicons name="close-circle" size={18} color={t.muted} /></Pressable> : null}
        </View>

        {loadError ? (
          <View style={[styles.messageCard, {backgroundColor: t.card, borderColor: t.line}]}>
            <Text style={{color: t.bad}}>Could not load notes: {loadError}</Text>
            <Pressable onPress={() => {setLoading(true); setLoadError(''); void loadNotes();}}><Text style={{color: t.accent, fontWeight: '700'}}>Try again</Text></Pressable>
          </View>
        ) : null}

        <ScrollView contentContainerStyle={styles.notesList} keyboardShouldPersistTaps="handled">
          {userId ? <VoiceNotesPanel key={userId} userId={userId} recordTrigger={recordTrigger} /> : null}
          {loading ? <ActivityIndicator color={t.accent} style={{marginTop: 32}} /> : null}
          {!loading && !loadError && visibleNotes.length === 0 ? (
            <View style={[styles.emptyCard, {backgroundColor: t.card, borderColor: t.line}]}>
              <Ionicons name={search ? 'search-outline' : 'document-text-outline'} size={34} color={t.accent} />
              <Text style={[styles.emptyTitle, {color: t.text}]}>{search ? 'No matching notes' : 'Nothing written yet'}</Text>
              <Text style={[styles.emptyText, {color: t.muted}]}>
                {search ? 'Try another search.' : 'Capture an idea, make a list, or jot down a reminder.'}
              </Text>
              {!search ? (
                <Pressable onPress={() => void createNote()} style={[styles.addButton, {backgroundColor: t.accent}]}>
                  <Text style={[styles.addButtonText, {color: contrastOn(t.accent)}]}>Create your first note</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          {!loading ? visibleNotes.map(note => (
            <NoteCard key={note.id} note={note} onOpen={() => openNote(note)} onDelete={() => deleteNote(note)} />
          )) : null}
        </ScrollView>
      </View>

      <MomentsTab
        key={userId ?? 'signed-out'}
        galleryVisible={(momentsOpen || showMoments === '1') && momentsAllowed}
        onCloseGallery={closeMomentsGallery}
        onOpenGallery={openMomentsGallery}
        onMomentPosted={openMomentsGallery}
        cameraTrigger={cameraTrigger}
      />

      {fabOpen ? (
        <Pressable
          accessibilityLabel="Close add menu"
          onPress={() => setFabOpen(false)}
          style={styles.fabBackdrop}
        />
      ) : null}

      <View pointerEvents="box-none" style={styles.fabContainer}>
        {fabOpen ? (
          <View style={styles.fabMenu}>
            <Animated.View entering={FadeInDown.delay(70).duration(150)} exiting={FadeOutDown.duration(110)}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setFabOpen(false);
                  void createNote();
                }}
                style={({pressed}) => [styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line, opacity: pressed ? 0.82 : 1}]}
              >
                <Text style={[styles.fabChoiceText, {color: t.text}]}>New note</Text>
                <View style={[styles.fabChoiceIcon, {backgroundColor: withAlpha(t.accent, 0.16)}]}>
                  <Ionicons name="document-text-outline" size={17} color={t.accent} />
                </View>
              </Pressable>
            </Animated.View>
            <Animated.View entering={FadeInDown.delay(35).duration(150)} exiting={FadeOutDown.duration(110)}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setFabOpen(false);
                  setRecordTrigger(value => value + 1);
                }}
                style={({pressed}) => [styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line, opacity: pressed ? 0.82 : 1}]}
              >
                <Text style={[styles.fabChoiceText, {color: t.text}]}>Record voice</Text>
                <View style={[styles.fabChoiceIcon, {backgroundColor: withAlpha(t.accent, 0.16)}]}>
                  <Ionicons name="mic-outline" size={17} color={t.accent} />
                </View>
              </Pressable>
            </Animated.View>
            {momentsAllowed ? (
              <Animated.View entering={FadeInDown.duration(150)} exiting={FadeOutDown.duration(110)}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setFabOpen(false);
                    setCameraTrigger(value => value + 1);
                  }}
                  style={({pressed}) => [styles.fabChoice, {backgroundColor: t.soft, borderColor: t.line, opacity: pressed ? 0.82 : 1}]}
                >
                  <Text style={[styles.fabChoiceText, {color: t.text}]}>Instant moment</Text>
                  <View style={[styles.fabChoiceIcon, {backgroundColor: 'rgba(168,85,247,0.18)'}]}>
                    <Ionicons name="camera-outline" size={17} color="#A855F7" />
                  </View>
                </Pressable>
              </Animated.View>
            ) : null}
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={fabOpen ? 'Close add menu' : 'Open add menu'}
          onPress={() => setFabOpen(open => !open)}
          style={({pressed}) => [
            styles.fabButton,
            {backgroundColor: t.accent, opacity: pressed ? 0.88 : 1},
          ]}
        >
          <Animated.View style={fabIconStyle}>
            <Ionicons name="add" size={26} color={contrastOn(t.accent)} />
          </Animated.View>
        </Pressable>
      </View>

      <Modal visible={editorVisible} animationType="slide" onRequestClose={() => void closeEditor()}>
        <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.editorScreen, {backgroundColor: t.bg}]}>
          <KeyboardAvoidingView style={styles.editorPage} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={[styles.editorHeader, {borderColor: t.line}]}>
              <Pressable accessibilityLabel="Close note editor" onPress={() => void closeEditor()} hitSlop={10}>
                <Ionicons name="close" size={25} color={t.text} />
              </Pressable>
              <Text style={[styles.saveLabel, {color: saveStatus === 'error' ? t.bad : t.muted}]}>
                {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'error' ? 'Save failed' : 'Autosave on'}
              </Text>
              {saveStatus === 'error' ? (
                <Pressable onPress={() => setSaveAttempt(value => value + 1)}><Text style={{color: t.accent, fontWeight: '700'}}>Retry</Text></Pressable>
              ) : null}
              <Pressable accessibilityLabel={draft.pinned ? 'Unpin note' : 'Pin note'} onPress={() => changeDraft({pinned: !draft.pinned})} hitSlop={10}>
                <Ionicons name={draft.pinned ? 'pin' : 'pin-outline'} size={21} color={draft.pinned ? t.accent : t.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.editorContent} keyboardShouldPersistTaps="handled">
              <TextInput
                accessibilityLabel="Note title"
                value={draft.title}
                onChangeText={title => changeDraft({title})}
                placeholder="Title"
                placeholderTextColor={t.muted}
                selectionColor={t.accent}
                style={[styles.titleInput, {color: t.text}]}
                maxLength={200}
              />
              <TextInput
                accessibilityLabel="Note content"
                value={draft.content}
                onChangeText={content => changeDraft({content})}
                placeholder="Start writing…"
                placeholderTextColor={t.muted}
                selectionColor={t.accent}
                style={[styles.bodyInput, {color: t.text, borderColor: t.line}]}
                multiline
                textAlignVertical="top"
              />

              <View style={styles.checklistHeader}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>Checklist</Text>
                <Pressable onPress={addChecklistItem} style={styles.inlineAction}>
                  <Ionicons name="add-circle-outline" size={19} color={t.accent} />
                  <Text style={{color: t.accent, fontWeight: '700'}}>Add item</Text>
                </Pressable>
              </View>
              {draft.checklist.map(item => (
                <View key={item.id} style={styles.checklistRow}>
                  <Pressable accessibilityRole="checkbox" accessibilityState={{checked: item.checked}}
                    accessibilityLabel={item.checked ? 'Mark item incomplete' : 'Mark item complete'}
                    onPress={() => changeDraft({checklist: draft.checklist.map(entry => entry.id === item.id ? {...entry, checked: !entry.checked} : entry)})}>
                    <Ionicons name={item.checked ? 'checkbox' : 'square-outline'} size={22} color={item.checked ? t.accent : t.muted} />
                  </Pressable>
                  <TextInput
                    accessibilityLabel="Checklist item"
                    value={item.text}
                    onChangeText={text => changeDraft({checklist: draft.checklist.map(entry => entry.id === item.id ? {...entry, text} : entry)})}
                    placeholder="List item"
                    placeholderTextColor={t.muted}
                    selectionColor={t.accent}
                    style={[styles.checklistInput, {color: t.text, borderColor: t.line}, item.checked && {textDecorationLine: 'line-through', color: t.muted}]}
                  />
                  <Pressable accessibilityLabel="Remove checklist item" onPress={() => changeDraft({checklist: draft.checklist.filter(entry => entry.id !== item.id)})} hitSlop={8}>
                    <Ionicons name="close" size={20} color={t.muted} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            <View style={[styles.editorFooter, {borderColor: t.line}]}>
              {selected?.updated_at ? (
                <>
                  <Text style={[styles.footerText, {color: t.muted}]}>Updated {new Date(selected.updated_at).toLocaleString()}</Text>
                  <Pressable accessibilityRole="button" onPress={() => deleteNote(selected)}>
                    <Text style={{color: t.bad, fontWeight: '600'}}>Delete note</Text>
                  </Pressable>
                </>
              ) : null}
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1},
  page: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18},
  header: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 14, paddingBottom: 18, gap: 12},
  eyebrow: {fontSize: 11, letterSpacing: 1.2, fontWeight: '700', marginBottom: 5},
  heading: {fontSize: 30, fontWeight: '800'},
  headerActions: {flexDirection: 'row', alignItems: 'center', gap: 8},
  galleryButton: {width: 44, height: 44, borderRadius: 13, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  peekButton: {width: 84, height: 60, alignItems: 'flex-end', justifyContent: 'center', marginRight: -4},
  peekStack: {width: 76, height: 56, position: 'relative'},
  peekCard: {position: 'absolute', width: 42, height: 52, borderRadius: 10, borderWidth: 1.5, overflow: 'hidden', alignItems: 'center', justifyContent: 'center'},
  peekCardFront: {right: 0, top: 0},
  peekOverlay: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.18)', alignItems: 'center', justifyContent: 'center'},
  addButton: {minHeight: 44, paddingHorizontal: 14, borderRadius: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  addButtonText: {fontWeight: '700'},
  searchBox: {minHeight: 48, borderRadius: 13, borderWidth: 1, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 9},
  searchInput: {flex: 1, fontSize: 15, paddingVertical: 10},
  notesList: {gap: 12, paddingBottom: 140},
  noteCard: {borderWidth: 1, borderRadius: 16, padding: 15, gap: 10},
  noteCardHeading: {flexDirection: 'row', alignItems: 'center', gap: 12},
  noteTitle: {fontSize: 17, fontWeight: '700', flex: 1},
  noteActions: {flexDirection: 'row', alignItems: 'center', gap: 14},
  notePreview: {fontSize: 14, lineHeight: 20},
  noteMeta: {flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap'},
  metaText: {fontSize: 11},
  messageCard: {padding: 14, borderWidth: 1, borderRadius: 14, gap: 10, marginBottom: 12},
  emptyCard: {borderWidth: 1, borderRadius: 18, padding: 24, alignItems: 'center', gap: 10, marginTop: 18},
  emptyTitle: {fontSize: 18, fontWeight: '700'},
  emptyText: {fontSize: 14, textAlign: 'center', lineHeight: 20, marginBottom: 4},
  editorScreen: {flex: 1},
  editorPage: {flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center'},
  editorHeader: {minHeight: 54, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth},
  saveLabel: {fontSize: 13, flex: 1, textAlign: 'center'},
  editorContent: {padding: 20, gap: 16, paddingBottom: 40},
  titleInput: {fontSize: 26, fontWeight: '700', paddingVertical: 8},
  bodyInput: {minHeight: 170, fontSize: 16, lineHeight: 24, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8},
  checklistHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4},
  sectionTitle: {fontSize: 16, fontWeight: '700'},
  inlineAction: {flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 5},
  checklistRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  checklistInput: {flex: 1, minHeight: 42, borderBottomWidth: StyleSheet.hairlineWidth, fontSize: 15, paddingVertical: 8},
  editorFooter: {borderTopWidth: StyleSheet.hairlineWidth, padding: 16, paddingHorizontal: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10},
  footerText: {fontSize: 11, flex: 1},
  fabBackdrop: {...StyleSheet.absoluteFill, backgroundColor: '#00000048'},
  fabContainer: {position: 'absolute', right: 18, bottom: NOTES_ADD_FAB_BOTTOM, alignItems: 'flex-end', gap: 10, zIndex: 15},
  fabMenu: {alignItems: 'flex-end', gap: 9},
  fabChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 14,
    paddingRight: 7,
    paddingVertical: 7,
    borderRadius: 24,
    borderWidth: 1,
    shadowColor: '#000000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 4},
    elevation: 5,
  },
  fabChoiceIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fabChoiceText: {fontSize: 13, fontWeight: '700'},
  fabButton: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.28,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
});
