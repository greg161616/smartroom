const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../mobile/node_modules/typescript');

const filename = path.resolve(__dirname, '../mobile/src/lib/functionErrorMessage.ts');
const source = fs.readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
});
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(compiled.outputText, filename);

async function run() {
  const {functionErrorMessage} = loaded.exports;
  const authError = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: new Response(JSON.stringify({error: 'Email provider rejected the request.'}), {status: 502}),
  });
  assert.equal(
    await functionErrorMessage(authError, 'household-invite'),
    'HTTP 502: Email provider rejected the request.',
  );

  const rpcError = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: new Response(JSON.stringify({
      error: JSON.stringify({code: 'PGRST202', message: 'Invite RPC is missing.'}),
    }), {status: 404}),
  });
  assert.equal(await functionErrorMessage(rpcError, 'household-invite'), 'HTTP 404: Invite RPC is missing.');

  console.log('Household invite errors include the Edge Function response details.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
