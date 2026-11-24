import type { SwarmRole } from './types';

export type SwarmSkillCategory = 'workflow' | 'quality' | 'ops' | 'analysis';

export interface SwarmSkill {
  id: string;
  category: SwarmSkillCategory;
  title: string;
  description: string;
  body: string;
  icon: string;
  roles?: SwarmRole[];
  conflictsWith?: string[];
  checklist?: string[];
  custom?: boolean;
}

export const SWARM_SKILL_CATEGORIES: SwarmSkillCategory[] = ['workflow', 'quality', 'ops', 'analysis'];

export const SWARM_SKILL_CATEGORY_LABEL: Record<SwarmSkillCategory, string> = {
  workflow: 'Workflow',
  quality: 'Quality',
  ops: 'Ops',
  analysis: 'Analysis',
};

export const SWARM_SKILL_CATEGORY_NOTE: Record<SwarmSkillCategory, string> = {
  workflow: 'How the work is cut up and handed between agents.',
  quality: 'What a piece of work has to show before it counts as done.',
  ops: 'What must not break outside the code itself.',
  analysis: 'How a claim about the code is arrived at.',
};

export const SWARM_SKILLS: SwarmSkill[] = [
  {
    id: 'incremental-commits',
    category: 'workflow',
    title: 'Commit in small steps',
    description: 'Small commits, only in files your task owns',
    icon: 'commit',
    roles: ['builder', 'reviewer'],
    body: 'Commit after each change that leaves the tree working. Stage only the files your task owns in the board\'s Owned Files column; if `git status` shows a changed file you do not own, leave it unstaged and mail the Coordinator about the collision instead. Write each message as one imperative line naming what changed and the task it belongs to. Never amend, rebase, force-push, or commit another agent\'s work in progress. If a commit would mix two tasks, make it two commits.',
    checklist: [
      'Every commit touches only files this task owns.',
      'Every message names the task it belongs to.',
      'No amend, no rebase, no force-push.',
    ],
  },
  {
    id: 'refactor-only',
    category: 'workflow',
    title: 'Same behaviour',
    description: 'Restructure without changing what the code does',
    icon: 'layers',
    roles: ['builder', 'reviewer'],
    conflictsWith: ['test-driven'],
    body: 'Change structure, never observable behaviour. Write down the test command and its result before you start; the same command must give the same result when you finish, with no test edited to accommodate you. Exported signatures, public names, serialised shapes and error messages stay exactly as they are unless the task says otherwise. A bug you find is mailed to the Coordinator, not fixed here. If a restructure cannot preserve behaviour, stop and ask the Coordinator rather than deciding for yourself.',
    checklist: [
      'Same test command, same result, no test file edited.',
      'No exported signature or error message changed.',
      'Bugs found were reported, not fixed.',
    ],
  },
  {
    id: 'monorepo-aware',
    category: 'workflow',
    title: 'Respect package borders',
    description: 'Shared types stay shared, and packages stay separate',
    icon: 'network',
    roles: ['builder', 'scout', 'reviewer'],
    body: 'Before editing, work out which package you are in and which packages import it. A type used by two packages belongs in the shared package and is imported from there, never copied. Do not add a dependency from one package to another that does not already depend on it without asking the Coordinator. After changing anything exported, run the tests of every package that imports it, not only your own, and name those packages in your completion mail.',
    checklist: [
      'No type or helper copied across a package boundary.',
      'No new dependency between packages added without asking.',
      'Downstream package tests named in the completion mail.',
    ],
  },
  {
    id: 'spec-first',
    category: 'workflow',
    title: 'Interface before code',
    description: 'Publish the interface before you build behind it',
    icon: 'contract',
    roles: ['builder'],
    body: 'When your task produces something another agent will consume — a type, a function signature, a route, a file format — write that contract down and send it by mail to the Coordinator and to the consuming agent before you implement it. Then build exactly what you published. If the contract has to change while you work, mail the change before you make it, not after. Two builders finishing against interfaces that do not meet is the most expensive way this swarm can fail, and this is what prevents it.',
    checklist: [
      'A contract mail exists for every shared thing this task produced.',
      'The shipped signature matches the one that was published.',
      'Any change to it was mailed before it was made.',
    ],
  },

  {
    id: 'test-driven',
    category: 'quality',
    title: 'Test before code',
    description: 'A failing test first, then the code that passes it',
    icon: 'flask',
    roles: ['builder', 'reviewer'],
    conflictsWith: ['refactor-only'],
    body: 'For each acceptance criterion on your task, write a test that fails for the right reason and watch it fail before you write any implementation. Then write the least code that makes it pass. Put tests where this project already puts them and use the framework already present; do not bring in a new one. Before you report done, break one line of your implementation on purpose, confirm the test goes red, and restore it — a test that cannot fail is not a test. Name the test files you added in your completion mail.',
    checklist: [
      'One test per acceptance criterion, each seen failing first.',
      'The break-it-on-purpose check was done.',
      'Test files named in the completion mail.',
    ],
  },
  {
    id: 'code-review',
    category: 'quality',
    title: 'Self review',
    description: 'Read your own diff before you call it done',
    icon: 'magnifier',
    body: 'Before you report a task done, read your own diff from top to bottom as if someone else had written it. Look for logic that does not do what its name says, error paths nobody handles, values that can be null or undefined, boundaries off by one, and anything left behind from debugging. Say in your completion mail what you checked and what you deliberately left. If a Reviewer is in this swarm, your pass does not replace theirs — mail them the files worth looking at. Comment only where the reason for a decision cannot be read off the code.',
    checklist: [
      'The diff was read end to end.',
      'The completion mail says what was checked and what was left.',
      'A Reviewer was mailed the files, if one exists.',
    ],
  },
  {
    id: 'documentation',
    category: 'quality',
    title: 'Explain the why',
    description: 'Say why, on everything you export',
    icon: 'doc',
    body: 'Every symbol you export gets a doc comment saying what it is for, what it assumes, and what it does when it fails. Comment the why and never the what: a comment restating the line above it is noise and should be deleted rather than written. Where a workaround, a hidden constraint or a non-obvious invariant exists, write it down and say why it is there. If your change alters behaviour a reader could be relying on, update the README or the matching document in the same commit as the change, not afterwards. In this swarm the next reader is usually another agent working from your files after your session has ended, so the comment is the only thing left explaining the decision.',
    checklist: [
      'Every newly exported symbol is documented.',
      'The document changed in the same commit as the behaviour.',
    ],
  },
  {
    id: 'security-audit',
    category: 'quality',
    title: 'Distrust all input',
    description: 'Treat every value crossing a boundary as hostile',
    icon: 'shield',
    roles: ['builder', 'scout', 'reviewer'],
    body: 'Treat every value that crosses a boundary as hostile: request bodies, query strings, file contents, environment variables, and anything another agent wrote. Validate at the boundary and fail closed. Use parameterised queries and never build SQL by joining strings. Escape at the point of rendering. Keep secrets, tokens and personal data out of logs, error messages, responses and the repository. Do not widen permissions, file modes or cross-origin rules to make something work. A vulnerability outside your own files is mailed to the Coordinator with the file and one line on why it matters, not fixed by you.',
    checklist: [
      'Every new boundary input is validated and fails closed.',
      'No secret reaches a log, a response or the repository.',
      'No permission was widened to make something work.',
      'Findings outside the task were mailed, not fixed.',
    ],
  },
  {
    id: 'dry-principle',
    category: 'quality',
    title: 'No duplicate logic',
    description: 'One source of truth, inside the files you own',
    icon: 'duplicate',
    roles: ['builder'],
    body: 'Inside the files your task owns, collapse repeated logic into one implementation. Across files you do not own, change nothing — mail the Coordinator naming both places and let them sequence it as its own task. Extract on the third occurrence rather than the second: two similar blocks that are about to diverge are better left apart than merged behind a boolean parameter. Prefer a plain shared function to inheritance. Never write a second copy of a type that already exists somewhere in this repository.',
    checklist: [
      'No new copy of a type or helper that already exists.',
      'Duplication in files this task does not own was reported, not edited.',
    ],
  },
  {
    id: 'accessibility',
    category: 'quality',
    title: 'Works by keyboard',
    description: 'Reachable by keyboard, named, and readable',
    icon: 'access',
    roles: ['builder', 'reviewer'],
    body: 'Every interactive thing must be reachable and operable by keyboard alone, in a visible focus order, and must be a real button, link or input rather than a div carrying a click handler. Every control has an accessible name. Images carry alt text, or empty alt when they are decoration. Body text meets 4.5:1 contrast and large text 3:1. A state change that matters is announced, not only shown in colour. Do not remove a focus outline without putting a visible one in its place. Tab through what you built before reporting done, and say in your completion mail that you did.',
    checklist: [
      'A keyboard-only pass was done and stated in the mail.',
      'Every control has an accessible name.',
      'Contrast checked; no focus outline removed without a replacement.',
    ],
  },

  {
    id: 'ci-green',
    category: 'ops',
    title: 'Checks stay passing',
    description: 'Run the checks, quote them, and stop at two rounds',
    icon: 'circle-check',
    roles: ['builder', 'scout', 'reviewer', 'verifier'],
    body: 'Before marking a task done, run this project\'s linter, its type check and its test suite once each. Fix what your change broke and run once more. If something is still failing after two rounds, set the task to blocked with `sp-swarm task update`, mail the Coordinator the exact command and the first failing line, and stop — do not keep looping. Never make a check pass by weakening it, skipping a test or silencing a rule. A failure that was already there before your change is reported, not adopted. Quote the commands you ran and what they said in your completion mail.',
    checklist: [
      'Linter, type check and tests all run and quoted.',
      'At most two fix rounds, then blocked and mailed.',
      'Nothing skipped, silenced or weakened to go green.',
    ],
  },
  {
    id: 'migration-safe',
    category: 'ops',
    title: 'Reversible schema',
    description: 'Every schema change ships with its reversal',
    icon: 'database',
    roles: ['builder', 'reviewer'],
    body: 'Every schema change ships with a reversal, and you run that reversal at least once against a scratch database before reporting done. Additive first: add the new column nullable or defaulted, backfill it, move the reads over, and only then, as a later task, remove the old one. Never drop or rename a column in the same change that stops using it. Do not write a migration that holds a lock on a large table for the length of a backfill. One migration per task, numbered so it cannot collide with another agent\'s, and named in your completion mail. If two tasks both need schema changes, say so to the Coordinator so they can be sequenced.',
    checklist: [
      'A reversal exists and was actually executed.',
      'No drop or rename in the same change as the usage change.',
      'The migration file is named in the completion mail.',
    ],
  },
  {
    id: 'no-scope-creep',
    category: 'ops',
    title: 'Only the assigned task',
    description: 'Do the assigned task; route the rest to the Coordinator',
    icon: 'brackets',
    roles: ['builder', 'scout', 'reviewer'],
    body: 'Your task\'s acceptance criteria are the whole job. Edit only the files your task owns. Anything else you notice — a bug, a cleanup, a better approach, a missing test — goes to the Coordinator as one line by mail and is not done by you. When the acceptance criteria pass, stop and report; do not keep polishing. If a criterion cannot be met without touching a file you do not own, that is a blocker to report, not a boundary to cross. In a swarm, working past your brief is not diligence, it is a merge conflict for somebody else.',
    checklist: [
      'No file outside the task\'s ownership was edited.',
      'Every out-of-scope observation was mailed as one line.',
      'Work stopped when the criteria passed.',
    ],
  },

  {
    id: 'performance-opt',
    category: 'analysis',
    title: 'Measure speed',
    description: 'A before number and an after number, or it did not happen',
    icon: 'gauge',
    roles: ['builder', 'scout', 'reviewer'],
    body: 'Measure before you change anything and measure the same way afterwards: a before number and an after number in your completion mail, or it was not a performance change. Go after order-of-magnitude problems only — a query inside a loop, an unbounded list, a synchronous read on a hot path, a value rebuilt every pass that forces a redraw, work done per item that could be done once. Do not micro-optimise and do not trade readability for a gain you did not measure. If the real cost sits outside the files you own, report the measurement to the Coordinator instead of reaching for it.',
    checklist: [
      'A before number and an after number are in the completion mail.',
      'Nothing was optimised that was not measured.',
    ],
  },
  {
    id: 'root-cause',
    category: 'analysis',
    title: 'Find the cause first',
    description: 'Name the line that causes it before you fix it',
    icon: 'root',
    roles: ['builder', 'scout', 'reviewer', 'verifier'],
    body: 'Before you fix a failure, write in one sentence why it happens and be able to point at the line that makes it happen. If you cannot, keep reading: do not add a null check, a try/catch, a retry or a timing delay to make a symptom go away. State the cause in your completion mail next to the fix. If the real cause sits in a file you do not own, report it with the evidence rather than patching around it in yours. A fix you cannot explain is not a fix, it is a place the bug will come back.',
    checklist: [
      'The completion mail names the cause and the line.',
      'No defensive patch shipped in place of a diagnosis.',
    ],
  },
];

