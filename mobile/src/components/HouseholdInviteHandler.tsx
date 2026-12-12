import {useEffect} from 'react';
import {Alert, Linking} from 'react-native';
import {router} from 'expo-router';
import {supabase} from '../lib/supabase';

function urlParams(url: string) {
  const parsed = new URL(url);
  const query = new URLSearchParams(parsed.search);
  const hash = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  return {
    invite: query.get('invite'),
    accessToken: hash.get('access_token') ?? query.get('access_token'),
    refreshToken: hash.get('refresh_token') ?? query.get('refresh_token'),
    authCode: query.get('code'),
    tokenHash: query.get('token_hash') ?? hash.get('token_hash'),
    tokenType: query.get('type') ?? hash.get('type'),
  };
}

export function HouseholdInviteHandler() {
  useEffect(() => {
    let active = true;
    const handled = new Set<string>();

    const handleUrl = async (url: string) => {
      if (handled.has(url)) return;
      handled.add(url);
      try {
        const params = urlParams(url);
        if (params.accessToken && params.refreshToken) {
          const {error} = await supabase.auth.setSession({
            access_token: params.accessToken,
            refresh_token: params.refreshToken,
          });
          if (error) throw error;
        } else if (params.authCode) {
          const {error} = await supabase.auth.exchangeCodeForSession(params.authCode);
          if (error) throw error;
        } else if (params.tokenHash && ['invite', 'magiclink', 'signup', 'email', 'recovery'].includes(params.tokenType ?? '')) {
          const {error} = await supabase.auth.verifyOtp({
            token_hash: params.tokenHash,
            type: params.tokenType as 'invite' | 'magiclink' | 'signup' | 'email' | 'recovery',
          });
          if (error) throw error;
        }

        if (params.invite) {
          const {data: sessionData, error: sessionError} = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!sessionData.session) throw new Error('Sign in with the invited email, then open the invite link again.');
          const {error} = await supabase.rpc('accept_household_email_invite', {p_token: params.invite});
          if (error) throw error;
          Alert.alert(
            'Household joined',
            'Your account joined the shared workspace. The owner must enable access to each private module.',
          );
          await router.replace('/');
        } else if (params.tokenType === 'recovery') {
          await router.replace('/reset-password');
        } else if (params.accessToken || params.authCode || params.tokenHash) {
          await router.replace('/');
        }
      } catch (error) {
        handled.delete(url);
        if (active) {
          Alert.alert('Email link', error instanceof Error ? error.message : 'The email link could not be processed.');
        }
      }
    };

    const subscription = Linking.addEventListener('url', event => void handleUrl(event.url));
    void Linking.getInitialURL().then(url => {
      if (url) return handleUrl(url);
      return undefined;
    }).catch(error => {
      if (active) Alert.alert('Email link', error instanceof Error ? error.message : 'The email link could not be read.');
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return null;
}
