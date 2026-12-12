import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Modal, Pressable, ScrollView, Switch, Text, View} from 'react-native';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {supabase} from '../lib/supabase';
import {useWorkspace, type PrivateModule} from '../contexts/WorkspaceContext';
import {useAuth} from '../contexts/AppContext';
import {functionErrorMessage} from '../lib/functionErrorMessage';

const MODULES: {key: PrivateModule; label: string}[] = [
  {key: 'iot', label: 'IoT devices'},
  {key: 'salary', label: 'Salary'},
  {key: 'other', label: 'Other private modules'},
];

type HouseholdMember = {
  member_id: string;
  member_email: string;
  display_name: string;
  modules: PrivateModule[];
};

type RegistrationRequest = {
  id: string;
  email: string;
  status: 'pending' | 'processing';
  created_at: string;
  account_id: string | null;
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
  const [requestInbox, setRequestInbox] = useState<{
    ownerId: string;
    isApprover: boolean;
    requests: RegistrationRequest[];
  } | null>(null);
  const [requestErrorState, setRequestErrorState] = useState<{ownerId: string; error: string} | null>(null);
  const [requestLoadingOwnerId, setRequestLoadingOwnerId] = useState<string | null>(null);
  const [reviewingRequestId, setReviewingRequestId] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [newAccountEmail, setNewAccountEmail] = useState('');
  const [newAccountPassword, setNewAccountPassword] = useState('');
  const [newAccountModules, setNewAccountModules] = useState<PrivateModule[]>([]);
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [inviteFormVisible, setInviteFormVisible] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentMessage, setSentMessage] = useState('');
  const [accountMessage, setAccountMessage] = useState('');
  const [editingMemberId, setEditingMemberId] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const currentRequestInbox = requestInbox?.ownerId === workspaceOwnerId ? requestInbox : null;
  const currentRequestError = requestErrorState?.ownerId === workspaceOwnerId ? requestErrorState.error : '';
  const loadingRequests = requestLoadingOwnerId === workspaceOwnerId;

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
      setError(`Invitation could not be sent: ${await functionErrorMessage(inviteError, 'household-invite')}`);
    } finally {
      setBusy(false);
    }
  };

  const invokeAccountAdmin = async (body: Record<string, unknown>) => {
    const {data, error: requestError} = await supabase.functions.invoke('household-account-admin', {body});
    if (requestError) {
      throw new Error(await functionErrorMessage(requestError, 'household-account-admin'));
    }
    return data;
  };

  const refreshRegistrationRequests = useCallback(async () => {
    if (!workspaceOwnerId || !isWorkspaceOwner) return;
    setRequestLoadingOwnerId(workspaceOwnerId);
    setRequestErrorState(null);
    try {
      const {data, error: requestError} = await supabase.functions.invoke('account-registration', {
        body: {action: 'list'},
      });
      if (requestError) {
        throw new Error(await functionErrorMessage(requestError, 'account-registration'));
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Registration request response was invalid.');
      }
      const result = data as {isApprover?: unknown; requests?: unknown};
      if (result.isApprover !== true) {
        setRequestInbox({ownerId: workspaceOwnerId, isApprover: false, requests: []});
        return;
      }
      if (!Array.isArray(result.requests) || result.requests.some(item => (
        !item
        || typeof item !== 'object'
        || typeof (item as RegistrationRequest).id !== 'string'
        || typeof (item as RegistrationRequest).email !== 'string'
        || !['pending', 'processing'].includes((item as RegistrationRequest).status)
        || typeof (item as RegistrationRequest).created_at !== 'string'
      ))) {
        throw new Error('Registration request list was invalid.');
      }
      setRequestInbox({
        ownerId: workspaceOwnerId,
        isApprover: true,
        requests: result.requests as RegistrationRequest[],
      });
    } catch (loadError) {
      setRequestErrorState({
        ownerId: workspaceOwnerId,
        error: `Registration requests could not be loaded: ${err(loadError)}`,
      });
    } finally {
      setRequestLoadingOwnerId(current => current === workspaceOwnerId ? null : current);
    }
  }, [workspaceOwnerId, isWorkspaceOwner]);

  useEffect(() => {
    if (!workspaceOwnerId || !isWorkspaceOwner) return undefined;
    const timer = setTimeout(() => void refreshRegistrationRequests(), 0);
    const interval = setInterval(() => void refreshRegistrationRequests(), 30_000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [workspaceOwnerId, isWorkspaceOwner, refreshRegistrationRequests]);

  const invokeRegistrationAdmin = async (body: Record<string, unknown>) => {
    const {data, error: requestError} = await supabase.functions.invoke('account-registration', {body});
    if (requestError) {
      throw new Error(await functionErrorMessage(requestError, 'account-registration'));
    }
    return data;
  };

  const reviewRegistrationRequest = async (registration: RegistrationRequest, decision: 'approve' | 'decline') => {
    setReviewingRequestId(registration.id);
    setError('');
    try {
      await invokeRegistrationAdmin({action: decision, requestId: registration.id});
      setAccountMessage(decision === 'approve'
        ? `Approved ${registration.email}; the temporary password was emailed.`
        : `Declined ${registration.email}; the notice was emailed.`);
      await Promise.all([
        refreshRegistrationRequests(),
        decision === 'approve' ? refreshMembers() : Promise.resolve(),
      ]);
    } catch (reviewError) {
      await refreshRegistrationRequests();
      setRequestErrorState({
        ownerId: workspaceOwnerId ?? '',
        error: `Request could not be ${decision === 'approve' ? 'approved' : 'declined'}: ${err(reviewError)}`,
      });
    } finally {
      setReviewingRequestId(null);
    }
  };

  const confirmReviewRequest = (registration: RegistrationRequest, decision: 'approve' | 'decline') => {
    const title = decision === 'approve' ? 'Approve registration?' : 'Decline registration?';
    const message = decision === 'approve'
      ? `Create an account for ${registration.email} and email a temporary password?`
      : `Email ${registration.email} that registration was declined with this note: “Please be friend with the developer first.”`;
    Alert.alert(title, message, [
      {text: 'Cancel', style: 'cancel'},
      {
        text: decision === 'approve' ? 'Approve' : 'Decline',
        style: decision === 'decline' ? 'destructive' : 'default',
        onPress: () => void reviewRegistrationRequest(registration, decision),
      },
    ]);
  };

  const createMemberAccount = async () => {
    const normalizedEmail = newAccountEmail.trim().toLowerCase();
    if (!normalizedEmail) {
      setError('Enter the new account’s email address.');
      return;
    }
    if (newAccountPassword.length < 6) {
      setError('Use a password with at least 6 characters.');
      return;
    }
    setBusy(true);
    try {
      await invokeAccountAdmin({
        action: 'create',
        email: normalizedEmail,
        password: newAccountPassword,
        modules: newAccountModules,
      });
      setNewAccountEmail('');
      setNewAccountPassword('');
      setNewAccountModules([]);
      setCreateModalVisible(false);
      setError('');
      setAccountMessage(`Account created for ${normalizedEmail}. Its email is confirmed and no email was sent. Share the password securely with the member.`);
      await refreshMembers();
    } catch (createError) {
      const detail = err(createError);
      setError(/valid member account id is required/i.test(detail)
        ? 'The deployed household-account-admin function is outdated. Deploy the latest function to the Supabase project configured in the app, then retry.'
        : `Account could not be created: ${detail}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmCreateMemberAccount = () => {
    if (!newAccountEmail.trim()) {
      setError('Enter the new account’s email address.');
      return;
    }
    if (newAccountPassword.length < 6) {
      setError('Use a password with at least 6 characters.');
      return;
    }
    Alert.alert(
      'Create account without email verification?',
      'The account will be marked as email-confirmed, and Supabase will not send an email. Only do this if you have verified the address yourself.',
      [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Create account', onPress: () => void createMemberAccount()},
      ],
    );
  };

  const setInitialModuleAccess = (module: PrivateModule, enabled: boolean) => {
    setNewAccountModules(current => enabled
      ? [...new Set([...current, module])]
      : current.filter(item => item !== module));
  };

  const beginEditMember = (member: HouseholdMember) => {
    setEditingMemberId(member.member_id);
    setEditEmail(member.member_email);
    setEditDisplayName(member.display_name);
    setError('');
  };

  const saveMemberAccount = async (memberId: string) => {
    setBusy(true);
    try {
      await invokeAccountAdmin({
        action: 'update',
        memberId,
        email: editEmail,
        displayName: editDisplayName,
      });
      setMembers(current => current.map(member => member.member_id === memberId
        ? {...member, member_email: editEmail.trim().toLowerCase(), display_name: editDisplayName.trim()}
        : member));
      setEditingMemberId('');
      setError('');
      setAccountMessage('Account details updated. Supabase may ask the member to confirm an email change.');
      await refreshMembers();
    } catch (updateError) {
      setError(`Account could not be updated: ${err(updateError)}`);
    } finally {
      setBusy(false);
    }
  };

  const sendPasswordReset = async (member: HouseholdMember) => {
    setBusy(true);
    try {
      await invokeAccountAdmin({action: 'reset-password', memberId: member.member_id});
      setAccountMessage(`Password reset code sent to ${member.member_email}.`);
      setError('');
    } catch (resetError) {
      setError(`Password reset could not be sent: ${err(resetError)}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmPasswordReset = (member: HouseholdMember) => {
    Alert.alert(
      'Send password reset code',
      `Send a 6-digit code to ${member.member_email}? They can enter it from sign-in using “I have a reset code.”`,
      [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Send code', onPress: () => void sendPasswordReset(member)},
      ],
    );
  };

  const deleteAccount = async (member: HouseholdMember) => {
    setBusy(true);
    try {
      await invokeAccountAdmin({action: 'delete', memberId: member.member_id});
      setMembers(current => current.filter(item => item.member_id !== member.member_id));
      setSelectedMemberId(null);
      setEditingMemberId('');
      setError('');
      setAccountMessage(`${member.member_email}'s account and associated SmartRoom data were permanently deleted.`);
      try {
        await refreshWorkspaces();
      } catch (refreshError) {
        setError(`Account deleted, but workspaces could not be refreshed: ${err(refreshError)}`);
      }
    } catch (deleteError) {
      setError(`Account could not be deleted: ${err(deleteError)}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteAccount = (member: HouseholdMember) => {
    Alert.alert(
      'Permanently delete account',
      `This permanently deletes ${member.member_email}'s Supabase login and associated SmartRoom data, including access to every household. This cannot be undone.`,
      [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Delete account', style: 'destructive', onPress: () => void deleteAccount(member)},
      ],
    );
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
              setSelectedMemberId(null);
              setEditingMemberId('');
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

  const selectedMember = members.find(member => member.member_id === selectedMemberId) ?? null;

  return (
    <>
      <Card>
        <Txt>Accounts and module access</Txt>
        <Txt muted>
          Notes, Calendar, Workouts, Moments, and Activity are enabled automatically. You control access to IoT devices, Salary, and Other private modules. Account deletion permanently removes the login and associated SmartRoom data across households.
        </Txt>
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
            <View style={[styles.row, {flexWrap: 'wrap'}]}>
              <Button label="New account" disabled={busy} onPress={() => {
                setError('');
                setCreateModalVisible(true);
              }} />
              <Button
                label={inviteFormVisible ? 'Close invite' : 'Invite by email'}
                secondary
                disabled={busy}
                onPress={() => setInviteFormVisible(value => !value)}
              />
            </View>
            {inviteFormVisible ? (
              <View style={{gap: 8}}>
                <Field value={email} onChangeText={setEmail} placeholder="Member email" editable={!busy} maxLength={320} />
                <Button label={busy ? 'Sending…' : 'Send invitation'} disabled={busy} onPress={() => void invite()} />
              </View>
            ) : null}
            {sentMessage ? <Txt muted>{sentMessage}</Txt> : null}
            {loadingMembers ? <Txt muted>Loading accounts…</Txt> : null}
            {accountMessage ? <Txt muted>{accountMessage}</Txt> : null}
            {currentRequestInbox?.isApprover ? (
              <View style={{gap: 8, borderTopWidth: 1, borderTopColor: t.line, paddingTop: 10}}>
                <View style={[styles.row, {justifyContent: 'space-between'}]}>
                  <Txt>Registration requests</Txt>
                  <Button
                    label={loadingRequests ? 'Refreshing…' : 'Refresh'}
                    secondary
                    disabled={loadingRequests || busy}
                    onPress={() => void refreshRegistrationRequests()}
                  />
                </View>
                {currentRequestError ? <Text style={{color: t.bad, fontSize: 12}}>{currentRequestError}</Text> : null}
                {currentRequestInbox.requests.map(registration => (
                  <View
                    key={registration.id}
                    style={{gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: t.line}}
                  >
                    <Text numberOfLines={1} ellipsizeMode="tail" style={{color: t.text, fontSize: 14}}>
                      {registration.email}
                    </Text>
                    {registration.status === 'processing' ? (
                      <Txt muted>
                        {registration.account_id
                          ? 'Account created; verify delivery before retrying.'
                          : 'Processing; refresh before retrying.'}
                      </Txt>
                    ) : (
                      <View style={[styles.row, {flexWrap: 'wrap'}]}>
                        <Button
                          label={reviewingRequestId === registration.id ? 'Please wait…' : 'Approve'}
                          disabled={busy || reviewingRequestId !== null}
                          onPress={() => confirmReviewRequest(registration, 'approve')}
                        />
                        <Button
                          label={reviewingRequestId === registration.id ? 'Please wait…' : 'Decline'}
                          secondary
                          disabled={busy || reviewingRequestId !== null}
                          onPress={() => confirmReviewRequest(registration, 'decline')}
                        />
                      </View>
                    )}
                  </View>
                ))}
                {!loadingRequests && currentRequestInbox.requests.length === 0
                  ? <Txt muted>No pending registration requests.</Txt>
                  : null}
              </View>
            ) : loadingRequests && !currentRequestInbox ? (
              <Txt muted>Checking registration requests…</Txt>
            ) : null}
            {currentRequestError && !currentRequestInbox?.isApprover
              ? <Text style={{color: t.bad, fontSize: 12}}>{currentRequestError}</Text>
              : null}
            {members.map(member => (
              <Pressable
                key={member.member_id}
                accessibilityRole="button"
                accessibilityLabel={`Account: ${member.display_name}, ${member.member_email}`}
                onPress={() => {
                  setError('');
                  setSelectedMemberId(member.member_id);
                }}
                style={{gap: 4, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.line}}
              >
                <Text numberOfLines={1} ellipsizeMode="tail" style={{color: t.text, fontSize: 15, fontWeight: '600'}}>
                  {member.display_name}
                </Text>
                <Text numberOfLines={1} ellipsizeMode="tail" style={{color: t.muted, fontSize: 13}}>
                  {member.member_email}
                </Text>
              </Pressable>
            ))}
            {!loadingMembers && !members.length ? <Txt muted>No accounts have joined yet.</Txt> : null}
          </>
        ) : workspaceOwnerId ? (
          <Button label={busy ? 'Leaving…' : 'Leave shared workspace'} secondary disabled={busy} onPress={leaveWorkspace} />
        ) : null}
        {error ? <Text style={{color: t.bad, fontSize: 12}}>{error}</Text> : null}
      </Card>

      <Modal
        visible={createModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setCreateModalVisible(false);
          setNewAccountPassword('');
        }}
      >
        <View style={{flex: 1, justifyContent: 'center', padding: 18, backgroundColor: 'rgba(0,0,0,0.55)'}}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close new account form"
            onPress={() => {
              setCreateModalVisible(false);
              setNewAccountPassword('');
            }}
            style={{position: 'absolute', top: 0, right: 0, bottom: 0, left: 0}}
          />
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{maxHeight: '90%'}}
            contentContainerStyle={{paddingVertical: 4}}
          >
            <Card>
              <Txt>Create a new account</Txt>
              <Txt muted>
                No email is sent. You confirm the address and set the initial password. Notes, Calendar, Workouts, Moments, and Activity are enabled automatically.
              </Txt>
              <Field
                value={newAccountEmail}
                onChangeText={setNewAccountEmail}
                placeholder="Email"
                maxLength={320}
                editable={!busy}
              />
              <Field
                value={newAccountPassword}
                onChangeText={setNewAccountPassword}
                placeholder="Initial password (at least 6 characters)"
                secure
                maxLength={128}
                editable={!busy}
              />
              <Txt muted>Optional restricted module access</Txt>
              {MODULES.map(module => (
                <View key={`new:${module.key}`} style={[styles.row, {justifyContent: 'space-between'}]}>
                  <Txt muted>{module.label}</Txt>
                  <Switch
                    value={newAccountModules.includes(module.key)}
                    onValueChange={enabled => setInitialModuleAccess(module.key, enabled)}
                    disabled={busy}
                    trackColor={{true: t.accent}}
                  />
                </View>
              ))}
              {error ? <Text style={{color: t.bad, fontSize: 12}}>{error}</Text> : null}
              <Button
                label={busy ? 'Creating…' : 'Create account'}
                disabled={busy}
                onPress={confirmCreateMemberAccount}
              />
              <Button
                label="Cancel"
                secondary
                disabled={busy}
                onPress={() => {
                  setCreateModalVisible(false);
                  setNewAccountPassword('');
                }}
              />
            </Card>
          </ScrollView>
        </View>
      </Modal>

      <Modal
        visible={Boolean(selectedMember)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setSelectedMemberId(null);
          setEditingMemberId('');
        }}
      >
        <View style={{flex: 1, justifyContent: 'center', padding: 18, backgroundColor: 'rgba(0,0,0,0.55)'}}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close account details"
            onPress={() => {
              setSelectedMemberId(null);
              setEditingMemberId('');
            }}
            style={{position: 'absolute', top: 0, right: 0, bottom: 0, left: 0}}
          />
          {selectedMember ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={{maxHeight: '90%'}}
              contentContainerStyle={{paddingVertical: 4}}
            >
              <Card>
                {editingMemberId === selectedMember.member_id ? (
                  <>
                    <Txt>Edit account</Txt>
                    <Field
                      value={editDisplayName}
                      onChangeText={setEditDisplayName}
                      placeholder="Display name"
                      maxLength={80}
                      editable={!busy}
                    />
                    <Field
                      value={editEmail}
                      onChangeText={setEditEmail}
                      placeholder="Account email"
                      maxLength={320}
                      editable={!busy}
                    />
                    <View style={[styles.row, {flexWrap: 'wrap', justifyContent: 'flex-end'}]}>
                      <Button label="Cancel" secondary disabled={busy} onPress={() => setEditingMemberId('')} />
                      <Button
                        label={busy ? 'Saving…' : 'Save account'}
                        disabled={busy}
                        onPress={() => void saveMemberAccount(selectedMember.member_id)}
                      />
                    </View>
                  </>
                ) : (
                  <>
                    <Txt big>{selectedMember.display_name}</Txt>
                    <Text selectable style={{color: t.text}}>{selectedMember.member_email}</Text>
                    <Text selectable style={{color: t.muted, fontSize: 11}}>Account ID: {selectedMember.member_id}</Text>
                    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>
                      <Button label="Edit account" secondary disabled={busy} onPress={() => beginEditMember(selectedMember)} />
                      <Button label="Reset password" secondary disabled={busy} onPress={() => confirmPasswordReset(selectedMember)} />
                      <Button label="Remove access" secondary disabled={busy} onPress={() => removeMember(selectedMember.member_id)} />
                      <Button label="Delete account" secondary disabled={busy} onPress={() => confirmDeleteAccount(selectedMember)} />
                    </View>
                  </>
                )}
                <Txt muted>Restricted module access</Txt>
                {MODULES.map(module => (
                  <View key={`${selectedMember.member_id}:${module.key}`} style={[styles.row, {justifyContent: 'space-between'}]}>
                    <Txt muted>{module.label}</Txt>
                    <Switch
                      value={selectedMember.modules.includes(module.key)}
                      onValueChange={enabled => void setModule(selectedMember.member_id, module.key, enabled)}
                      disabled={busy}
                      trackColor={{true: t.accent}}
                    />
                  </View>
                ))}
                {error ? <Text style={{color: t.bad, fontSize: 12}}>{error}</Text> : null}
                <Button
                  label="Close"
                  secondary
                  disabled={busy}
                  onPress={() => {
                    setSelectedMemberId(null);
                    setEditingMemberId('');
                  }}
                />
              </Card>
            </ScrollView>
          ) : null}
        </View>
      </Modal>
    </>
  );
}
