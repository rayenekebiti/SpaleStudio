const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spale-roster-setup-'));
let server;

const themes = [...new Set([...fs.readFileSync(path.join(repo, 'src/renderer/styles/themes.css'), 'utf8').matchAll(/data-theme=['"]([a-z-]+)['"]/g)].map(m => m[1]))];

async function main() {
  assert(process.env.SPALE_BUS_HELPER, 'Run inside SpaleStudio with the workspace Browser helper.');
  fs.mkdirSync(artifact, { recursive: true });
  const bundle = await esbuild.build({
    stdin: { resolveDir: repo, loader: 'tsx', contents: `
      import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
      import { SwarmWizard } from './src/renderer/components/swarm/SwarmWizard';
      import { saveSwarmDraft, loadSwarmDraft, clearSwarmDraft } from './src/renderer/lib/swarm-wizard-drafts';
      const f = window.f = { calls: [], key: 'roster-setup-fixture', project: 'roster-setup-project' };
      // What three installed CLIs offer, as the shell would report it. Gemini has no effort option.
      const opt = (flag, choices, extra) => ({ flag, separator: ' ', choices, suggestions: [], help: '', source: 'help', ...extra });
      const CAPS = {
        claude: { model: opt('--model', ['opus', 'sonnet', 'haiku']), effort: opt('--effort', ['low', 'medium', 'high', 'max']) },
        codex: { model: opt('--model', ['gpt-5.2-codex', 'gpt-5.2']), effort: opt('-c', ['low', 'medium', 'high'], { configKey: 'model_reasoning_effort' }) },
        gemini: { model: opt('--model', ['gemini-3-pro']), effort: null },
      };
      window.spalestudio = {
        pickerListFolders: async () => ({ ok: true, folders: [] }), getHomePath: async () => 'C:/Users/fixture',
        resourceSnapshot: async () => ({ settings: { maxLogicalAgents: 100 } }), fsSearch: async () => [], fsReadDirectory: async () => [],
        cliCapabilities: async (id) => CAPS[id] ? { cli: id, installed: true, version: '1.0.0', checkedAt: Date.now(), ...CAPS[id] } : { cli: id, installed: false, checkedAt: Date.now() },
        onCliCapabilities: () => () => {},
      };
      const roles = ['coordinator', 'builder', 'builder', 'reviewer', 'scout'];
      f.seed = (kind) => ({ step: 'agents', name: '', goal: 'Fixture mission', root: 'F:/fixture/SpaleStudio', folderSelected: true,
        slots: roles.map((role, i) => kind === 'mixed'
          ? (i === 4 ? { id: 'slot-5', role, autoApprove: false, agentType: 'gemini' }
            : { id: 'slot-' + (i + 1), role, autoApprove: false, agentType: i === 0 ? 'claude' : 'codex', model: i === 0 ? 'opus' : 'gpt-5.2-codex', effort: i === 0 ? 'high' : 'medium' })
          : { id: 'slot-' + (i + 1), role, autoApprove: false, agentType: 'claude' }),
        files: [], skills: [], customSkills: [], skillOverrides: {}, preset: null, expanded: null });
      let root;
      f.mount = (seed) => {
        if (root) flushSync(() => root.unmount());
        if (seed === null) clearSwarmDraft(f.key, f.project);
        else if (seed) saveSwarmDraft(f.key, 1, f.project, seed);
        root = createRoot(document.getElementById('root'));
        root.render(<SwarmWizard draftKey={f.key} onCreateSwarm={(request) => f.calls.push(request)} />);
      };
      f.draft = () => loadSwarmDraft(f.key, 1, f.project);
      // The sentence the All agents panel says about the team.
      f.said = () => document.querySelector('.ssw-setup-head span')?.textContent;
      f.cards = () => [...document.querySelectorAll('.ssw-agent')];
      // What each card's own fields say, "Codex/gpt-5.2/medium".
      f.fields = () => f.cards().map((card) => [...card.querySelectorAll('.ssw-compact b')].map((b) => b.textContent).join('/'));
      f.shared = () => [...document.querySelectorAll('.ssw-setup-shared .ssw-picker-text b')].map((b) => b.textContent).join('/');
      // What the draft holds for every agent, "codex/gpt-5.2/medium".
      f.engines = () => (f.draft()?.slots ?? []).map((s) => [s.agentType, s.model || '', s.effort || ''].join('/'));
      f.all = (engine) => f.engines().length > 0 && f.engines().every((e) => e === engine);
      f.pick = (text) => { const row = [...document.querySelectorAll('.ssw-menu [role=option]')].find((o) => o.querySelector('b')?.textContent === text); if (!row) throw Error('No option ' + text); row.click(); };
      f.options = () => [...document.querySelectorAll('.ssw-menu [role=option] b')].map((b) => b.textContent);
      // Colours as the browser resolved them: rgb()/rgba() and the color(srgb …) a color-mix computes to.
      f.rgba = (value) => {
        let m = value.match(/^rgba?\\(([^)]+)\\)$/);
        if (m) { const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
        m = value.match(/^color\\(srgb ([^)]+)\\)$/);
        if (m) { const p = m[1].split(/[\\s\\/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
        return [0, 0, 0, 0];
      };
      const over = (under, [r, g, b, a]) => [under[0] * (1 - a) + r * a, under[1] * (1 - a) + g * a, under[2] * (1 - a) + b * a];
      // The ground under an element: every ancestor's fill, laid over the one beneath it.
      f.ground = (el) => { const fills = []; for (let n = el; n; n = n.parentElement) fills.push(f.rgba(getComputedStyle(n).backgroundColor)); return fills.reverse().reduce(over, [255, 255, 255]); };
      const lum = (c) => { const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]); };
      f.ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
      // An element's text against its own ground, and against the bare page: [on its surface, on the page].
      f.contrast = (el) => { const ink = f.rgba(getComputedStyle(el).color); const own = f.ground(el); const page = f.ground(document.querySelector('.ssw-col')); return [f.ratio(over(own, ink), own), f.ratio(over(page, ink), page)]; };
      f.mount(f.seed('uniform'));
    ` },
    bundle: true, write: false, outdir: path.join(repo, '.check-out'), platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
    plugins: [{ name: 'fixture-services', setup(build) {
      build.onLoad({ filter: /[\\/]stores[\\/](project|file-explorer|resource|stage)-store\.ts$/ }, args => {
        const name = path.basename(args.path);
        const store = state => `((s)=>Object.assign(fn=>fn?fn(s):s,{getState:()=>s,setState:()=>{},subscribe:()=>()=>{}}))(${state})`;
        const own = name === 'project-store.ts' ? { useProjectStore: store(`{currentProject:{metadata:{id:'roster-setup-project'}}}`) }
          : name === 'file-explorer-store.ts' ? { useFileExplorerStore: store(`{rootPath:'F:/fixture/SpaleStudio'}`) }
          : name === 'resource-store.ts' ? { useResourceStore: store(`{snapshot:{settings:{maxLogicalAgents:100}}}`) }
          : { useStageStore: store(`{setStage:()=>{}}`), stepStage: `label=>label` };
        const names = new Set(Object.keys(own));
        for (const m of fs.readFileSync(args.path, 'utf8').matchAll(/^export\s+(?:const|let|var|function|async function|class)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
        return { contents: [...names].map(n => `export const ${n}=${own[n] ?? '()=>undefined'};`).join(''), loader: 'ts' };
      });
      build.onLoad({ filter: /[\\/]FolderPicker\.tsx$/ }, () => ({ contents: `export const pickFolder=async()=> 'F:/fixture/SpaleStudio';`, loader: 'ts' }));
      build.onLoad({ filter: /[\\/]swarm[\\/]mailbox\.ts$/ }, () => ({ contents: `export const rebindKnowledgeSources=async(root,files)=>files;`, loader: 'ts' }));
    } }],
  });
  const js = bundle.outputFiles.find(o => o.path.endsWith('.js')).text;
  const swarmCss = bundle.outputFiles.filter(o => o.path.endsWith('.css')).map(o => o.text).join('\n');
  const css = ['tokens', 'themes', 'motion', 'global', 'components', 'primitives'].map(name => fs.readFileSync(path.join(repo, 'src/renderer/styles', name + '.css'), 'utf8')).join('\n');
  const route = '/roster-setup-' + Date.now();
  let complete;
  const result = new Promise(resolve => { complete = resolve; });
  const script = js + '\n(' + verifyPage.toString() + ')(' + JSON.stringify(route + '/result') + ',' + JSON.stringify(themes) + ');';
  const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Roster setup check</title><style>${css}\n${swarmCss}\nhtml,body,#root{height:100%;margin:0}.ssw-root{height:100%}</style></head><body><div id="root"></div><script src="${route}/app.js"></script></body></html>`;
  const read = (req, limit, done) => { let body = ''; req.on('data', chunk => { body += chunk; if (body.length > limit) req.destroy(); }); req.on('end', () => done(body)); };
  server = http.createServer((req, res) => {
    if (req.url === route) { console.log('Workspace Browser loaded fixture'); res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); }
    else if (req.url === route + '/app.js') { res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.end(script); }
    else if (req.url === route + '/progress' && req.method === 'POST') read(req, 8192, body => { console.log(body); res.end('ok'); });
    else if (req.url === route + '/result' && req.method === 'POST') read(req, 262144, body => { try { complete(JSON.parse(body)); res.end('ok'); } catch { res.statusCode = 400; res.end(); } });
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + route;
  const opened = spawnSync(process.execPath, [process.env.SPALE_BUS_HELPER, 'browser', url], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
  assert.equal(opened.status, 0, 'Workspace Browser helper must accept the preview');
  let timeout;
  const outcome = await Promise.race([result, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('The workspace Browser did not return test results.')), 90000); })]).finally(() => clearTimeout(timeout));
  fs.writeFileSync(path.join(artifact, 'result.json'), JSON.stringify(outcome, null, 2));
  assert.deepEqual(outcome.errors, [], 'Browser test failures');
  console.log(outcome.checks.length + ' checks passed on ' + themes.length + ' themes. Evidence: ' + artifact);
}

async function verifyPage(resultUrl, themes) {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const checks = [], errors = [], measurements = {};
  window.addEventListener('error', event => errors.push(event.message));
  window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
  const evaluate = async expression => (0, eval)(expression);
  const until = async expression => { for (let i = 0; i < 80; i++) { if (await evaluate(expression)) return; await pause(100); } throw Error('Timed out: ' + expression + ' ' + errors.join('\n')); };
  const progress = message => fetch(resultUrl.replace(/result$/, 'progress'), { method: 'POST', body: message });
  const check = async (name, expression) => { try { await until(expression); } catch { throw Error(name + ' [' + JSON.stringify({ all: f.shared(), said: f.said(), fields: f.fields(), engines: f.engines() }) + ']'); } checks.push(name); await progress('PASS ' + name); };
  const click = async selector => { const el = document.querySelector(selector); if (!el) throw Error('Nothing at ' + selector); el.click(); await pause(150); };
  const choose = async (selector, option) => { await click(selector); await until(`f.options().includes(${JSON.stringify(option)})`); f.pick(option); await pause(150); };
  const mounted = async () => { await until(`f.cards().length>0 && !document.querySelector('.ssw-setup').closest('fieldset').disabled`); await pause(200); };
  const allPicker = n => `.ssw-setup-shared .ssw-picker:nth-child(${n}) .ssw-picker-btn`;
  const field = (slot, kind) => `[data-slot-id="${slot}"] .ssw-compact[data-kind="${kind}"]`;
  try {
    await progress('Fixture running');
    await until(`window.f && f.cards().length===5 && !document.querySelector('.ssw-foot .ssw-launch').disabled`);
    await pause(350);

    await check('The step asks once for everybody and again on every card, with no mode to choose first',
      `f.shared()==='Claude/Default/Default' && f.fields().length===5 && f.fields().every(x=>x==='Claude/Default/Default') && !document.querySelector('.ssw-seg')`);
    await check('And says the team in one sentence', `f.said()==='All 5 on Claude'`);
    await check('Each card says what its role is for, on one line', `f.cards().every(card=>{const line=card.querySelector('.ssw-agent-title > span');return line.textContent.length>20 && line.getBoundingClientRect().height<20})`);
    await choose(allPicker(1), 'Codex');
    await check('One press gives every agent the CLI, and drops a model and effort in the old CLI\'s words', `f.all('codex//') && f.shared()==='Codex/Default/Default' && f.fields().every(x=>x==='Codex/Default/Default')`);
    await click(allPicker(2));
    await check('The model list is what that CLI offers, with its default first', `f.options().join(',')==='Default,gpt-5.2-codex,gpt-5.2'`);
    f.pick('gpt-5.2'); await pause(150);
    await choose(allPicker(3), 'high');
    await check('The model and the effort land on every agent and show on every card',
      `f.all('codex/gpt-5.2/high') && f.shared()==='Codex/gpt-5.2/high' && f.fields().every(x=>x==='Codex/gpt-5.2/high') && f.said()==='All 5 on Codex · gpt-5.2 · high'`);
    await click('.ssw-add');
    await check('An added agent joins on what the team runs, its card open on the role alone',
      `f.engines().length===6 && f.all('codex/gpt-5.2/high') && f.cards()[5].classList.contains('is-open') && f.cards()[5].querySelectorAll('.ssw-agent-body .ssw-picker-btn').length===1`);
    await click('.ssw-preset');
    await check('A preset changes who is in the team, not what the team runs on', `f.engines().length===2 && f.all('codex/gpt-5.2/high')`);

    await evaluate(`window.second=f.cards()[1].dataset.slotId`);
    await click(field(second, 'model'));
    await check('A field on a card drops the options that agent\'s CLI offers', `f.options().join(',')==='Default,gpt-5.2-codex,gpt-5.2'`);
    f.pick('gpt-5.2-codex'); await pause(150);
    await check('A pick changes that agent alone and leaves its card closed', `f.engines().join(' ')==='codex/gpt-5.2/high codex/gpt-5.2-codex/high' && !f.cards()[1].classList.contains('is-open')`);
    await check('The picker for everybody then says Mixed, and the sentence counts who is left',
      `f.shared()==='Codex/Mixed/high' && f.said()==='1 of 2 on Codex · gpt-5.2 · high, the rest set on their own'`);
    await choose(field(second, 'cli'), 'Gemini');
    await check('A CLI with no effort option keeps the field, switched off and saying so',
      `f.fields()[1]==='Gemini/Default/No effort option' && document.querySelector('${field('SLOT', 'effort')}'.replace('SLOT',second)).disabled && f.engines()[1]==='gemini//'`);
    await check('On several CLIs there is no one model to pick for everybody, and the effort still speaks for the agents that have one',
      `f.shared()==='Mixed/Mixed/high' && document.querySelector('${allPicker(2)}').disabled && !document.querySelector('${allPicker(3)}').disabled`);
    measurements.listWidth = document.querySelector('.ssw-agents').clientWidth;
    await check('The three fields sit in one row and none is cut by its card', `document.querySelector('.ssw-agents').clientWidth<=400 || f.cards().every(card=>{const row=[...card.querySelectorAll('.ssw-compact')].map(b=>b.getBoundingClientRect());return row.length===3 && row.every(r=>Math.abs(r.top-row[0].top)<1 && Math.abs(r.height-34)<1) && card.scrollWidth<=card.clientWidth+1})`);
    await choose(allPicker(1), 'Claude');
    await check('A pick for everybody makes a mixed team one again', `f.all('claude//') && f.shared()==='Claude/Default/Default' && f.said()==='All 2 on Claude'`);

    await evaluate(`f.mount(f.seed('mixed'))`); await mounted();
    await check('A team on several CLIs opens as it was left, each card on its own setup',
      `f.cards().length===5 && f.shared()==='Mixed/Mixed/Mixed' && f.fields()[0]==='Claude/opus/high' && f.fields()[1]==='Codex/gpt-5.2-codex/medium' && f.fields()[4]==='Gemini/Default/No effort option'`);
    await click(allPicker(3));
    await check('The effort for everybody lists every word any of the CLIs takes', `f.options().join(',')==='Default,low,medium,high,max'`);
    f.pick('low'); await pause(150);
    await check('One press gives the same effort to every agent whose CLI has one, whatever CLI it is on',
      `f.engines().join(' ')==='claude/opus/low codex/gpt-5.2-codex/low codex/gpt-5.2-codex/low codex/gpt-5.2-codex/low gemini//' && f.shared()==='Mixed/Mixed/low'`);
    await choose(allPicker(3), 'max');
    await check('A word only one CLI knows goes to that CLI alone, and the others keep theirs', `f.engines()[0]==='claude/opus/max' && f.engines()[1]==='codex/gpt-5.2-codex/low' && f.shared()==='Mixed/Mixed/Mixed'`);
    await pause(400); await evaluate(`f.mount()`); await mounted();
    await check('Everything chosen comes back with the draft', `f.cards().length===5 && f.fields()[0]==='Claude/opus/max' && f.fields()[1]==='Codex/gpt-5.2-codex/low' && f.shared()==='Mixed/Mixed/Mixed'`);

    await evaluate(`document.querySelector('.ssw-col').style.maxWidth='372px'`); await pause(250);
    await check('In a narrow builder the fields stack and still fit their card', `f.cards().every(card=>{const row=[...card.querySelectorAll('.ssw-compact')].map(b=>b.getBoundingClientRect());return row[1].top>row[0].top+30 && row[2].top>row[1].top+30 && card.scrollWidth<=card.clientWidth+1})`);
    await check('So do the pickers for everybody, and the names stay on one line',
      `(()=>{const panel=document.querySelector('.ssw-setup');const row=[...panel.querySelectorAll('.ssw-picker-btn')].map(b=>b.getBoundingClientRect());return row[1].top>row[0].bottom && row[2].top>row[1].bottom && panel.scrollWidth<=panel.clientWidth+1 && [...document.querySelectorAll('.ssw-setup-head b, .ssw-agent-title b')].every(b=>b.getBoundingClientRect().height<22)})()`);
    await evaluate(`document.querySelector('.ssw-col').style.maxWidth=''`); await pause(250);

    const loud = ['.ssw-setup-head b', '.ssw-setup-shared .ssw-picker-btn:not(:disabled) .ssw-picker-text b', '.ssw-setup-shared .ssw-picker-btn:disabled .ssw-picker-text b', '.ssw-compact:not(.is-off) b', '.ssw-agent-title b', '.ssw-preset.is-on b', '.ssw-preset:not(.is-on) b', '.ssw-mode.is-on b', '.ssw-mode:not(.is-on) b', '.ssw-add'];
    const quiet = ['.ssw-setup-head span', '.ssw-setup .ssw-picker > label', '.ssw-setup-shared .ssw-picker-btn:not(:disabled) .ssw-picker-text span', '.ssw-setup-shared .ssw-picker-btn:disabled .ssw-picker-text span', '.ssw-compact span', '.ssw-compact.is-off b', '.ssw-agent-title > span', '.ssw-preset.is-on span', '.ssw-preset:not(.is-on) span', '.ssw-mode.is-on span', '.ssw-mode:not(.is-on) span'];
    const probe = document.querySelector('.ssw-col').appendChild(document.createElement('span'));
    probe.style.cssText = 'position:absolute;color:var(--text-tertiary)';
    const failed = [];
    for (const theme of themes) {
      document.documentElement.dataset.theme = theme;
      await pause(260);
      const floor = Math.min(4.5, f.contrast(probe)[1] * 0.9);
      measurements[theme] = { floor: Math.round(floor * 100) / 100 };
      for (const selector of [...loud, ...quiet]) {
        const el = document.querySelector(selector);
        if (!el) { failed.push(theme + ': nothing at ' + selector); continue; }
        let dim = 1;
        for (let n = el; n; n = n.parentElement) dim *= Number(getComputedStyle(n).opacity);
        if (dim < 0.99) { failed.push(theme + ': ' + selector + ' is faded to ' + dim.toFixed(2)); continue; }
        const [own] = f.contrast(el);
        const needs = loud.includes(selector) ? 4.5 : floor;
        measurements[theme][selector] = Math.round(own * 100) / 100;
        if (own < needs) failed.push(theme + ': ' + selector + ' ' + own.toFixed(2) + ' (needs ' + needs.toFixed(2) + ')');
      }
    }
    document.documentElement.dataset.theme = 'graphite';
    if (failed.length) throw Error('Contrast: ' + failed.join(' | '));
    checks.push('Names and values clear 4.5:1 and quiet text keeps the contrast its theme gives it, on all ' + themes.length + ' themes');
    await progress('PASS contrast on ' + themes.length + ' themes');
  } catch (error) { errors.push(error.stack || String(error)); }
  await fetch(resultUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checks, errors, measurements }) });
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server?.close());
