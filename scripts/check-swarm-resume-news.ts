import assert from 'node:assert/strict';
import { resumeHasNews } from '../src/renderer/lib/swarm/lifecycle';

let checks = 0;
function check(name: string, ok: boolean): void { assert.ok(ok, name); checks++; console.log('ok   ' + name); }

const base = { messages: [] as any[], tasks: [] as any[], goals: [] as any[] };
const agent = { label: 'Builder 1', role: 'builder' as const, lastActivityAt: 1000, createdAt: 100 };
const coordinator = { ...agent, label: 'Coordinator 1', role: 'coordinator' as const };
const msg = (over: Record<string, unknown>) => ({ id: 'm', workspaceId: 'w', fromAgentId: 'x', fromAgentLabel: 'Coordinator 1', toAgentLabel: 'Builder 1', content: 'hi', timestamp: 2000, type: 'message', ...over });

check('nothing new means no prompt', !resumeHasNews(base, agent));
check('a by-name mail newer than its last activity is news', resumeHasNews({ ...base, messages: [msg({})] }, agent));
check('a by-name mail is matched without regard to case', resumeHasNews({ ...base, messages: [msg({ toAgentLabel: 'builder 1' })] }, agent));
check('an @all mail from someone else is news', resumeHasNews({ ...base, messages: [msg({ toAgentLabel: '@all' })] }, agent));
check('an operator line with no target is news', resumeHasNews({ ...base, messages: [msg({ fromAgentLabel: '@operator', toAgentLabel: null })] }, agent));
check('its own yield is not news', !resumeHasNews({ ...base, messages: [msg({ fromAgentLabel: 'Builder 1', toAgentLabel: '@operator', type: 'resource_yield' })] }, agent));
check('a line to the operator from the swarm is not news', !resumeHasNews({ ...base, messages: [msg({ fromAgentLabel: 'SpaleStudio', toAgentLabel: '@operator', type: 'status' })] }, agent));
check('an older mail is not news', !resumeHasNews({ ...base, messages: [msg({ timestamp: 500 })] }, agent));
check('an unverified mail is not news', !resumeHasNews({ ...base, messages: [msg({ unverified: true })] }, agent));
check('a change to its own task is news', resumeHasNews({ ...base, tasks: [{ id: 't', ownerAgentLabel: 'Builder 1', updatedAt: 1500, createdAt: 100 }] }, agent));
check('a change to another agent\'s task is not news for a builder', !resumeHasNews({ ...base, tasks: [{ id: 't', ownerAgentLabel: 'Scout 1', updatedAt: 1500, createdAt: 100 }] }, agent));
check('any task change is news for the coordinator', resumeHasNews({ ...base, tasks: [{ id: 't', ownerAgentLabel: 'Scout 1', updatedAt: 1500, createdAt: 100 }] }, coordinator));
check('a goal change is news for the coordinator only', resumeHasNews({ ...base, goals: [{ id: 'g', updatedAt: 1500, createdAt: 100 }] }, coordinator) && !resumeHasNews({ ...base, goals: [{ id: 'g', updatedAt: 1500, createdAt: 100 }] }, agent));
check('an agent that never produced output measures from its creation', resumeHasNews({ ...base, messages: [msg({ timestamp: 150 })] }, { ...agent, lastActivityAt: undefined as unknown as number }));
console.log(`Resume news: ${checks} checks passed — a reopened session is prompted only for mail, task or goal news.`);
