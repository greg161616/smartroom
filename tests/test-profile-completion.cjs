const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../mobile/node_modules/typescript');

const profilePath = path.resolve(__dirname, '../mobile/src/lib/profile.ts');
const profileSource = fs.readFileSync(profilePath, 'utf8');
const compiled = ts.transpileModule(profileSource, {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0, 'profile helpers transpile');

const profileModule = new Module(profilePath, module);
profileModule.filename = profilePath;
profileModule.paths = Module._nodeModulePaths(path.dirname(profilePath));
profileModule._compile(compiled.outputText, profilePath);

const {isCompleteProfile, isValidBirthday, PROFILE_GENDERS} = profileModule.exports;
assert.deepEqual(PROFILE_GENDERS.map(option => option.value), ['female', 'male']);
const today = new Date(2026, 11, 12);
assert.equal(isValidBirthday('2000-02-29', today), true);
assert.equal(isValidBirthday('2001-02-29', today), false);
assert.equal(isValidBirthday('2026-12-13', today), false);
assert.equal(isValidBirthday('1990-2-01', today), false);
assert.equal(isCompleteProfile({
  display_name: 'Alex Example',
  birthday: '1990-05-04',
  gender: 'female',
}), true);
assert.equal(isCompleteProfile({
  display_name: 'Alex Example',
  birthday: '1990-05-04',
  gender: 'prefer_not_to_say',
}), false);
assert.equal(isCompleteProfile({
  display_name: '',
  birthday: '1990-05-04',
  gender: 'female',
}), false);

const migration = fs.readFileSync(path.resolve(__dirname, '../supabase/030.sql'), 'utf8');
assert.match(migration, /create or replace function public\.save_my_profile/i);
assert.match(migration, /v_user_id uuid := auth\.uid\(\)/i);
assert.match(migration, /revoke all on function public\.save_my_profile\(text, date, text\) from public, anon/i);
assert.match(migration, /grant execute on function public\.save_my_profile\(text, date, text\) to authenticated/i);
const followUpMigration = fs.readFileSync(path.resolve(__dirname, '../supabase/031.sql'), 'utf8');
assert.match(followUpMigration, /set gender = null[\s\S]*gender not in \('female', 'male'\)/i);
assert.match(followUpMigration, /p_gender not in \('female', 'male'\)/i);

console.log('Profile completion validation and private profile-save checks passed.');
