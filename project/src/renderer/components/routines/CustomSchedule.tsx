import React from 'react';
import type { CustomScheduleDraft, ScheduleRepeat } from './custom-schedule';

const REPEATS: Array<{ value: ScheduleRepeat; label: string }> = [
  { value: 'once', label: 'Once' }, { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' }, { value: 'weekends', label: 'Weekends' },
  { value: 'days', label: 'Selected days' },
];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const CustomSchedule: React.FC<{
  value: CustomScheduleDraft;
  onChange: (draft: CustomScheduleDraft) => void;
  disabled: boolean;
}> = ({ value, onChange, disabled }) => (
  <div className="rt-custom-schedule">
    <div className="rt-alarm-fields">
      <label className="rt-alarm-date">
        <span className="rt-label">{value.repeat === 'once' ? 'Date' : 'Starting on'}</span>
        <input type="date" className="rt-control" min="1970-01-01" max="9999-12-31" value={value.date} disabled={disabled}
          onChange={event => onChange({ ...value, date: event.currentTarget.value })} />
      </label>
      <fieldset className="rt-alarm-time">
        <legend className="rt-label">Time</legend>
        <div className="rt-time-fields">
          {(['hour', 'minute', 'second'] as const).map((field, index) => (
            <React.Fragment key={field}>
              {index > 0 && <span className="rt-time-colon" aria-hidden>:</span>}
              <label>
                <input type="number" className="rt-control" inputMode="numeric" min="0" max={index === 0 ? 23 : 59} step="1"
                  aria-label={['Hour', 'Minute', 'Second'][index]} value={value[field]} disabled={disabled}
                  onChange={event => onChange({ ...value, [field]: event.currentTarget.value })} />
                <small>{['Hour', 'Minute', 'Second'][index]}</small>
              </label>
            </React.Fragment>
          ))}
        </div>
      </fieldset>
    </div>
    <label className="rt-alarm-repeat">
      <span className="rt-label">Repeat</span>
      <select className="rt-control" value={value.repeat} disabled={disabled}
        onChange={event => onChange({ ...value, repeat: event.currentTarget.value as ScheduleRepeat })}>
        {REPEATS.map(repeat => <option key={repeat.value} value={repeat.value}>{repeat.label}</option>)}
      </select>
    </label>
    {value.repeat === 'days' && (
      <div className="rt-weekdays" role="group" aria-label="Days of the week">
        {DAYS.map((day, index) => {
          const number = index + 1;
          const selected = value.days.includes(number);
          return <button key={day} type="button" className="rt-choice" aria-pressed={selected} disabled={disabled}
            onClick={() => onChange({ ...value, days: selected ? value.days.filter(value => value !== number) : [...value.days, number].sort() })}>{day}</button>;
        })}
      </div>
    )}
  </div>
);
