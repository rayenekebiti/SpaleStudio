import assert from 'node:assert/strict';
import { admit, DEDUPE_MS, newGateState, prune } from './gate';
import { swarmMailPhrase } from './phrasing';
import { kindOf, kindWord, storeType } from './present';
import type { NotifySignal, NotifyWorld } from './types';
import { useNotificationStore } from '../../stores/notification-store';

assert.equal(storeType('needs-input', 'permission'), 'permission-request');
assert.equal(storeType('needs-input', 'choice'), 'notify-input');
assert.equal(storeType('needs-input'), 'notify-input');
assert.equal(kindWord('notify-input'), 'Input needed');
assert.equal(kindOf('notify-input'), 'needs-input');
const failure = swarmMailPhrase('escalation', '**Test failure**\nThe test expected four hook events.', 'Notification routing');
assert.equal(failure?.kind, 'error');
assert.match(failure?.body ?? '', /Notification routing/);
assert.match(failure?.body ?? '', /Review the reported blocker/);
assert.equal(swarmMailPhrase('escalation', 'Postojeći notify asserti blokiraju punu proveru')?.kind, 'error');
assert.equal(swarmMailPhrase('status', 'Tests pass; continuing'), null);
assert.equal(swarmMailPhrase('resource_yield', '{"nonce":"abc","checkpoint":"saved","at":1}'), null);
assert.equal(swarmMailPhrase('escalation', 'Which project should receive this task?')?.kind, 'needs-input');

const state = newGateState();
const signal: NotifySignal = { source: 'swarm', kind: 'error', subject: 'mail-one', actor: 'Builder 2',
  predicate: 'reported a blocker', target: {surface:'swarm', workspaceId:'one', messageId:'mail-one'} };
const world = (now: number): NotifyWorld => ({now, enabled:true, sourceEnabled:()=>true, isWatching:()=>false});
assert.equal(admit(signal, world(100), state).deliver, true);
prune(state, DEDUPE_MS * 5);
assert.deepEqual(admit({...signal, body:'Same event delivered by a second watcher'}, world(DEDUPE_MS * 5), state), {deliver:false,reason:'duplicate'});
assert.equal(admit({...signal, target:{...signal.target!,workspaceId:'two'}}, world(DEDUPE_MS * 6), state).deliver,true);
assert.equal(admit({...signal, target:{...signal.target!,messageId:'new-mail'}}, world(DEDUPE_MS * 7), state).deliver,true);
const before = useNotificationStore.getState();
const originalTimeout = globalThis.setTimeout;
let dismissTimers = 0;
try {
  globalThis.setTimeout = ((..._args: unknown[]) => { dismissTimers++; return 0; }) as unknown as typeof setTimeout;
  useNotificationStore.setState({settings:{...before.settings,enabled:false},muted:true,
    notifications:[],history:[],unreadCount:0,lastNotificationTime:Date.now()});
  const notify = useNotificationStore.getState().notify;
  assert.equal(notify({type:storeType('needs-input'),title:'Choose the board'}),true);
  assert.equal(notify({type:storeType('needs-input','choice'),title:'Choose the target'}),true);
  assert.equal(notify({type:storeType('needs-input','permission'),title:'Approve the action'}),true);
  assert.equal(useNotificationStore.getState().notifications.length,2);
  assert.deepEqual(useNotificationStore.getState().toastQueue.map(n=>n.title),['Approve the action']);
  assert.equal(useNotificationStore.getState().history.length,3);
  assert.equal(dismissTimers,0);
  assert.equal(notify({type:'notify-info',title:'Routine status'}),false);
  useNotificationStore.setState({settings:{...before.settings,enabled:true},lastNotificationTime:Date.now()});
  assert.equal(notify({type:'notify-info',title:'Too close to the last alert'}),true);
  assert.deepEqual(useNotificationStore.getState().toastQueue.map(n=>n.title),['Approve the action','Too close to the last alert']);
  assert.equal(useNotificationStore.getState().history.length,4);
  assert.equal(dismissTimers,0);
  assert.equal(useNotificationStore.getState().muted,true);
} finally {
  globalThis.setTimeout = originalTimeout;
  useNotificationStore.setState(before,true);
}
console.log('Notification classification, replay, and blocking-store checks passed.');
