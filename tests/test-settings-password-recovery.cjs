const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relativePath => fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
const settings = read('../mobile/src/app/(tabs)/settings.tsx');
const authForm = read('../mobile/src/components/AuthForm.tsx');
const inviteHandler = read('../mobile/src/components/HouseholdInviteHandler.tsx');
const resetPage = read('../mobile/src/app/reset-password.tsx');

assert.match(settings, /type SettingsPage = 'iot' \| 'theme' \| 'account'/);
assert.match(settings, /accessibilityLabel="Open settings menu"/);
assert.match(settings, /<Gesture settings=/);
assert.match(settings, /<Txt>Card theme<\/Txt>/);
assert.match(settings, /<HouseholdAccess \/>/);
assert.doesNotMatch(settings, /<Txt>App permissions<\/Txt>/);
assert.match(settings, /<Txt>Account details<\/Txt>/);

assert.match(authForm, /resetPasswordForEmail/);
assert.match(authForm, /account-registration/);
assert.match(authForm, /Request an account/);
assert.match(authForm, /label=.*Forgot password/);
assert.match(authForm, /I have a reset code/);
assert.match(inviteHandler, /'recovery'/);
assert.match(inviteHandler, /router\.replace\('\/reset-password'\)/);
assert.match(resetPage, /verifyOtp\(\{[\s\S]*type: 'recovery'/);
assert.match(resetPage, /resetPasswordForEmail/);
assert.match(resetPage, /RESEND_COOLDOWN_SECONDS/);
assert.match(resetPage, /supabase\.auth\.updateUser\(\{password\}\)/);
assert.match(resetPage, /password !== confirmation/);

console.log('Settings categories and password recovery flow checks passed.');
