import React, {useEffect, useState} from 'react';
import {ActivityIndicator, KeyboardAvoidingView, Platform, SafeAreaView, ScrollView, Text, View} from 'react-native';
import {router, useLocalSearchParams} from 'expo-router';
import {useAuth} from '../contexts/AppContext';
import {PinInput} from '../components/PinInput';
import {useTheme, Txt, Card, Button, Field, styles, err} from '../components/ui';
import {supabase} from '../lib/supabase';

const RESEND_COOLDOWN_SECONDS = 60;

function normalizedEmail(value: string) {
  return value.trim().toLowerCase();
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail(value));
}

export default function ResetPasswordPage() {
  const params = useLocalSearchParams<{email?: string | string[]; mode?: string | string[]}>();
  const queryEmail = typeof params.email === 'string' ? params.email : '';
  const pinResetMode = params.mode === 'salary-pin';
  const otpMode = params.mode === 'otp' || pinResetMode;
  const t = useTheme();
  const {background, ready, session} = useAuth();
  const [email, setEmail] = useState(queryEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [otpVerified, setOtpVerified] = useState(false);
  const [cooldown, setCooldown] = useState(otpMode && queryEmail ? RESEND_COOLDOWN_SECONDS : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function verifyRecoveryCode() {
    const accountEmail = normalizedEmail(email);
    if (!isValidEmail(accountEmail)) {
      setError('Enter the email address that received the reset code.');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your email.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const {data, error: verifyError} = await supabase.auth.verifyOtp({
        email: accountEmail,
        token: code,
        type: 'recovery',
      });
      if (verifyError) throw verifyError;
      if (!data.session) throw new Error('No recovery session was created. Request a new code.');
      setCode('');
      setOtpVerified(true);
      setMessage(pinResetMode ? 'Code verified. Create a new Salary PIN.' : 'Code verified. Choose a new password.');
    } catch (verifyError) {
      setError(`Reset code could not be verified: ${err(verifyError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function resendRecoveryCode() {
    const accountEmail = normalizedEmail(email);
    if (cooldown > 0) return;
    if (!isValidEmail(accountEmail)) {
      setError('Enter a valid account email first.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const {error: resendError} = await supabase.auth.resetPasswordForEmail(accountEmail, {
        redirectTo: 'mobile://invite',
      });
      if (resendError) throw resendError;
      setCode('');
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setMessage('A new recovery code was sent if that account exists.');
    } catch (resendError) {
      setError(`Reset code could not be resent: ${err(resendError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function updatePassword() {
    if (password.length < 6) {
      setError('Use a password with at least 6 characters.');
      return;
    }
    if (password !== confirmation) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const {error: updateError} = await supabase.auth.updateUser({password});
      if (updateError) throw updateError;
      setPassword('');
      setConfirmation('');
      setComplete(true);
    } catch (updateError) {
      setError(`Password could not be updated: ${err(updateError)}`);
    } finally {
      setBusy(false);
    }
  }

  async function updateSalaryPin() {
    if (!/^\d{6}$/.test(password)) {
      setError('Use a six-digit PIN.');
      return;
    }
    if (password !== confirmation) {
      setError('The PINs do not match.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const {error: pinError} = await supabase.rpc('reset_salary_pin', {p_pin: password});
      if (pinError) throw pinError;
      setPassword('');
      setConfirmation('');
      setComplete(true);
    } catch (pinError) {
      setError(`Salary PIN could not be reset: ${err(pinError)}`);
    } finally {
      setBusy(false);
    }
  }

  const backgroundColor = background?.kind === 'image' ? 'transparent' : t.bg;
  const hasRecoverySession = otpMode ? otpVerified : Boolean(session);
  return (
    <SafeAreaView style={{flex: 1, backgroundColor: backgroundColor}}>
      <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, {flexGrow: 1, justifyContent: 'center'}]}
        >
          <View style={{width: '100%', maxWidth: 480, alignSelf: 'center', gap: 12}}>
            {complete ? (
              <Card>
                <Txt big>{pinResetMode ? 'Salary PIN reset' : 'Password updated'}</Txt>
                <Txt muted>You can now continue to your SmartRoom account.</Txt>
                <Button label="Continue" onPress={() => router.replace(pinResetMode ? '/calendar' : '/')} />
              </Card>
            ) : !ready ? (
              <Card>
                <ActivityIndicator color={t.accent} />
                <Txt muted>Checking your recovery…</Txt>
              </Card>
            ) : otpMode && !otpVerified ? (
              <Card>
                <Txt big>Verify recovery code</Txt>
                <Txt muted>Enter the 6-digit code sent to your account email.</Txt>
                <Field
                  value={email}
                  onChangeText={setEmail}
                  placeholder="Email"
                  editable={!busy}
                  maxLength={320}
                />
                <Field
                  value={code}
                  onChangeText={value => setCode(value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit reset code"
                  numeric
                  maxLength={6}
                  editable={!busy}
                />
                {error ? <Text style={{color: t.bad}}>{error}</Text> : null}
                {busy ? <ActivityIndicator color={t.accent} /> : null}
                <Button
                  label={busy ? 'Verifying…' : 'Verify code'}
                  disabled={busy}
                  onPress={() => void verifyRecoveryCode()}
                />
                <Button
                  label={cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
                  secondary
                  disabled={busy || cooldown > 0}
                  onPress={() => void resendRecoveryCode()}
                />
                <Button
                  label={pinResetMode ? 'Cancel' : 'Back to sign in'}
                  secondary
                  disabled={busy}
                  onPress={() => router.replace(pinResetMode ? '/calendar' : '/login')}
                />
              </Card>
            ) : !hasRecoverySession ? (
              <Card>
                <Txt big>Reset link expired</Txt>
                <Txt muted>Return and request a new account recovery code.</Txt>
                <Button
                  label={pinResetMode ? 'Return to Salary' : 'Back to sign in'}
                  onPress={() => router.replace(pinResetMode ? '/calendar' : '/login')}
                />
              </Card>
            ) : (
              <Card>
                <Txt big>{pinResetMode ? 'Create a new Salary PIN' : 'Choose a new password'}</Txt>
                <Txt muted>
                  {pinResetMode ? 'Choose a new six-digit PIN for your account.'
                    : `Enter a new password for ${session?.user.email}.`}
                </Txt>
                {pinResetMode ? (
                  <>
                    <PinInput label="New Salary PIN" value={password} onChange={setPassword} editable={!busy} />
                    <PinInput
                      label="Confirm new Salary PIN"
                      value={confirmation}
                      onChange={setConfirmation}
                      editable={!busy}
                    />
                  </>
                ) : (
                  <>
                    <Field value={password} onChangeText={setPassword} placeholder="New password" secure editable={!busy} />
                    <Field value={confirmation} onChangeText={setConfirmation} placeholder="Confirm new password" secure editable={!busy} />
                  </>
                )}
                {error ? <Text style={{color: t.bad}}>{error}</Text> : null}
                {message ? <Txt muted>{message}</Txt> : null}
                {busy ? <ActivityIndicator color={t.accent} /> : null}
                <Button
                  label={busy ? 'Updating…' : pinResetMode ? 'Reset Salary PIN' : 'Update password'}
                  disabled={busy}
                  onPress={() => void (pinResetMode ? updateSalaryPin() : updatePassword())}
                />
              </Card>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
