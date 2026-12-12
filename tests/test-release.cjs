const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),vm=require('node:vm'),ts=require('typescript');
const root=path.join(__dirname,'..');
const src=fs.readFileSync(path.join(root,'mobile/src/lib/publicConfig.ts'),'utf8');
const transpiled=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const context={exports:{}};vm.runInNewContext(transpiled,context);const validate=context.exports.validatePublicConfig;
assert.equal(validate(' https://abc123.supabase.co/ ','sb_publishable_test-123').url,'https://abc123.supabase.co');
for(const url of ['http://abc.supabase.co','https://abc.supabase.co.evil.test','https://YOUR_PROJECT.supabase.co',''])assert.throws(()=>validate(url,'sb_publishable_test'));
for(const key of ['sb_secret_test','eyJlegacy','YOUR_KEY','sb_publishable_PLACEHOLDER',''])assert.throws(()=>validate('https://abc.supabase.co',key));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'smartroom-release-'));
try{
 fs.cpSync(path.join(root,'mobile/assets'),path.join(tmp,'assets'),{recursive:true});
 fs.writeFileSync(path.join(tmp,'package.json'),JSON.stringify({main:'expo-router/entry',dependencies:{expo:'test'}}));
 const initial={expo:{name:'mobile',slug:'old',extra:{eas:{projectId:'abc'}},plugins:['expo-router',['expo-splash-screen',{image:'old'}],'custom-plugin'],android:{package:'com.old.app',versionCode:4,permissions:['VIBRATE']}}};
 fs.writeFileSync(path.join(tmp,'app.json'),JSON.stringify(initial));
 const run=(env={})=>cp.spawnSync(process.execPath,[path.join(root,'mobile/scripts/prepare-release.cjs'),tmp],{env:{...process.env,...env},encoding:'utf8'});
 assert.notEqual(run().status,0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp,'app.json'))),initial);
 const result=run({SMARTROOM_ANDROID_PACKAGE:'com.old.app',SMARTROOM_VERSION_CODE:'5'});assert.equal(result.status,0,result.stderr);
 const app=JSON.parse(fs.readFileSync(path.join(tmp,'app.json'))).expo;
 assert.equal(app.android.package,'com.old.app');assert.equal(app.android.versionCode,5);assert.equal(app.android.allowBackup,false);assert.equal(app.android.adaptiveIcon.backgroundColor,'#FFFFFF');assert.equal(app.extra.eas.projectId,'abc');assert.equal(app.slug,'old');assert.equal(app.plugins.filter(p=>Array.isArray(p)&&p[0]==='expo-splash-screen').length,1);assert.ok(app.plugins.includes('custom-plugin'));assert.equal(app.icon,'./assets/smartroom/icon.png');assert.equal(app.android.permissions[0],'VIBRATE');
 assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'eas.json'))).build['smartroom-apk'].android.buildType,'apk');
 assert.equal(run({SMARTROOM_ANDROID_PACKAGE:'com.old.app'}).status,0);assert.equal(fs.readFileSync(path.join(tmp,'.gitignore'),'utf8').split('# SmartRoom release protection').length,2);
 assert.notEqual(run({SMARTROOM_ANDROID_PACKAGE:'com.old.app',SMARTROOM_VERSION_CODE:'1'}).status,0);
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
console.log('Release configuration and public credential validation tests passed.');
