import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Share, Switch, Text, View} from 'react-native';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {supabase} from '../lib/supabase';

type ShareMembership = {
  owner_id: string;
  member_id: string;
  shared_notifications_enabled: boolean;
  joined_at: string;
};

export function NotificationSharing({userId}: {userId: string}) {
  const t = useTheme();
  const [memberships, setMemberships] = useState<ShareMembership[]>([]);
  const [inviteCode, setInviteCode] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [receiveWhenJoining, setReceiveWhenJoining] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [owned, joined] = await Promise.all([
        supabase.from('notification_share_members')
          .select('owner_id,member_id,shared_notifications_enabled,joined_at')
          .eq('owner_id', userId),
        supabase.from('notification_share_members')
          .select('owner_id,member_id,shared_notifications_enabled,joined_at')
          .eq('member_id', userId),
      ]);
      if (owned.error) throw owned.error;
      if (joined.error) throw joined.error;
      setMemberships([...(owned.data ?? []), ...(joined.data ?? [])] as ShareMembership[]);
      setError('');
    } catch (loadError) {
      setError(`Household notification settings could not be loaded: ${err(loadError)}`);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [refresh]);

  const createInvite = async () => {
    setBusy(true);
    try {
      const {data, error: inviteError} = await supabase.rpc('create_notification_share_invite');
      if (inviteError) throw inviteError;
      if (typeof data !== 'string' || !/^[0-9a-f]{32}$/i.test(data)) {
        throw new Error('The server returned an invalid invite code.');
      }
      setInviteCode(data);
      setError('');
    } catch (inviteError) {
      setError(`Invite code could not be created: ${err(inviteError)}`);
    } finally {
      setBusy(false);
    }
  };

  const shareInvite = async () => {
    try {
      await Share.share({
        message: `Join my SmartRoom household notifications with this code: ${inviteCode}. The code expires in 24 hours.`,
      });
    } catch (shareError) {
      setError(`Invite code could not be shared: ${err(shareError)}`);
    }
  };

  const acceptInvite = async () => {
    const code = joinCode.trim();
    if (!/^[0-9a-f]{32}$/i.test(code)) {
      setError('Enter the 32-character invite code.');
      return;
    }
    setBusy(true);
    try {
      const {error: acceptError} = await supabase.rpc('accept_notification_share_invite', {
        p_code: code,
        p_receive_notifications: receiveWhenJoining,
      });
      if (acceptError) throw acceptError;
      setJoinCode('');
      setReceiveWhenJoining(false);
      await refresh();
    } catch (acceptError) {
      setError(`Household invite could not be accepted: ${err(acceptError)}`);
    } finally {
      setBusy(false);
    }
  };

  const updateOptIn = async (ownerId: string, enabled: boolean) => {
    setBusy(true);
    try {
      const {error: updateError} = await supabase.rpc('set_shared_notifications_enabled', {
        p_owner_id: ownerId,
        p_enabled: enabled,
      });
      if (updateError) throw updateError;
      setMemberships(current => current.map(item => item.owner_id === ownerId && item.member_id === userId
        ? {...item, shared_notifications_enabled: enabled}
        : item));
      setError('');
    } catch (updateError) {
      setError(`Notification sharing could not be updated: ${err(updateError)}`);
    } finally {
      setBusy(false);
    }
  };

  const removeMember = async (ownerId: string, memberId: string) => {
    setBusy(true);
    try {
      const {error: removeError} = await supabase.rpc('remove_notification_share', {
        p_owner_id: ownerId,
        p_member_id: memberId,
      });
      if (removeError) throw removeError;
      setMemberships(current => current.filter(item => !(item.owner_id === ownerId && item.member_id === memberId)));
      setError('');
    } catch (removeError) {
      setError(`Household member could not be removed: ${err(removeError)}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = (ownerId: string, memberId: string, leaving = false) => {
    Alert.alert(
      leaving ? 'Leave household' : 'Remove household member',
      leaving ? 'You will stop receiving this household’s notifications.' : 'This member will stop receiving your household notifications.',
      [
        {text: 'Cancel', style: 'cancel'},
        {text: leaving ? 'Leave' : 'Remove', style: 'destructive', onPress: () => void removeMember(ownerId, memberId)},
      ],
    );
  };

  const ownedMemberships = memberships.filter(item => item.owner_id === userId);
  const joinedMemberships = memberships.filter(item => item.member_id === userId);

  return (
    <Card>
      <Txt>Household notifications</Txt>
      <Txt muted>Invite people by code. They only receive notifications after opting in; this does not give access to your account data.</Txt>
      {ownedMemberships.map(item => (
        <View key={`${item.owner_id}:${item.member_id}`} style={[styles.row, {justifyContent: 'space-between'}]}>
          <View style={{flex: 1, gap: 3}}>
            <Txt>Member {item.member_id.slice(0, 8)}</Txt>
            <Txt muted>{item.shared_notifications_enabled ? 'Opted in to all notifications' : 'Not opted in'}</Txt>
          </View>
          <Button label="Remove" secondary disabled={busy} onPress={() => confirmRemove(item.owner_id, item.member_id)} />
        </View>
      ))}
      {joinedMemberships.map(item => (
        <View key={`${item.owner_id}:${item.member_id}`} style={{gap: 8}}>
          <View style={[styles.row, {justifyContent: 'space-between'}]}>
            <View style={{flex: 1, gap: 3}}>
              <Txt>Household {item.owner_id.slice(0, 8)}</Txt>
              <Txt muted>All notification types may include attendance and salary details.</Txt>
            </View>
            <Switch
              value={item.shared_notifications_enabled}
              onValueChange={enabled => void updateOptIn(item.owner_id, enabled)}
              disabled={busy}
              trackColor={{true: t.accent}}
            />
          </View>
          <Button label="Leave household" secondary disabled={busy}
            onPress={() => confirmRemove(item.owner_id, item.member_id, true)} />
        </View>
      ))}
      <View style={{gap: 8}}>
        <Button label={busy ? 'Creating…' : 'Create invite code'} disabled={busy} onPress={() => void createInvite()} />
        {inviteCode ? (
          <>
            <Text selectable style={{color: t.text, fontSize: 16, fontWeight: '700', letterSpacing: 1}}>
              {inviteCode}
            </Text>
            <Button label="Share invite code" secondary disabled={busy} onPress={() => void shareInvite()} />
          </>
        ) : null}
      </View>
      <View style={{gap: 8}}>
        <Field value={joinCode} onChangeText={setJoinCode} placeholder="Household invite code" maxLength={32} editable={!busy} />
        <View style={styles.row}>
          <Switch
            value={receiveWhenJoining}
            onValueChange={setReceiveWhenJoining}
            disabled={busy}
            trackColor={{true: t.accent}}
          />
          <Txt muted>Opt in to all notifications, including attendance and salary.</Txt>
        </View>
        <Button label={busy ? 'Joining…' : 'Join household'} secondary disabled={busy} onPress={() => void acceptInvite()} />
      </View>
      {loading ? <Txt muted>Loading household notification settings…</Txt> : null}
      {error ? <Text style={{color: t.bad, fontSize: 12}}>{error}</Text> : null}
    </Card>
  );
}
