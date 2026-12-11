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
import {SafeAreaView} from 'react-native-safe-area-context';
import {useAuth} from '../../contexts/AppContext';
import {supabase} from '../../lib/supabase';
import {useTheme, err} from '../../components/ui';

const PURPLE = '#A855F7';
const CATEGORIES = ['General', 'Personal', 'Ideas', 'Work', 'Other'] as const;
type ChecklistItem = {id: string; text: string; checked: boolean};
type Note = {
  id: string;
  owner_id: string;
  title: string;
  content: string;
  category: string;
  pinned: boolean;
  checklist: ChecklistItem[];
  created_at: string;
  updated_at: string;
};
type Draft = Pick<Note, 'title' | 'content' | 'category' | 'pinned' | 'checklist'>;

const emptyDraft: Draft = {
  title: '',
  content: '',
  category: 'General',
  pinned: false,
  checklist: [],
};

function draftFromNote(note: Note): Draft {
  return {
    title: note.title,
    content: note.content,
    category: note.category,
    pinned: note.pinned,
    checklist: note.checklist ?? [],
  };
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
          {note.pinned ? <Ionicons name="pin" size={16} color={PURPLE} /> : null}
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
        <Text style={[styles.categoryLabel, {color: PURPLE, backgroundColor: `${PURPLE}1A`}]}>
          {note.category}
        </Text>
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
  const {session} = useAuth();
  const userId = session?.user.id;
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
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

  const loadNotes = useCallback(async () => {
    if (!userId) return;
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
  }, [userId]);

  useEffect(() => {
    const timeout = setTimeout(() => void loadNotes(), 0);
    return () => clearTimeout(timeout);
  }, [loadNotes]);

  const persistDraft = useCallback((noteId: string, snapshot: Draft, revision: number) => {
    const operation = saveQueueRef.current.catch(() => undefined).then(async () => {
      const {data, error} = await supabase
        .from('notes')
        .update({
          title: snapshot.title,
          content: snapshot.content,
          category: snapshot.category,
          pinned: snapshot.pinned,
          checklist: snapshot.checklist,
        })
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
    return notes.filter(note => {
      const matchesCategory = categoryFilter === 'All' || note.category === categoryFilter;
      const matchesSearch = !term || `${note.title} ${note.content} ${note.category}`.toLocaleLowerCase().includes(term);
      return matchesCategory && matchesSearch;
    }).sort((a, b) => Number(b.pinned) - Number(a.pinned)
      || Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }, [categoryFilter, notes, search]);

  const categories = ['All', ...CATEGORIES];
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.screen, {backgroundColor: t.bg}]}>
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={{flex: 1}}>
            <Text style={[styles.eyebrow, {color: PURPLE}]}>SMARTROOM · YOUR SPACE</Text>
            <Text style={[styles.heading, {color: t.text}]}>Notes</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Create note" onPress={() => void createNote()}
            style={[styles.addButton, {backgroundColor: PURPLE}]}>
            <Ionicons name="add" size={24} color="#FFFFFF" />
            <Text style={styles.addButtonText}>New note</Text>
          </Pressable>
        </View>

        <View style={[styles.searchBox, {backgroundColor: t.soft, borderColor: t.line}]}>
          <Ionicons name="search" size={19} color={t.muted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search your notes"
            placeholderTextColor={t.muted}
            selectionColor={PURPLE}
            style={[styles.searchInput, {color: t.text}]}
            returnKeyType="search"
          />
          {search ? <Pressable accessibilityLabel="Clear search" onPress={() => setSearch('')}><Ionicons name="close-circle" size={18} color={t.muted} /></Pressable> : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {categories.map(category => {
            const active = categoryFilter === category;
            return (
              <Pressable key={category} onPress={() => setCategoryFilter(category)}
                style={[styles.filterChip, {borderColor: active ? PURPLE : t.line, backgroundColor: active ? `${PURPLE}24` : t.card}]}>
                <Text style={{color: active ? PURPLE : t.muted, fontWeight: active ? '700' : '500'}}>{category}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {loadError ? (
          <View style={[styles.messageCard, {backgroundColor: t.card, borderColor: t.line}]}>
            <Text style={{color: t.bad}}>Could not load notes: {loadError}</Text>
            <Pressable onPress={() => {setLoading(true); setLoadError(''); void loadNotes();}}><Text style={{color: PURPLE, fontWeight: '700'}}>Try again</Text></Pressable>
          </View>
        ) : null}

        <ScrollView contentContainerStyle={styles.notesList} keyboardShouldPersistTaps="handled">
          {loading ? <ActivityIndicator color={PURPLE} style={{marginTop: 32}} /> : null}
          {!loading && !loadError && visibleNotes.length === 0 ? (
            <View style={[styles.emptyCard, {backgroundColor: t.card, borderColor: t.line}]}>
              <Ionicons name={search || categoryFilter !== 'All' ? 'search-outline' : 'document-text-outline'} size={34} color={PURPLE} />
              <Text style={[styles.emptyTitle, {color: t.text}]}>{search || categoryFilter !== 'All' ? 'No matching notes' : 'Nothing written yet'}</Text>
              <Text style={[styles.emptyText, {color: t.muted}]}>
                {search || categoryFilter !== 'All' ? 'Try another search or category.' : 'Capture an idea, make a list, or jot down a reminder.'}
              </Text>
              {!search && categoryFilter === 'All' ? (
                <Pressable onPress={() => void createNote()} style={[styles.addButton, {backgroundColor: PURPLE}]}>
                  <Text style={styles.addButtonText}>Create your first note</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          {!loading ? visibleNotes.map(note => (
            <NoteCard key={note.id} note={note} onOpen={() => openNote(note)} onDelete={() => deleteNote(note)} />
          )) : null}
        </ScrollView>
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
                <Pressable onPress={() => setSaveAttempt(value => value + 1)}><Text style={{color: PURPLE, fontWeight: '700'}}>Retry</Text></Pressable>
              ) : null}
              <Pressable accessibilityLabel={draft.pinned ? 'Unpin note' : 'Pin note'} onPress={() => changeDraft({pinned: !draft.pinned})} hitSlop={10}>
                <Ionicons name={draft.pinned ? 'pin' : 'pin-outline'} size={21} color={draft.pinned ? PURPLE : t.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.editorContent} keyboardShouldPersistTaps="handled">
              <TextInput
                accessibilityLabel="Note title"
                value={draft.title}
                onChangeText={title => changeDraft({title})}
                placeholder="Title"
                placeholderTextColor={t.muted}
                selectionColor={PURPLE}
                style={[styles.titleInput, {color: t.text}]}
                maxLength={200}
              />
              <View style={styles.categoryPicker}>
                {CATEGORIES.map(category => {
                  const active = draft.category === category;
                  return (
                    <Pressable key={category} onPress={() => changeDraft({category})}
                      style={[styles.filterChip, {borderColor: active ? PURPLE : t.line, backgroundColor: active ? `${PURPLE}24` : t.card}]}>
                      <Text style={{color: active ? PURPLE : t.muted, fontWeight: active ? '700' : '500'}}>{category}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                accessibilityLabel="Note content"
                value={draft.content}
                onChangeText={content => changeDraft({content})}
                placeholder="Start writing…"
                placeholderTextColor={t.muted}
                selectionColor={PURPLE}
                style={[styles.bodyInput, {color: t.text, borderColor: t.line}]}
                multiline
                textAlignVertical="top"
              />

              <View style={styles.checklistHeader}>
                <Text style={[styles.sectionTitle, {color: t.text}]}>Checklist</Text>
                <Pressable onPress={addChecklistItem} style={styles.inlineAction}>
                  <Ionicons name="add-circle-outline" size={19} color={PURPLE} />
                  <Text style={{color: PURPLE, fontWeight: '700'}}>Add item</Text>
                </Pressable>
              </View>
              {draft.checklist.map(item => (
                <View key={item.id} style={styles.checklistRow}>
                  <Pressable accessibilityRole="checkbox" accessibilityState={{checked: item.checked}}
                    accessibilityLabel={item.checked ? 'Mark item incomplete' : 'Mark item complete'}
                    onPress={() => changeDraft({checklist: draft.checklist.map(entry => entry.id === item.id ? {...entry, checked: !entry.checked} : entry)})}>
                    <Ionicons name={item.checked ? 'checkbox' : 'square-outline'} size={22} color={item.checked ? PURPLE : t.muted} />
                  </Pressable>
                  <TextInput
                    accessibilityLabel="Checklist item"
                    value={item.text}
                    onChangeText={text => changeDraft({checklist: draft.checklist.map(entry => entry.id === item.id ? {...entry, text} : entry)})}
                    placeholder="List item"
                    placeholderTextColor={t.muted}
                    selectionColor={PURPLE}
                    style={[styles.checklistInput, {color: t.text, borderColor: t.line}, item.checked && {textDecorationLine: 'line-through', color: t.muted}]}
                  />
                  <Pressable accessibilityLabel="Remove checklist item" onPress={() => changeDraft({checklist: draft.checklist.filter(entry => entry.id !== item.id)})} hitSlop={8}>
                    <Ionicons name="close" size={20} color={t.muted} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            <View style={[styles.editorFooter, {borderColor: t.line}]}>
              <Text style={[styles.footerText, {color: t.muted}]}>
                Updated {selected ? new Date(selected.updated_at).toLocaleString() : ''}
              </Text>
              <Pressable accessibilityRole="button" onPress={() => selected && deleteNote(selected)}>
                <Text style={{color: t.bad, fontWeight: '600'}}>Delete note</Text>
              </Pressable>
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
  addButton: {minHeight: 44, paddingHorizontal: 14, borderRadius: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  addButtonText: {color: '#FFFFFF', fontWeight: '700'},
  searchBox: {minHeight: 48, borderRadius: 13, borderWidth: 1, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 9},
  searchInput: {flex: 1, fontSize: 15, paddingVertical: 10},
  filterRow: {gap: 8, paddingVertical: 14},
  filterChip: {borderWidth: 1, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8},
  notesList: {gap: 12, paddingBottom: 100},
  noteCard: {borderWidth: 1, borderRadius: 16, padding: 15, gap: 10},
  noteCardHeading: {flexDirection: 'row', alignItems: 'center', gap: 12},
  noteTitle: {fontSize: 17, fontWeight: '700', flex: 1},
  noteActions: {flexDirection: 'row', alignItems: 'center', gap: 14},
  notePreview: {fontSize: 14, lineHeight: 20},
  noteMeta: {flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap'},
  categoryLabel: {overflow: 'hidden', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4, fontSize: 11, fontWeight: '700'},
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
  categoryPicker: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  bodyInput: {minHeight: 170, fontSize: 16, lineHeight: 24, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8},
  checklistHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4},
  sectionTitle: {fontSize: 16, fontWeight: '700'},
  inlineAction: {flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 5},
  checklistRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  checklistInput: {flex: 1, minHeight: 42, borderBottomWidth: StyleSheet.hairlineWidth, fontSize: 15, paddingVertical: 8},
  editorFooter: {borderTopWidth: StyleSheet.hairlineWidth, padding: 16, paddingHorizontal: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10},
  footerText: {fontSize: 11, flex: 1},
});
