import React, {useEffect, useState} from 'react';
import {Modal, Platform, Pressable, ScrollView, Text, View} from 'react-native';
import DateTimePicker, {DateTimePickerAndroid} from '@react-native-community/datetimepicker';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaView} from 'react-native-safe-area-context';
import {supabase} from '../lib/supabase';
import {isCompleteProfile, isValidBirthday, PROFILE_GENDERS, type ProfileDetails, type ProfileGender} from '../lib/profile';
import {useAuth} from '../contexts/AppContext';
import {useWorkspace} from '../contexts/WorkspaceContext';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {HomeStartupSkeleton} from './HomeSkeleton';

type Props = {children: React.ReactNode};
type ProfileStatus = 'loading' | 'ready' | 'error';

function getProfileGender(value: string | null | undefined): ProfileGender | null {
  return PROFILE_GENDERS.find(option => option.value === value)?.value ?? null;
}

function dateFromBirthday(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return new Date();
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : new Date();
}

function birthdayFromDate(date: Date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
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
  if (status === 'loading' || loadedUserId !== userId) return <HomeStartupSkeleton />;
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
  const [birthdayDraft, setBirthdayDraft] = useState(() => dateFromBirthday(initialProfile?.birthday ?? ''));
  const [birthdayPickerVisible, setBirthdayPickerVisible] = useState(false);
  const [gender, setGender] = useState<ProfileGender | null>(getProfileGender(initialProfile?.gender));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameIsValid = name.trim().length > 0 && name.trim().length <= 80;
  const birthdayIsValid = isValidBirthday(birthday);

  const openBirthdayPicker = () => {
    if (busy) return;
    if (Platform.OS === 'android') {
      try {
        const maximumDate = new Date();
        maximumDate.setHours(23, 59, 59, 999);
        DateTimePickerAndroid.open({
          mode: 'date',
          display: 'calendar',
          value: dateFromBirthday(birthday),
          minimumDate: new Date(1900, 0, 1),
          maximumDate,
          onChange: (event, selectedDate) => {
            if (event.type === 'set' && selectedDate) setBirthday(birthdayFromDate(selectedDate));
          },
          onError: () => setError('The birthday picker could not be opened. Please try again.'),
        });
      } catch {
        setError('The birthday picker could not be opened. Please try again.');
      }
      return;
    }
    setError('');
    setBirthdayDraft(dateFromBirthday(birthday));
    setBirthdayPickerVisible(true);
  };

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
            <Txt muted>Birthday (year, month and day)</Txt>
            {Platform.OS === 'web' ? (
              <input
                type="date"
                aria-label="Select birthday year, month and day"
                value={birthday}
                min="1900-01-01"
                max={birthdayFromDate(new Date())}
                disabled={busy}
                onChange={event => setBirthday(event.currentTarget.value)}
                style={{
                  boxSizing: 'border-box',
                  width: '100%',
                  minHeight: 48,
                  padding: 12,
                  color: t.text,
                  backgroundColor: t.soft,
                  border: `1px solid ${t.line}`,
                  borderRadius: 11,
                  fontSize: 16,
                }}
              />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Select birthday, ${birthday || 'year, month and day'}`}
                disabled={busy}
                onPress={openBirthdayPicker}
                style={{
                  minHeight: 48,
                  paddingHorizontal: 12,
                  borderWidth: 1,
                  borderColor: t.line,
                  borderRadius: 11,
                  backgroundColor: t.soft,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  opacity: busy ? 0.6 : 1,
                }}
              >
                <Text style={{color: birthday ? t.text : t.muted}}>
                  {birthday || 'Choose year, month and day'}
                </Text>
                <Ionicons name="calendar-outline" size={20} color={t.accent} />
              </Pressable>
            )}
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
      {Platform.OS === 'ios' ? (
        <Modal
          visible={birthdayPickerVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setBirthdayPickerVisible(false)}
        >
          <View style={{flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000066'}}>
            <View style={{backgroundColor: t.card, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 28}}>
              <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
                <Pressable accessibilityRole="button" onPress={() => setBirthdayPickerVisible(false)}>
                  <Text style={{color: t.muted, fontWeight: '600'}}>Cancel</Text>
                </Pressable>
                <Txt>Birthday</Txt>
                <Pressable accessibilityRole="button" onPress={() => {
                  setBirthday(birthdayFromDate(birthdayDraft));
                  setBirthdayPickerVisible(false);
                }}>
                  <Text style={{color: t.accent, fontWeight: '700'}}>Done</Text>
                </Pressable>
              </View>
              <DateTimePicker
                value={birthdayDraft}
                mode="date"
                display="spinner"
                minimumDate={new Date(1900, 0, 1)}
                maximumDate={new Date()}
                onChange={(_, selectedDate) => {
                  if (selectedDate) setBirthdayDraft(selectedDate);
                }}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </SafeAreaView>
  );
}
