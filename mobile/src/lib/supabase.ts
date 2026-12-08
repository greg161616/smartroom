import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import { validatePublicConfig } from './publicConfig';
const {url, key} = validatePublicConfig(
  process.env.EXPO_PUBLIC_SUPABASE_URL,
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);
// Expo Router evaluates route imports in Node when exporting the server bundle.
const canPersistSession = Platform.OS !== 'web' || typeof window !== 'undefined';

export const supabase = createClient(url, key, {
  auth: {
    storage: canPersistSession ? AsyncStorage : undefined,
    autoRefreshToken: canPersistSession,
    persistSession: canPersistSession,
    detectSessionInUrl: false,
  },
});
