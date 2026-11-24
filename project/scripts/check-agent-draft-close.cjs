const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

(async () => {
  const stubs = {
    'terminal-store': 'export const terminalSerializeAddons = new Map();',
    'terminal-io': 'export const terminalArchiveId = () => undefined;',
    'terminal-history': 'export const retainedTerminalArchive = () => undefined;',
    'UnsavedChangesDialog': 'export const confirmUnsavedChanges = async () => "cancel";',
  };
  const build = await esbuild.build({
    absWorkingDir: path.resolve(__dirname, '..'), entryPoints: ['src/renderer/stores/project-store.ts'],
    bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', define: { 'import.meta.env.DEV': 'false' },
    plugins: [{ name: 'unrelated-ui-ports', setup(builder) {
      builder.onResolve({ filter: /(?:terminal-store|terminal-io|terminal-history|UnsavedChangesDialog)$/ }, args => {
        const name = args.path.split('/').at(-1); return { path: name, namespace: 'test-ui-port' };
      });
      builder.onLoad({ filter: /.*/, namespace: 'test-ui-port' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    } }],
  });
  const compiled = new Module(path.join(__dirname, '.agent-draft-close.cjs'), module);
  compiled.filename = path.join(__dirname, '.agent-draft-close.cjs'); compiled.paths = module.paths;
  compiled._compile(build.outputFiles[0].text, compiled.filename);
  const store = compiled.exports.useProjectStore;
  let confirmations = 0, promptAnswer = 1;
  global.window = { spalestudio: {
    confirmClose: async () => { confirmations++; },
    projectClearSession: async () => {}, showCloseDialog: async () => promptAnswer,
  } };
  const states = [
    { name: 'clean saved project', state: { currentProject: {}, currentFilePath: 'project.spv', isDirty: false } },
    { name: 'no project', state: { currentProject: null, currentFilePath: null, isDirty: false } },
    { name: 'saved after prompt', answer: 0, state: { currentProject: {}, currentFilePath: 'project.spv', isDirty: true } },
    { name: 'discard project edits', answer: 1, state: { currentProject: {}, currentFilePath: 'project.spv', isDirty: true } },
    { name: 'temporary project', answer: 1, state: { currentProject: {}, currentFilePath: null, isDirty: true } },
  ];
  for (const sample of states) {
    promptAnswer = sample.answer ?? 1; confirmations = 0;
    store.setState({ ...sample.state, saveProject: async () => true, saveProjectAs: async () => true });
    await assert.rejects(store.getState().handleBeforeClose(async () => { throw new Error('Draft disk write failed'); }), /Draft disk write failed/);
    assert.equal(confirmations, 0, sample.name + ': failed draft cannot approve native close');
    let checks = 0;
    await store.getState().handleBeforeClose(async () => { checks++; });
    assert.equal(confirmations, 1, sample.name + ': durable draft allows normal close');
    assert.equal(checks, 1, sample.name + ': final check runs exactly once');
  }
  promptAnswer = 2; confirmations = 0;
  store.setState({ currentProject: {}, currentFilePath: 'project.spv', isDirty: true });
  await store.getState().handleBeforeClose(async () => { throw new Error('should not prepare after cancellation'); });
  assert.equal(confirmations, 0, 'Cancelled project dialog never closes');
  console.log('PASS agent draft close: five production close paths reject failed durability; successful flush and cancellation preserve existing behavior');
})().catch(error => { console.error(error); process.exitCode = 1; });
