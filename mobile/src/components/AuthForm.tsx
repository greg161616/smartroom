import React, {useState} from 'react';
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
} from 'react-native';
import {Link, router} from 'expo-router';
import {SafeAreaView} from 'react-native-safe-area-context';
import {supabase} from '../lib/supabase';
import {useAuth} from '../contexts/AppContext';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';

export function AuthForm({signup}: {signup: boolean}) {
  const t = useTheme();
  const {background} = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!email.trim() || password.length < 6) {
      Alert.alert('Enter your email and a password of at least 6 characters.');
      return;
    }

    setBusy(true);
    try {
      const {data, error} = signup
        ? await supabase.auth.signUp({email: email.trim(), password})
        : await supabase.auth.signInWithPassword({email: email.trim(), password});
      if (error) throw error;
      if (signup && !data.session) {
        Alert.alert('Verify email', 'Confirm your email, then return to sign in.');
        router.replace('/login');
      }
    } catch (error) {
      Alert.alert('Authentication', err(error));
    } finally {
      setBusy(false);
    }
  }

  async function sendSignInLink() {
    if (!email.trim()) {
      Alert.alert('Enter your account email first.');
      return;
    }

    setBusy(true);
    try {
      const {error} = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: {
          emailRedirectTo: 'mobile://invite',
          shouldCreateUser: false,
        },
      });
      if (error) throw error;
      Alert.alert('Check your email', 'Use the sign-in link sent to your account email.');
    } catch (error) {
      Alert.alert('Sign-in link', err(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{flex: 1, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}}>
      <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, {flexGrow: 1, justifyContent: 'center'}]}
        >
          <Image
            source={require('../../assets/smartroom/logo.png')}
            accessibilityLabel="SmartRoom logo"
            resizeMode="contain"
            style={{width: 104, height: 104, alignSelf: 'center', borderRadius: 18}}
          />
          <Txt muted>SMART HOME / PERSONAL CONTROL</Txt>
          <Txt big>SmartRoom</Txt>
          <Txt muted>Your room, your control.</Txt>
          <Card>
            <Field value={email} onChangeText={setEmail} placeholder="Email" />
            <Field value={password} onChangeText={setPassword} placeholder="Password" secure />
            <Button
              label={busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
              disabled={busy}
              onPress={() => void submit()}
            />
            {!signup ? (
              <Button
                label={busy ? 'Please wait…' : 'Email me a sign-in link'}
                secondary
                disabled={busy}
                onPress={() => void sendSignInLink()}
              />
            ) : null}
            <Link href={signup ? '/login' : '/register'} asChild>
              <Pressable style={{padding: 12}}>
                <Txt color={t.accent}>{signup ? 'Back to sign in' : 'Create account'}</Txt>
              </Pressable>
            </Link>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
