import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Switch, Text, View} from 'react-native';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {supabase} from '../lib/supabase';
import {useWorkspace, type PrivateModule} from '../contexts/WorkspaceContext';
import {useAuth} from '../contexts/AppContext';

const MODULES: {key: PrivateModule; label: string}[] = [
  {key: 'iot', label: 'IoT devices'},
  {key: 'salary', label: 'Salary'},
  {key: 'notes', label: 'Notes and voice notes'},
  {key: 'calendar', label: 'Calendar and schedules'},
  {key: 'workouts', label: 'Workouts'},
  {key: 'moments', label: 'Moments and photos'},
  {key: 'activity', label: 'Activity and notifications'},
  {key: 'other', label: 'Other private modules'},
];

type HouseholdMember = {
  member_id: string;
  member_email: string;
  display_name: string;
  modules: PrivateModule[];
};

export function HouseholdAccess() {
  const t = useTheme();
  const {session} = useAuth();
  const userId = session?.user.id;
  const {
    workspaceOwnerId,
    workspaceName,
    isWorkspaceOwner,
    workspaces,
    loading: workspaceLoading,
    switchWorkspace,
    refreshWorkspaces,
  } = useWorkspace();
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [email, setEmail] = useState('');
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentMessage, setSentMessage] = useState('');

  const refreshMembers = useCallback(async () => {
    if (!workspaceOwnerId || !isWorkspaceOwner) {
      setMembers([]);
      return;
    }
    setLoadingMembers(true);
    try {
      const {data, error: loadError} = await supabase.rpc('list_household_access_members', {
        p_owner_id: workspaceOwnerId,
      });
      if (loadError) throw loadError;
      if (!Array.isArray(data)) throw new Error('Member list was invalid.');
      setMembers(data as HouseholdMember[]);
      setError('');
    } catch (loadError) {
      setError(`Members could not be loaded: ${err(loadError)}`);
    } finally {
      setLoadingMembers(false);
    }
  }, [workspaceOwnerId, isWorkspaceOwner]);

  useEffect(() => {
    const timer = setTimeout(() => void refreshMembers(), 0);
    return () => clearTimeout(timer);
  }, [refreshMembers]);

  useEffect(() => {
    if (!workspaceOwnerId || !isWorkspaceOwner) return undefined;
    const channel = supabase.channel(`household-members:${workspaceOwnerId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'notification_share_members',
        filter: `owner_id=eq.${workspaceOwnerId}`,
      }, () => void refreshMembers())
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'household_module_access',
        filter: `owner_id=eq.${workspaceOwnerId}`,
      }, () => void refreshMembers())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [workspaceOwnerId, isWorkspaceOwner, refreshMembers]);

  const invite = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setError('Enter the member’s email address.');
      return;
    }
    setBusy(true);
    try {
      const {error: inviteError} = await supabase.functions.invoke('household-invite', {
        body: {email: normalizedEmail},
      });
      if (inviteError) throw inviteError;
      setEmail('');
      setError('');
      setSentMessage(`Invitation sent to ${normalizedEmail}. Access starts disabled; enable modules after they join.`);
    } catch (inviteError) {
      setError(`Invitation could not be sent: ${err(inviteError)}`);
    } finally {
      setBusy(false);
    }
  };

  const setModule = async (memberId: string, module: PrivateModule, enabled: boolean) => {
    setBusy(true);
    try {
      const {error: updateError} = await supabase.rpc('set_household_module_access', {
        p_member_id: memberId,
        p_module_key: module,
        p_enabled: enabled,
      });
      if (updateError) throw updateError;
      setMembers(current => current.map(member => member.member_id !== memberId ? member : {
        ...member,
        modules: enabled
          ? [...new Set([...member.modules, module])]
          : member.modules.filter(item => item !== module),
      }));
      setError('');
      await refreshWorkspaces();
    } catch (updateError) {
      setError(`Module access could not be changed: ${err(updateError)}`);
    } finally {
      setBusy(false);
    }
  };

  const removeMember = (memberId: string) => {
    if (!workspaceOwnerId) return;
    Alert.alert('Remove member', 'They will immediately lose access to this workspace and its modules.', [
      {text: 'Cancel', style: 'cancel'},
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setBusy(true);
          void (async () => {
            try {
              const {error: removeError} = await supabase.rpc('remove_notification_share', {
                p_owner_id: workspaceOwnerId,
                p_member_id: memberId,
              });
              if (removeError) throw removeError;
              setMembers(current => current.filter(member => member.member_id !== memberId));
              setError('');
              await refreshWorkspaces();
            } catch (removeError) {
              setError(`Member could not be removed: ${err(removeError)}`);
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  const leaveWorkspace = () => {
    if (!workspaceOwnerId || !userId) return;
    Alert.alert('Leave shared workspace', 'You will lose access to this owner’s data and return to your own account workspace.', [
      {text: 'Cancel', style: 'cancel'},
      {
        text: 'Leave',
        style: 'destructive',
        onPress: () => {
          setBusy(true);
          void (async () => {
            try {
              const {error: leaveError} = await supabase.rpc('remove_notification_share', {
                p_owner_id: workspaceOwnerId,
                p_member_id: userId,
              });
              if (leaveError) throw leaveError;
              await refreshWorkspaces();
            } catch (leaveError) {
              setError(`Workspace could not be left: ${err(leaveError)}`);
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  return (
    <Card>
      <Txt>Accounts and module access</Txt>
      <Txt muted>Each person signs in with their own account. Shared module access is denied until you enable it.</Txt>
      {workspaceLoading ? <Txt muted>Loading workspaces…</Txt> : null}
      {!workspaceLoading && workspaces.length > 1 ? (
        <View style={{gap: 8}}>
          <Txt muted>Workspace: {workspaceName}</Txt>
          {workspaces.map(workspace => (
            <Button
              key={workspace.owner_id}
              label={`${workspace.owner_id === workspaceOwnerId ? '✓ ' : ''}${workspace.display_name}${workspace.is_owner ? ' (owner)' : ''}`}
              secondary
              disabled={busy || workspace.owner_id === workspaceOwnerId}
              onPress={() => void switchWorkspace(workspace.owner_id).catch(switchError => setError(err(switchError)))}
            />
          ))}
        </View>
      ) : workspaceName ? <Txt muted>Workspace: {workspaceName}</Txt> : null}

      {isWorkspaceOwner ? (
        <>
          <View style={{gap: 8}}>
            <Field value={email} onChangeText={setEmail} placeholder="Member email" editable={!busy} maxLength={320} />
            <Button label={busy ? 'Sending…' : 'Invite by email'} disabled={busy} onPress={() => void invite()} />
            {sentMessage ? <Txt muted>{sentMessage}</Txt> : null}
          </View>
          {loadingMembers ? <Txt muted>Loading members…</Txt> : null}
          {members.map(member => (
            <View key={member.member_id} style={{gap: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.line}}>
              <View style={[styles.row, {justifyContent: 'space-between'}]}>
                <View style={{flex: 1, gap: 3}}>
                  <Txt>{member.display_name}</Txt>
                  <Txt muted>{member.member_email}</Txt>
                </View>
                <Button label="Remove" secondary disabled={busy} onPress={() => removeMember(member.member_id)} />
              </View>
              {MODULES.map(module => (
                <View key={`${member.member_id}:${module.key}`} style={[styles.row, {justifyContent: 'space-between'}]}>
                  <Txt muted>{module.label}</Txt>
                  <Switch
                    value={member.modules.includes(module.key)}
                    onValueChange={enabled => void setModule(member.member_id, module.key, enabled)}
                    disabled={busy}
                    trackColor={{true: t.accent}}
                  />
                </View>
              ))}
            </View>
          ))}
          {!loadingMembers && !members.length ? <Txt muted>No members have joined yet.</Txt> : null}
        </>
      ) : workspaceOwnerId ? (
        <Button label={busy ? 'Leaving…' : 'Leave shared workspace'} secondary disabled={busy} onPress={leaveWorkspace} />
      ) : null}
      {error ? <Text style={{color: t.bad, fontSize: 12}}>{error}</Text> : null}
    </Card>
  );
}
