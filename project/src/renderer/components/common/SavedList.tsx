import React from 'react';
import { useSavedListStyles } from './saved-list-styles';


export const SavedList: React.FC<{
  label: string;
  empty: string;
  children?: React.ReactNode;
}> = ({ label, empty, children }) => {
  useSavedListStyles();
  const isEmpty = React.Children.count(children) === 0;
  if (isEmpty) return <div className="svl-empty">{empty}</div>;
  return <div className="svl-list" role="list" aria-label={label}>{children}</div>;
};

export interface SavedListRowProps {
  mark: React.ReactNode;
  name: string;
  stateLabel?: string;
  state?: string;
  tag?: string;
  when?: string;
  line?: React.ReactNode;
  lineEmpty?: boolean;
  meta?: React.ReactNode;
  selected?: boolean;
  busy?: boolean;
  openLabel: string;
  openTitle: string;
  onOpen: () => void;
  onDelete: (() => void) | null;
  deleteTitle: string;
  deleteLabel?: string;
}

export const SavedListRow: React.FC<SavedListRowProps> = ({
  mark, name, stateLabel, state, tag, when, line, lineEmpty, meta, selected, busy,
  openLabel, openTitle, onOpen, onDelete, deleteTitle, deleteLabel = 'Delete',
}) => (
  <div
    className={`svl-row${selected ? ' is-picked' : ''}${busy ? ' is-busy' : ''}`}
    role="listitem"
    data-state={state}
  >
    <button type="button" className="svl-main" onClick={onOpen} aria-label={openTitle}>
      <span className="svl-mark">{mark}</span>
      <span className="svl-text">
        <span className="svl-title">
          <b>{name}</b>
          {stateLabel && <span className="svl-state">{stateLabel}</span>}
          {when && <span className="svl-age">{when}</span>}
          {tag && <em className="svl-tag">{tag}</em>}
        </span>
        {line !== undefined && <span className={`svl-line${lineEmpty ? ' is-empty' : ''}`}>{line}</span>}
        {meta && <span className="svl-meta">{meta}</span>}
      </span>
    </button>
    <span className="svl-acts">
      <button type="button" className="svl-act is-open" onClick={onOpen} title={openTitle}>{openLabel}</button>
      <button
        type="button"
        className="svl-act is-danger"
        onClick={() => onDelete?.()}
        disabled={!onDelete}
        title={deleteTitle}
        aria-label={deleteTitle}
      >
        {deleteLabel}
      </button>
    </span>
  </div>
);
