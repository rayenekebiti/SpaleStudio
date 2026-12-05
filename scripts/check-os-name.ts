import { readFileSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  const { osName } = await import('../src/renderer/components/layout/os-name');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  {
    const cases: Array<[string, string | null]> = [
      ['Windows', 'Windows'],
      ['macOS', 'macOS'],
      ['Linux', 'Linux'],
      ['Android', null],
      ['Chrome OS', null],
      ['Chromium OS', null],
      ['iOS', null],
      ['Unknown', null],
      ['Fuchsia', null],
    ];
    for (const [platform, want] of cases) {
      check(`userAgentData "${platform}" reads as ${want ?? 'nothing'}`,
        osName('Win32', { platform }) === want, osName('Win32', { platform }));
    }
    check('and it is asked FIRST — a phone reporting the Linux kernel is not Linux',
      osName('Linux armv8l', { platform: 'Android' }) === null,
      osName('Linux armv8l', { platform: 'Android' }));
    check('case is not part of the answer', osName(null, { platform: 'WINDOWS' }) === 'Windows');
    check('nor is stray whitespace', osName(null, { platform: '  macOS ' }) === 'macOS');
    check('an empty userAgentData falls through to navigator.platform',
      osName('MacIntel', { platform: '' }) === 'macOS', osName('MacIntel', { platform: '' }));
  }

  {
    const cases: Array<[string, string | null]> = [
      ['Win32', 'Windows'],
      ['Win64', 'Windows'],
      ['Windows', 'Windows'],
      ['MacIntel', 'macOS'],
      ['MacPPC', 'macOS'],
      ['Linux x86_64', 'Linux'],
      ['Linux i686', 'Linux'],
      ['X11', 'Linux'],
      ['Linux', 'Linux'],
      ['Linux armv8l', null],
      ['Linux aarch64', null],
      ['iPhone', null],
      ['', null],
      ['   ', null],
    ];
    for (const [platform, want] of cases) {
      check(`navigator.platform "${platform}" reads as ${want ?? 'nothing'}`,
        osName(platform) === want, osName(platform));
    }
    check('null and undefined are the same as absent',
      osName(null) === null && osName(undefined) === null && osName(null, null) === null);
  }

  {
    const words = ['Windows', 'macOS', 'Linux'];
    const answers = ['Win32', 'MacIntel', 'Linux x86_64'].map((p) => osName(p));
    check('every answer is one of the three words, with nothing appended',
      answers.every((a) => a !== null && words.includes(a)), answers);
    check('and no answer carries a version, an architecture or a build number',
      answers.every((a) => !!a && !/[0-9()._]/.test(a)), answers);
  }

  {
    check('called with no arguments it answers null rather than reaching for a global',
      osName() === null);

    const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'layout', 'os-name.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    check('the module itself never touches navigator, window or document',
      !/\b(navigator|window|document)\b/.test(code), code.match(/\b(navigator|window|document)\b/g));
    check('and it imports nothing, so it can be checked without a browser',
      !/^\s*import\s/m.test(code));
  }

  {
    const foot = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'layout', 'SidebarFooter.tsx'), 'utf8');
    check('the footer hands in both sources rather than letting os-name guess',
      foot.includes('osName(nav.platform') && foot.includes('nav.userAgentData'), null);
    check('and it does not ask the shell for a system report instead',
      !foot.includes('systemGetInfo'));
    check('the footer draws the word only when there is one',
      /\{os && <\w+ className="sb-foot-system"/.test(foot), null);
  }

  console.log(failures === 0 ? '\nAll OS-name checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
