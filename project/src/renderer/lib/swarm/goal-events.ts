import type { SwarmPlanEvent, SwarmRecord } from './types';
import { OPERATOR_LABEL } from './types';
import { currentGoal } from './plan-fold';
import { joinPath, swarmPaths, swarmScopeOf } from './scope';
import { writeFile } from './fs';

export type GoalCommandMode = 'message' | 'create' | 'update';

async function writeGoalEvent(swarm: SwarmRecord, text: string, type: 'goal_created' | 'goal_updated', goalId: string): Promise<SwarmPlanEvent> {
  const title = text.trim();
  if (!title) throw new Error('Write the goal before sending.');
  const timestamp = Date.now();
  const id = `evt-goal-${timestamp}-${crypto.randomUUID()}`;
  const event: SwarmPlanEvent = {
    id, type, timestamp, workspaceId: swarm.workspaceId, actorLabel: OPERATOR_LABEL,
    goal: { id: goalId, title: title.slice(0, 240), description: title.slice(0, 2000), status: 'active' },
  };
  await writeFile(joinPath(swarmPaths(swarm.rootPath, swarmScopeOf(swarm)).planEvents, `${id}.json`), JSON.stringify(event, null, 2));
  return event;
}

export function writeGoalCreatedEvent(swarm: SwarmRecord, text: string): Promise<SwarmPlanEvent> {
  return writeGoalEvent(swarm, text, 'goal_created', `goal-${Date.now()}-${crypto.randomUUID()}`);
}

export function writeGoalUpdatedEvent(swarm: SwarmRecord, text: string, goalId = currentGoal(swarm.goals)?.id): Promise<SwarmPlanEvent> {
  if (!goalId) throw new Error('There is no goal to edit. Choose New goal first.');
  return writeGoalEvent(swarm, text, 'goal_updated', goalId);
}
