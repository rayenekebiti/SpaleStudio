import { confirmChatDeletion } from '../../stores/chat-delete-confirmation-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { chatThreadStatusText, type ChatThreadSummary } from '../../../shared/chat-types';
import { ContextMenu } from '../common/ContextMenu';
import { KindMark } from '../layout/home-marks';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { api, chatDefaultConfig, chatProviderLabel, sortedChatThreads, useChatStore } from '../../stores/chat-store';
import { botThreadIds, useBots } from '../../lib/bots/bots';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useToastStore } from '../../stores/toast-store';
import { openSpaleChat } from '../../lib/open-spale-chat';
import { resolveChatFolder } from '../../lib/chat-folder';
import { SidebarBulkActionButton } from '../layout/SidebarBulkActionButton';
import { captureChatDeletionTargets, deleteCapturedChats } from '../../lib/bulk-chat-delete';
import { useProjectStore } from '../../stores/project-store';
import { useDestinationStore } from '../../stores/destination-store';
import { useThreadMarks, watchChatThreadMarks } from '../../lib/chat-thread-marks';
import './SidebarChats.css';



const TITLE_MAX = 160;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const deletionScope = () => JSON.stringify([
  useProjectStore.getState().currentProject?.metadata.id ?? null,
  useProjectStore.getState().currentFilePath,
  useProjectStore.getState().isSwitchingProject,
]);
const isActive = (t: ChatThreadSummary) => t.status === 'running' || t.status === 'waiting';

