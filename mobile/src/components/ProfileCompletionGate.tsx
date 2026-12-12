import React, {useEffect, useState} from 'react';
import {Pressable, ScrollView, Text, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {supabase} from '../lib/supabase';
import {isCompleteProfile, isValidBirthday, PROFILE_GENDERS, type ProfileDetails, type ProfileGender} from '../lib/profile';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {StartupSkeleton} from './Screen';

type Props = {children: React.ReactNode};
type ProfileStatus = 'loading' | 'ready' | 'error';

function getProfileGender(value: string | null | undefined): ProfileGender | null {
  return PROFILE_GENDERS.find(option => option.value === value)?.value ?? null;
}

export function ProfileCompletionGate({children}: Props) {
  const {session, background} = useAuth();
  const {refreshWorkspaces} = useWorkspace();
  const userId = session?.user.id ?? null;
  const t = useTheme();
  const [profile, setProfile] = useState<ProfileDetails | null>(null);
  const [status, setStatus] = useState<ProfileStatus>('loading');
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!userId) return undefined;

    let active = true;
    void (async () => {
      try {
        const {data, error: loadError} = await supabase.from('profiles')
          .select('display_name,birthday,gender')
          .eq('id', userId)
          .maybeSingle();
        if (loadError) throw loadError;
        if (active) {
          setProfile(data as ProfileDetails | null);
          setLoadedUserId(userId);
          setStatus('ready');
        }
      } catch (loadError) {
        if (active) {
          setError(err(loadError));
          setLoadedUserId(userId);
          setStatus('error');
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [attempt, userId]);

  if (!userId) return <>{children}</>;
  if (status === 'loading' || loadedUserId !== userId) return <StartupSkeleton />;
  if (status === 'error') {
    return (
      <SafeAreaView style={{flex: 1, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}}>
        <ScrollView contentContainerStyle={[styles.content, {flexGrow: 1, justifyContent: 'center'}]}>
          <Card>
            <Txt big>Profile details unavailable</Txt>
            <Txt muted>
              SmartRoom needs your name, birthday and gender before you continue. Make sure Supabase migration supabase/030.sql has been applied.
            </Txt>
            <Text style={{color: t.bad}}>{error}</Text>
            <Button label="Try again" onPress={() => {
              setError('');
              setStatus('loading');
              setAttempt(value => value + 1);
            }} />
          </Card>
        </ScrollView>
      </SafeAreaView>
    );
  }
  if (isCompleteProfile(profile)) return <>{children}</>;

  return (
    <ProfileForm
      key={userId}
      initialProfile={profile}
      email={session?.user.email ?? ''}
      onComplete={completedProfile => {
        setProfile(completedProfile);
        void refreshWorkspaces(true);
      }}
    />
  );
}

function ProfileForm({
  initialProfile,
  email,
  onComplete,
}: {
  initialProfile: ProfileDetails | null;
  email: string;
  onComplete: (profile: ProfileDetails) => void;
}) {
  const t = useTheme();
  const {background} = useAuth();
  const [name, setName] = useState(initialProfile?.display_name ?? '');
  const [birthday, setBirthday] = useState(initialProfile?.birthday ?? '');
  const [gender, setGender] = useState<ProfileGender | null>(getProfileGender(initialProfile?.gender));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameIsValid = name.trim().length > 0 && name.trim().length <= 80;
  const birthdayIsValid = isValidBirthday(birthday);

  const save = async () => {
    if (!nameIsValid || !birthdayIsValid || !gender) {
      setError('Enter your name, a valid past birthday, and select a gender option.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const profile = {
        display_name: name.trim(),
        birthday,
        gender,
      };
      const {error: saveError} = await supabase.rpc('save_my_profile', {
        p_display_name: profile.display_name,
        p_birthday: profile.birthday,
        p_gender: profile.gender,
      });
      if (saveError) throw saveError;
      onComplete(profile);
    } catch (saveError) {
      setError(`Profile could not be saved: ${err(saveError)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{flex: 1, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}}>
      <ScrollView
        contentContainerStyle={[styles.content, {flexGrow: 1, justifyContent: 'center'}]}
        keyboardShouldPersistTaps="handled"
      >
        <Card>
          <Txt big>Complete your profile</Txt>
          <Txt muted>{email}</Txt>
          <Txt muted>
            Add your name, birthday and gender to continue. Your birthday and gender stay private to your account; your name is used as your display name.
          </Txt>
          <Field
            value={name}
            onChangeText={setName}
            placeholder="Full name"
            maxLength={80}
            editable={!busy}
          />
          <View style={{gap: 6}}>
            <Txt muted>Birthday (YYYY-MM-DD)</Txt>
            <TextInput
              accessibilityLabel="Birthday in year-month-day format"
              value={birthday}
              onChangeText={setBirthday}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={t.muted}
              selectionColor={t.accent}
              maxLength={10}
              editable={!busy}
              style={[styles.field, {color: t.text, backgroundColor: t.soft, borderColor: t.line}]}
            />
          </View>
          <View style={{gap: 8}}>
            <Txt muted>Gender</Txt>
            {PROFILE_GENDERS.map(option => {
              const selected = gender === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="radio"
                  accessibilityState={{checked: selected}}
                  onPress={() => setGender(option.value)}
                  disabled={busy}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    padding: 11,
                    borderWidth: 1,
                    borderColor: selected ? t.accent : t.line,
                    borderRadius: 11,
                    backgroundColor: selected ? t.activeSurface : t.soft,
                    opacity: busy ? 0.6 : 1,
                  }}
                >
                  <View style={{
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    borderWidth: 2,
                    borderColor: selected ? t.accent : t.muted,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                    {selected ? <View style={{width: 8, height: 8, borderRadius: 4, backgroundColor: t.accent}} /> : null}
                  </View>
                  <Txt>{option.label}</Txt>
                </Pressable>
              );
            })}
          </View>
          {error ? <Text style={{color: t.bad}}>{error}</Text> : null}
          <Button
            label={busy ? 'Saving…' : 'Save and continue'}
            disabled={busy || !nameIsValid || !birthdayIsValid || !gender}
            onPress={() => void save()}
          />
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}
