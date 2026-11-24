import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type Rec = {
  scope: 'user' | 'project';
  program: string;
  name: string;
  title: string;
  path: string;
  root: string;
  modifiedMs: number;
};

const HOME = 'C:\\Users\\you';

function rec(over: Partial<Rec> & Pick<Rec, 'scope' | 'program' | 'name'>): Rec {
  const root =
    over.root
    ?? (over.scope === 'user' && over.program === 'spalestudio'
      ? `${HOME}\\.spalecontest\\skills`
      : over.scope === 'user'
        ? `${HOME}\\.claude\\skills`
        : `D:\\repo\\.${over.program === 'agents' ? 'agents' : 'claude'}\\skills`);
  return {
    title: '',
    path: `${root}\\${over.name}`,
    root,
    modifiedMs: 1,
    ...over,
  };
}

async function main() {
  const lib = await import('../src/renderer/components/skills/skills-library');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  {
    const cats = lib.SKILL_CATEGORIES as readonly string[];
    check('spaleskills is a category', cats.includes('spaleskills'));
    check('and it is spelled SpaleSkills where anybody reads it',
      lib.categoryLabel('spaleskills') === 'SpaleSkills', lib.categoryLabel('spaleskills'));
    check('SPALE_CATEGORY names it rather than repeating the string',
      lib.SPALE_CATEGORY === 'spaleskills', lib.SPALE_CATEGORY);

    check('the New Skill form does NOT offer it',
      !(lib.FORM_CATEGORIES as string[]).includes('spaleskills'), lib.FORM_CATEGORIES);
    check('and the form still offers the ordinary ones',
      (lib.FORM_CATEGORIES as string[]).includes('security')
      && (lib.FORM_CATEGORIES as string[]).includes('other'));

    const tone = lib.categoryTone('spaleskills');
    check('its colour is tokens, in both themes, and never a literal',
      /^(var\(--|color-mix\()/.test(tone) && !/#[0-9a-f]{3}|rgba?\(|hsla?\(/i.test(tone), tone);
    check('every category colour is still tokens',
      (cats as string[]).every((c) => {
        const t = lib.categoryTone(c);
        return /^(var\(--|color-mix\()/.test(t) && !/#[0-9a-f]{3}|rgba?\(|hsla?\(/i.test(t);
      }));

    check('a file that writes it in any case still lands on it',
      lib.normalizeCategory('SpaleSkills') === 'spaleskills'
      && lib.normalizeCategory('  spaleskills ') === 'spaleskills');
    check('and a category from the future is still Other, not a crash',
      lib.normalizeCategory('whatever-comes-next') === 'other');
  }

  {
    const groups = lib.groupInstalledSkills([
      rec({ scope: 'user', program: 'spalestudio', name: 'seo', modifiedMs: 10 }),
      rec({ scope: 'user', program: 'claude', name: 'seo', modifiedMs: 11 }),
      rec({ scope: 'user', program: 'claude', name: 'figma-use', modifiedMs: 12 }),
    ]);
    check('same-name copies stay separate by location', lib.countInstalled(groups) === 3,
      groups.map((g) => g.rows.map((r) => `${g.key}/${r.name}`)));
    const mine = groups.find((g) => g.key === 'user/spalestudio');
    check('and the row that stays is the one in your own folder',
      mine?.rows.length === 1 && mine.rows[0].name === 'seo');
    check('the own row retains the compatible placement flag',
      mine?.rows[0].placed === true);
    const theirs = groups.find((g) => g.key === 'user/claude');
    check('a skill only Claude Code has keeps its own row',
      theirs?.rows.length === 2 && theirs.rows.some(r => r.name === 'figma-use') && theirs.rows.some(r => r.name === 'seo'),
      theirs?.rows.map((r) => r.name));
    check('and it is not marked placed — placed is about YOUR skills',
      theirs?.rows[0].placed === false);
  }

  {
    const groups = lib.groupInstalledSkills([
      rec({ scope: 'project', program: 'agents', name: 'triage' }),
      rec({ scope: 'user', program: 'claude', name: 'zeta' }),
      rec({ scope: 'project', program: 'claude', name: 'ship' }),
      rec({ scope: 'user', program: 'claude', name: 'alpha' }),
    ]);
    check('the folders come in the order the shelf declares',
      groups.map((g) => g.key).join(' ') === 'user/claude project/claude project/agents',
      groups.map((g) => g.key));
    check('a folder with nothing in it is not a heading with nothing under it',
      !groups.some((g) => g.key === 'user/spalestudio'));
    check('rows inside a folder are in name order',
      groups[0].rows.map((r) => r.name).join(',') === 'alpha,zeta', groups[0].rows.map((r) => r.name));
    check('each folder says which program reads it, in words',
      groups.every((g) => /^[A-Z]/.test(g.label)) && groups.some((g) => g.label.includes(' ')),
      groups.map((g) => g.label));
    check('and a project folder says it is the open one, not just "project"',
      groups.filter((g) => g.scope === 'project').every((g) => /open folder/i.test(g.label)),
      groups.filter((g) => g.scope === 'project').map((g) => g.label));
    check('and carries the folder it came from, for the mono line',
      groups.every((g) => g.root.length > 0));
  }

  {
    const groups = lib.groupInstalledSkills([
      rec({ scope: 'user', program: 'claude', name: 'dup', modifiedMs: 5, title: 'Old' }),
      rec({ scope: 'user', program: 'claude', name: 'dup', modifiedMs: 9, title: 'New' }),
    ]);
    check('the same name twice in one folder is one row', lib.countInstalled(groups) === 1);
    check('and it is the one that was written last',
      groups[0].rows[0].title === 'New' && groups[0].rows[0].modifiedMs === 9, groups[0].rows[0]);

    check('a record with no name is not a row',
      lib.countInstalled(lib.groupInstalledSkills([rec({ scope: 'user', program: 'claude', name: '  ' })])) === 0);

    const future = lib.groupInstalledSkills([rec({ scope: 'user', program: 'kimi', name: 'x' })]);
    check('a folder this build has never heard of still gets a heading',
      future.length === 1 && future[0].rows.length === 1, future);
    check('and it is named by whatever named itself', future[0]?.label === 'kimi');
    check('after the ones we do know about',
      lib.groupInstalledSkills([
        rec({ scope: 'user', program: 'kimi', name: 'x' }),
        rec({ scope: 'user', program: 'claude', name: 'y' }),
      ]).map((g) => g.key).join(' ') === 'user/claude user/kimi');

    check('nothing at all is no groups, not an empty one',
      lib.groupInstalledSkills([]).length === 0);

    const row = (name: string, title: string) => ({ name, title, path: '', modifiedMs: 1, placed: false });
    check('a title that only repeats the folder name is not printed',
      lib.installedSubtitle(row('agents-sdk', 'agents-sdk')) === ''
      && lib.installedSubtitle(row('web-perf', 'Web-Perf')) === '');
    check('and a title that says something new is',
      lib.installedSubtitle(row('spale-seo', 'Reach and ranking')) === 'Reach and ranking');
    check('a file that names nothing prints nothing',
      lib.installedSubtitle(row('x', '')) === '' && lib.installedSubtitle(row('x', '   ')) === '');
  }

  {
    const records = [
      rec({ scope: 'user', program: 'spalestudio', name: 'a' }),
      rec({ scope: 'user', program: 'claude', name: 'b' }),
    ];
    check('the home folder is worked out from the folders themselves',
      lib.homeFromInstalled(records) === HOME, lib.homeFromInstalled(records));
    check('and from Claude Code s folder alone when that is all there is',
      lib.homeFromInstalled([rec({ scope: 'user', program: 'claude', name: 'b' })]) === HOME);
    check('a machine with neither says nothing rather than guessing',
      lib.homeFromInstalled([rec({ scope: 'project', program: 'claude', name: 'c' })]) === '');
    check('forward slashes work the same way',
      lib.homeFromInstalled([
        rec({ scope: 'user', program: 'claude', name: 'b', root: '/home/you/.claude/skills' }),
      ]) === '/home/you');

    check('the folder reads with a tilde',
      lib.shortenRoot(`${HOME}\\.claude\\skills`, HOME) === '~\\.claude\\skills',
      lib.shortenRoot(`${HOME}\\.claude\\skills`, HOME));
    check('and keeps the separator the shell spelled, so it still pastes',
      lib.shortenRoot('/home/you/.claude/skills', '/home/you') === '~/.claude/skills');
    check('Windows is case-blind about it',
      lib.shortenRoot(`c:\\users\\YOU\\.claude\\skills`, HOME) === '~\\.claude\\skills',
      lib.shortenRoot('c:\\users\\YOU\\.claude\\skills', HOME));
    check('a folder that merely starts with the same letters is left alone',
      lib.shortenRoot('C:\\Users\\younger\\.claude\\skills', HOME)
      === 'C:\\Users\\younger\\.claude\\skills');
    check('a project folder elsewhere is left alone',
      lib.shortenRoot('D:\\repo\\.claude\\skills', HOME) === 'D:\\repo\\.claude\\skills');
    check('and with no home to compare against, the path is the path',
      lib.shortenRoot('D:\\repo\\.claude\\skills', '') === 'D:\\repo\\.claude\\skills');
  }

  {
    const now = new Date(2026, 7, 31);
    check('a file written this year says the day and the month',
      lib.formatModifiedDate(new Date(2026, 2, 5, 12).getTime(), now) === '5 Mar',
      lib.formatModifiedDate(new Date(2026, 2, 5, 12).getTime(), now));
    check('an older one says the year too',
      lib.formatModifiedDate(new Date(2024, 10, 19, 12).getTime(), now) === '19 Nov 2024',
      lib.formatModifiedDate(new Date(2024, 10, 19, 12).getTime(), now));
    check('no timestamp draws nothing', lib.formatModifiedDate(0, now) === '');
    check('and neither does nonsense',
      lib.formatModifiedDate(Number.NaN, now) === '' && lib.formatModifiedDate(-5, now) === '');
    check('it is a date, never "3 days ago"',
      !/ago|yesterday|today/i.test(lib.formatModifiedDate(Date.now() - 8.64e7, now)));
  }

  {
    const g = globalThis as unknown as { window?: unknown };
    const had = 'window' in g;
    const before = g.window;

    g.window = {};
    check('no bridge at all is NOT an empty folder',
      (await lib.readInstalledSkills('')).ok === false);

    g.window = { spalestudio: { skillsScanInstalled: () => { throw new Error('no such method'); } } };
    check('an older shell that has never heard of the call is NOT an empty folder',
      (await lib.readInstalledSkills('')).ok === false);

    g.window = { spalestudio: { skillsScanInstalled: async () => ({ error: 'nope' }) } };
    check('and neither is an answer that is not a list',
      (await lib.readInstalledSkills('')).ok === false);

    g.window = { spalestudio: { skillsScanInstalled: async () => undefined } };
    check('nor a bridge that answers nothing at all',
      (await lib.readInstalledSkills('')).ok === false);

    g.window = { spalestudio: { skillsScanInstalled: async () => [] } };
    const looked = await lib.readInstalledSkills('');
    check('a shell that looked and found nothing says so, with a list',
      looked.ok === true && looked.rows.length === 0, looked);

    g.window = {
      spalestudio: {
        skillsScanInstalled: async () => [
          { scope: 'user', program: 'CLAUDE', name: ' seo ', title: ' Ship ', path: 'p', root: 'r', modifiedMs: 7 },
          { scope: 'user', program: 'claude', name: '', title: '', path: '', root: '', modifiedMs: 1 },
          { scope: 'nonsense', program: 'claude', name: 'x', title: '', path: '', root: '', modifiedMs: -3 },
          null,
          'not a record',
        ],
      },
    };
    const answer = await lib.readInstalledSkills('');
    const read = answer.ok ? answer.rows : [];
    check('a real list is a real answer', answer.ok === true);
    check('a junk row is dropped rather than drawn as a nameless skill',
      read.length === 2, read);
    check('the program is folded to lower case, so one folder is one group',
      read[0]?.program === 'claude');
    check('names and titles are trimmed',
      read[0]?.name === 'seo' && read[0]?.title === 'Ship');
    check('a scope this build does not know reads as the user s own',
      read[1]?.scope === 'user');
    check('and an impossible timestamp becomes no timestamp',
      read[1]?.modifiedMs === 0);

    if (had) g.window = before; else delete g.window;
  }

  {
    const copy = (scope: 'user' | 'project', program: string, name: string) => rec({ scope, program, name });
    const index = lib.buildShelfIndex({
      builtinIds: ['spale-security', 'spale-seo', 'Spale-Both'],
      authoredSlugs: ['my-checklist', 'PR-Hygiene', 'spale-mine', 'spale-seo'],
    });
    check('the index folds the case of both lists', index.official.has('spale-both') && index.yours.has('pr-hygiene'));

    const rows = [
      copy('user', 'claude', 'spale-security'), copy('user', 'spalestudio', 'spale-security'),
      copy('user', 'spalestudio', 'spale-release-notes'), copy('user', 'spalestudio', 'pr-hygiene'),
      copy('user', 'claude', 'PR-Hygiene'), copy('user', 'spalestudio', 'landing-page-copy'),
      copy('user', 'spalestudio', 'my-checklist'), copy('user', 'claude', 'my-checklist'),
      copy('user', 'spalestudio', 'untracked-thing'), copy('user', 'spalestudio', 'spale-mine'),
      copy('user', 'claude', 'spale-unknown'), copy('user', 'claude', 'cloudflare-one'),
      copy('project', 'claude', 'repo-skill'), copy('project', 'agents', 'spale-seo'),
      copy('user', 'claude', 'fancy-title'), copy('user', 'kimi', 'zzz'),
    ];
    const groups = lib.groupInstalledSkills(rows);
    const total = lib.countInstalled(groups);
    const shelves = ['official', 'yours', 'other'] as const;
    const per = Object.fromEntries(shelves.map((s) => [s, lib.filterInstalledGroups(groups, s, index)]));
    const keyOf = (g: { key: string }, r: { name: string }) => `${g.key}/${r.name}`;
    const seen = new Map<string, string[]>();
    for (const s of shelves) for (const g of per[s]) for (const r of g.rows) seen.set(keyOf(g, r), [...(seen.get(keyOf(g, r)) ?? []), s]);
    const all = groups.flatMap((g) => g.rows.map((r) => keyOf(g, r)));
    check('no copy is dropped', all.every((k) => seen.has(k)), all.filter((k) => !seen.has(k)));
    check('no copy is on two shelves', [...seen.values()].every((v) => v.length === 1),
      [...seen.entries()].filter(([, v]) => v.length > 1));
    check('the shelf counts add up to the total',
      shelves.reduce((n, s) => n + lib.countInstalled(per[s]), 0) === total,
      [total, shelves.map((s) => lib.countInstalled(per[s]))]);
    check('no folder heading is drawn over an empty list', shelves.every((s) => per[s].every((g) => g.rows.length > 0)));
    check('the input groups are not mutated', lib.countInstalled(groups) === total && groups.every((g) => g.rows.length > 0));

    const cls = (name: string, scope: 'user' | 'project', program: string) => lib.classifyInstalledCopy({ name, scope, program }, index);
    check('the user\'s own draft is yours', cls('pr-hygiene', 'user', 'spalestudio') === 'yours');
    check('and its placed copy in ~/.claude is yours too', cls('PR-Hygiene', 'user', 'claude') === 'yours');
    check('a built-in whose name the user also has is official', cls('spale-seo', 'user', 'spalestudio') === 'official');
    check('a name in the own folder that is no slug is still yours', cls('untracked-thing', 'user', 'spalestudio') === 'yours');
    check('the user\'s own spale-prefixed draft is yours, not official', cls('spale-mine', 'user', 'spalestudio') === 'yours');
    check('an unclaimed spale-prefixed copy is official (the naming of the built-in ones), not other', cls('spale-unknown', 'user', 'claude') === 'official');
    check('a project-scope copy of a built-in is official', cls('spale-seo', 'project', 'agents') === 'official');
    check('case and whitespace are folded', cls(' Spale-Security ', 'user', 'claude') === 'official');
    check('other tools stay other', cls('cloudflare-one', 'user', 'claude') === 'other' && cls('zzz', 'user', 'kimi') === 'other');

    const bare = lib.buildShelfIndex({ builtinIds: ['spale-security'], authoredSlugs: [] });
    check('nothing authored: a prefixed skill is official by its prefix',
      lib.classifyInstalledCopy({ name: 'spale-release-notes', scope: 'user', program: 'spalestudio' }, bare) === 'official'
      && lib.classifyInstalledCopy({ name: 'spale-release-notes', scope: 'user', program: 'claude' }, bare) === 'official');
    check('nothing authored: an unnamed copy is yours in the app folder, other elsewhere',
      lib.classifyInstalledCopy({ name: 'pr-hygiene', scope: 'user', program: 'spalestudio' }, bare) === 'yours'
      && lib.classifyInstalledCopy({ name: 'pr-hygiene', scope: 'user', program: 'claude' }, bare) === 'other');
  }

  {
    const page = readFileSync(
      join(__dirname, '..', 'src', 'renderer', 'components', 'skills', 'SkillsPage.tsx'),
      'utf8',
    );

    check('the page reads the folders through the library, not the bridge',
      page.includes('readInstalledSkills(') && !page.includes('skillsScanInstalled'), null);
    check('and groups them with the checked function rather than by hand',
      page.includes('groupInstalledSkills('));
    check('the second column goes through installedSubtitle, not row.title',
      page.includes('installedSubtitle(') && !/\{row\.title\}/.test(page), null);

    check('the promotional shelf is named for whose it is',
      page.includes('name="Official"'), null);
    check('and NOT by saying the page title back to itself',
      !page.includes('name="SpaleSkills"'), null);
    check('and it is the FIRST shelf on the page',
      page.indexOf('name="Official"') > 0
      && page.indexOf('name="Official"') < page.indexOf('name="Yours"'),
      [page.indexOf('name="Official"'), page.indexOf('name="Yours"')]);
    check('its subtitle does not claim the hub half ships with the app',
      !/ships with the app/.test(page), page.match(/ships with the app[^"]*/));

    check('SpaleSkills is not also printed as a pill on the card',
      /card\.category !== SPALE_CATEGORY/.test(page), null);
    check('nor on the detail screen',
      /selected\.category !== SPALE_CATEGORY/.test(page), null);

    const at = page.indexOf('name="Installed on this computer"');
    check('the shelf that says what is on this machine exists', at > 0);
    const end = page.indexOf('</Section>', at);
    const shelf = at > 0 && end > at ? page.slice(at, end) : '';
    check('it is after Yours — it is a reference, not the offer',
      at > page.indexOf('name="Yours"'), null);

    check('a selected copy opens review; no direct overwrite/delete in the shelf',
      shelf.includes('Review update') && shelf.includes('openCopyReview(group, row)')
      && !/writeUserSkill|deleteUserSkill|installCommunitySkill|action: 'write'/.test(shelf));

    check('the folder is drawn in mono, at the size the plan set',
      /\.sk-inst-root \{[^}]*font-family: var\(--font-mono\)/.test(page)
      && /\.sk-inst-root \{[^}]*font-size: 10\.5px/.test(page), null);
    check('the date is mono and tabular, so a column of them lines up',
      /\.sk-inst-when \{[^}]*font-variant-numeric: tabular-nums/.test(page), null);

    check('the shelf says its states in words — no pill, no badge',
      !/sk-pill|badge/.test(shelf), shelf.match(/sk-pill|badge/g));
    check('no emoji and no exclamation marks in it',
      !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(shelf) && !/[A-Za-z0-9]!/.test(shelf),
      shelf.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|[A-Za-z0-9]!/u));
    check('nothing in the new styles is a colour literal',
      !/\.sk-inst[a-z-]* \{[^}]*(#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\()/.test(page), null);
    check('the shelf requires reviewing a selected copy',
      /Review changes before replacing a selected copy/.test(page.slice(at, at + 900)), null);

    check('it says a project folder has to be open for its skills to be read',
      /\.agents/.test(page) && /open/i.test(page.slice(at, end > at ? end + 600 : at + 1400)), null);

    check('the shelf can say it has not read yet',
      /scan === null/.test(shelf), null);
    check('it can say the read could not be made, in those words',
      /cannot read the skills folders/.test(shelf), null);
    check('and it still has the sentence for a machine that genuinely has none',
      /No skills folder on this computer yet\./.test(shelf), null);
    check('the count is withheld unless the shell actually looked',
      /count=\{scan && scan\.ok \? installedCount : undefined\}/.test(shelf), null);
    check('and Section will draw no number when there is none to draw',
      /count\?: number;/.test(page) && /count !== undefined && <span className="sk-sec-n">/.test(page), null);
    check('the empty sentence names only the folders that state actually reads',
      shelf.includes("'SpaleStudio looked in ~/.spalecontest/skills and ~/.claude/skills.'"), null);

    check('the folder read runs again when this page writes a skill',
      /\[explorerRoot, installedTick\]/.test(page), null);
    check('and there is exactly one caller of reload() left — the door itself',
      (page.match(/(?:await|void) reload\(\)/g) ?? []).length === 1,
      page.match(/(?:await|void) reload\(\)/g));
    check('save, delete, install and import all go through that door',
      (page.match(/reloadAll\(\)/g) ?? []).length >= 4,
      page.match(/reloadAll\(\)/g)?.length);
  }

  {
    const shellRoot = [resolve(__dirname, '..', 'src-tauri')]
      .find((p) => existsSync(join(p, 'src', 'skillsfs.rs')));
    if (!shellRoot) {
      console.log('SKIP  src-tauri/ is missing; the Rust half was not checked');
    } else {
      const fs2 = readFileSync(join(shellRoot, 'src', 'skillsfs.rs'), 'utf8');
      const main = readFileSync(join(shellRoot, 'src', 'main.rs'), 'utf8');

      check('the shell has a READ filter of its own', /pub fn read_name_ok/.test(fs2));
      check('and the placement read uses it, so Ship-It is visible',
        /if !read_name_ok\(&slug\)/.test(fs2), null);

      check('the write path still joins only a slug',
        /fn skill_path\(slug: &str\)[\s\S]{0,120}if !slug_ok\(slug\)/.test(fs2), null);
      check('write and delete both go through it',
        /pub fn write\([\s\S]{0,200}skill_path\(slug\)/.test(fs2)
        && /pub fn delete\([\s\S]{0,200}skill_path\(slug\)/.test(fs2), null);

      check('the scan exists', /pub fn scan_installed\(project_path: &str\)/.test(fs2));
      check('and a project folder is trusted BEFORE it is joined to anything',
        /is_inside_trusted\(p\)[\s\S]{0,200}PathBuf::from\(p\)/.test(fs2), null);
      const from = fs2.indexOf('fn read_head(');
      const to = fs2.indexOf('fn claude_skills_file(', from);
      const walk = from > 0 && to > from ? fs2.slice(from, to) : '';
      check('the walk reads and never writes', walk.length > 0
        && !/fs::(write|remove_file|remove_dir|create_dir|rename|copy)/.test(walk),
        walk.match(/fs::\w+/g));
      check('it is capped, so a folder full of rubbish cannot fill the page',
        /MAX_SCAN_ROWS/.test(fs2) && /MAX_SKILL_FILES/.test(fs2));
      check('and the walk itself is bounded, not just what it accepts',
        /for entry in rd\.flatten\(\)\.take\(/.test(walk), null);

      check('a front-matter name that repeats the folder is not the last word',
        /fn head_title\(text: &str, entry: &str\)/.test(fs2), null);
      check('and there is a test standing on that behaviour',
        /fn a_name_that_only_repeats_the_folder_is_not_the_title/.test(fs2), null);

      check('the bridge answers to the name the renderer calls',
        /"skillsScanInstalled" => skillsfs::scan_installed\(S\(0\)\)/.test(main), null);
    }
  }

  console.log(failures === 0 ? '\nAll skills-shelf checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
