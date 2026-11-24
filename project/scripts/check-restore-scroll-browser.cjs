const assert = require('node:assert/strict');

module.exports = async ({client,check,until,delay,results,mountLoadingSession}) => {
  const wheel = async deltaY => {
    const point=await client.evaluate('(()=>{const r=__fixture.term().element.querySelector(".xterm-screen").getBoundingClientRect();return{x:r.left+50,y:r.top+80};})()');
    await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY});
    await client.evaluate('__fixture.frames()');await delay(40);
  };
  for (const follow of [false,true]) {
    const id='restore-scroll-'+follow;
    await mountLoadingSession(id,{},'f.followOnShow='+follow+';');
    await client.evaluate(String.raw`__fixture.output(Array.from({length:160},(_,i)=>'Saved row '+i+'\r\n').join(''));__fixture.frames()`);
    await until('__fixture.term().buffer.active.baseY>100','initial saved rows');
    await client.evaluate('__fixture.term().scrollToBottom();__fixture.mounted=false;__fixture.render();__fixture.frames()');
    await client.evaluate(String.raw`(()=>{const f=__fixture;f.parserGateText=Array.from({length:160},(_,i)=>'Saved row '+i+'\r\n').join('');f.pending.set(f.session.id,f.parserGateText);f.mountKey++;f.mounted=true;f.render();})()`);
    await until('__fixture.parserAckWaiting','restored rows awaiting acknowledgement');
    await wheel(-400);
    await check('wheel up works while saved history loads ('+follow+')','__fixture.term().buffer.active.viewportY<__fixture.term().buffer.active.baseY');
    await client.evaluate('__fixture.scrollY=__fixture.term().buffer.active.viewportY');
    await wheel(120);
    await check('wheel down works while saved history loads ('+follow+')','__fixture.term().buffer.active.viewportY>__fixture.scrollY');
    await client.evaluate('__fixture.scrollY=__fixture.term().buffer.active.viewportY;__fixture.parserGateText=null;__fixture.holdFinalEmptyOnce=true;__fixture.releaseParser();__fixture.frames()');
    await until('__fixture.finalParserWaiting','final restore barrier');
    await client.evaluate('__fixture.releaseFinalParser();__fixture.frames()');
    await until('!document.querySelector(".terminal-history-bar")','restore completed');
    await check('completion keeps the position chosen during restoration ('+follow+')','__fixture.term().buffer.active.viewportY===__fixture.scrollY');
    await wheel(-120);
    await check('wheel remains responsive after restoration ('+follow+')','__fixture.term().buffer.active.viewportY<__fixture.scrollY');
  }
  assert.deepEqual(results.errors,[]);assert.deepEqual(results.failures,[]);results.pass=true;
};
