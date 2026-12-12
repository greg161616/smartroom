import React, {useState} from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
} from 'react-native';
import {Link, router} from 'expo-router';
import {SafeAreaView} from 'react-native-safe-area-context';
import {supabase} from '../lib/supabase';
import {useAuth} from '../contexts/AppContext';
import {useTheme, Txt, Card, Button, Field, styles, err} from './ui';
import {functionErrorMessage} from '../lib/functionErrorMessage';

function normalizedEmail(value: string) {
  return value.trim().toLowerCase();
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail(value));
}

export function AuthForm({signup}: {signup: boolean}) {
  const t = useTheme();
  const {background} = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [requestSubmitted, setRequestSubmitted] = useState(false);

  async function submit() {
    const accountEmail = normalizedEmail(email);
    if (!isValidEmail(accountEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!signup && password.length < 6) {
      setError('Use a password with at least 6 characters.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (signup) {
        const {error: requestError} = await supabase.functions.invoke('account-registration', {
          body: {action: 'submit', email: accountEmail},
        });
        if (requestError) {
          throw new Error(await functionErrorMessage(requestError, 'account-registration'));
        }
        setEmail('');
        setRequestSubmitted(true);
        setMessage('Your request was submitted. If approved, a temporary password will be sent to this email.');
      } else {
        const {error: signInError} = await supabase.auth.signInWithPassword({email: accountEmail, password});
        if (signInError) throw signInError;
      }
    } catch (submitError) {
      setError(signup
        ? `Account request could not be submitted: ${err(submitError)}`
        : `Authentication failed: ${err(submitError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function sendSignInLink() {
    const accountEmail = normalizedEmail(email);
    if (!isValidEmail(accountEmail)) {
      setError('Enter a valid account email first.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const {error: linkError} = await supabase.auth.signInWithOtp({
        email: accountEmail,
        options: {
          emailRedirectTo: 'mobile://invite',
          shouldCreateUser: false,
        },
      });
      if (linkError) throw linkError;
      setMessage('Check your email for the sign-in link.');
    } catch (linkError) {
      setError(`Sign-in link could not be sent: ${err(linkError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function sendPasswordReset() {
    const accountEmail = normalizedEmail(email);
    if (!isValidEmail(accountEmail)) {
      setError('Enter a valid account email first.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const {error: resetError} = await supabase.auth.resetPasswordForEmail(accountEmail, {
        redirectTo: 'mobile://invite',
      });
      if (resetError) throw resetError;
      router.push({
        pathname: '/reset-password',
        params: {mode: 'otp', email: accountEmail},
      });
    } catch (resetError) {
      setError(`Password reset code could not be sent: ${err(resetError)}`);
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
            {signup ? (
              requestSubmitted ? (
                <>
                  <Txt big>Request submitted</Txt>
                  <Txt muted>{message}</Txt>
                </>
              ) : (
                <>
                  <Txt big>Request an account</Txt>
                  <Txt muted>Your email will be sent to the developer for approval.</Txt>
                  <Field
                    value={email}
                    onChangeText={setEmail}
                    placeholder="Email"
                    editable={!busy}
                    maxLength={320}
                  />
                  {busy ? <ActivityIndicator color={t.accent} /> : null}
                  <Button
                    label={busy ? 'Submitting…' : 'Submit request'}
                    disabled={busy}
                    onPress={() => void submit()}
                  />
                </>
              )
            ) : (
              <>
                <Field
                  value={email}
                  onChangeText={setEmail}
                  placeholder="Email"
                  editable={!busy}
                  maxLength={320}
                />
                <Field
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Password"
                  secure
                  editable={!busy}
                />
                {busy ? <ActivityIndicator color={t.accent} /> : null}
                <Button
                  label={busy ? 'Please wait…' : 'Sign in'}
                  disabled={busy}
                  onPress={() => void submit()}
                />
                <Button
                  label={busy ? 'Please wait…' : 'Email me a sign-in link'}
                  secondary
                  disabled={busy}
                  onPress={() => void sendSignInLink()}
                />
                <Button
                  label={busy ? 'Please wait…' : 'Forgot password?'}
                  secondary
                  disabled={busy}
                  onPress={() => void sendPasswordReset()}
                />
                <Button
                  label="I have a reset code"
                  secondary
                  disabled={busy}
                  onPress={() => router.push({pathname: '/reset-password', params: {mode: 'otp'}})}
                />
              </>
            )}
            {error ? <Text style={{color: t.bad}}>{error}</Text> : null}
            {message && !signup ? <Txt muted>{message}</Txt> : null}
            <Link href={signup ? '/login' : '/register'} asChild>
              <Pressable style={{padding: 12}}>
                <Txt color={t.accent}>{signup ? 'Back to sign in' : 'Request an account'}</Txt>
              </Pressable>
            </Link>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
