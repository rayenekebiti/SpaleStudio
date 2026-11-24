import React from 'react';

export const NameTaken: React.FC<{
  message: string | null;
  suggestion?: string | null;
  onUse?: (name: string) => void;
  id?: string;
}> = ({ message, suggestion, onUse, id }) => {
  if (!message) return null;
  return (
    <p className="name-taken" role="alert" id={id}>
      <span>{message}</span>
      {suggestion && onUse && (
        <button type="button" className="name-taken-use" onClick={() => onUse(suggestion)}>
          Use “{suggestion}”
        </button>
      )}
    </p>
  );
};
