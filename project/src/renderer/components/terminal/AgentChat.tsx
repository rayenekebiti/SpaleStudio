import { useTranscriptScroll } from '../../hooks/useTranscriptScroll';
import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  Square, Send, RotateCcw, Loader2, CheckCircle2,
  AlertCircle, CircleDot, Clock, Copy, Check,
} from 'lucide-react';
import { renderMarkdown as renderSafeMarkdown } from '../../lib/sanitize-html';
import { ContextMenu, ContextMenuItem } from '../common/ContextMenu';
import { useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { useNotificationStore } from '../../stores/notification-store';
import { useAgentStatusStore } from '../../stores/agent-status-store';
import { AgentMark, DEFAULT_AGENT_MARK } from '../agents/AgentAvatar';
import type { TerminalSession, AgentMessage, AgentMemory } from '../../../shared/types';

interface AgentChatProps {
  session: TerminalSession;
  onRequestNewTerminal: () => void;
}

export const AgentChat: React.FC<AgentChatProps> = ({ session }) => {
  const { activeId, setActive } = useTerminalStore();
  const { addToast } = useToastStore();
  const { notify } = useNotificationStore();
  const agentStatus = useAgentStatusStore();
  const isFocused = activeId === session.id;

  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [agentSystemPrompt, setAgentSystemPrompt] = useState('');
  const [isConfigured, setIsConfigured] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [queuedPrompts, setQueuedPrompts] = useState<string[]>([]);

  const outputRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useTranscriptScroll(outputRef, following);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const streamingRef = useRef('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  const convId = session.conversationId;
  const agentId = session.agentId;
  const status = agentStatus.getStatus(session.id);

  useEffect(() => {
    if (convId == null || agentId == null) {
      console.warn('[AgentChat] Missing conversationId or agentId');
      setIsReady(true);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const [msgs, mems, agents, configured] = await Promise.all([
          window.spalestudio.getMessages(convId),
          window.spalestudio.getAgentMemory(agentId),
          window.spalestudio.getAgents(),
          window.spalestudio.claudeIsConfigured(),
        ]);
        if (cancelled) return;
        setMessages(msgs || []);
        setMemories(mems || []);
        setIsConfigured(configured);
        const agent = (agents || []).find((a: any) => a.id === agentId);
        if (agent?.systemPrompt) setAgentSystemPrompt(agent.systemPrompt);
      } catch (err) {
        console.error('[AgentChat] Load error:', err);
      }
      if (!cancelled) setIsReady(true);
    };
    load();
    return () => { cancelled = true; };
  }, [convId, agentId]);

  useEffect(() => {
    if (isFocused && textareaRef.current) {
      setTimeout(() => textareaRef.current?.focus(), 50);
    }
  }, [isFocused]);

  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 150) + 'px';
  }, []);

  useEffect(() => { resizeTextarea(); }, [input, resizeTextarea]);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || convId == null) return;

    const userText = text.trim();
    setIsLoading(true);
    streamingRef.current = '';
    setStreamingText('');

    try {
      const userMsg = await window.spalestudio.addMessage(convId, 'user', userText);
      if (userMsg) setMessages(prev => [...prev, userMsg]);

      if (!isConfigured) {
        const hintShown = messages.some(m => m.role === 'system' && m.content.includes('API key'));
        if (!hintShown) {
          const hintMsg = await window.spalestudio.addMessage(
            convId, 'system',
            'No API key configured. Messages saved locally. Add a key in Settings > Advanced for AI responses.'
          );
          if (hintMsg) setMessages(prev => [...prev, hintMsg]);
        }
        setIsLoading(false);
        return;
      }

      const allMsgs = [...messages];
      if (userMsg) allMsgs.push(userMsg);

      const claudeMessages = allMsgs
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

      const memCtx = memories.length > 0
        ? '\n\nAgent Memory:\n' + memories.map(m => `- [${m.memoryType}] ${m.key}: ${m.content}`).join('\n')
        : '';

      const sysCtx = agentSystemPrompt
        ? `${agentSystemPrompt}${memCtx}`
        : `You are a helpful assistant.${memCtx}`;

      agentStatus.setThinking(session.id);
      window.spalestudio.claudeSend(session.id, claudeMessages, sysCtx);
    } catch (err: any) {
      console.error('[AgentChat] Send error:', err);
      addToast('error', `Send failed: ${err?.message || 'Unknown'}`);
      setIsLoading(false);
      agentStatus.setIdle(session.id);
    }
  }, [convId, isConfigured, messages, memories, agentSystemPrompt, session.id, addToast]);

  useEffect(() => {
    const unsubStream = window.spalestudio.onClaudeStream((sid, text) => {
      if (sid !== session.id) return;
      streamingRef.current += text;
      setStreamingText(streamingRef.current);
      if (agentStatus.getStatus(session.id) === 'thinking') {
        agentStatus.setStreaming(session.id);
      }
    });

    const unsubDone = window.spalestudio.onClaudeDone((sid, fullText) => {
      if (sid !== session.id) return;
      streamingRef.current = '';
      setStreamingText('');
      setIsLoading(false);
      agentStatus.setDone(session.id);

      if (convId != null) {
        window.spalestudio.addMessage(convId, 'assistant', fullText).then(msg => {
          if (msg) setMessages(prev => [...prev, msg]);
        });
      }

      notify({
        title: 'Response ready',
        body: `${session.name} finished`,
        type: 'agent-complete',
        agentId: session.agentId,
        conversationId: session.conversationId,
        sessionId: session.id,
      });

      setQueuedPrompts(q => {
        if (q.length > 0) {
          const [next, ...rest] = q;
          setTimeout(() => sendMessage(next), 100);
          return rest;
        }
        return q;
      });
    });

    const unsubError = window.spalestudio.onClaudeError((sid, error) => {
      if (sid !== session.id) return;
      streamingRef.current = '';
      setStreamingText('');
      setIsLoading(false);
      agentStatus.setError(session.id, error);

      if (convId != null) {
        window.spalestudio.addMessage(convId, 'system', `[ERROR] ${error}`).then(msg => {
          if (msg) setMessages(prev => [...prev, msg]);
        });
      }
    });

    const unsubStopped = window.spalestudio.onClaudeStopped((sid) => {
      if (sid !== session.id) return;
      const partial = streamingRef.current;
      streamingRef.current = '';
      setStreamingText('');
      setIsLoading(false);
      agentStatus.setStopped(session.id);

      if (partial && convId != null) {
        window.spalestudio.addMessage(convId, 'assistant', partial + '\n\n*[stopped by user]*').then(msg => {
          if (msg) setMessages(prev => [...prev, msg]);
        });
      }
    });

    return () => { unsubStream(); unsubDone(); unsubError(); unsubStopped(); };
  }, [session.id, convId]);

  const handleSend = useCallback(() => {
    if (!input.trim()) return;
    if (isLoading) {
      setQueuedPrompts(q => [...q, input.trim()]);
      setInput('');
      addToast('info', 'Prompt queued — will send after current response');
      return;
    }
    const text = input.trim();
    setInput('');
    sendMessage(text);
  }, [input, isLoading, sendMessage, addToast]);

  const handleStop = useCallback(() => {
    window.spalestudio.claudeStop(session.id);
  }, [session.id]);

  const handleRetry = useCallback(() => {
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    if (lastUser) {
      setMessages(prev => {
        const idx = prev.findLastIndex(m => m.role === 'user');
        return idx >= 0 ? prev.slice(0, idx + 1) : prev;
      });
      sendMessage(lastUser.content);
    }
  }, [messages, sendMessage]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
    if (e.key === 'Escape' && isLoading) {
      handleStop();
    }
  };

  const handleCopy = useCallback((text: string, id: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  }, []);

  const renderMarkdown = useCallback(
    (text: string) => ({ __html: renderSafeMarkdown(text) }),
    [],
  );

  const StatusBar = useMemo(() => {
    switch (status) {
      case 'thinking':
        return (
          <div className="agent-status-bar agent-status-thinking">
            <Loader2 size={14} className="agent-spinner" />
            <span>Thinking...</span>
          </div>
        );
      case 'streaming':
        return (
          <div className="agent-status-bar agent-status-streaming">
            <Loader2 size={14} className="agent-spinner" />
            <span>Generating...</span>
            <button className="agent-status-action" onClick={handleStop}>
              <Square size={12} /> Stop
            </button>
          </div>
        );
      case 'done':
        return (
          <div className="agent-status-bar agent-status-done">
            <CheckCircle2 size={14} /> <span>Done</span>
          </div>
        );
      case 'error':
        return (
          <div className="agent-status-bar agent-status-error">
            <AlertCircle size={14} /> <span>Error</span>
            <button className="agent-status-action" onClick={handleRetry}>
              <RotateCcw size={12} /> Retry
            </button>
          </div>
        );
      case 'stopped':
        return (
          <div className="agent-status-bar agent-status-stopped">
            <Square size={14} /> <span>Stopped</span>
          </div>
        );
      default:
        return (
          <div className="agent-status-bar agent-status-idle">
            <CircleDot size={14} /> <span>Ready</span>
          </div>
        );
    }
  }, [status, handleStop, handleRetry]);

  if (convId == null || agentId == null) {
    return (
      <div className="agent-panel">
        <div className="agent-empty-state">
          <AlertCircle size={32} />
          <p>Agent session is missing conversation data.</p>
          <p>Close this tab and reopen the agent.</p>
        </div>
      </div>
    );
  }

  if (!isReady) {
    return (
      <div className="agent-panel">
        <div className="agent-empty-state">
          <Loader2 size={24} className="agent-spinner" />
          <span>Loading agent...</span>
        </div>
      </div>
    );
  }

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setActive(session.id);
    setCtxMenu({ x: e.clientX, y: e.clientY });
  }, [session.id, setActive]);

  const agentCtxItems: ContextMenuItem[] = [
    {
      label: 'Copy',
      shortcut: 'Ctrl+C',
      onClick: () => {
        const sel = window.getSelection()?.toString();
        if (sel) navigator.clipboard.writeText(sel);
      },
    },
    {
      label: 'Paste',
      shortcut: 'Ctrl+V',
      onClick: () => {
        navigator.clipboard.readText().then(text => {
          if (text && textareaRef.current) {
            const ta = textareaRef.current;
            const start = ta.selectionStart;
            const end = ta.selectionEnd;
            const val = ta.value;
            setInput(val.substring(0, start) + text + val.substring(end));
            setTimeout(() => { ta.selectionStart = ta.selectionEnd = start + text.length; }, 0);
          }
        });
      },
    },
    { label: '', onClick: () => {}, divider: true },
    {
      label: 'Select All',
      shortcut: 'Ctrl+A',
      onClick: () => {
        if (textareaRef.current) {
          textareaRef.current.select();
        }
      },
    },
    {
      label: 'Copy Last Response',
      onClick: () => {
        const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
        if (lastAssistant) navigator.clipboard.writeText(lastAssistant.content);
      },
      disabled: !messages.some(m => m.role === 'assistant'),
    },
  ];

  return (
    <div
      className={`agent-panel ${isFocused ? 'agent-panel-focused' : ''}`}
      onClick={() => { setActive(session.id); }}
      onContextMenu={handleContextMenu}
    >
      {StatusBar}

      <div ref={outputRef} className="agent-messages">
        {messages.length === 0 && !streamingText && (
          <div className="agent-welcome">
            <div className="agent-welcome-avatar">
              <AgentMark mark={session.agentAvatar || DEFAULT_AGENT_MARK} size={40} />
            </div>
            <h3 className="agent-welcome-name">{session.name}</h3>
            {agentSystemPrompt && <p className="agent-welcome-prompt">{agentSystemPrompt}</p>}
            <p className="agent-welcome-hint">
              {isConfigured
                ? 'Type a message to start. Open multiple agent panels for parallel work.'
                : 'No API key configured. Add one in Settings > Advanced.'}
            </p>
          </div>
        )}

        {messages.map(msg => (
          <div key={msg.id} className={`agent-msg agent-msg-${msg.role}`}>
            <div className="agent-msg-header">
              <span
                className={`agent-msg-role ${msg.role === 'system' ? 'agent-msg-role-system' : ''}`}
                style={msg.role === 'assistant' ? { display: 'inline-flex', alignItems: 'center', gap: 4 } : undefined}
              >
                {msg.role === 'user' ? 'You' : msg.role === 'assistant' ? (
                  <>
                    <AgentMark mark={session.agentAvatar || DEFAULT_AGENT_MARK} size={13} />
                    {session.name}
                  </>
                ) : 'System'}
              </span>
              {msg.role !== 'system' && (
                <button className="agent-msg-copy" onClick={() => handleCopy(msg.content, `m${msg.id}`)} title="Copy">
                  {copiedId === `m${msg.id}` ? <Check size={12} /> : <Copy size={12} />}
                </button>
              )}
            </div>
            {msg.role === 'assistant' ? (
              <div className="agent-msg-content agent-msg-md" dangerouslySetInnerHTML={renderMarkdown(msg.content)} />
            ) : (
              <div className="agent-msg-content">{msg.content}</div>
            )}
          </div>
        ))}

        {streamingText && (
          <div className="agent-msg agent-msg-assistant agent-msg-streaming-active">
            <div className="agent-msg-header">
              <span className="agent-msg-role" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <AgentMark mark={session.agentAvatar || DEFAULT_AGENT_MARK} size={13} />
                {session.name}
              </span>
              <span className="agent-streaming-badge">Generating...</span>
            </div>
            <div className="agent-msg-content agent-msg-md" dangerouslySetInnerHTML={renderMarkdown(streamingText)} />
          </div>
        )}

        {isLoading && !streamingText && (
          <div className="agent-msg agent-msg-thinking">
            <div className="agent-thinking-dots"><span /><span /><span /></div>
          </div>
        )}
      </div>

      {queuedPrompts.length > 0 && (
        <div className="agent-queue-bar">
          <Clock size={12} />
          <span>{queuedPrompts.length} queued</span>
          <button onClick={() => setQueuedPrompts([])} className="agent-queue-clear">Clear</button>
        </div>
      )}

      <div className="agent-input-area" onClick={() => textareaRef.current?.focus()}>
        <textarea
          ref={textareaRef}
          className="agent-input"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isLoading ? 'Type to queue another prompt...' : `Message ${session.name}... (Enter to send)`}
          rows={1}
          spellCheck={false}
          autoComplete="off"
        />
        <div className="agent-input-actions">
          {isLoading ? (
            <button className="agent-btn agent-btn-stop" onClick={handleStop} title="Stop (Esc)">
              <Square size={16} />
            </button>
          ) : (
            <button className="agent-btn agent-btn-send" onClick={handleSend} disabled={!input.trim()} title="Send (Enter)">
              <Send size={16} />
            </button>
          )}
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={agentCtxItems} onClose={() => setCtxMenu(null)} />
      )}
    </div>
  );
};
