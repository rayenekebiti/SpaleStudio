#!/usr/bin/env tsx

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SPACE_PRESETS, applyPreset, type SpacePreset } from '../src/renderer/components/workspace/space-presets';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== undefined && !ok ? ` — ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed += 1;
}

const ids = SPACE_PRESETS.map((p) => p.id);
check('the four shapes are solo, pair, workbench, swarm', ids.join(',') === 'solo,pair,workbench,swarm', ids);

const of = (id: string): SpacePreset => SPACE_PRESETS.find((p) => p.id === id)!;
const probes: Array<Record<string, boolean> | null> = [
  null,
  { claude: true },
  { claude: true, codex: true, opencode: true, kimi: true },
  { claude: false },
];

for (const available of probes) {
  const shape = applyPreset(of('pair'), available);
  check(`pair links shell 0 to shell 1 (available=${JSON.stringify(available)})`,
    shape.pair !== null && shape.pair.mainIndex === 0 && shape.pair.reviewerIndex === 1, shape.pair);
  check(`pair is two shells with a reviewer label (available=${JSON.stringify(available)})`,
    shape.shells === 2 && shape.reviewer, shape);
}

for (const preset of SPACE_PRESETS.filter((p) => p.id !== 'pair')) {
  for (const available of probes) {
    const shape = applyPreset(preset, available);
    check(`${preset.id} returns pair null (available=${JSON.stringify(available)})`, shape.pair === null, shape.pair);
    check(`${preset.id} labels no reviewer (available=${JSON.stringify(available)})`, !shape.reviewer);
  }
}
const unknown = applyPreset({ id: 'later' as SpacePreset['id'], name: 'Later', shells: 3, what: '' }, null);
check('an unknown preset id links nothing', unknown.pair === null && !unknown.reviewer, unknown);

{
  const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'workspace', 'WorkspaceSetupWizard.tsx'), 'utf8');
  const fn = (name: string): string => {
    const at = src.indexOf(`const ${name} = `);
    return at === -1 ? '' : src.slice(at, src.indexOf('\n  };', at));
  };
  check('changeLayout clears the pair link', fn('changeLayout').includes('onPairChange?.(null)'));
  check('changeAllocation clears the pair link', fn('changeAllocation').includes('onPairChange?.(null)'));
  check('taking a built-in preset hands its own pair on', fn('takePreset').includes('onPairChange?.(next.pair)'));
  const saved = src.slice(src.indexOf('From a saved workspace'));
  const savedClick = saved.slice(saved.indexOf('onClick='), saved.indexOf('onPickPreset('));
  check('picking a saved workspace clears the pair link before applying it',
    savedClick.includes('onPairChange?.(null)'));
}

console.log(failed === 0 ? '\nAll space-preset checks passed.' : `\n${failed} space-preset check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
