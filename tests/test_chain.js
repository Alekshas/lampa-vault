const instrument=require('./harness');
const vm=require('node:vm'),assert=require('node:assert/strict');
const [server,client,hash]=process.argv.slice(2);
assert.match(server,/^http:\/\/127\.0\.0\.1:\d+$/);
const pending=[];
class Wire {
  constructor(origin,link){this.headers={Origin:origin};this.link=link}
  open(method,url){
    this.url=new URL(url,this.headers.Origin).href;
    assert.ok(this.url.startsWith(server+'/_nas/'));
  }
  setRequestHeader(k,v){this.headers[k]=v}
  send(body){
    if(this.url.endsWith('/progress') && this.link.interrupt){
      const current=JSON.parse(body);
      assert.equal(current.report.retry,undefined);
      const staged=this.link.mem['ln2_pending_'+server];
      assert.equal(staged.length,1);
      assert.equal(staged[0].time,current.time);
      assert.equal(staged[0].report.retry,true);
      assert.equal(JSON.stringify(staged).includes('/_nas/play/'),false);
      return; // power loss: neither response nor error callback
    }
    if(this.link.offline)return this.onerror();
    pending.push(fetch(this.url,{method:'POST',headers:this.headers,body}).then(async res=>{
      this.status=res.status;this.responseText=await res.text();
      assert.equal(res.headers.get('access-control-allow-origin'),this.headers.Origin);
      if(this.url.endsWith('/progress') && this.link.drop){this.link.drop=false;return this.ontimeout()}
      if(this.status===409 && this.url.endsWith('/progress') && JSON.parse(body).report.retry)return this.onload();
      assert.equal(this.status,200,this.responseText);this.onload();
    }));
  }
}
async function settle(){while(pending.length)await Promise.all(pending.splice(0))}
async function session(source,model,origin=client,link={}){
  let api,update,play,queue;
  const clock=class extends Date {static now(){return Date.now()+(link.elapsed||0)}};
  const events={};
  const L={Activity:{},Menu:{addButton(){}},Listener:{follow(){}},Controller:{toggle(){}},Noty:{show(){}},
      Player:{listener:{follow:(n,fn)=>events[n]=fn},play(v){play=v},playlist(v){queue=v}},Utils:{hash:x=>x},
      Timeline:{listener:{follow:(n,fn)=>update=fn},view:hash=>({hash,...link.roads?.[hash]})}};
  const window={Lampa:L,appready:true,jQuery:()=>({each(){}}),navigator:{userAgent:model}};
  if(link.mem)L.Storage={get:(k,def)=>link.mem[k]??(def==='[]'?[]:def==='{}'?{}:def),
    set:(k,v)=>link.mem[k]=structuredClone(v)};
  function XMLHttpRequest(){return new Wire(origin,link)}
  vm.runInNewContext(instrument(source,'expose({call,playSelection,seasonQueue,seasonGroups});'),
    {window,Date:clock,document:{addEventListener(){}},XMLHttpRequest,location:new URL(origin),setInterval(){},expose(v){api=v}});
  await settle();
  const t=await new Promise((ok,fail)=>api.call('files',{hash},ok,fail));
  const g=api.seasonGroups([t])[0], q=api.seasonQueue(g,g.items[5].best,'Demo');
  assert.equal(q.items.length,24);
  api.playSelection(q.selected,q.items,'content',t,q.files,q.tasks);
  await settle();
  if(model.includes('Z9X')){
    assert.equal(play,undefined);assert.equal(t.history['5'].time,301);
    return;
  }
  assert.equal(play.episode,6);assert.equal(queue.length,24);
  assert.ok(play.url.startsWith(server+'/_nas/play/'+hash+'/5/'));
  if(model.includes('Xiaomi')){
    events.external(play);
    link.elapsed=(link.elapsed||0)+(link.short?14000:35000);
    return {resume:play.timeline.time,exit:async (time,episode=play.episode)=>{
    const entry=queue.find(item=>item.episode===episode);
    update({data:{hash:entry.timeline.hash,road:{percent:Math.round(100*time/1440),time,duration:1440}}});
    await settle();
  }};
  }
  assert.equal(queue,play.playlist);
  assert.equal(queue[5].timeline,play.timeline);
  queue.forEach((entry,i)=>{
    assert.equal(entry.episode,i+1);
    assert.equal(entry.selected,i===5);
    assert.ok(entry.url.startsWith(server+'/_nas/play/'+hash+'/'+i+'/'));
  });
  events.start(play);
  return {resume:play.timeline.time,play,queue,events};
}
// The built-in player mutates the timeline during playback and invokes its
// handler at checkpoints, on exit and when switching playlist entries.
function webSave(entry,time){
  const duration=1440.085, percent=Math.round(100*time/duration);
  Object.assign(entry.timeline,{time,duration,percent});
  entry.timeline.handler(percent,time,duration);
}
async function checkStream(entry,origin){
  const res=await fetch(entry.url,{method:'HEAD',headers:{Origin:origin},redirect:'error'});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('access-control-allow-origin'),origin);
  assert.equal(res.headers.get('content-type'),'video/x-matroska');
  const name='S01E'+String(entry.episode).padStart(2,'0')+'.mkv';
  assert.equal(res.headers.get('x-accel-redirect'),'/_nas_file/'+hash+'/'+name);
}
(async()=>{
  const js=await (await fetch(server+'/lampa-vault.js')).text();
  const xiaomi=()=>session(js,'Android Xiaomi Mi Box');
  const web=(origin=server)=>session(js,'Mozilla/5.0 (Macintosh)',origin);
  await (await xiaomi()).exit(301);
  const sample=await session(js,'Android Xiaomi Mi Box',client,{short:true});
  await sample.exit(1010);
  assert.equal((await web()).resume,301,'a 14-second preview with a large seek overwrote the earlier exit');
  await session(js,'Android Z9X 8K');

  // All three players opened at 05:01, before the first SMB poll.
  // An installed extension runs under the Lampa page's origin, not the NAS origin.
  const preflight=await fetch(server+'/_nas/files',{method:'OPTIONS',headers:{
    Origin:client,'Access-Control-Request-Method':'POST',
    'Access-Control-Request-Headers':'content-type,x-lampa-vault'
  }});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),client);
  assert.match(preflight.headers.get('access-control-allow-methods'),/\bPOST\b/);
  assert.match(preflight.headers.get('access-control-allow-headers'),/\bx-lampa-vault\b/i);
  assert.doesNotMatch(preflight.headers.get('access-control-allow-headers'),/\bx-lampa-nas\b/i);
  const browser=await web(client);
  assert.equal(browser.resume,301);
  await checkStream(browser.play,client);
  await checkStream(browser.queue[6],client);
  const zidoo=async step=>assert.equal((await fetch(server+'/fixture/'+step)).status,200);
  async function zidooLast(exit,expected){
    await zidoo('playing');
    await exit();
    assert.equal((await xiaomi()).resume,expected);
    await zidoo('progress');
    assert.equal((await web()).resume,expected,'a background SMB poll replaced the last exit');
    await zidoo('closed');
    assert.equal((await xiaomi()).resume,480,'the last exit must win even at a shorter time');
    assert.equal((await web()).resume,480);
  }
  const parallel=await xiaomi();
  assert.equal(parallel.resume,301);
  await zidooLast(()=>parallel.exit(995),995);

  // The original tab still has the revision from before both Android exits.
  webSave(browser.play,258.76);
  await settle();
  const phone=await xiaomi(), tab=await web();
  assert.equal(phone.resume,259);
  assert.equal(tab.resume,259);
  webSave(tab.play,608.1);
  await settle();
  assert.equal((await web()).resume,608);
  await phone.exit(301);
  const replay=await web();
  assert.equal(replay.resume,301,'ViMu rewind must replace the browser exit');
  await zidooLast(async()=>{
    webSave(replay.play,777.2);
    await settle();
  },777);

  // ViMu reports the next episode while the browser still holds the old revision.
  const next=await web(client);
  await (await xiaomi()).exit(13,7);
  assert.equal((await web()).queue[6].timeline.time,13);
  // Lampa saves and destroys E06 before starting the next playlist item.
  // The E07 save may arrive while the E06 write is still in flight.
  webSave(next.play,1440.085);
  next.events.destroy({});
  next.events.start(Object.assign(next.queue[6],{continue_play:true}));
  webSave(next.queue[6],72.8);
  next.events.destroy({});
  webSave(next.queue[6],92); // A late callback after real exit must be ignored.
  next.events.start({...next.queue[6],timeline:{...next.queue[6].timeline}});
  webSave(next.queue[6],93); // Same URL, but a timeline from outside the playlist.
  await settle();
  const reopened=await web(client);
  assert.equal(reopened.play.timeline.percent,100);
  assert.equal(reopened.resume,0);
  assert.equal(reopened.queue[6].timeline.time,73);
  assert.equal(reopened.queue[7].timeline.time,0);
  webSave(reopened.play,720);
  await settle();
  assert.equal((await web()).play.timeline.percent,100,'rewatch lost completed status');
  const link={mem:{}}, reconnect=()=>session(js,'Android Xiaomi Mi Box',client,link);
  let box=await reconnect();
  link.offline=true;
  await box.exit(17,7);
  await box.exit(22,7);
  link.offline=false;
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,22,'lost offline exit after restart');
  box=await reconnect();
  link.offline=true;
  await box.exit(650,7);
  await (await xiaomi()).exit(43,7);
  link.offline=false;
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,43,'offline exit overwrote a newer position');
  box=await reconnect();
  link.interrupt=true;
  await box.exit(105,7);
  await box.exit(112,7);
  assert.equal(link.mem['ln2_pending_'+server][0].time,112);
  link.interrupt=false;
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,112);
  assert.deepEqual(link.mem['ln2_pending_'+server],[]);
  console.log('PASS checkpoint before POST, newer queued seek restored after process loss');
  const episode7='lampa-nas-v2/'+hash+'/6';
  link.roads={[episode7]:{time:735,duration:1440,percent:51}};
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,735,'silent point lost on cold restart');
  link.roads[episode7]={time:780,duration:1440,percent:54};
  await (await xiaomi()).exit(38,7);
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,38,'old local point replaced a later rewind');
  link.roads={};
  console.log('PASS Android cold restart, silent local point and simultaneous rewind on another device');
  box=await reconnect();
  link.drop=true;
  await box.exit(73,7);
  const committed=await (await web()).queue[6].timeline.time;
  assert.equal(committed,73);
  await reconnect();
  assert.equal((await web()).queue[6].timeline.time,73);
  console.log('PASS downloaded episode, offline restart, conflict after rewind and lost response');
})().catch(err=>{console.error(err);process.exitCode=1});
