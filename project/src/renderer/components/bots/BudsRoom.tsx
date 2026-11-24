import React, { useMemo } from 'react';
import { openBot, roomBots, useBots } from '../../lib/bots/bots';
import { roomScopeOf } from '../../lib/bots/room';
import { GroupChat } from '../terminal/GroupChat';

export const BudsRoom: React.FC<{ room: string }> = ({ room }) => {
  const bots = useBots((s) => s.bots);
  const order = useBots((s) => s.order);
  const groups = useBots((s) => s.groups);
  const members = useMemo(() => roomBots(room, { bots, order, groups }).map((bot) => ({ id: bot.id, name: bot.name, cliId: bot.provider })), [room, bots, order, groups]);
  return <GroupChat members={members} visible scope={roomScopeOf(room)} unnamed="first" onShowMember={(id) => { void openBot(id); }} />;
};
