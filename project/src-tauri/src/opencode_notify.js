// spalecontest-agent.mjs - written by SpaleStudio
export const SpaleStudioNotify = async ({ $, directory }) => {
  let mine, turn, finalMessage, epoch = 0, queue = Promise.resolve();
  const inFlight = new Map(), messages = new Set(), textParts = new Map(), toolMessages = new Set();
  const valid = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256;
  const cwd = typeof directory === 'string' && directory ? directory : process.cwd();
  const tools = new Set(['read','edit','write']);
  const relay = (kind, data = {}) => {
    if (!process.env.SPALE_AGENT_ID || !mine) return Promise.resolve();
    const session = mine;
    const payload = JSON.stringify({session_id:session,cwd,...data});
    if (Buffer.byteLength(payload,'utf8') > 24576) return Promise.resolve();
    const run = queue.then(async () => {
      if (!process.env.SPALE_AGENT_ID) return;
      try { await $`node "%SHIM%" --agent opencode --event ${kind} ${payload}`.quiet().nothrow(); } catch {}
    });
    queue = run.catch(() => {}); return run;
  };
  const toolData = (input, args) => {
    let bounded = args, omitted;
    try {
      if (Buffer.byteLength(JSON.stringify(args) ?? '', 'utf8') > 16000) {
        bounded = typeof args?.filePath === 'string' ? {filePath:args.filePath} : undefined;
        omitted = true;
      }
    } catch { return null; }
    return {tool_name:input.tool,tool_use_id:input.callID,tool_input:bounded,tool_input_omitted:omitted};
  };
  return {
    'tool.execute.before': async (input, output) => {
      if (!process.env.SPALE_AGENT_ID || !mine || input?.sessionID !== mine || !tools.has(input.tool) || !valid(input.callID)) return;
      if (inFlight.size >= 128 && !inFlight.has(input.callID)) return;
      const data = toolData(input,output?.args); if (!data) return;
      inFlight.set(input.callID,{epoch,tool:input.tool});
      await relay('PreToolUse',data);
    },
    'tool.execute.after': async (input) => {
      const prior = inFlight.get(input?.callID);
      if (!process.env.SPALE_AGENT_ID || !mine || input?.sessionID !== mine || prior?.epoch !== epoch || prior.tool !== input.tool) return;
      inFlight.delete(input.callID);
      const data = toolData(input,input.args); if (data) await relay('PostToolUse',data);
    },
    event: async ({event}) => {
      if (!process.env.SPALE_AGENT_ID) return;
      const t=event?.type ?? '', p=event?.properties ?? {}, info=p.info ?? {};
      if ((t === 'session.created' || t === 'session.updated') && !mine && valid(info.id) && !info.parentID) {
        mine=info.id; epoch++; await relay('SessionStart'); return;
      }
      const part=p.part;
      const sid=p.sessionID || info.sessionID || info.id || part?.sessionID;
      if (!mine || sid !== mine) return;
      if (t === 'message.part.updated' && turn && part?.type === 'tool' && valid(part.messageID)) {
        if (toolMessages.size < 128) toolMessages.add(part.messageID);
        if (finalMessage === part.messageID) finalMessage=undefined;
      }
      if (t === 'message.part.updated' && part?.type === 'tool' && part.state?.status === 'error') {
        const prior=inFlight.get(part.callID);
        if (prior?.epoch !== epoch || prior.tool !== part.tool) return;
        inFlight.delete(part.callID);
        const data=toolData({tool:part.tool,callID:part.callID},part.state.input);
        if (data) await relay('PostToolUseFailure',data); return;
      }
      if (t === 'message.updated' && info.role === 'assistant') {
        if (turn && info.parentID === turn && valid(info.id)) {
          finalMessage = info.finish === 'stop' && !info.error && info.summary !== true && !toolMessages.has(info.id)
            && typeof info.time?.completed === 'number' ? info.id : undefined;
        }
        return;
      }
      if (t === 'message.part.updated' && turn && part?.type === 'text'
        && valid(part.id) && valid(part.messageID) && typeof part.text === 'string') {
        if (textParts.size < 32 || textParts.has(part.id))
          textParts.set(part.id,{message:part.messageID,text:part.text.slice(0,4096)});
        return;
      }
      let kind, data = {};
      if (t === 'session.idle') {
        epoch++;inFlight.clear();
        if (turn && finalMessage) {
          kind='Stop';
          data={turn_id:turn,last_assistant_message:[...textParts.values()]
            .filter(p=>p.message===finalMessage).map(p=>p.text).join('\n').slice(0,4096)};
        }
        turn=undefined;finalMessage=undefined;textParts.clear();toolMessages.clear();
      }
      else if (t === 'session.error') kind='StopFailure';
      else if (t === 'session.deleted') kind='SessionEnd';
      else if (t === 'permission.asked' || t === 'permission.updated') {
        kind='Notification';data={notification_type:'agent_needs_input',
          message:typeof p.message === 'string' ? p.message.slice(0,4096) : undefined};
      }
      else if (t === 'message.updated' && info.role === 'user') {
        if (!valid(info.id) || messages.has(info.id)) return;
        messages.add(info.id); if (messages.size > 64) messages.delete(messages.values().next().value);
        turn=info.id;finalMessage=undefined;textParts.clear();toolMessages.clear();
        kind='UserPromptSubmit';data={turn_id:turn};
      }
      if (!kind) return;
      if (['StopFailure','SessionEnd'].includes(kind)) {
        epoch++;inFlight.clear();turn=undefined;finalMessage=undefined;textParts.clear();toolMessages.clear();
      }
      await relay(kind,data);
      if (kind === 'SessionEnd') {mine=undefined;messages.clear();}
    }
  };
};
