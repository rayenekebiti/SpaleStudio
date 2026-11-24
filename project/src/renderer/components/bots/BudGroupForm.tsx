import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, CircleAlert, Trash2 } from 'lucide-react';
import { createGroup, openBudsRoom, removeGroup, updateGroup, useBots } from '../../lib/bots/bots';
import { GROUP_MIN, GROUP_NAME_MAX, groupNameFrom } from '../../lib/bots/bot-model';
import { budById } from '../routines/buds';
import { BudPicture } from '../routines/BudPicture';
import { FitText } from './BudsHome';
import { showNewBud } from './buds-view';
import './bud-identity.css';
import './buds-page.css';

export const BudGroupForm: React.FC<{ groupId: string | null }> = ({ groupId }) => {
  const bots = useBots((s) => s.bots);
  const order = useBots((s) => s.order);
  const group = useBots((s) => (groupId ? s.groups[groupId] : undefined));
  const mine = useMemo(() => order.map((id) => bots[id]).filter(Boolean), [bots, order]);
  const [name, setName] = useState(group?.name ?? '');
  const [chosen, setChosen] = useState<string[]>(() => group?.members.filter((id) => id in bots) ?? []);
  const [error, setError] = useState('');
  const members = chosen.filter((id) => id in bots);
  const suggested = members.length ? groupNameFrom(members.map((id) => bots[id].name)) : 'Release crew';
  const toggle = (id: string) => { setError(''); setChosen((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id])); };
  const enough = members.length >= GROUP_MIN;

  const save = () => {
    if (group) {
      const problem = updateGroup(group.id, { name, members });
      if (problem) { setError(problem); return; }
      openBudsRoom(group.id);
      return;
    }
    const made = createGroup(name, members);
    if (typeof made === 'string') { setError(made); return; }
    openBudsRoom(made.id);
  };
  const cancel = () => { if (group) openBudsRoom(group.id); else showNewBud(); };
  const remove = async () => {
    if (!group) return;
    const sure = await window.spalestudio.showConfirmDialog('Delete group', `Delete the group ${group.name}? What was said in it goes with it. Its Buds stay, each with its own conversation and memory.`, 'Delete');
    if (!sure) return;
    removeGroup(group.id);
    showNewBud();
  };

  return (
    <div className="bud-page-scroll" data-bud-group-form>
      <header className="bud-home-head">
        <h1>{group ? 'Change this group' : 'New group'}</h1>
        <p>One conversation with the Buds you choose. Tag one, or write to them all.</p>
      </header>
      <form className="bud-group" onSubmit={(event) => { event.preventDefault(); save(); }}>
        <div className="bud-group-pick">
          <span className="bud-group-label" id="bud-group-who">Who is in it<b>{members.length ? `${members.length} chosen` : `choose at least ${GROUP_MIN}`}</b></span>
          <div className="bud-group-tiles" role="group" aria-labelledby="bud-group-who">
            {mine.map((bot) => {
              const at = members.indexOf(bot.id);
              const on = at >= 0;
              return (
                <button key={bot.id} type="button" role="checkbox" aria-checked={on} className={`bud-tile bud-id${on ? ' is-on' : ''}`} data-bud={bot.bud} data-bud-member={bot.name}
                  title={bot.about || budById(bot.bud).line} onClick={() => toggle(bot.id)}>
                  <FitText className="bud-tile-name" text={bot.name} min={14} />
                  <span className="bud-tile-role">{budById(bot.bud).role}</span>
                  {on && <span className="bud-tile-in"><Check size={12} strokeWidth={3} aria-hidden="true" />{at === 0 ? 'answers first' : 'in'}</span>}
                  <BudPicture bud={bot.bud} className="bud-tile-art" />
                </button>
              );
            })}
          </div>
        </div>
        <section className="bud-group-card" aria-label="The group" data-bud-group-card>
          <div className="bud-group-faces" aria-hidden="true">
            {members.length
              ? members.map((id) => <span key={id} className="bud-group-face bud-id" data-bud={bots[id].bud}><BudPicture bud={bots[id].bud} /></span>)
              : <><i /><i /></>}
          </div>
          <label className="bud-group-field">
            <span>Name</span>
            <input value={name} maxLength={GROUP_NAME_MAX} placeholder={suggested} spellCheck={false} onChange={(event) => setName(event.target.value)} />
          </label>
          {members.length > 0
            ? <ol className="bud-group-order" aria-label="Who answers, in order">
              {members.map((id, at) => (
                <li key={id}><b>{at + 1}</b><span>{bots[id].name}</span><small>{at === 0 ? 'answers when nobody is named' : budById(bots[id].bud).role}</small></li>
              ))}
            </ol>
            : <p className="bud-group-hint">Press the Buds that belong in it. The first one you press answers when nobody is named, and brings in the others.</p>}
          {error && <p className="bud-group-error" role="alert"><CircleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
          <div className="bud-group-foot">
            <button type="submit" className={`bud-go bud-go--crew${enough ? '' : ' is-waiting'}`} data-bud-group-save aria-disabled={!enough}>
              <span>{group ? 'Save group' : enough ? `Create group of ${members.length}` : 'Create group'}</span><ArrowRight size={16} aria-hidden="true" />
            </button>
            <button type="button" className="bud-quiet" onClick={cancel}>Cancel</button>
            {group && <button type="button" className="bud-quiet bud-quiet--danger" data-bud-group-delete onClick={() => { void remove(); }}><Trash2 size={14} aria-hidden="true" />Delete group</button>}
          </div>
        </section>
      </form>
    </div>
  );
};
