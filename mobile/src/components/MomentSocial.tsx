import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, Pressable, ScrollView, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {supabase} from '../lib/supabase';
import {useTheme} from './ui';

type ReactionKey = 'heart' | 'haha' | 'wow' | 'cry' | 'angry';
type MomentReaction = {user_id: string; reaction: ReactionKey};
type MomentComment = {id: string; author_id: string | null; body: string; created_at: string};

const REACTIONS: {key: ReactionKey; label: string; emoji: string}[] = [
  {key: 'heart', label: 'Heart', emoji: '❤️'},
  {key: 'haha', label: 'Haha', emoji: '😂'},
  {key: 'wow', label: 'Wow', emoji: '😮'},
  {key: 'cry', label: 'Cry', emoji: '😢'},
  {key: 'angry', label: 'Angry', emoji: '😡'},
];

function authorLabel(authorId: string | null, viewerId: string, ownerId: string, displayName = '') {
  if (displayName.trim()) return displayName.trim();
  if (!authorId) return 'Former member';
  if (authorId === viewerId) return 'You';
  if (authorId === ownerId) return 'Workspace owner';
  return 'Household member';
}

export default function MomentSocial({
  momentId,
  viewerId,
  ownerId,
  postedBy,
  caption,
}: {
  momentId: string;
  viewerId: string;
  ownerId: string;
  postedBy: string | null;
  caption: string;
}) {
  const t = useTheme();
  const [comments, setComments] = useState<MomentComment[]>([]);
  const [reactions, setReactions] = useState<MomentReaction[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [postedByName, setPostedByName] = useState<{authorId: string; name: string} | null>(null);
  const poster = authorLabel(
    postedBy,
    viewerId,
    ownerId,
    postedByName?.authorId === postedBy ? postedByName.name : '',
  );

  const refresh = useCallback(async () => {
    const [commentResult, reactionResult] = await Promise.all([
      supabase.from('moment_comments')
        .select('id,author_id,body,created_at')
        .eq('moment_id', momentId)
        .order('created_at', {ascending: false})
        .limit(100),
      supabase.from('moment_reactions')
        .select('user_id,reaction')
        .eq('moment_id', momentId),
    ]);
    if (commentResult.error) throw commentResult.error;
    if (reactionResult.error) throw reactionResult.error;
    setComments(((commentResult.data ?? []) as MomentComment[]).reverse());
    setReactions((reactionResult.data ?? []) as MomentReaction[]);
  }, [momentId]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void refresh().catch(loadError => {
        if (active) setError(`Could not load moment activity: ${loadError instanceof Error ? loadError.message : String(loadError)}`);
      }).finally(() => {
        if (active) setLoading(false);
      });
    }, 0);

    const channel = supabase.channel(`moment-social:${momentId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'moment_comments',
        filter: `moment_id=eq.${momentId}`,
      }, () => { void refresh().catch(loadError => setError(loadError instanceof Error ? loadError.message : String(loadError))); })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'moment_reactions',
        filter: `moment_id=eq.${momentId}`,
      }, () => { void refresh().catch(loadError => setError(loadError instanceof Error ? loadError.message : String(loadError))); })
      .subscribe();
    return () => {
      active = false;
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [momentId, refresh]);

  useEffect(() => {
    let active = true;
    if (!postedBy) return () => { active = false; };
    void (async () => {
      const {data, error: nameError} = await supabase.rpc('list_moment_author_names', {
        p_owner_id: ownerId,
        p_member_ids: [postedBy],
      });
      if (nameError) throw nameError;
      const author = (data ?? []).find((item: {member_id: string; display_name: string}) => item.member_id === postedBy);
      if (active) setPostedByName({authorId: postedBy, name: author?.display_name.trim() ?? ''});
    })().catch(nameError => {
      if (active) setError(`Could not load the poster name: ${nameError instanceof Error ? nameError.message : String(nameError)}`);
    });
    return () => { active = false; };
  }, [ownerId, postedBy]);

  const toggleReaction = async (reaction: ReactionKey) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const current = reactions.find(item => item.user_id === viewerId);
      const result = current?.reaction === reaction
        ? await supabase.from('moment_reactions').delete().eq('moment_id', momentId).eq('user_id', viewerId)
        : await supabase.from('moment_reactions').upsert(
          {moment_id: momentId, user_id: viewerId, reaction},
          {onConflict: 'moment_id,user_id'},
        );
      if (result.error) throw result.error;
      await refresh();
    } catch (actionError) {
      setError(`Could not save your reaction: ${actionError instanceof Error ? actionError.message : String(actionError)}`);
    } finally {
      setBusy(false);
    }
  };

  const sendComment = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setError('');
    try {
      const {error: insertError} = await supabase.from('moment_comments').insert({
        moment_id: momentId,
        author_id: viewerId,
        body,
      });
      if (insertError) throw insertError;
      setDraft('');
      await refresh();
    } catch (actionError) {
      setError(`Could not post your comment: ${actionError instanceof Error ? actionError.message : String(actionError)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{gap: 8}}>
      <Text style={{color: '#FFFFFF', fontSize: 12, fontWeight: '700'}}>Posted by {poster}</Text>
      {caption.trim() ? <Text style={{color: '#FFFFFF', fontSize: 13}}>{caption}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap: 7}}>
        {REACTIONS.map(item => {
          const count = reactions.filter(reaction => reaction.reaction === item.key).length;
          const selected = reactions.some(reaction => reaction.user_id === viewerId && reaction.reaction === item.key);
          return (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              accessibilityLabel={`${item.label} reaction${count ? `, ${count}` : ''}`}
              disabled={busy}
              onPress={() => void toggleReaction(item.key)}
              style={{
                minHeight: 34,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                borderRadius: 18,
                borderWidth: 1,
                borderColor: selected ? t.accent : '#FFFFFF55',
                backgroundColor: selected ? `${t.accent}55` : '#00000044',
              }}
            >
              <Text style={{fontSize: 15}}>{item.emoji}</Text>
              <Text style={{color: '#FFFFFF', fontSize: 11}}>{count || ''}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {loading ? <ActivityIndicator size="small" color="#FFFFFF" /> : comments.slice(-4).map(comment => (
        <Text key={comment.id} numberOfLines={2} style={{color: '#FFFFFF', fontSize: 12}}>
          <Text style={{fontWeight: '700'}}>{authorLabel(comment.author_id, viewerId, ownerId)}: </Text>
          {comment.body}
        </Text>
      ))}
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Write a comment…"
          placeholderTextColor="#FFFFFF99"
          editable={!busy}
          maxLength={1000}
          returnKeyType="send"
          onSubmitEditing={() => void sendComment()}
          style={{
            flex: 1,
            minHeight: 38,
            maxHeight: 70,
            borderRadius: 19,
            borderWidth: 1,
            borderColor: '#FFFFFF66',
            paddingHorizontal: 13,
            color: '#FFFFFF',
            backgroundColor: '#00000044',
          }}
        />
        <Pressable accessibilityRole="button" accessibilityLabel="Post comment"
          disabled={busy || !draft.trim()} onPress={() => void sendComment()}>
          {busy ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Ionicons name="send" size={20} color={t.accent} />}
        </Pressable>
      </View>
      {error ? <Text style={{color: '#FFB4AB', fontSize: 11}}>{error}</Text> : null}
    </View>
  );
}