export const SidebarChats: React.FC<{ collapsed: boolean }> = ({ collapsed }) => {
  const threads = useChatStore(s => s.threads);
  const selectedId = useChatStore(s => s.selectedId);
  const chatVisible = useDestinationStore(s => s.open === 'chat');
  const providers = useChatStore(s => s.providers);
  const rootPath = useFileExplorerStore(s => s.rootPath);
  const unseen = useThreadMarks(s => s.unseen);
  const bots = useBots(s => s.bots);
  const hidden = useBots(s => s.hidden);
  const rows = useMemo(() => { const theirs = botThreadIds(bots, hidden); return sortedChatThreads(threads).filter(thread => !theirs.has(thread.id)); }, [threads, bots, hidden]);
  const active = useMemo(() => rows.filter(isActive).length, [rows]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLowerCase();
  const shownRows = useMemo(() => (wanted ? rows.filter(thread => thread.title.toLowerCase().includes(wanted)) : rows), [rows, wanted]);
  const closeSearch = useCallback(() => { setSearching(false); setQuery(''); }, []);
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  useEffect(() => {
    const store = useChatStore.getState();
    if (!store.listLoaded) void store.loadList();
    store.wire();
    watchChatThreadMarks();
    void store.loadProviders().catch(() => { });
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const newChat = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    try {
      const store = useChatStore.getState();
      const list = store.providers.length ? store.providers : await store.loadProviders();
      const last = sortedChatThreads(store.threads)[0]?.provider ?? null;
      const folder = await resolveChatFolder(rootPath);
      if (!folder) return;
      const created = await store.create(chatDefaultConfig(list, folder, last));
      openSpaleChat(created.id);
    } catch (error) {
      useToastStore.getState().addToast('error', `New chat: ${errorText(error)}`);
    } finally {
      setCreating(false);
    }
  }, [creating, rootPath]);

  const deleteChats = useCallback(async (thread?: ChatThreadSummary) => {
    if (deletingRef.current || useProjectStore.getState().isSwitchingProject) return;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    deletingRef.current = true;
    setDeleting(true);
    setMenu(null);
    const scope = deletionScope();
    let changed = false;
    const observe = () => { if (deletionScope() !== scope) changed = true; };
    const releaseProject = useProjectStore.subscribe(observe);
    const isCurrent = () => !changed && deletionScope() === scope;
    try {
      const theirs = botThreadIds(useBots.getState().bots);
      const targets = thread ? [{ id: thread.id }] : (await captureChatDeletionTargets(
        before => api('list', { limit: 200, ...(before ? { before } : {}) }), isCurrent,
      )).filter(target => !theirs.has(target.id));
      const result = await deleteCapturedChats(targets, {
        isCurrent,
        confirm: count => confirmChatDeletion(
          thread ? 'Delete chat' : 'Delete all chats',
          (thread ? 'Delete "' + thread.title + '"?' : 'Delete all ' + count + ' chats on this computer?')
            + ' Their agent processes will stop. Conversations, message history, drafts and attachments stored by Studio will be permanently deleted. This cannot be undone.',
          thread ? 'Delete' : 'Delete all',
        ),
        remove: id => useChatStore.getState().remove(id),
        errorFor: id => useChatStore.getState().errors[id],
      });
      if (result.error) useToastStore.getState().addToast('error',
        (result.deleted ? result.deleted + ' chats deleted. ' : '') + result.error);
    } catch (error) {
      useToastStore.getState().addToast('error', errorText(error));
    } finally {
      releaseProject();
      deletingRef.current = false;
      setDeleting(false);
      window.requestAnimationFrame(() => {
        if (!returnFocus?.isConnected || returnFocus.matches(':disabled') || document.querySelector('dialog:modal')) return;
        const focused = document.activeElement;
        if (focused === document.body || focused === document.documentElement || focused === returnFocus) returnFocus.focus({preventScroll:true});
      });
    }
  }, []);
  const remove = useCallback((thread: ChatThreadSummary) => deleteChats(thread), [deleteChats]);

  const beginRename = useCallback((thread: ChatThreadSummary) => setRenaming({ id: thread.id, value: thread.title }), []);
  const commitRename = useCallback(() => {
    if (!renaming) return;
    const { id, value } = renaming;
    setRenaming(null);
    const title = value.trim().slice(0, TITLE_MAX);
    const current = useChatStore.getState().threads[id];
    if (!title || !current || title === current.title) return;
    void useChatStore.getState().rename(id, title);
  }, [renaming]);

  if (collapsed) {
    return <>
      <div className="sb-head sb-head--rail sb-chats-rail">
        <button type="button" className="sb-rail-add sb-chats-rail-btn" aria-label={`Chats${rows.length ? ` (${rows.length})` : ''}`} title="Chats" onClick={() => openSpaleChat()}>
          <KindMark kind="chat" size={18} />
          {active > 0 && <span className="sb-chats-rail-dot" aria-hidden="true" />}
        </button>
      </div>
      <div className="sb-fill" aria-hidden="true" />
    </>;
  }

  const menuThread = menu ? threads[menu.id] : undefined;
  return <>
    <div className="sb-chats">
      <div className="sb-head">
        <div className="sb-head-title">
          <span className="sb-head-label">Chats</span>
          <span className="sb-head-count" aria-label={`${rows.length} chats`}>{rows.length}</span>
        </div>
        <div className="sb-head-actions">
          <button type="button" className="sb-head-btn" title="Find a chat" aria-label="Find a chat" aria-expanded={searching} onClick={() => { if (searching) closeSearch(); else setSearching(true); }}>
            <Search size={13} />
          </button>
          <SidebarBulkActionButton label="Delete all chats" disabled={deleting || rows.length === 0} onClick={() => { void deleteChats(); }} />
          <button type="button" className="sb-head-btn sb-head-add" title="New chat" aria-label="New chat" disabled={creating || deleting} onClick={() => { void newChat(); }}>
            <Plus size={14} />
          </button>
        </div>
      </div>
      {searching && <label className="sb-chat-search">
        <Search size={12} aria-hidden="true" />
        <input type="search" autoFocus value={query} placeholder="Find a chat" aria-label="Find a chat" spellCheck={false}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeSearch(); } }} />
      </label>}
      <nav className="sb-chat-list" aria-label="Chats">
        {rows.length === 0 && <p className="sb-chat-empty">No chats yet. Start one and it lands here.</p>}
        {rows.length > 0 && shownRows.length === 0 && <p className="sb-chat-empty">No chat matches that.</p>}
        {shownRows.map(thread => {
          if (renaming?.id === thread.id) {
            return (
              <form key={thread.id} className="sb-chat-rename" aria-label={`Rename ${thread.title}`} onSubmit={event => { event.preventDefault(); commitRename(); }}>
                <input aria-label="Chat title" value={renaming.value} maxLength={TITLE_MAX} autoFocus spellCheck={false}
                  onChange={event => setRenaming({ id: thread.id, value: event.target.value })}
                  onFocus={event => event.currentTarget.select()}
                  onBlur={commitRename}
                  onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); } }} />
                <button type="submit" aria-label="Save chat title" disabled={!renaming.value.trim()} onMouseDown={event => event.preventDefault()}><Check size={12} /></button>
                <button type="button" aria-label="Cancel chat rename" onMouseDown={event => event.preventDefault()} onClick={() => setRenaming(null)}><X size={12} /></button>
              </form>
            );
          }
          const selected = chatVisible && thread.id === selectedId;
          const label = chatProviderLabel(providers, thread.provider);
          const working = isActive(thread);
          const failed = thread.status === 'error' && thread.hasContent;
          const done = thread.status === 'idle' && thread.hasContent && thread.id in unseen;
          const status = done ? 'Done' : chatThreadStatusText(thread, now);
          return (
            <div key={thread.id} className="sb-chat-entry">
            <button type="button"
              className={`sb-chat-row${selected ? ' is-selected' : ''}${menu?.id === thread.id ? ' has-menu' : ''}`}
              aria-current={selected ? 'true' : undefined} aria-haspopup="menu" aria-expanded={menu?.id === thread.id}
              aria-label={`${thread.title}, ${label}, ${status}`} title={`${thread.title} — right-click for actions`}
              onClick={() => openSpaleChat(thread.id)}
              onDoubleClick={event => { event.preventDefault(); beginRename(thread); }}
              onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, id: thread.id }); }}
              onKeyDown={event => {
                if (event.key === 'F2') { event.preventDefault(); beginRename(thread); }
                else if (event.key === 'Delete') { event.preventDefault(); void remove(thread); }
                else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMenu({ x: rect.left + 24, y: rect.top + rect.height - 4, id: thread.id });
                }
              }}>
              <span className="sb-chat-mark" aria-hidden="true"><OpenMark kind={openMarkKind(thread.provider)} size={14} /></span>
              <span className="sb-chat-body">
                <span className="sb-chat-line">
                  <strong key={thread.title}>{thread.title}</strong>
                  <span className={`sb-chat-status${working ? ' is-active' : ''}${failed ? ' is-failed' : ''}${done ? ' is-done' : ''}`}>{working && <i aria-hidden="true" />}{status}</span>
                </span>
                <span className="sb-chat-meta">{label}</span>
              </span>
            </button>
            <button type="button" className="sb-chat-delete" aria-label={'Delete ' + thread.title} title="Delete chat"
              disabled={deleting} onClick={() => { void remove(thread); }}><Trash2 size={11} aria-hidden="true" /></button>
            </div>
          );
        })}
      </nav>
    </div>
    <div className="sb-fill" aria-hidden="true" />
    {menu && menuThread && (
      <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
        { label: 'Rename…', icon: <Pencil size={13} />, onClick: () => beginRename(menuThread) },
        { label: 'Delete', icon: <Trash2 size={13} />, onClick: () => { void remove(menuThread); } },
      ]} />
    )}
  </>;
};
