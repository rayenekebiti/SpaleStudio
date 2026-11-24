import React, { useCallback, useRef, useState } from 'react';
import { chatUsageText, type ChatThreadSummary } from '../../../shared/chat-types';
import { Popover } from '../common/Popover';

export function ChatUsage({ thread }: { thread?: ChatThreadSummary }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const input = thread?.usage.inputTokens ?? 0;
  const output = thread?.usage.outputTokens ?? 0;
  const valid = Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0;
  const total = input + output;
  const empty = !thread?.hasContent;
  const available = valid && (empty || total > 0);
  const working = thread?.status === 'running' || thread?.status === 'waiting';
  const label = available ? (chatUsageText(thread?.usage) ?? '0 tokens').replace(' tokens', ' total tokens') : working ? 'Usage pending' : 'Tokens unavailable';
  const exact = (value: number) => value.toLocaleString('en-US');
  const title = available
    ? `Total used in this chat: ${exact(total)} tokens\nInput: ${exact(input)} (including cached context)\nOutput: ${exact(output)}`
    : 'The provider has not reported token usage for this chat.';

  return <>
    <button ref={anchor} type="button" className="chat-usage-trigger" title={title}
      aria-label="Token usage for this chat" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{label}</button>
    {open && <Popover anchorRef={anchor} align="right" gap={8} className="asg-menu chat-usage-popover"
      role="dialog" aria-label="Token usage for this chat" onClose={close}>
      <div className="chat-usage-heading"><strong>Token usage</strong><span>This chat</span></div>
      {available ? <>
        <dl>
          <div><dt>Input tokens</dt><dd>{exact(input)}</dd></div>
          <div><dt>Output tokens</dt><dd>{exact(output)}</dd></div>
          <div className="chat-usage-total"><dt>Total</dt><dd>{exact(total)}</dd></div>
        </dl>
        <p>Usage across all model requests in this chat. Repeated and cached input count toward this total; it is separate from the current context size. Output includes thinking tokens.</p>
        {working && <p>Updates when the model reports usage.</p>}
      </> : <p>{working ? 'Waiting for this chat’s model to report usage.' : 'The provider has not reported token usage for this chat.'}</p>}
    </Popover>}
  </>;
}
