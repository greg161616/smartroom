// Run with Node 22+; uses the mobile project's TypeScript compiler.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
let ts;
try {
  ts = require('typescript');
} catch {
  ts = require('../mobile/node_modules/typescript');
}

function loadTypeScript(relativePath, dependencies) {
  const filename = path.resolve(__dirname, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics.length, 0, `${relativePath} transpiles`);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : originalRequire(name);
  loaded._compile(compiled.outputText, filename);
  return loaded.exports;
}

const eventModule = loadTypeScript('../mobile/src/lib/momentsWidgetEvents.ts', {});
let refreshes = 0;
const unsubscribe = eventModule.subscribeToMomentsWidgetRefresh(() => { refreshes += 1; });
eventModule.requestMomentsWidgetRefresh();
assert.equal(refreshes, 1, 'a posted Moment can request a widget refresh');
unsubscribe();
eventModule.requestMomentsWidgetRefresh();
assert.equal(refreshes, 1, 'unsubscribed refresh listeners are not called');

const syncSource = fs.readFileSync(
  path.join(__dirname, '../mobile/src/components/MomentsWidgetSync.tsx'),
  'utf8',
);
const scopeModule = loadTypeScript('../mobile/src/components/MomentsWidgetSync.tsx', {
  react: {
    useEffect() {},
    useMemo(callback) { return callback(); },
    useRef(value) { return {current: value}; },
  },
  'react-native': {AppState: {addEventListener() { return {remove() {}}; }}},
  '../widgets/MomentsWidget': {default: {updateSnapshot() {}}},
  '../lib/momentsWidgetCache': {
    clearMomentsWidgetCache: async () => {},
    fetchLatestMomentsWidgetProps: async () => null,
    pruneMomentsWidgetCache: async () => {},
    sameMomentsWidgetProps: () => false,
  },
  '../lib/momentsWidgetEvents': {subscribeToMomentsWidgetRefresh: () => () => {}},
  '../contexts/AppContext': {useAuth: () => ({})},
  '../contexts/WorkspaceContext': {useWorkspace: () => ({})},
  'react/jsx-runtime': {jsx() {}, jsxs() {}},
});
const resolveScope = scopeModule.resolveMomentsWidgetScope;
const baseScope = {
  ready: true,
  userId: 'member-a',
  workspaceLoading: false,
  ownerId: 'workspace-a',
  momentsAllowed: true,
};
assert.deepEqual(resolveScope(baseScope), {
  key: 'member-a:workspace-a',
  userId: 'member-a',
  ownerId: 'workspace-a',
}, 'authorized selected workspace becomes the widget scope');
assert.equal(resolveScope({...baseScope, ready: false}), undefined, 'auth initialization does not prematurely clear data');
assert.equal(resolveScope({...baseScope, userId: null}), null, 'sign-out clears the widget scope');
assert.equal(resolveScope({...baseScope, workspaceLoading: true}), null, 'workspace transitions clear the widget scope');
assert.equal(resolveScope({...baseScope, momentsAllowed: false}), null, 'missing Moments access clears the widget scope');
assert.match(syncSource, /AppState\.addEventListener\('change'/, 'the widget syncs when the app returns to foreground');
assert.match(syncSource, /clearMomentsWidgetCache\(MomentsWidget\)/, 'invalid scope or sync failure clears private widget data');
assert.match(syncSource, /subscribeToMomentsWidgetRefresh\(synchronize\)/, 'the sync subscribes to post-upload refresh events');
assert.match(syncSource, /refreshRequested = true/, 'a refresh arriving during sync is queued instead of dropped');
assert.match(syncSource, /pruneMomentsWidgetCache\(next, isCurrent\)/, 'stale workspace syncs cannot prune the current cache');

const files = new Set(['smartroom-moments-widget-old.jpg', 'unrelated-image.jpg']);
const queries = {};
const records = [
  {id: '123e4567-e89b-42d3-a456-426614174001', posted_by: 'member-a', object_key: 'moments/a/one.jpg', caption: 'One', captured_at: '2025-01-02T00:00:00Z'},
  {id: '123e4567-e89b-42d3-a456-426614174002', posted_by: 'member-b', object_key: 'moments/a/two.png', caption: '', captured_at: '2025-01-01T00:00:00Z'},
];
let requestedUrls = [];
let posterNameQuery;
const fileSystem = {
  async getInfoAsync(uri) {
    return {exists: files.has(uri.split('/').pop()), size: files.has(uri.split('/').pop()) ? 10 : 0};
  },
  async makeDirectoryAsync() {},
  async readDirectoryAsync() { return [...files]; },
  async deleteAsync(uri) { files.delete(uri.split('/').pop()); },
  async downloadAsync(url, destination) {
    assert.match(url, /^https:\/\/signed\.example\//);
    files.add(destination.split('/').pop());
    return {status: 200};
  },
};
const cacheModule = loadTypeScript('../mobile/src/lib/momentsWidgetCache.ts', {
  'expo-file-system/legacy': fileSystem,
  'expo-widgets': {widgetsDirectory: '/widget-shared'},
  './momentsApi': {
    async momentsApi(_endpoint, body) {
      requestedUrls = body.objectKeys;
      return {urls: Object.fromEntries(body.objectKeys.map(key => [key, {url: `https://signed.example/${key}`, expiresAt: 1}]))};
    },
  },
  './supabase': {
    supabase: {
      rpc(name, args) {
        posterNameQuery = {name, args};
        return Promise.resolve({
          data: [
            {member_id: 'member-a', display_name: 'Alex'},
            {member_id: 'member-b', display_name: 'Sam'},
          ],
          error: null,
        });
      },
      from(table) {
        assert.equal(table, 'moments');
        return {
          select(columns) {
            queries.columns = columns;
            return this;
          },
          eq(column, value) {
            queries.scope = [column, value];
            return this;
          },
          order(column, options) {
            queries.order = [column, options];
            return this;
          },
          limit(value) {
            queries.limit = value;
            return Promise.resolve({data: records, error: null});
          },
        };
      },
    },
  },
  '../widgets/momentsWidgetTypes': {
    EMPTY_MOMENTS_WIDGET: {moments: [], deepLink: 'mobile://notes?showMoments=1'},
  },
});

async function runCacheChecks() {
  const props = await cacheModule.fetchLatestMomentsWidgetProps('workspace-a', () => true);
  assert.equal(queries.scope[0], 'user_id');
  assert.equal(queries.scope[1], 'workspace-a', 'database query is scoped to the selected workspace owner');
  assert.match(queries.columns, /posted_by/, 'the widget fetches the actual Moment poster ID');
  assert.equal(queries.limit, 2, 'only the two newest Moments are requested');
  assert.deepEqual(queries.order, ['captured_at', {ascending: false}], 'the query is newest-first');
  assert.deepEqual(posterNameQuery, {
    name: 'list_moment_member_names',
    args: {p_owner_id: 'workspace-a', p_member_ids: ['member-a', 'member-b']},
  }, 'poster names are resolved through the authorized workspace member lookup');
  assert.deepEqual(requestedUrls, records.map(record => record.object_key), 'fresh signed URLs are requested only for uncached images');
  assert.equal(props.moments.length, 2);
  assert.deepEqual(props.moments.map(moment => moment.posterName), ['Alex', 'Sam']);
  assert.ok(props.moments.every(moment => !JSON.stringify(moment).includes('signed.example')));
  assert.ok(props.moments.every(moment => !JSON.stringify(moment).includes('access_token')));

  requestedUrls = [];
  assert.equal(await cacheModule.fetchLatestMomentsWidgetProps('workspace-a', () => false), null);
  assert.deepEqual(requestedUrls, [], 'a workspace switch during a query prevents thumbnail URL retrieval');

  files.add('smartroom-moments-widget-keep.jpg');
  files.add('smartroom-moments-widget-race.jpg');
  const keepProps = {
    moments: [{id: 'keep', thumbnailUri: '/widget-shared/smartroom-moments-widget-keep.jpg', posterName: 'Alex', caption: '', capturedLabel: ''}],
    deepLink: 'mobile://notes?showMoments=1',
  };
  await cacheModule.pruneMomentsWidgetCache(keepProps, () => false);
  assert.ok(files.has('smartroom-moments-widget-race.jpg'), 'an obsolete workspace sync cannot prune cache files');
  await cacheModule.pruneMomentsWidgetCache(keepProps);
  assert.ok(files.has('smartroom-moments-widget-keep.jpg'), 'pruning preserves current widget thumbnails');
  assert.ok(files.has('unrelated-image.jpg'), 'pruning leaves files outside the widget cache prefix untouched');
  assert.equal(files.has('smartroom-moments-widget-old.jpg'), false, 'pruning removes stale widget thumbnails');

  let clearedSnapshot;
  await cacheModule.clearMomentsWidgetCache({updateSnapshot(propsValue) { clearedSnapshot = propsValue; }});
  assert.equal(clearedSnapshot.moments.length, 0, 'cache invalidation replaces the widget snapshot');
  assert.deepEqual([...files], ['unrelated-image.jpg'], 'cache invalidation deletes only widget-owned thumbnails');
}

const widgetsConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '../mobile/app.json'), 'utf8'));
const widgetDefinition = widgetsConfig.expo.plugins.find(entry => Array.isArray(entry) && entry[0] === 'expo-widgets')[1].widgets[0];
const widgetTypes = fs.readFileSync(path.join(__dirname, '../mobile/src/widgets/momentsWidgetTypes.ts'), 'utf8');
const iosWidget = fs.readFileSync(path.join(__dirname, '../mobile/src/widgets/MomentsWidget.ios.tsx'), 'utf8');
const androidWidget = fs.readFileSync(path.join(__dirname, '../mobile/src/widgets/MomentsWidget.android.tsx'), 'utf8');
const notesPage = fs.readFileSync(path.join(__dirname, '../mobile/src/app/(tabs)/notes.tsx'), 'utf8');
const momentsTab = fs.readFileSync(path.join(__dirname, '../mobile/src/components/MomentsTab.tsx'), 'utf8');
assert.deepEqual(widgetDefinition.ios.supportedFamilies, ['systemSmall'], 'iOS exposes the 2x2-equivalent small widget size');
assert.equal(widgetDefinition.android.targetCellWidth, 2, 'Android widget is two cells wide');
assert.equal(widgetDefinition.android.targetCellHeight, 2, 'Android widget is two cells high');
assert.equal(widgetDefinition.android.resizeMode, 'none', 'Android widget stays at its 2x2 footprint');
assert.match(widgetTypes, /mobile:\/\/notes\?showMoments=1/);
assert.match(iosWidget, /widgetURL\(props\.deepLink\)/, 'iOS widget opens the Notes deep link');
assert.match(iosWidget, /containerRelativeFrame\(\{axes: 'both'\}\)/, 'iOS widget fills its square family');
assert.match(iosWidget, /clipShape\('roundedRectangle', 22\)/, 'iOS widget clips its content to rounded corners');
assert.match(iosWidget, /aspectRatio\(\{contentMode: 'fit'\}\)/, 'iOS displays the full photo without cropping');
assert.match(iosWidget, /const moment = props\.moments\[0\]/, 'iOS displays the latest Moment as a single photo');
assert.match(iosWidget, /moment\.posterName/, 'iOS widget displays the poster name');
assert.doesNotMatch(iosWidget, /Latest Moments|rotationEffect|shadow\(/, 'iOS widget has no heading or piled photo effects');
assert.match(androidWidget, /openURL\(props\.deepLink\)/, 'Android widget opens the Notes deep link');
assert.match(androidWidget, /fillMaxSize\(\)/, 'Android image fills the square widget bounds');
assert.match(androidWidget, /clip\(Shapes\.RoundedCorner\(22\)\)/, 'Android widget clips its content to rounded corners');
assert.match(androidWidget, /contentScale="fit"/, 'Android displays the full photo without cropping');
assert.match(androidWidget, /const moment = props\.moments\[0\]/, 'Android displays the latest Moment as a single photo');
assert.match(androidWidget, /moment\.posterName/, 'Android widget displays the poster name');
assert.doesNotMatch(androidWidget, /Latest Moments|rotate\(/, 'Android widget has no heading or piled photo effects');
assert.match(notesPage, /showMoments === '1'/, 'Notes reads the viewer deep-link parameter');
assert.match(notesPage, /galleryVisible=\{\(momentsOpen \|\| showMoments === '1'\) && momentsAllowed\}/, 'the query parameter keeps the viewer open until it is dismissed');
assert.match(notesPage, /requestMomentsWidgetRefresh\(\)/, 'posting a Moment triggers a widget refresh');
assert.match(momentsTab, /function MomentReactionPressable/, 'gallery and viewer photos share the reaction gesture component');
assert.match(momentsTab, /accessibilityHint=\{item\.status === 'uploaded' \? 'Hold the photo, then drag to a reaction'/, 'uploaded gallery photos expose the hold-to-react action');
assert.match(momentsTab, /const combinedGesture = useSimultaneousGestures\(gesture, tap\)/, 'gallery taps and hold-to-react gestures compose without a Pressable responder conflict');
assert.match(momentsTab, /onReactionStart=\{\(target, x, y\) => openReactionPicker\(target, x, y, 'gallery'/, 'gallery photos open the reaction picker on hold');
assert.match(momentsTab, /onReactionEnd=\{saveHoveredReaction\}/, 'releasing over a reaction selects it for the gallery photo');
assert.match(momentsTab, /<KeyboardAvoidingView[\s\S]*behavior=\{Platform\.OS === 'ios' \? 'padding' : 'height'\}/, 'comment composer view adjusts above the keyboard on both platforms');
assert.match(momentsTab, /<MomentSocial[\s\S]*momentId=\{viewerItem\.id\}/, 'the viewer comment composer remains attached to the active gallery photo');

runCacheChecks().then(() => {
  console.log('Moments widget scope, cache, refresh, and tap-through checks passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
