export function validatePublicConfig(rawUrl: string | undefined, rawKey: string | undefined) {
  const url = rawUrl?.trim() ?? '';
  const key = rawKey?.trim() ?? '';

  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url)) {
    throw new Error('Set EXPO_PUBLIC_SUPABASE_URL to your hosted Supabase HTTPS project URL.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) || /^sb_publishable_(?:placeholder|replace_me|your_)/i.test(key)) {
    throw new Error('Set EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to your Supabase publishable key.');
  }

  return {url: url.replace(/\/$/, ''), key};
}
