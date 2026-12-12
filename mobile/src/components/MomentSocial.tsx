import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, Pressable, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {supabase} from '../lib/supabase';
import {useTheme} from './ui';

export type ReactionKey = 'heart' | 'haha' | 'wow' | 'cry' | 'angry';
type MomentReaction = {user_id: string; reaction: ReactionKey};
type MomentComment = {id: string; author_id: string | null; author_name?: string; body: string; created_at: string};
export type MomentReactionSummary = {key: ReactionKey; emoji: string; count: number};
export const MOMENT_REACTIONS: {key: ReactionKey; label: string; emoji: string}[] = [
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

export async function toggleMomentReaction(momentId: string, viewerId: string, reaction: ReactionKey) {
  const {data: currentReaction, error: currentError} = await supabase.from('moment_reactions')
    .select('reaction')
    .eq('moment_id', momentId)
    .eq('user_id', viewerId)
    .maybeSingle();
  if (currentError) throw currentError;
  const current = currentReaction as Pick<MomentReaction, 'reaction'> | null;
  const result = current?.reaction === reaction
    ? await supabase.from('moment_reactions').delete().eq('moment_id', momentId).eq('user_id', viewerId)
    : await supabase.from('moment_reactions').upsert(
      {moment_id: momentId, user_id: viewerId, reaction},
      {onConflict: 'moment_id,user_id'},
    );
  if (result.error) throw result.error;
}

type Props = {
  momentId: string;
  viewerId: string;
  ownerId: string;
  postedBy: string | null;
  caption: string;
  onReactionSummary: (summary: MomentReactionSummary[]) => void;
  onPosterName: (name: string) => void;
};

export default function MomentSocial({
  momentId,
  viewerId,
  ownerId,
  postedBy,
  caption,
  onReactionSummary,
  onPosterName,
}: Props) {
  const t = useTheme();
  const [comments, setComments] = useState<MomentComment[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
    const nextComments = ((commentResult.data ?? []) as MomentComment[]).reverse();
    const memberIds = [...new Set([
      postedBy,
      ...nextComments.map(comment => comment.author_id),
    ].filter((memberId): memberId is string => Boolean(memberId)))];
    const {data: memberNames, error: nameError} = memberIds.length
      ? await supabase.rpc('list_moment_member_names', {
        p_owner_id: ownerId,
        p_member_ids: memberIds,
      })
      : {data: [], error: null};
    if (nameError) throw nameError;
    const names = new Map<string, string>(
      (memberNames ?? []).map((member: {member_id: string; display_name: string}): [string, string] => [
        member.member_id,
        member.display_name,
      ]),
    );
    setComments(nextComments.map(comment => ({
      ...comment,
      author_name: names.get(comment.author_id ?? '') ?? '',
    })));
    const nextReactions = (reactionResult.data ?? []) as MomentReaction[];
    const reactionCounts = new Map<ReactionKey, number>();
    nextReactions.forEach(item => reactionCounts.set(item.reaction, (reactionCounts.get(item.reaction) ?? 0) + 1));
    onReactionSummary(MOMENT_REACTIONS
      .map(item => ({key: item.key, emoji: item.emoji, count: reactionCounts.get(item.key) ?? 0}))
      .filter(item => item.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3));
    onPosterName(authorLabel(postedBy, viewerId, ownerId, names.get(postedBy ?? '') ?? ''));
  }, [momentId, onPosterName, onReactionSummary, ownerId, postedBy, viewerId]);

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
      {caption.trim() ? <Text style={{color: '#FFFFFF', fontSize: 13}}>{caption}</Text> : null}
      {loading ? <ActivityIndicator size="small" color="#FFFFFF" /> : comments.slice(-4).map(comment => (
        <Text key={comment.id} numberOfLines={2} style={{color: '#FFFFFF', fontSize: 12}}>
          <Text style={{fontWeight: '700'}}>{authorLabel(comment.author_id, viewerId, ownerId, comment.author_name)}: </Text>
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