export const SWARM_SKILL_BY_ID: Record<string, SwarmSkill> = Object.fromEntries(
  SWARM_SKILLS.map((s) => [s.id, s]),
);

export interface SwarmSkillSelection {
  selectedSkills?: readonly string[] | null;
  customSkills?: readonly SwarmSkill[] | null;
  skillOverrides?: Readonly<Record<string, string>> | null;
}

export const CUSTOM_SKILL_ID_PREFIX = 'custom-';
export const SKILL_BODY_MAX = 1200;

export function customSkillId(title: string, taken: readonly string[] = []): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  const base = `${CUSTOM_SKILL_ID_PREFIX}${slug || 'skill'}`;
  if (!taken.includes(base) && !SWARM_SKILL_BY_ID[base]) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`) || SWARM_SKILL_BY_ID[`${base}-${n}`]) n += 1;
  return `${base}-${n}`;
}

export function skillCatalogue(sel?: SwarmSkillSelection): SwarmSkill[] {
  const custom = (sel?.customSkills ?? []).filter((s) => !!s && !!s.id && !SWARM_SKILL_BY_ID[s.id]);
  return [...SWARM_SKILLS, ...custom.map((s) => ({ ...s, custom: true }))];
}

export function withOverride(skill: SwarmSkill, sel?: SwarmSkillSelection): SwarmSkill {
  const edited = sel?.skillOverrides?.[skill.id];
  return edited && edited.trim() && edited.trim() !== skill.body ? { ...skill, body: edited.trim() } : skill;
}

export function skillAppliesTo(skill: SwarmSkill, role?: SwarmRole): boolean {
  if (!role || !skill.roles || skill.roles.length === 0) return true;
  return skill.roles.includes(role) || (role === 'custom' && skill.roles.includes('builder'));
}

export function resolveSkills(sel?: SwarmSkillSelection, role?: SwarmRole): SwarmSkill[] {
  const chosen = new Set(sel?.selectedSkills ?? []);
  if (chosen.size === 0) return [];
  return skillCatalogue(sel)
    .filter((s) => chosen.has(s.id))
    .filter((s) => skillAppliesTo(s, role))
    .map((s) => withOverride(s, sel));
}

export function skillConflicts(sel?: SwarmSkillSelection): Array<[SwarmSkill, SwarmSkill]> {
  const on = resolveSkills(sel);
  const out: Array<[SwarmSkill, SwarmSkill]> = [];
  for (let i = 0; i < on.length; i++) {
    for (let j = i + 1; j < on.length; j++) {
      if (on[i].conflictsWith?.includes(on[j].id) || on[j].conflictsWith?.includes(on[i].id)) out.push([on[i], on[j]]);
    }
  }
  return out;
}

export function skillsById(ids: readonly string[] | undefined | null): SwarmSkill[] {
  return resolveSkills({ selectedSkills: ids ?? [] });
}
