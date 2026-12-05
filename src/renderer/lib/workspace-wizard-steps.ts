export const SPACE_SETUP_STEPS = ['Start', 'Layout', 'Agents'] as const;

export const SWARM_BUILDER_STEPS = ['mission', 'agents', 'skills', 'review'] as const;
export type SwarmBuilderStep = typeof SWARM_BUILDER_STEPS[number];
export const SWARM_STEP_LABEL: Record<SwarmBuilderStep, string> = {
  mission: 'Mission', agents: 'Roster', skills: 'Skills', review: 'Launch',
};
export const SWARM_SETUP_STEPS = ['Start', ...SWARM_BUILDER_STEPS.map(step => SWARM_STEP_LABEL[step])];
