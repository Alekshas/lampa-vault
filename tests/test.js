const instrument=require('./harness');
const assert=require('node:assert/strict'), vm=require('vm'), fs=require('fs');
let hooks={},sidebar,select,requests=[],play,chosen=false,fixture;
const hash='ab'.repeat(20);
const jq=()=>({each(){}});
const activeCard={movie:{id:123,name:'Test'}};
const L={Menu:{addButton(i,t,f){sidebar=f}},Listener:{follow(n,f){hooks[n]=f}},
    Activity:{active:()=>activeCard},Controller:{enabled:()=>({name:'content'}),toggle(){}},
    Noty:{show(){}},Select:{show(o){select=o}},Player:{play(d){play=d},playlist(){}}};
class X {
  open(m,p){this.url=p}
  setRequestHeader(){}
  send(s){
    const d=JSON.parse(s);requests.push([this.url,d]);this.status=200;
    const t={hash,key:'ln-tv-123',name:'<test>',pick:!chosen,state:chosen?'downloading':'stoppedDL',speed:9,size:8192,progress:0};
    const files=[{name:'file.mkv',video:true,id:2,size:8192,priority:1,progress:1,url:'/_nas/play/example'}];
    if(this.url==='/_nas/choose') chosen=true;
    if(this.url==='/_nas/playback'){this.responseText='{"ok":true}';this.onload();return;}
    if(this.url==='/_nas/progress'){
      const {time,duration,percent,rev,id}=d;
      assert.equal(rev,fixture.history[id]?.rev||0);
      fixture.history[id]={time,duration,percent,rev:++revision};
      this.responseText=JSON.stringify(fixture.history[id]);this.onload();return;
    }
    this.responseText=JSON.stringify({'/_nas/list':{items:[fixture||t],free:3000},'/_nas/files':fixture || {...t,files},'/_nas/add':{hash,pick:true,selection:'test-open'},'/_nas/choose':{ok:true}}[this.url]);
    this.onload();
  }
}
vm.runInNewContext(fs.readFileSync('plugin.js','utf8'),{window:{Lampa:L,jQuery:jq,appready:true},document:{addEventListener(){}},location:{protocol:'http:',host:'192.168.10.20:9118'},XMLHttpRequest:X,setInterval(){},setTimeout,clearTimeout});
const e={type:'onlong',element:{MagnetUri:'magnet:?xt=urn:btih:'+hash},menu:[{title:'Оригинал'}]};
hooks.torrent(e);assert.equal(e.menu.length,3);e.menu[1].onSelect();
assert.equal(requests[1][1].key,'ln-tv-123');
select.items[1].checked=true;select.items[0].onSelect();
assert.deepEqual(requests.find(x=>x[0]==='/_nas/choose')[1].ids,[2]);
sidebar();select.items[0].onDraw({},undefined);select.items[0].onDraw({},{});assert.equal(select.items[0].title,'&lt;test&gt;');select.items[0].onSelect();select.items[0].onSelect();
assert.equal(play.url,'http://192.168.10.20:9118/_nas/play/example');
console.log('Lampa mock OK');
// Exercise the native catalogue path and full-card navigation.
let grid, activity, component, emitter, built, nativeItem, listeners, storage={};
L.Storage={field:k=>k==='source'?'cub':'ru',get:k=>storage[k],set:(k,v)=>storage[k]=v};
const registeredComponents={};
L.Component={add:(k,v)=>{registeredComponents[k]=v;component=v}};
let spoilerPreference;
L.SettingsApi={addParam:setting=>{if(setting.param.name==='ln2_hide_spoilers')spoilerPreference=setting;}};
L.Activity.push=d=>activity=d;
L.Api={list:(o,cb)=>cb({id:123,name:'Test',original_name:'Test',poster_path:'/poster.jpg'})};
L.TMDB={key:()=>''};
L.Maker={make:()=>({use(o){emitter=o;},build(o){built=o;}}),list:()=>['Category']};
const $mock=()=>({each(){},appendTo(){return this},find(){return this},first(){return this},attr(){return this},css(){return this},text(){return this},toggle(){return this}});
vm.runInNewContext(fs.readFileSync('plugin.js','utf8'),{window:{Lampa:L,jQuery:$mock,appready:true},document:{addEventListener(){}},location:{protocol:'http:',host:'192.168.10.20:9118'},XMLHttpRequest:X,setInterval(){},setTimeout,clearTimeout});
sidebar();
assert.equal(spoilerPreference.component,'interface');
assert.equal(spoilerPreference.param.type,'trigger');
assert.equal(spoilerPreference.param.default,true);
assert.equal(activity.component,'lampa_vault');
assert.equal(registeredComponents.lampa_vault,component);
assert.equal(registeredComponents.lampa_nas,component);
grid=new component(activity);
emitter.onCreate.call(grid);
assert.equal(built.results[0].poster_path,'/poster.jpg');
const item={use(o){listeners=o},render(){return {}}};
emitter.onInstance(item,built.results[0]);emitter.onAppend(item,built.results[0]);listeners.onEnter();
assert.equal(activity.component,'full');assert.equal(activity.method,'tv');assert.equal(activity.id,123);
console.log('Native catalog OK');
function mockElements(created){
    return class El{
        constructor(html=''){this.html=html;this.items=[];this.parts={};this.handlers={};this.store={};this.length=1;
            this[0]={style:{setProperty(){}},getClientRects:()=>this.hidden || this.removed?[]:[{}],
                getBoundingClientRect:()=>({left:0,top:0,right:10,bottom:10})};
            created(this,html);
        }
        appendTo(parent){if(parent.items)parent.items.push(this);return this}
        children(){let a=this.items;return {...a.map(el=>el[0]),eq:i=>{assert.ok(a[i],'cell '+i+' of '+a.length);return a[i]},length:a.length,attr(){return this},removeClass(){return this}}}
        empty(){this.items=[];return this}
        attr(k,v){if(v===undefined)return this.store[k];this.store[k]=v;return this}
        data(k,v){return this.attr(k,v)}
        removeAttr(k){delete this.store[k];return this}
        css(){return this} toggle(){return this} toggleClass(){return this}
        removeClass(){return this} addClass(){return this} scrollTop(){return this} each(){return this}
        text(v){if(v===undefined)return this.value;this.value=v;return this}
        find(k){return this.parts[k]||(this.parts[k]=new El())}
        on(events,fn){for(const k of events.split(' '))this.handlers[k]=fn;return this}
        remove(){this.removed=true}
    }
}
{
    const js=fs.readFileSync('plugin.js','utf8'), gb=1024**3, key='ln-tv-123';
    const rows=[6,6,0].map((n,i)=>({hash:String(i+1).repeat(40),key,name:'<Test '+i+'>',pick:false,
        state:i?'stoppedDL':'downloading',left:n*gb,size:n*gb,progress:0}));
    let active={component:'lampa_vault'}, api, handler, stopped=0, events=[], delayed, postpone=false, wrong=false;
    let box, focus, name='content', replaced=0, refreshes=0;
    const El=mockElements((el,html)=>{if(html.includes('ln-veil'))box=el;});
    const controls={content:{},menu:{}};
    const ctl={add(k,c){controls[k]=c;},enabled:()=>({name}),collectionSet(){},collectionFocus(el){focus=el;},
        toggle(k){controls[name]?.gone?.(k);name=k;controls[k]?.toggle?.();}};
    active.activity={refresh(){refreshes++}};
    let registrations=0, nativeMenus=0;
    const root={
        addEventListener(type,fn,capture){
            assert.equal(type,'hover:long');assert.equal(capture,true);
            assert.equal(handler,undefined);handler=fn;registrations++;
        },
        removeEventListener(type,fn,capture){
            assert.equal(type,'hover:long');assert.equal(capture,true);
            assert.equal(handler,fn);handler=undefined;
        }
    };
    const node={addEventListener(){assert.fail('the native menu may already be registered on the poster')}};
    const card={render:()=>node}, data={lnGroup:key,title:'<Demo>'};
    const app={...L,Controller:ctl,Maker:{...L.Maker,make:()=>({...L.Maker.make(),render:()=>root})},
        Activity:{active:()=>active,all:()=>[active],replace(o){assert.equal(o.page,1);replaced++;}},
        Select:{show(){assert.fail('card deletion must not open Select')}}};
    class Http extends X{
        abort(){this.aborted=true;}
        send(raw){
            const d=JSON.parse(raw);events.push([this.url,d]);
            this.status=200;
            this.responseText=JSON.stringify(this.url.endsWith('/list')?{items:rows,free:10*gb}:
                this.url.endsWith('/review')?{...d,token:'one',tasks:(wrong?rows.slice(1):rows).map(t=>({...t,count:1})),fileCount:3,size:0}:{ok:true});
            if(postpone)delayed=()=>this.onload();else this.onload();
        }
    }
    const win={Lampa:app,jQuery:s=>typeof s==='string' && s.startsWith('<div')?new El(s):$mock(),appready:true};
    const head={textContent:'',appendChild(s){this.textContent+=s.textContent},querySelector(){return null}};
    vm.runInNewContext(instrument(js,'expose({catalog,libraryTitle,updateLibrary});'),{window:win,
        document:{addEventListener(){},querySelector:()=>head,createElement:()=>({})},location:{},XMLHttpRequest:Http,setInterval(){},setTimeout,clearTimeout,expose:x=>api=x});
    const list={free:10*gb,pendingBytes:6*gb,items:rows};
    api.updateLibrary(list);
    assert.match(head.textContent,/свободно 10.0 ГБ · Освободите 2 ГБ/);
    api.updateLibrary({...list,free:12*gb});assert.doesNotMatch(head.textContent,/Освободите/);
    assert.match(api.libraryTitle({...list,free:11*gb-1}),/Освободите 1,1 ГБ/);
    assert.match(api.libraryTitle({...list,free:0}),/Освободите 12 ГБ/);
    assert.doesNotMatch(api.libraryTitle({items:rows}),/Освободите/);
    active.component='main';api.updateLibrary(list);assert.doesNotMatch(head.textContent,/Освободите/);
    events.length=0;api.catalog(active);
    const other={...node};
    emitter.onAppend({render:()=>[other]},{...data,title:'Other'});
    emitter.onAppend(card,data);emitter.onAppend(card,data);
    assert.equal(registrations,1);
    // Non-bubbling hover:long reaches the grid before *any* poster listener,
    // including the native handler registered first by legacy Android WebViews.
    const hold=(target=node)=>{
        let captured=false;
        if(handler)handler({target,stopImmediatePropagation(){captured=true;stopped++}});
        if(!captured)nativeMenus++;
    };
    hold();assert.equal(nativeMenus,1);assert.equal(events.length,0);active.component='lampa_vault';
    hold({});assert.equal(nativeMenus,2);assert.equal(stopped,0);
    hold();hold();assert.equal(events.length,1);assert.equal(stopped,2);
    assert.equal(nativeMenus,2);
    assert.deepEqual(events[0],['/_nas/review',{scope:'card',key,hashes:rows.map(t=>t.hash)}]);
    const btn=i=>box.find('.ln-choices').items[i];
    const enter=i=>btn(i).handlers['hover:enter']();
    assert.equal(name,'ln_remove_card');assert.equal(focus,btn(0));
    assert.equal(btn(0).text(),'Отмена');assert.equal(btn(1).text(),'Удалить всё');
    assert.equal(box.find('.ln-choices').items.length,2);
    assert.equal(box.find('p').text(),'<Demo>');
    assert.match(box.find('small').text(),/3 раздачи · 3 файла · Загружено ≈ .*Удаление необратимо/);
    const stale=btn(1);
    controls[name].right();assert.equal(focus,btn(1));
    controls[name].back();stale.handlers['hover:enter']();
    assert.equal(events.length,1);assert.equal(name,'content');assert.equal(focus,node);assert.ok(box.removed);
    hold();controls[name].right();controls[name].left();assert.equal(focus,btn(0));enter(0);
    assert.equal(events.length,2);assert.equal(focus,node);
    hold();controls[name].right();box.hidden=true;enter(1);
    assert.equal(name,'content');assert.equal(focus,node);assert.ok(box.removed);
    // A second OK, old handlers and a delayed refresh must not cause another removal or steal the next dialog.
    hold();controls[name].right();enter(1);enter(1);
    assert.equal(replaced,1);assert.equal(refreshes,0);assert.equal(focus,node);
    hold();assert.equal(name,'ln_remove_card');controls[name].back();assert.equal(focus,node);
    postpone=true;hold();controls[name].right();assert.equal(focus,btn(0));
    enter(1);assert.equal(name,'ln_remove_card');controls[name].back();
    const late=delayed,old=btn(1);
    hold();late();old.handlers['hover:enter']();assert.equal(focus,btn(0));
    assert.equal(btn(1).attr('aria-disabled'),'true');delayed();
    assert.equal(btn(1).attr('aria-disabled'),'false');
    ctl.toggle('menu');assert.ok(box.removed);enter(1);assert.equal(name,'menu');
    ctl.toggle('content');postpone=false;wrong=true;hold();assert.ok(box.removed);
    assert.equal(name,'content');assert.equal(focus,node);
    wrong=false;postpone=true;hold();emitter.onDestroy();delayed();enter(1);assert.ok(box.removed);
    assert.deepEqual(events.filter(x=>x[0]==='/_nas/delete'),[['/_nas/delete',{token:'one',confirm:true}]]);
    assert.equal(handler,undefined);
    hold();assert.equal(nativeMenus,3);
    // The fallback category returns a jQuery wrapper and owns its own destroy().
    let disposed=0;
    app.Maker=null;
    app.InteractionCategory=function(){this.render=()=>[root];this.destroy=()=>disposed++;};
    const fallback=api.catalog(active);
    fallback.cardRender(active,{...data,title:'Other'},{render:()=>other});
    ctl.toggle('content');
    postpone=false;hold(other);assert.equal(box.find('p').text(),'Other');
    controls[name].back();assert.equal(focus,other);
    fallback.destroy();assert.equal(disposed,1);assert.equal(handler,undefined);
    assert.equal(events.filter(x=>x[0]==='/_nas/delete').length,1);
    console.log('Grid capture, native menu isolation, teardown, compact confirmation, focus, stale replies and single delete OK');
}
let f=fs.readFileSync('plugin.js','utf8');
{
    let ms=0,open;
    const events={},writes=[];
    vm.runInNewContext(instrument(f,'L=window.Lampa;installWatchClock();expose(startWatchClock);',true),{
        location:{},expose(fn){open=fn},window:{performance:{now:()=>ms},
            Lampa:{PlayerVideo:{listener:{follow:(key,handler)=>events[key]=handler}}}}
    });
    const launch=(percent=0)=>{
        const timeline={hash:55,percent,handler:(_p,t)=>writes.push(t)};
        open({timeline},false);
        return t=>timeline.handler(45,t,3600);
    };
    const samples=(from,seconds)=>{
        for(let i=0;i<=seconds;i++){
            if(i)ms+=1000;
            events.timeupdate({current:from+i,duration:3600});
        }
    };
    const exit=launch();
    samples(0,5);ms+=500;samples(1560,5);events.rewind();samples(2400,5);
    events.pause();ms+=50000;events.play();exit(2405);
    assert.deepEqual(writes,[],'seeks and pause were counted as viewing time');
    samples(2405,15);
    assert.deepEqual(writes,[2420],'save once at 30 seconds of playback');
    exit(2423);
    assert.deepEqual(writes,[2420,2423]);
    const replay=launch(99);
    samples(0,45);replay(45);
    assert.deepEqual(writes,[2420,2423],'completed film was replaced by a repeat');
    const next=launch();
    samples(0,3);next(3);
    assert.deepEqual(writes,[2420,2423],'watch time must not carry over to another play');
}
const format=new Function(f.slice(f.indexOf('    function episodeInfo('),f.indexOf('    function details('))+'return (n,k,d)=>episodeTitle(n,episodeInfo(n,k,d));')();
assert.equal(format('01. Example.mkv','ln-tv-223','Show'),'Серия 1');
assert.equal(format('Show.S02E10.1080p.mkv','ln-tv-223','Show'),'Сезон 2 · Серия 10');
assert.equal(format('03.mkv','ln-tv-223','Show/Season 2'),'Сезон 2 · Серия 3');
assert.equal(format('01. Film.mp4','ln-movie-223','Show'),'01. Film.mp4');
let testApi;
vm.runInNewContext(instrument(f,'testApi({readBudget,releaseStatus,selectionMessage,retryLabel,spoilerMask,leadResume,torrentLabel,seasonGroups,seasonQueue,playReady,cardActions,summary,continuation,manageHistory,oldProgress,shortStatus,enterTask,directMovie,downloads,details,setCache:function(a){cache=a;}});'),{window:{Lampa:L,jQuery:$mock,appready:true},document:{addEventListener(){}},location:{protocol:'http:',host:'192.168.10.20:9118'},XMLHttpRequest:X,setInterval(){},setTimeout,clearTimeout,testApi:v=>testApi=v});
const draft={hash,key:'ln-movie-1',pick:true,name:'Test',progress:0,state:'stoppedDL'};
const series={hash,key:'ln-tv-123',pick:false,progress:.4,ready:3,total:11,state:'downloading'};
const movie={hash,key:'ln-movie-2',pick:false,progress:1,ready:1,total:1,files:[{video:true,url:'ok',progress:1,priority:1}]};
const visible=testApi.downloads([draft,series,movie]);
assert.equal(visible.length,2);
testApi.setCache(visible);
assert.equal(testApi.shortStatus([series]),'Загрузка · 40%');
assert.equal(testApi.shortStatus([{...series,state:'pausedDL'}]),'Пауза · 40%');
assert.equal(testApi.shortStatus([{...series,state:'error'}]),'Ошибка загрузки');
assert.equal(testApi.shortStatus(testApi.downloads([movie,draft])),'');
assert.equal(testApi.shortStatus(testApi.downloads([draft])),'');
assert.equal(testApi.shortStatus([movie]),'');
{
    const stuck={...series,state:'queuedUP',selectionStuck:true,speed:0,left:5};
    assert.equal(testApi.shortStatus([movie,stuck]),'Докачка не началась');
    assert.equal(testApi.releaseStatus(stuck),'Докачка не началась');
    assert.equal(testApi.retryLabel(stuck),'Повторить докачку');
    assert.match(testApi.selectionMessage(stuck),/Докачка не началась/);
    for(const [state,label] of [['queuedDL','В очереди'],['stalledDL','Ожидание данных'],['checkingDL','Проверка файлов']]){
        let task={...series,state,speed:0};
        assert.equal(testApi.shortStatus([task]),label);
        assert.equal(testApi.retryLabel(task),'');
        assert.ok(testApi.selectionMessage(task).startsWith(label));
    }
    assert.equal(testApi.retryLabel({...series,state:'stoppedDL'}),'');
    assert.equal(testApi.retryLabel({...series,state:'error'}),'Возобновить');
    const pending={...series,state:'stoppedDL',startPending:true};
    assert.equal(testApi.retryLabel(pending),'Повторить запуск');
    assert.equal(testApi.shortStatus([pending]),'Запуск не подтверждён');
    const orphan={...series,state:'error',failure:'draft',recoveryRequired:true};
    assert.equal(testApi.retryLabel(orphan),'');
    assert.equal(testApi.releaseStatus(orphan),'Проверьте раздачу в qBittorrent');
    assert.match(testApi.selectionMessage({...series,speed:100}),/Идёт загрузка/);
    assert.doesNotMatch(testApi.selectionMessage({ok:true}),/запущена|Идёт/);
    testApi.readBudget({free:4096,pendingBytes:5120});
    assert.equal(testApi.releaseStatus(stuck),'Освободите 1 КБ');
    testApi.readBudget({free:null});
}
assert.equal(testApi.directMovie(movie,false,true).url,'ok');
assert.equal(testApi.directMovie(movie,false,false),null);
assert.equal(testApi.directMovie({...movie,key:'ln-tv-2'},false,true),null);
assert.equal(testApi.directMovie({...movie,files:movie.files.concat(movie.files)},false,true),null);
assert.equal(testApi.directMovie({...movie,files:[{...movie.files[0],progress:.6}]},false,true),null);
assert.doesNotMatch(f,/Продолжить выбор|Решить позже|сохранить выбор|Удерживайте ОК, чтобы смотреть с начала/);
console.log('Draft, direct movie and progress OK');
let menuOptions=[];
hooks.full({type:'options',link:{card:{id:123,name:'Test'}},options:menuOptions});
assert.equal(menuOptions.length,0);
menuOptions=[];
hooks.full({type:'options',link:{card:{id:888,title:'No task'}},options:menuOptions});
assert.equal(menuOptions.length,0);
console.log('Scoped options OK');
// Capture exactly what an external player can read at launch, before playlist().
let launch,queue;
L.Player={play(data){launch=JSON.parse(JSON.stringify(data));},playlist(list){queue=JSON.parse(JSON.stringify(list));}};
const episodes=[11,2,7,9,10,6,8,1,3,4,5].map(n=>({
    name:n+'. Example (WEBRip 1080p).mkv',id:10+n,video:true,priority:1,progress:1,size:500,url:'/_nas/play/test/'+n
}));
fixture={...series,name:'Example',files:episodes};
function startEpisode(title){
  launch=queue=null;
  testApi.details(hash,'content',series.key,false,true);
  const choice=select.items.find(row=>row.title===title);
  assert.ok(choice,title);
  choice.onSelect();
  assert.ok(launch.playlist);
  assert.deepEqual(launch.playlist,queue);
  const position=queue.findIndex(e=>e.url===launch.url);
  assert.ok(position>=0);
  assert.deepEqual(queue.filter(e=>e.selected),[queue[position]]);
  return position;
}
assert.equal(startEpisode('Серия 10'),9);
assert.equal(launch.episode,10);
assert.equal(launch.season,undefined);
assert.deepEqual(queue.map(e=>e.episode),Array.from({length:11},(_,i)=>i+1));
assert.equal(queue[10].url,'http://192.168.10.20:9118/_nas/play/test/11');
assert.equal(startEpisode('Серия 11'),10);
fixture.files=[{...episodes[0],name:'0.ass',video:false,url:''},...episodes.map(e=>({
  ...e,name:'Season 3/'+e.name,priority:e.id===12?0:1,url:e.id===14?'':e.url
}))];
assert.equal(startEpisode('Сезон 3 · Серия 10'),5);
assert.equal(launch.season,3);
assert.deepEqual(queue.map(e=>e.episode),[5,6,7,8,9,10,11]);
assert.equal(startEpisode('Сезон 3 · Серия 3'),0);
assert.deepEqual(queue.map(e=>e.episode),[3]);
fixture={...movie,name:'Movie',files:[{...movie.files[0],name:'Movie.mkv',url:'/movie'}]};
launch=queue=null;
testApi.details(hash,'content',movie.key,false,true);
assert.equal(launch.url,'http://192.168.10.20:9118/movie');
assert.equal(queue.length,1);
assert.equal(launch.episode,undefined);
console.log('Android launch, selected 10 -> 11, partial seasons and direct movie OK');
let revision=0,local={},android;
L.Utils={hash:s=>String(Math.abs([...s].reduce((v,c)=>(v*31+c.charCodeAt(0))|0,0)))};
L.Timeline={
  view(k){return {hash:k,time:0,duration:0,percent:0,...local[k],handler(percent,time,duration){local[k]={percent,time,duration}}}},
  update(p){local[p.hash]={time:p.time,duration:p.duration,percent:p.percent}},
  watchedEpisode(){return {time:10,percent:10,duration:100}}
};
L.Player.play=data=>{
  android=data;
  for(const entry of [data,...data.playlist]){
    assert.equal(L.Timeline.view(entry.timeline.hash).time,entry.timeline.time);
    assert.equal(typeof entry.timeline.handler,'function');
  }
  launch=JSON.parse(JSON.stringify(data));
};
fixture={...series,name:'Example',total:11,files:episodes,tracks:episodes.map(e=>({...e,ready:true})),history:{}};
const watch=()=>testApi.summary(fixture);
assert.equal(startEpisode('Серия 10'),9);
assert.equal(watch().resume,undefined);
assert.equal(new Set(launch.playlist.map(x=>x.timeline.hash)).size,11);
android.timeline.handler(60,872,1450);
assert.equal(watch().resume.label,'Серия 10 · 14:32');
assert.equal(watch().resume.id,20);
assert.equal(fixture.history[20].rev,1);
android.timeline.handler(0,0,0);
assert.equal(fixture.history[20].rev,1);
local={};
testApi.details(hash,'content',series.key,false,false,watch().resume.id);
assert.equal(android.timeline.time,872);
assert.equal(android.episode,10);
assert.equal(android.playlist[9].timeline.time,872);
android.timeline.handler(100,1450,1450);
assert.equal(watch().count,1);
assert.equal(watch().resume.id,21);
fixture.tracks.find(e=>e.id===21).ready=false;
assert.equal(watch().resume,undefined);
fixture.tracks.find(e=>e.id===21).ready=true;
android.playlist[10].timeline.handler(25,301,1204);
assert.equal(watch().resume.label,'Серия 11 · 05:01');
assert.equal(fixture.history[20].percent,100);
assert.equal(fixture.history[21].time,301);
fixture.watch=watch();
assert.equal(testApi.summary(fixture).count,1);
testApi.setCache([fixture]);
testApi.manageHistory(fixture.key,'content');
select.items[10].onSelect();
select.items.find(x=>x.title==='Отметить просмотренным').onSelect();
assert.equal(watch().resume,undefined);
assert.equal(watch().count,2);
select.items[10].onSelect();
select.items.find(x=>x.title==='Сбросить прогресс').onSelect();
assert.equal(watch().resume.id,21);
assert.equal(fixture.history[21].time,0);
assert.equal(testApi.oldProgress(fixture,episodes[1],{}),undefined);
assert.equal(testApi.oldProgress(fixture,{name:'S02E02.mkv',id:12},{}).time,10);
fixture={...movie,history:{},name:'Movie',files:[{...movie.files[0],name:'Movie.mkv',url:'/movie',id:0}]};
testApi.details(hash,'content',movie.key,false,true);
android.timeline.handler(50,3601,7202);
local={};
testApi.details(hash,'content',movie.key,false,true);
assert.equal(launch.timeline.time,3601);
console.log('NAS history: callbacks 10 -> 11, next, second device, reset, import and movie OK');
// Android returns results via Lampa.Timeline.update, skipping the JS handler.
const onTimeline=[];
L.Timeline.listener={follow(event,fn){if(event==='update')onTimeline.push(fn)}};
L.Timeline.update=function(p){
    local[p.hash]={time:p.time,duration:p.duration,percent:p.percent};
    onTimeline.forEach(cb=>cb({data:{hash:p.hash,road:local[p.hash]}}));
};
L.Timeline.view=k=>({hash:k,time:0,duration:0,percent:0,...local[k],handler(percent,time,duration){L.Timeline.update({hash:k,percent,time,duration});}});
fixture={...series,name:'Example',total:11,files:episodes,tracks:episodes.map(e=>({...e,ready:true})),history:{}};
local={};
startEpisode('Серия 10');
const tvCurrent=android.playlist[10].timeline.hash;
const prev=revision;
L.Timeline.update({hash:tvCurrent,percent:25,time:301,duration:1204});
console.log({subscriptions:onTimeline.length,receivedLocal:local[tvCurrent],nas:fixture.history[21]||null,writes:revision-prev});
assert.equal(onTimeline.length,1);
assert.equal(revision,prev+1);
assert.equal(fixture.history[21].time,301);
const lastSave=()=>requests.filter(r=>r[0]==='/_nas/progress').at(-1)[1];
assert.equal(lastSave().report.source,'timeline');
assert.equal(lastSave().report.episode,11);
const lastEvent=()=>requests.filter(r=>r[0]==='/_nas/playback').at(-1)[1];
assert.equal(lastEvent().event,'launch');
assert.equal(lastEvent().listener,true);
assert.equal(lastEvent().episode,10);
assert.equal(lastEvent().tracked,11);
assert.equal(lastEvent().session,lastSave().report.session);
assert.ok(!JSON.stringify(lastEvent()).includes(hash));
const oldEntry=android.playlist[10];
oldEntry.timeline.handler(25,301,1204);
L.Timeline.update({hash:'unrelated',percent:90,time:900,duration:1000});
assert.equal(revision,prev+1);
local={};
startEpisode('Серия 10');
assert.equal(revision,prev+1); // Rehydration of episode 11 from NAS is not new progress.
assert.equal(onTimeline.length,1);
oldEntry.timeline.handler(50,602,1204);
assert.equal(revision,prev+1);
android.timeline.handler(10,120,1200);
assert.equal(revision,prev+2);
assert.equal(lastSave().report.source,'handler');
L.Timeline.update({hash:Number(android.timeline.hash),percent:10,time:120,duration:1200});
assert.equal(revision,prev+2);
L.Timeline.update({hash:android.timeline.hash,percent:0,time:0,duration:0});
assert.equal(revision,prev+2);
assert.equal(lastEvent().event,'empty');
// Keep completion and partial-play updates in order despite a slow first POST.
const realSend=X.prototype.send;
let waiting=[];
X.prototype.send=function(data){
    if(this.url==='/_nas/progress')waiting.push(()=>realSend.call(this,data));
    else realSend.call(this,data);
};
L.Timeline.update({hash:android.timeline.hash,percent:100,time:0,duration:0});
L.Timeline.update({hash:tvCurrent,percent:50,time:602,duration:1204});
L.Timeline.update({hash:tvCurrent,percent:50,time:602,duration:1204});
const journal=()=>storage['ln2_pending_http://192.168.10.20:9118'];
assert.equal(journal().length,2);
assert.equal(journal()[1].time,602);
assert.equal(waiting.length,1);
waiting.shift()();
assert.equal(journal().length,1);
assert.equal(journal()[0].id,21);
assert.equal(waiting.length,1);
assert.equal(lastSave().report.episode,10);
waiting.shift()();
assert.equal(waiting.length,0);
assert.equal(revision,prev+4);
assert.equal(lastSave().report.episode,11);
assert.equal(watch().resume.id,21);
assert.equal(watch().resume.label,'Серия 11 · 10:02');
assert.equal(journal().length,0);
X.prototype.send=realSend;
testApi.setCache([fixture]);
testApi.manageHistory(fixture.key,'content');
select.items[10].onSelect();
select.items.find(x=>x.title==='Сбросить прогресс').onSelect();
assert.equal(revision,prev+5);
L.Timeline.update({hash:tvCurrent,percent:50,time:602,duration:1204});
assert.equal(revision,prev+5);
assert.equal(fixture.history[21].time,0);
console.log('Android Timeline.update: exact file, one subscription, no echo, ordered writes and reset OK');
// An explicit episode keeps its identity even after a second device exits on another one.
{
    const pending=[], launches=[];
    X.prototype.send=function(data){
        if(this.url==='/_nas/list')pending.push(()=>realSend.call(this,data));
        else realSend.call(this,data);
    };
    const original=L.Player.play;
    L.Player.play=d=>{launches.push(d.episode);original(d);};
    testApi.details(hash,'content',series.key,false,true);
    select.items.find(o=>o.title==='Серия 10').onSelect();
    select.items.find(o=>o.title==='Серия 11').onSelect();
    assert.equal(pending.length,2);
    assert.equal(launches.length,0);
    fixture.history[21]={time:382,duration:1440,percent:27,rev:++revision};
    fixture.history[20]={time:1010,duration:1440,percent:70,rev:++revision};
    pending.pop()();
    pending.pop()();
    assert.deepEqual(launches,[11]);
    assert.equal(launch.timeline.time,382);
    assert.equal(launch.playlist[9].timeline.time,1010);
    assert.equal(launch.playlist[10].selected,true);
    assert.equal(onTimeline.length,1);
    assert.equal(revision,prev+7);
    X.prototype.send=realSend;L.Player.play=original;
    console.log('Explicit episode stays selected, fresh playlist positions and late response ignored OK');
}
// An older client can return from ViMu with a changed local position but no listener.
let domEvents={},doc={hidden:false,addEventListener(k,fn){domEvents[k]=fn}},oldApi;
delete L.Timeline.listener;
vm.runInNewContext(instrument(f,'exportApi({details});'),{window:{Lampa:L,jQuery:$mock,appready:true},document:doc,location:{protocol:'http:',host:'192.168.10.20:9118'},XMLHttpRequest:X,setInterval(){},setTimeout(fn){fn()},clearTimeout,exportApi:v=>oldApi=v});
local={};
oldApi.details(hash,'content',series.key,false,false,20);
assert.equal(lastEvent().listener,false);
assert.equal(lastEvent().tracked,11);
doc.hidden=true;domEvents.visibilitychange();
local[android.playlist[10].timeline.hash]={percent:25,time:301,duration:1204};
doc.hidden=false;domEvents.visibilitychange();
assert.equal(lastEvent().event,'visible');
assert.equal(lastSave().report.source,'view');
assert.equal(lastSave().report.episode,11);
assert.equal(fixture.history[21].time,301);
assert.equal(revision,prev+8);
console.log('Visibility fallback for older players OK');
// Android can keep the listener registered but return from sleep without an event.
{
    const savedFixture=fixture, oldTimeline=L.Timeline, stored=L.Storage;
    const mem={}, roads={};
    fixture={...series,name:'Sleep',total:11,files:episodes,tracks:episodes.map(e=>({...e,ready:true})),history:{}};
    L.Storage={field:stored.field,get:k=>structuredClone(mem[k]),set:(k,v)=>mem[k]=structuredClone(v)};
    function device(){
        let api,update,events={},timers=[];
        const doc={hidden:false,addEventListener(k,fn){events[k]=fn}};
        L.Timeline={listener:{follow:(n,fn)=>update=fn},
            view:hash=>({hash,time:0,duration:0,percent:0,...roads[hash]}),
            update(p){roads[p.hash]=p;update({data:{hash:p.hash,road:p}})}};
        vm.runInNewContext(instrument(f,'exportApi({details});'),
            {window:{Lampa:L,jQuery:$mock,appready:true,navigator:{userAgent:'Android Xiaomi'}},document:doc,
             location:{protocol:'http:',host:'192.168.10.20:9118'},XMLHttpRequest:X,
             setInterval(){},setTimeout(fn){timers.push(fn)},clearTimeout,exportApi:v=>api=v});
        function visible(value){doc.hidden=!value;events.visibilitychange()}
        return {start(){api.details(hash,'content',series.key,false,false,20);visible(false);return android.timeline.hash},
            wake(){visible(true);while(timers.length)timers.shift()()},show(){visible(true)}};
    }
    let tv=device(), key=tv.start();
    assert.equal(lastEvent().listener,true);
    const before=revision;
    tv.wake();
    assert.equal(revision,before,'no result must not invent progress');
    key=tv.start();
    roads[key]={time:735,duration:1470,percent:50};
    tv.wake();
    assert.equal(fixture.history[20].time,735);
    assert.equal(lastSave().report.source,'view');
    assert.equal(lastSave().report.retry,true);
    key=tv.start();
    tv.show();
    L.Timeline.update({hash:key,time:420,duration:1470,percent:29});
    tv.wake();
    assert.equal(revision,before+2,'normal result delivered twice');
    key=tv.start();
    L.Timeline.update({hash:key,time:35,duration:1470,percent:2,received:true});
    tv.wake();
    assert.equal(fixture.history[20].time,420,'remote point echoed');
    key=tv.start();
    L.Timeline.update({hash:key,time:440,duration:1470,percent:30});
    roads[key]={time:615,duration:1470,percent:42};
    tv.wake();
    assert.equal(fixture.history[20].time,615,'previous update blocked later silent result');
    const resumeSlot='ln2_return_http://192.168.10.20:9118';
    const pendingSlot='ln2_pending_http://192.168.10.20:9118';
    key=tv.start();
    assert.ok(mem[resumeSlot].entries.length===11);
    assert.ok(!JSON.stringify(mem[resumeSlot]).includes('/_nas/'));
    roads[key]={time:735,duration:1470,percent:50};
    tv=device(); // Android killed the WebView, so there was no visibility event.
    assert.equal(fixture.history[20].time,735);
    assert.equal(lastSave().report.retry,true);
    assert.equal(mem[resumeSlot],null);
    assert.equal(mem[pendingSlot].length,0);
    const afterRestart=revision;
    tv=device();
    assert.equal(revision,afterRestart,'repeated startup replayed an acknowledged result');
    key=tv.start();
    assert.equal(android.timeline.time,735);
    L.Timeline.update({hash:key,time:750,duration:1470,percent:51});
    roads[key]={time:882,duration:1470,percent:60};
    tv=device();
    assert.equal(fixture.history[20].time,882,'restart used the pre-checkpoint revision');
    key=tv.start();
    roads[key]={time:998,duration:1470,percent:68,profile:7};
    tv=device();
    assert.equal(fixture.history[20].time,882,'mixed profiles');
    delete roads[key];
    key=tv.start();
    const following=android.playlist[10].timeline.hash;
    roads[key]={time:1470,duration:1470,percent:100};
    roads[following]={time:42,duration:1470,percent:3};
    tv=device();
    assert.equal(fixture.history[20].percent,100);
    assert.equal(fixture.history[21].time,42);
    assert.ok(fixture.history[21].rev>fixture.history[20].rev);
    console.log('Android cold start: unchanged, silent, autoadvance, acknowledged and profile isolation OK');
    fixture=savedFixture;L.Timeline=oldTimeline;L.Storage=stored;
    console.log('Android standby: silent timeline, delayed callback, no result and remote echo OK');
}
const actions=testApi.cardActions;
{
    const status=testApi.releaseStatus, active={progress:.35,state:'downloading',speed:5.2*1024**2,eta:719,left:1024};
    assert.match(status(active),/^35% · 5,2\sМБ\/с · ≈ 12 мин$/);
    assert.doesNotMatch(status({...active,eta:8640000}),/≈/);
    assert.match(status({...active,eta:3720}),/≈ 1 ч 2 мин/);
    assert.equal(status({...active,state:'checkingDL'}),'Проверка файлов');
    assert.equal(status({...active,state:'queuedDL'}),'В очереди');
    const stalled={...active,state:'stalledDL',speed:0};
    assert.equal(status({...stalled,noPeers:true,incomplete:true}),'Ожидание участников');
    assert.equal(status({...stalled,incomplete:true}),'Раздача доступна не полностью');
    assert.doesNotMatch(status(stalled),/участников|не полностью/);
    testApi.readBudget({free:4096,pendingBytes:5120});
    assert.equal(status(active),'Освободите 1 КБ');
    assert.equal(status({...active,state:'error',failure:'space'}),'Освободите 2 КБ');
    assert.equal(status({...active,state:'error',failure:'access'}),'Нет прав записи');
    testApi.readBudget({free:null});
    assert.equal(status({...active,state:'error',failure:'space'}),'Не хватило места');
    console.log('Release diagnostics: ETA, queue, availability, peers, unknown capacity and deficit OK');
}
const noHistory=actions(series.key,[series]);
assert.equal(noHistory.disk,'Файлы');
assert.equal(noHistory.title,undefined);
assert.equal(noHistory.source,undefined);
const resumed=actions(series.key,[{...series,watch:{resume:{id:10,label:'Серия 11 · 10:27'}}}]);
assert.equal(resumed.disk,'Файлы');
assert.equal(resumed.source,undefined);
assert.equal(resumed.title,'Продолжить');
assert.equal(resumed.hint,'Серия 11 · 10:27');
assert.equal(resumed.resume.id,10);
assert.equal(actions(series.key,[{...series,watch:{resume:{label:'С3 · Серия 11 · 10:27'}}}]).hint,'Сезон 3 · Серия 11 · 10:27');
assert.equal(actions(movie.key,[movie]).title,'Смотреть');
assert.equal(actions(movie.key,[movie]).disk,undefined);
assert.equal(actions(movie.key,[movie]).film,hash);
assert.equal(actions(movie.key,[{...movie,watch:{count:1}}]).title,'Смотреть заново');
assert.equal(actions(movie.key,[{...movie,ready:0,progress:.64}]).title,'Загрузка · 64%');
const loading={...movie,progress:.43,ready:0,state:'downloading',speed:5.2*1024**2};
assert.match(actions(movie.key,[loading]).title,/^43% · 5,2\sМБ\/с$/);
const empty={...loading,state:'metaDL',progress:0,total:undefined,noPeers:true,addedOn:Math.floor(Date.now()/1000)-121};
assert.equal(actions(movie.key,[empty]).title,'Нет участников');
assert.equal(actions(movie.key,[empty]).waiting,true);
assert.equal(actions(movie.key,[empty]).film,undefined);
assert.equal(actions(movie.key,[empty]).disk,undefined);
assert.equal(testApi.releaseStatus({...empty,noPeers:false}),'Получаю список файлов');
assert.equal(testApi.releaseStatus({...empty,addedOn:0}),'Получаю список файлов');
for(const rows of [[movie,movie],[{...movie,moreVideos:true}],[{...movie,state:'error'}],[{...movie,total:2}]]){
    assert.equal(actions(movie.key,rows).disk,'Файлы');
    assert.equal(actions(movie.key,rows).film,undefined);
}
assert.equal(actions(movie.key,[{...movie,watch:{resume:{label:'07:05'}}}]).title,'Продолжить');
assert.equal(actions(draft.key,testApi.downloads([draft])).disk,undefined);
assert.equal(actions(movie.key,testApi.downloads([movie,draft])).film,hash);
assert.equal(actions(series.key,[]).disk,undefined);
assert.equal(actions(series.key,[]).title,undefined);
assert.doesNotMatch(f,/ln-source|lnSources/);
// Lampa re-inserts its preferred source before the plugin actions on focus.
{
    const resume={},all={},native={},clone={};
    const children=[clone,resume,native,all];
    const el={get firstElementChild(){return children[0]},insertBefore(button,target){
        children.splice(children.indexOf(button),1);
        children.splice(target?children.indexOf(target):children.length,0,button);
    }};
    for(const k of ['nextElementSibling','nextSibling'])Object.defineProperty(resume,k,{get:()=>children[children.indexOf(resume)+1]});
    const bar={0:el,children:selector=>selector==='.ln-resume'?[resume]:selector==='.ln-all'?[all]:[]};
    testApi.leadResume(bar);
    assert.ok(children[0]===resume && children[1]===all && children[2]===clone && children[3]===native);
    children.splice(0,children.length,clone,all,native);
    bar.children=selector=>selector==='.ln-all'?[all]:[];
    testApi.leadResume(bar);
    assert.deepEqual(children,[all,clone,native]);
    assert.equal(children[0],all);
    el.insertBefore=()=>assert.fail('unnecessary mutation loop');
    testApi.leadResume(bar);
}
console.log('Resume, disk action, Lampa preferred clone, no duplicate source and drafts OK');
const tv='ln-tv-220542';
assert.equal(format('Kusuriya no Hitorigoto - 01.mkv',tv,''),'Серия 1');
assert.equal(format('11. Kusuriya no Hitorigoto 3 (WEBRip 1080p).mkv',tv,''),'Сезон 3 · Серия 11');
assert.equal(format('Показ 2х09.mkv',tv,''),'Сезон 2 · Серия 9');
assert.equal(format('Серия 02.mkv',tv,'4 сезон'),'Сезон 4 · Серия 2');
assert.equal(format('Show.2020.1920x1080.mkv',tv,''),'Show.2020.1920x1080.mkv');
assert.equal(format('Сезон 4 Серия 21.mp4',tv,''),'Сезон 4 · Серия 21');
const part=(prefix,names)=>({key:tv,hash:prefix.repeat(40),history:{},name:'Rutor.info',files:names.map((name,id)=>({name,id,priority:1,video:true,url:'/file/'+prefix+id,progress:1,size:100}))});
const one=part('a',Array.from({length:24},(_,i)=>'Kusuriya no Hitorigoto - '+(i+1)+'.mkv'));
{
    const t=part('d',['S01E01.mkv','S01E02.mkv','S01E03.mkv','S01E04.mkv','S01E05.mkv']);
    const mask=()=>testApi.spoilerMask([t],1);
    assert.equal(mask()(1),false);assert.equal(mask()(2),true);
    t.history={0:{percent:100,rev:4},1:{percent:100,rev:3},4:{percent:100,rev:2}};
    assert.deepEqual([1,2,3,4,5].map(mask()),[false,false,false,true,false]);
    t.history[1]={percent:32,rev:5};
    assert.equal(mask()(3),true);assert.equal(testApi.spoilerMask([t],2)(1),true);
    assert.equal(testApi.spoilerMask([t],-1),undefined);
    const storage=L.Storage;
    for(const v of [false,'false']){
        L.Storage={get:k=>k==='ln2_hide_spoilers'?v:null};
        assert.equal(mask(),undefined);
    }
    L.Storage=storage;
    console.log('Spoilers: enabled initially, disabled per device, current, watched and alternate seasons OK');
}
const three=part('b',Array.from({length:11},(_,i)=>(i+1)+'. Kusuriya no Hitorigoto 3 (WEBRip 1080p).mkv'));
{
    const old={...three,history:Object.fromEntries(three.files.map((_,i)=>[i,{percent:i===10?93:100,rev:i===4?714:i+1}]))};
    const extra=part('e',['Kusuriya no Hitorigoto S3 [WEBRip-HEVC 1080p]/Kusuriya no Hitorigoto S3 - 12.mkv']);
    extra.files[0].id=11;
    function point(rows){
        rows.forEach(t=>t.watch=testApi.summary(t));
        return testApi.cardActions(tv,rows);
    }
    const fresh=point([extra,old]);
    assert.equal(fresh.hint,'Сезон 3 · Серия 12');assert.equal(fresh.resume.hash,extra.hash);
    assert.equal(fresh.resume.id,11);assert.equal(fresh.resume.rev,714);
    assert.equal(point([old,extra]).hint,fresh.hint);
    assert.equal(point([old,part('d',['S03E13.mkv'])]).resume,undefined);
    assert.equal(point([old,part('d',['S04E12.mkv'])]).resume,undefined);
    assert.equal(point([old,part('d',['S03E11.mkv'])]).resume,undefined);
    assert.equal(point([old,{...extra,pick:true}]).resume,undefined);
    extra.files[0].url='';assert.equal(point([old,extra]).resume,undefined);
    extra.files[0].online=true;
    L.Torserver={url:()=>true,hash(){},stream(){},files(){}};
    assert.equal(point([old,extra]).hint,'Серия 12 · TorrServer');
    assert.equal(point([old,extra,part('d',['S03E12.mkv'])]).resume.hash,'d'.repeat(40));
    delete L.Torserver;
    extra.files[0].priority=0;
    const pick=point([old,extra]);
    assert.equal(pick.title,'Скачать серию 12');assert.equal(pick.next.id,11);
    assert.equal(testApi.continuation([old,extra]),undefined);
    assert.equal(point([old,extra,{...extra,hash:'z'}]).next,undefined);
    assert.equal(point([old,{...extra,state:'error'}]).next,undefined);
    extra.files[0].priority=1;
    extra.files[0].url='/ready';extra.history[11]={rev:715,percent:20,time:183};
    assert.equal(point([old,extra]).hint,'Сезон 3 · Серия 12 · 03:03');
    extra.history[11].percent=100;assert.equal(point([old,extra]).resume,undefined);
    console.log('Cross-release Continue with bulk marks, gaps, duplicate, season and resume time OK');
}
{
    const sled=part('e',['След/3588 - Дальше.mkv','След/3586 - Твоя песенка спета.mkv',
        'След/3587 - Матч-пойнт.mkv','След/3585 - Конечная.mkv','След/S03E01.mkv',
        'След/3586 - Фрагмент.mkv','След/3586 - Текст.srt','След/3589 - Ещё.mkv']);
    sled.files[3].id=29;
    sled.files[5].priority=0;sled.files[6].video=false;
    const unrelated=part('f',['3590 - Чужая раздача.mkv']);
    const rows=[unrelated,sled];
    function point(){
        rows.forEach(t=>t.watch=testApi.summary(t));
        return testApi.cardActions(tv,rows);
    }
    assert.equal(point().resume,undefined);
    unrelated.history[0]={rev:11,percent:10,time:240};
    sled.history={1:{rev:1071,time:2398,duration:2399,percent:100},29:{rev:1072,time:0,duration:0,percent:100}};
    assert.equal(point().hint,'3587 — Матч-пойнт');
    const card=testApi.continuation(rows);
    assert.equal(card.id,2);assert.equal(card.hash,sled.hash);assert.equal(card.rev,1072);
    const catalog={...sled,files:undefined,tracks:sled.files.filter(f=>f.video && f.priority)
        .map(f=>({name:f.name,id:f.id,ready:!!f.url})).reverse()};
    assert.deepEqual(testApi.continuation([catalog,unrelated]),card);
    const queue=()=>{
        const group=testApi.seasonGroups([sled,unrelated]).find(g=>g.number===-1);
        const q=testApi.seasonQueue(group,group.items.find(i=>i.best.f.id===2).best,'След');
        assert.equal(q.selected,q.items[0]);assert(q.tasks.every(t=>t===sled));
        assert(q.items.every(v=>v.episode===undefined && v.season===undefined));
        return Array.from(q.files,f=>f.id);
    };
    assert.deepEqual(queue(),[2,0,7]);
    sled.files[2].url='';sled.files[2].online=true;
    assert.equal(point().resume,undefined);
    L.Torserver={url:()=>true,hash(){},stream(){},files(){}};
    assert.equal(point().hint,'3587 · TorrServer');
    sled.history[2]={percent:38,time:920,rev:1073};
    assert.equal(point().hint,'15:20 · TorrServer');
    delete L.Torserver;
    sled.files[2].url='/ready';
    assert.equal(point().hint,'3587 · 15:20');
    assert.equal(testApi.continuation(rows).label,'3587 — Матч-пойнт · 15:20');
    sled.files[0].url='';
    assert.deepEqual(queue(),[2]);
    sled.history[0]={percent:100,rev:1074};
    assert.deepEqual(queue(),[2,7]);assert.equal(point().resume.id,7);
    sled.history[7]={percent:100,rev:1075};
    assert.equal(point().resume,undefined);assert.equal(testApi.continuation(rows),undefined);
    const names=part('e',['Папка/Файл 10.MKV','Папка/Файл 2.MKV','Папка/Файл 3.MKV']);
    names.history[1]={rev:12,percent:90};names.watch=testApi.summary(names);
    assert.equal(testApi.continuation([names]).label,'Файл 3');
    console.log('Other files: Sled 3587, natural order, watch point, stream, playlist, gaps and release boundaries OK');
}
const pack=part('c',['S06E01.mkv','Сезон 5/02.mkv','Season 4/01.mkv','S04E03.mkv','S04E02.mkv','S04E10.mkv']);
pack.name='Сезоны 4-6';
pack.files[4].url='';pack.files[4].progress=.1;
const two=part('d',['S04E02.mkv','S04E01.mkv']);
two.history[1]={rev:11,percent:2,time:12,duration:600};
let seasons=testApi.seasonGroups([three,pack,one,two]);
assert.deepEqual(Array.from(seasons,g=>[g.number,g.items.length,g.ready]),[[1,24,24],[3,11,11],[4,4,4],[5,1,1],[6,1,1]]);
assert.equal(testApi.seasonGroups([{...three,season:2}])[0].number,2);
assert.equal(testApi.seasonGroups([{...pack,season:2}])[0].number,4);
assert.equal(testApi.seasonGroups([{...one,name:'Сезоны 4-6'}])[0].number,-1);
const S4=seasons[2];
assert.equal(S4.items[0].variants.length,2);
assert.equal(S4.items[0].best.t,two);
const q4=testApi.seasonQueue(S4,S4.items[1].best,'Шоу');
assert.deepEqual(Array.from(q4.items,e=>e.episode),[1,2,3]);
assert.deepEqual(Array.from(q4.tasks,t=>t.hash[0]),['d','d','c']);
const laterBlock=testApi.seasonQueue(S4,S4.items[3].best,'Шоу');
assert.deepEqual(Array.from(laterBlock.items,e=>e.episode),[10]);
assert.equal(laterBlock.selected,laterBlock.items[0]);
fixture=pack;
local={};
testApi.playReady(q4.selected,q4.items,'content',two,q4.files,q4.tasks);
assert.equal(launch.season,4);
assert.equal(launch.episode,2);
assert.equal(launch.playlist[1].selected,true);
android.playlist[2].timeline.handler(25,301,1204);
assert.equal(lastSave().hash,pack.hash);
assert.equal(lastSave().id,3);
assert.equal(lastSave().report.episode,3);
console.log('Mixed seasons, anime, ambiguous ranges, variants and cross-torrent timeline OK');
{
    const sent=[],device={},notices=[],native=[];
    let api,waiting;
    const ui={...L,Noty:{show:m=>notices.push(m)},Menu:{addButton(){}},Listener:{follow(){}},
        Player:{play:m=>native.push(m),playlist:p=>native.push(p)}};
    class Wire{
        open(m,p){assert.equal(m,'POST');this.url=p}
        setRequestHeader(){}
        send(body){if(this.url==='/_nas/zidoo'){sent.push(JSON.parse(body));waiting=this}}
    }
    const win={Lampa:ui,jQuery:$mock,appready:true,navigator:{userAgent:'Android Xiaomi Mi Box'},
        localStorage:{getItem:k=>device[k]}};
    vm.runInNewContext(instrument(f,'expose({playReady,useSmb});'),{window:win,
        document:{addEventListener(){}},location:{},XMLHttpRequest:Wire,setInterval(){},setTimeout,clearTimeout,expose:x=>api=x});
    const task={...one,zidoo:false};
    const group=testApi.seasonGroups([task])[0], q=testApi.seasonQueue(group,group.items[5].best,'Show');
    const start=()=>api.playReady(q.selected,q.items,'content',task,q.files,q.tasks);
    start();
    assert.equal(native.length,2);assert.equal(native[0].episode,6);assert.equal(native[1].length,24);
    assert.equal(sent.length,0);
    assert.equal(api.useSmb({zidoo:true}),true);
    win.navigator.userAgent='Android 11 Z9X 8K Build';
    assert.equal(api.useSmb({}),false);
    start();start();
    assert.deepEqual(sent,[{url:q.files[5].url}]);
    waiting.onerror();assert.match(notices.at(-1),/Нет соединения/);
    assert.equal(native.length,2);
    device.ln2_device_zidoo_smb='0';
    assert.equal(api.useSmb({zidoo:true}),false);
    device.ln2_device_zidoo_smb='1';win.navigator.userAgent='Android';
    start();assert.equal(sent.length,2);
    assert.equal(native.length,2);
    console.log('Zidoo SMB episode 6, per-device override, timeout, double click and Xiaomi playlist OK');
}
// Drive the live view with a virtual clock. No device or server required.
{
    let timer=null, pending=null, hiddenHandler, changes=[], stopped=false;
    const doc={hidden:false,addEventListener(n,fn){hiddenHandler=fn},removeEventListener(n,fn){if(hiddenHandler===fn)hiddenHandler=null}};
    function request(route,d,ok,fail){
        if(route==='list'){
            assert.equal(d.scope,tv);assert.equal(d.seasonMarks,true);
            ok({items:rows});
            return {abort(){pending=null}};
        }
        assert.equal(route,'files');assert.equal(d.live,true);
        assert.equal(pending,null);
        pending={d,ok,fail};
        return {abort(){pending=null}};
    }
    let watch;
    vm.runInNewContext(instrument(f,'call=request;expose(watchFiles);',true),{
        window:{},location:{},document:doc,request,expose:fn=>watch=fn,
        setTimeout(cb,ms){assert.ok(!timer);timer={cb,ms};return timer},clearTimeout(){timer=null}
    });
    const first=part('e',['S01E01.mkv','S01E02.mkv']);
    const ready=part('f',['S02E01.mkv']);
    first.files[0].progress=.42;first.files[0].url='';
    const tasks=structuredClone([first,ready]);let rows=[first,ready];
    function tick(ms){assert.equal(timer.ms,ms);let cb=timer.cb;timer=null;cb();assert.equal(pending.d.hash, first.hash)}
    function reply(progress,url){let cb=pending.ok;pending=null;cb({...first,files:[{...first.files[0],progress,url},first.files[1]]})}
    const stop=watch(tasks,()=>!stopped,(changed,failed)=>changes.push([changed,failed]),tv,()=>true);
    tick(1000);assert.equal(timer,null);
    let late=pending.ok;doc.hidden=true;hiddenHandler();assert.equal(pending,null);late(first);assert.equal(changes.length,0);
    doc.hidden=false;hiddenHandler();reply(.79,'');assert.equal(tasks[0].files[0].progress,.79);
    const link=tasks[0].files[0];
    tick(1000);reply(.79,'');assert.deepEqual(changes.at(-1),[false,false]);
    assert.equal(tasks[0].files[0],link);
    tick(1000);let fail=pending.fail;pending=null;fail();
    assert.deepEqual(changes.at(-1),[false,true]);
    tick(15000);reply(1,'');assert.equal(testApi.seasonGroups(tasks)[0].ready,1);
    tick(1000);reply(1,'/done');let group=testApi.seasonGroups(tasks)[0];
    assert.equal(group.ready,2);assert.equal(timer.ms,1000);
    function poll(){const cb=timer.cb;timer=null;cb();}
    poll();assert.equal(pending,null);assert.equal(changes.at(-1)[0],false);
    rows=[{...first,speed:14},ready];poll();assert.equal(pending,null);
    assert.equal(tasks[0].speed,14);assert.deepEqual(changes.at(-1),[true,false]);
    rows=[first];poll();assert.equal(tasks.length,1);assert.equal(changes.at(-1)[0],true);
    rows.push(ready);poll();assert.equal(pending.d.hash,ready.hash);
    const addReady=pending.ok;pending=null;addReady(ready);assert.equal(tasks.length,2);
    const changed={...ready,preferredSeasons:[{season:2,quality:'1080p'}]};
    rows=[first,changed];poll();assert.equal(pending.d.hash,ready.hash);
    const refreshSource=pending.ok;pending=null;refreshSource(changed);
    assert.deepEqual(tasks[1].preferredSeasons,changed.preferredSeasons);
    assert.deepEqual(changes.at(-1),[true,false]);
    poll();assert.equal(pending,null);
    assert.equal(testApi.seasonQueue(group,group.items[0].best,'X').items.length,2);
    stop();assert.equal(timer,null);assert.equal(hiddenHandler,null);
    const end=watch([first],()=>true,()=>assert.fail('stale grid repainted'),tv,()=>true);
    tick(1000);late=pending.ok;end();late(first);assert.equal(pending,null);assert.equal(timer,null);
    console.log('Live grid: retry, visibility, no overlap, verification, ready playlist and teardown OK');
}
{
    const original=X.prototype.send;
    const multi=part('e',['S04E01.mkv','S05E01.mkv','S06E01.mkv','<unsafe>.ass']);
    multi.files[2].priority=0;
    multi.files[3].video=false;
    assert.equal(testApi.torrentLabel(multi),'Сезон 4 · Сезон 5 · Сезон 6');
}
// Exercise the real grid controller and renderer with an in-memory jQuery subset.
{
    let win,resize,chosenFiles,failChoice,openDetails,started;
    let askBox,timer,root,controller,focus,open,seasonCache={ln2_palette:"2"},accent={},reviewHash,removed=false,menuCount=0;
    const El=mockElements((el,html)=>{
        if(html.includes('ln-veil'))askBox=el;
        if(html.includes('ln-episodes" role'))root=el;
    });
    const a=part('a',['S01E01.mkv','S01E02.mkv','S01E03.mkv','S01E04.mkv','S01E05.mkv']);
    const b=part('b',['S03E01.mkv','S03E02.mkv']);
    const cinema=part('c',['Film.mkv']);cinema.key='ln-movie-987';
    const sample=[a,b,cinema].map(x=>({...x,progress:1,size:900,state:'stalledUP'}));
    const discarded=[],cancelled=[],seasonWrites=[];
    let delayedFiles,holdFiles=false,onlineRequests=[],onlineSave;
    let instance='first',deadline,aborted=0,smbRequest,allowSmb=false,now=Date.now();
    class Req{
        abort(){aborted++}
        open(method,url){this.url=url}setRequestHeader(){}
        send(raw){
            let d=JSON.parse(raw), data=sample.find(t=>t.hash===d.hash);
            if(this.url.endsWith('/files') && data)data={...data,instance};
            if(this.url.endsWith('/files') && holdFiles){
                delayedFiles=()=>{this.status=200;this.responseText=JSON.stringify(data);this.onload();};
                return;
            }
            if(this.url.endsWith('/list'))data={items:sample,instance,seasonMarks:d.seasonMarks?[]:undefined};
            if(this.url.endsWith('/season-marks')){
                seasonWrites.push(d);
                data={instance,seasonMarks:[{key:d.key,season:d.season,rev:d.rev+1,episodes:d.episodes}]};
            }
            if(this.url.endsWith('/online')){
                onlineRequests.push(d);
                data=data.files[d.id].url?{ready:true}:{link:'magnet:?xt=urn:btih:'+d.hash,proof:'test-proof',history:data.history};
            }
            if(this.url.endsWith('/progress')){
                onlineSave=d;
                data=data.history[d.id]={rev:171,time:d.time,percent:d.percent,duration:d.duration};
            }
            if(this.url.endsWith('/zidoo')){
                assert.ok(allowSmb,'Streaming must not open SMB');
                smbRequest=d;data={ok:true};
            }
            if(this.url.endsWith('/discard')){discarded.push(d);data={ok:true};}
            if(this.url.endsWith('/cancel')){
                cancelled.push(d);sample.splice(sample.indexOf(data),1);data={ok:true};
            }
            if(this.url.endsWith('/playback'))data={ok:true};
            if(this.url.endsWith('/review')){
                assert.equal(d.hashes.length,1);reviewHash=d.hashes[0];
                data={...sample.find(t=>t.hash===reviewHash),token:'mock'};
            }
            if(this.url.endsWith('/resume')){
                assert.deepEqual(d,data.selectionStuck?{hash:a.hash,retrySelection:true}:{hash:a.hash});
                data.state='downloading';delete data.failure;delete data.selectionStuck;data={ok:true};
            }
            if(this.url.endsWith('/choose')){
                chosenFiles=d;
                if(failChoice){this.onerror();return;}
                data=d.allFiles && data.short?{pick:true,notice:'Недостаточно места'}:{ok:true};
            }
            if(this.url.endsWith('/delete')){removed=true;assert.fail('unexpected deletion');}
            assert.ok(data,this.url);
            this.status=200;this.responseText=JSON.stringify(data);this.onload();
        }
    }
    const prefs={};
    let active={component:'full'};
    const l={Noty:{show(){}},Menu:{addButton(){}},Listener:{follow(){}},Storage:{get:k=>seasonCache[k],set:(k,v)=>seasonCache[k]=v},
        Select:{show(){menuCount++}},Activity:{active:()=>active},
        Controller:{add:(id,ctl)=>controller=ctl,toggle:id=>{if(id==='ln_seasons')controller.toggle()},
            collectionSet(){},collectionFocus(el){focus=el;el.handlers['hover:focus']?.()}}};
    win={Lampa:l,jQuery:html=>new El(html),appready:true,localStorage:{getItem:k=>prefs[k],setItem:(k,v)=>prefs[k]=v},
        addEventListener:(e,fn)=>{if(e==='resize')resize=fn},removeEventListener:(e,fn)=>{if(e==='resize'&&fn===resize)resize=null}};
    let drawerOpts;
    function runView(f){
    vm.runInNewContext(instrument(f,'vaultDrawer=function(o){showDrawer(o);};expose(openSeasons,details);L.reload=function(){refresh()};'),{window:win,document:{body:{contains:()=>true},documentElement:{style:{setProperty:(name,color)=>accent[name]=color}},addEventListener(){},removeEventListener(){}},location:{protocol:'http:',host:'nas.test'},XMLHttpRequest:Req,setInterval(){},
        Date:class extends Date{static now(){return now}},
        setTimeout(fn,ms){if(ms===120000){deadline=fn;return 2}timer=fn;return 1},
        clearTimeout(id){if(id===2)deadline=null;else timer=null},showDrawer:o=>drawerOpts=o,expose:(fn,d)=>{open=fn;openDetails=d}});
    }
    runView(f);
    const grid=()=>root.find('.ln-tiles'), mode=()=>grid().attr('data-mode'), press=()=>focus.handlers['hover:enter']();
    const tile=()=>focus.find('b').text();
    assert.equal(accent['--ln-resume-accent'],'#f0c5ef');
    holdFiles=true;
    openDetails(cinema.hash,'content',cinema.key,false,true);
    active={component:'full'};delayedFiles();assert.equal(root,undefined);assert.equal(menuCount,0);
    open(tv,'content');active={component:'full'};delayedFiles();assert.equal(root,undefined);
    holdFiles=false;
    open(tv,'content');
    assert.equal(tile(),'Серия 1');controller.up();controller.right();
    assert.match(focus.text(),/Сезон 3/);assert.equal(grid().items.length,2);
    controller.right();assert.equal(mode(),'releases');assert.equal(focus.text(),'Раздачи');
    assert.equal(grid().items[0].find('b').text(),'Сезон 1 · Серии 1–5');
    assert.equal(grid().items[1].find('b').text(),'Сезон 3 · Серии 1–2');
    controller.right();assert.equal(focus.text(),'Раздачи');assert.ok(!root.removed);
    assert.equal(grid().items.length,2);controller.down();controller.right();press();
    assert.equal(mode(),'task');assert.equal(tile(),'Назначить сезон');assert.equal(grid().items.length,2);
    press();assert.equal(mode(),'assign');
    assert.equal(grid().items.at(-1).find('b').text(),'Далее');
    controller.back();assert.equal(tile(),'Назначить сезон');
    seasonCache['ln2_grid_ru_'+tv]={data:{lnSeasons:{0:{count:2},1:{count:21},3:{count:12},4:{next:{number:1}}}}};
    press();assert.equal(mode(),'assign');
    assert.deepEqual(grid().items.map(el=>[el.find('b').text(),el.find('small').text()]),[
        ['Автоматически',''],['Спецвыпуски','2 серии'],['Сезон 1','21 серия'],['Сезон 3','12 серий']]);
    controller.back();delete seasonCache['ln2_grid_ru_'+tv];
    controller.right();assert.equal(tile(),'Удалить раздачу');press();
    assert.equal(reviewHash,b.hash);assert.equal(focus.text(),'Отмена');
    assert.match(askBox.find('small').text(),/Сезон 3.*Файлов в раздаче: 2 · Загружено ≈ /);
    controller.right();assert.equal(focus.text(),'Удалить файлы');controller.up();assert.equal(focus.text(),'Удалить файлы');
    controller.back();assert.ok(askBox.removed);assert.equal(tile(),'Удалить раздачу');
    press();controller.right();askBox.hidden=true;press();
    assert.ok(askBox.removed);assert.equal(removed,false);assert.equal(mode(),'task');
    press();assert.equal(focus.text(),'Отмена');press();assert.equal(mode(),'task');
    controller.back();assert.equal(mode(),'releases');
    assert.equal(accent['--ln-resume-accent'],'#f0c5ef');
    assert.equal(root.attr('data-theme'),'2');assert.equal(mode(),'releases');
    controller.up();controller.left();assert.equal(mode(),'episodes');controller.left();controller.down();
    assert.equal(tile(),'Серия 1');focus.handlers['hover:long']();assert.equal(mode(),'episodes');
    assert.equal(drawerOpts.rows[0].title,'Смотреть');
    drawerOpts.cancel();assert.equal(mode(),'episodes');controller.back();assert.ok(root.removed);
    const film=sample[2], file=film.files[0];
    const pendingMovie={...film,files:[],state:'metaDL',addedOn:Math.floor(now/1000)-119,progress:0,size:0,noPeers:true};
    sample[2]=pendingMovie;
    open(cinema.key,'content');assert.equal(mode(),'film');
    assert.equal(tile(),'Найти другую раздачу');
    const transferLabel=()=>root.find('.ln-header span').text();
    assert.equal(transferLabel(),'Получаю список файлов');
    now+=2000;timer();assert.equal(transferLabel(),'Нет участников');
    pendingMovie.noPeers=false;timer();assert.equal(transferLabel(),'Получаю список файлов');
    controller.down();assert.equal(tile(),'Отменить загрузку');press();
    assert.equal(focus.text(),'Отмена');controller.right();
    const staleCancel=focus;
    controller.back();staleCancel.handlers['hover:enter']();assert.equal(cancelled.length,0);
    press();controller.right();askBox.hidden=true;press();assert.equal(cancelled.length,0);
    press();controller.right();press();
    assert.deepEqual(cancelled,[{hash:film.hash,key:film.key,addedOn:pendingMovie.addedOn,confirm:true}]);
    assert.ok(root.removed);assert.equal(removed,false);
    sample[2]={...pendingMovie,size:100};l.reload();
    open(cinema.key,'content');assert.equal(grid().items.length,1);
    let filmSearch;l.Activity.push=o=>filmSearch=o;
    controller.back();
    active={component:'full',movie:{id:987,title:'Film'}};
    open(cinema.key,'content');press();
    assert.equal(filmSearch.component,'torrents');assert.equal(filmSearch.search,'Film');
    assert.equal(cancelled.length,1);delete l.Activity.push;active={component:'full'};
    Object.assign(film,{progress:.08,state:'downloading',speed:5.2*1024**2,eta:719});
    file.progress=.098;file.url='';
    sample[2]=pendingMovie;l.reload();
    open(cinema.key,'content',null,null,true);controller.down();
    assert.equal(tile(),'Отменить загрузку');
    sample[2]=film;timer();
    assert.equal(mode(),'film');assert.equal(tile(),'Найти другую раздачу');
    assert.equal(cancelled.length,1);
    assert.equal(root.attr('data-view'),'film');
    const tab=shiftKey=>root.handlers.keydown({key:'Tab',shiftKey,preventDefault(){},stopPropagation(){}});
    tab(true);assert.equal(tile(),'Удалить раздачу');
    tab(false);assert.equal(tile(),'Найти другую раздачу');
    controller.up();assert.equal(tile(),'Найти другую раздачу');
    assert.match(transferLabel(),/^8% · 5,2\sМБ\/с · ≈ 12 мин$/);
    assert.equal(grid().items.length,2);
    controller.down();assert.equal(tile(),'Удалить раздачу');press();
    assert.equal(focus.text(),'Отмена');assert.equal(reviewHash,cinema.hash);
    assert.doesNotMatch(askBox.find('small').text(),/%/);
    assert.equal(askBox.find('.ln-choices').items.length,2);
    film.progress=.22;file.progress=.27;timer();assert.equal(focus.text(),'Отмена');
    controller.right();assert.equal(focus.text(),'Удалить файлы');const stale=focus;
    controller.left();press();assert.ok(askBox.removed);assert.equal(tile(),'Удалить раздачу');
    stale.handlers['hover:enter']();assert.equal(removed,false);
    timer();controller.up();assert.match(transferLabel(),/^22%/);
    l.Torserver={url:()=>'http://test.invalid/ts',hash(){},files(){},stream(){}};
    file.online=true;timer();assert.equal(tile(),'Смотреть через TorrServer');
    press();assert.equal(focus.text(),'Да');controller.back();assert.equal(onlineRequests.length,0);
    delete l.Torserver;file.online=false;
    file.progress=1;file.url='/ready.mkv';film.progress=1;timer();assert.equal(tile(),'▶ Смотреть');
    controller.back();assert.ok(root.removed);assert.equal(removed,false);assert.equal(menuCount,0);
    const another={...film,hash:'d'.repeat(40),name:'Alt'};
    sample.push(another);l.reload();
    open(cinema.key,'content',null,null,true);assert.equal(mode(),'releases');
    controller.right();press();assert.equal(mode(),'film');controller.down();
    assert.equal(tile(),'Удалить раздачу');press();assert.equal(reviewHash,another.hash);
    assert.equal(focus.text(),'Отмена');controller.back();controller.back();
    assert.equal(mode(),'releases');controller.back();assert.ok(root.removed);
    assert.equal(removed,false);
    for (const t of sample)t.zidoo=false;
    open(tv,'content',null,null,true);
    assert.equal(grid().items.length,2);
    assert.equal(prefs.ln2_device_zidoo_smb,undefined);
    controller.back();controller.back();
    sample[0].state='error';sample[0].failure='space';sample[0].progress=.44;
    open(tv,'content',null,null,true);press();
    assert.equal(tile(),'Возобновить');assert.equal(grid().items.length,3);
    assert.match(focus.find('small').text(),/Не хватило места.*44%/);
    press();assert.equal(mode(),'releases');assert.equal(sample[0].state,'downloading');
    timer();press();assert.equal(grid().items.length,2);
    controller.back();controller.back();
    Object.assign(sample[0],{state:'queuedUP',selectionStuck:true,speed:0});
    open(tv,'content',null,null,true);press();
    assert.equal(tile(),'Повторить докачку');
    assert.match(focus.find('small').text(),/Докачка не началась/);
    press();assert.equal(mode(),'releases');assert.equal(sample[0].state,'downloading');
    timer();press();assert.equal(tile(),'Назначить сезон');
    controller.back();controller.back();
    {
        const row=sample[0],file=row.files[1],ref={hash:row.hash,id:1};
        const original={...file};
        Object.assign(file,{progress:.35,url:'',online:true});
        row.zidoo=true;
        const launches=[];
        let finish,added=0;
        l.Utils={hash:s=>s};
        l.Timeline={view:hash=>({hash}),update(){}};
        l.Player={play:d=>launches.push(d)};
        open(tv,'content',null,ref);press();
        assert.equal(tile(),'Серия 2');assert.equal(onlineRequests.length,0);controller.back();
        l.Torserver={url:()=>'http://test.invalid/ts',hash:(o,ok)=>{
            assert.equal(o.link,'magnet:?xt=urn:btih:'+row.hash);added++;ok({hash:row.hash});
        },files:(h,cb)=>finish=stats=>cb({hash:h,file_stats:stats}),
        stream:(name,h,id)=>'http://test.invalid/ts/stream/'+name+'?index='+id+'&preload'};
        open(tv,'content',null,ref);
        assert.equal(tile(),'Серия 2');press();
        assert.equal(focus.text(),'Да');assert.equal(askBox.find('strong').text(),'Смотреть без скачивания?');
        assert.match(askBox.find('small').text(),/Через TorrServer/);
        controller.right();assert.equal(focus.text(),'Отмена');press();
        assert.equal(tile(),'Серия 2');assert.equal(onlineRequests.length,0);
        press();controller.back();assert.equal(tile(),'Серия 2');
        const match={id:8,path:'Season/'+file.name,length:100};
        press();press();assert.equal(focus.text(),'Отмена');controller.back();finish([match]);
        assert.equal(launches.length,0);assert.equal(tile(),'Серия 2');
        for(const wrong of [[{...match,length:99}],[match,{...match,id:9}],[{...match,path:'S01E03.mkv'}]]){
            press();press();finish(wrong);assert.equal(launches.length,0);assert.equal(tile(),'Серия 2');
        }
        press();press();finish([{id:1,path:'S01E01.mkv',length:100},match]);
        assert.ok(root.removed);assert.equal(launches.length,1);
        assert.match(launches[0].url,/index=8&play$/);assert.equal(launches[0].episode,2);
        assert.equal(launches[0].playlist.length,1);
        launches[0].timeline.handler(38,760,2000);
        assert.equal(onlineSave.report.online,'test-proof');assert.equal(onlineSave.id,1);
        assert.equal(onlineSave.report.session,onlineRequests.at(-1).session);
        row.watch=testApi.summary(row);
        assert.equal(testApi.cardActions(tv,[row]).resume,undefined);
        L.Torserver=l.Torserver;
        const resume=testApi.cardActions(tv,[row]).resume;
        delete L.Torserver;
        assert.equal(resume.id,1);assert.match(resume.label,/12:40/);
        open(tv,'content',resume);assert.equal(focus.text(),'Да');
        press();finish([match]);assert.equal(launches[1].timeline.time,760);
        open(tv,'content',resume);const count=added;
        row.zidoo=false;Object.assign(file,original,{online:false});
        press();assert.equal(added,count);assert.equal(launches[2].timeline.time,760);
        assert.equal(launches[2].timeline.hash,launches[0].timeline.hash);
        assert.equal(launches[2].torrent_hash,undefined);assert.equal(removed,false);
        // A hold on a Vault poster authorizes only the displayed file.
        const quick={hash:resume.hash,id:resume.id,quick:true};
        open(tv,'content',{...quick,hash:b.hash});
        open(tv,'content',{...quick,id:0});
        assert.equal(launches.length,3);assert.equal(added,count);
        open(tv,'content',quick);
        assert.equal(launches.length,4);assert.equal(launches[3].url,launches[2].url);
        assert.equal(launches[3].timeline.time,760);
        Object.assign(file,{progress:.35,url:'',online:true});
        open(tv,'content',quick);
        assert.equal(added,count+1); // No second OK to request the stream.
        finish([match]);
        assert.equal(launches.length,5);assert.match(launches[4].url,/index=8&play$/);
        assert.equal(launches[4].timeline.time,760);
        // A saved episode opens actions on OK. Holding OK plays that exact
        // file immediately, without starting a download or changing priority.
        Object.assign(file,{archived:true,priority:0,progress:0,lastUsed:200});
        open(tv,'content',null,ref);press();
        assert.equal(drawerOpts.rows[0].title,'Продолжить');
        assert.ok(drawerOpts.rows.some(o=>o.title==='Скачать'));
        assert.ok(!drawerOpts.rows.some(o=>o.title==='Другой источник'));
        assert.equal(launches.length,5);drawerOpts.cancel();
        focus.handlers['hover:long']();finish([match]);
        assert.equal(launches.length,6);assert.equal(launches[5].timeline.time,760);
        const remote={...part('f',['S01E02.mkv']),name:'Backup',archived:true,restorable:true};
        Object.assign(remote.files[0],{url:'',online:true,archived:true,lastUsed:100});
        sample.push(remote);l.reload();
        open(tv,'content',null,ref);focus.handlers['hover:long']();finish([{...match,length:99}]);
        const alt=drawerOpts.rows[drawerOpts.focus];
        assert.equal(alt.title,'Другой источник');assert.equal(launches.length,6);
        alt.run((choices,i,previous)=>{
            assert.equal(choices.length,1);assert.equal(choices[0].title,'Backup');
            previous((opts,j)=>assert.equal(opts[j],alt));
        },drawerOpts.focus);
        drawerOpts.cancel();controller.back();
        // The film archive likewise exposes the menu and the direct hold.
        remote.key='ln-movie-512';remote.files[0].name='Film.mkv';l.reload();
        open(remote.key,'content');assert.equal(mode(),'archive');press();
        assert.equal(drawerOpts.rows[0].title,'Смотреть');
        assert.ok(drawerOpts.rows.some(o=>o.title==='Скачать'));
        drawerOpts.cancel();
        l.Torserver.hash=(o,ok)=>ok({hash:remote.hash});
        focus.handlers['hover:long']();finish([{...match,path:'Film.mkv'}]);
        assert.equal(launches.at(-1).torrent_hash,remote.hash);
        assert.equal(launches.at(-1).episode,undefined);
        // Existing movie time is a launch hint only for a unique imported
        // video and must never undo a manual Vault reset, even mid-request.
        remote.torrserverArchive=true;
        seasonCache.file_view={point:{card:'movie_512',time:371,duration:2100,percent:18}};
        open(remote.key,'content');press();
        assert.equal(drawerOpts.rows[0].title,'Продолжить');
        assert.equal(drawerOpts.rows[0].subtitle,'06:11');
        drawerOpts.rows[0].run();finish([{...match,path:'Film.mkv'}]);
        assert.equal(launches.at(-1).timeline.time,371);
        assert.deepEqual(remote.history,{});
        open(remote.key,'content');press();
        drawerOpts.rows.find(o=>o.title==='Начать сначала').run();finish([{...match,path:'Film.mkv'}]);
        assert.equal(launches.at(-1).timeline.time,0);
        open(remote.key,'content');press();
        remote.history[0]={rev:11,time:0,duration:0,percent:0};
        drawerOpts.rows[0].run();finish([{...match,path:'Film.mkv'}]);
        assert.equal(launches.at(-1).timeline.time,0);
        delete seasonCache.file_view;
        sample.pop();
        delete file.archived;delete file.lastUsed;
        Object.assign(file,original,{online:false});
        delete l.Torserver;delete l.Utils;delete l.Timeline;delete l.Player;
        console.log('Online OK, cancellation, stale reply, file identity, shared resume and completion during confirmation OK');
    }
    sample.splice(0,2,{...one,zidoo:false,size:2400,progress:1},{...three,zidoo:false,size:1100,progress:1});l.reload();
    open(tv,'content',null,{hash:one.hash,id:5});
    assert.equal(tile(),'Серия 6');
    controller.up();controller.up();controller.right();controller.right();controller.down();
    assert.equal(mode(),'releases');controller.back();
    assert.equal(tile(),'Серия 6');assert.equal(grid().items.length,24);
    controller.back();
    open(tv,'content',null,{hash:three.hash,id:7});
    assert.equal(tile(),'Серия 8');controller.down();assert.equal(tile(),'Серия 11');
    controller.up();assert.equal(tile(),'Серия 8');
    controller.down();controller.left();controller.up();assert.equal(tile(),'Серия 6');
    controller.back();
    console.log('Return from releases, preferred column and device destination OK');
    open(tv,'content');
    win.innerWidth=494;resize();controller.down();assert.equal(tile(),'Серия 3');
    win.innerWidth=768;resize();controller.down();assert.equal(tile(),'Серия 7');
    win.innerWidth=960;resize();controller.down();assert.equal(tile(),'Серия 12');
    win.innerWidth=1280;resize();controller.down();assert.equal(tile(),'Серия 17');
    controller.back();assert.equal(resize,null);
    console.log('Responsive layout and remote step 2/4/5 OK');
    sample[0].choice='files-token';sample[0].opened=500;
    sample[0].files=one.files.map(f=>f.id>=20?{...f,url:'',priority:0}:f);
    open(tv,'content',null,null,true);focus.handlers['hover:long']();assert.equal(mode(),'more');
    const summaryLine=()=>root.find('.ln-tabs').items[0].text();
    assert.equal(tile(),'Серия 21');press();assert.equal(focus.attr('aria-pressed'),'true');
    assert.equal(summaryLine(),'Скачать · 1 · 100\u00a0Б');
    controller.right();press();assert.equal(summaryLine(),'Скачать · 2 · 200\u00a0Б');
    controller.up();assert.equal(focus.text(),summaryLine());
    failChoice=true;press();assert.equal(mode(),'more');assert.equal(summaryLine(),'Скачать · 2 · 200\u00a0Б');
    failChoice=false;press();assert.deepEqual(chosenFiles,{hash:one.hash,ids:[20,21],opened:500,choice:'files-token'});
    assert.equal(mode(),'releases');focus.handlers['hover:long']();assert.equal(summaryLine(),'Скачать');
    controller.back();assert.equal(mode(),'releases');press();
    assert.equal(tile(),'Докачать серии · 4');press();assert.equal(mode(),'more');
    press();controller.back();assert.equal(mode(),'task');assert.equal(discarded.length,0);
    assert.equal(tile(),'Докачать серии · 4');
    const danger=grid().items.at(-1);
    danger.handlers['hover:hover']?.();
    assert.equal(tile(),'Докачать серии · 4');
    danger.handlers.mousemove({clientX:40,clientY:100});assert.equal(tile(),'Удалить раздачу');
    controller.up();assert.equal(tile(),'Докачать серии · 4');
    danger.handlers.mousemove({clientX:40,clientY:100});assert.equal(tile(),'Докачать серии · 4');
    controller.back();controller.back();controller.back();
    {
        const t=sample[0], saved=t.history;
        t.history={19:{percent:100,rev:732}};
        const suggestion=actions(tv,[{...t,watch:testApi.summary(t)}]).next;
        assert.equal(suggestion.number,21);
        const suggest=()=>open(tv,'content',null,null,false,null,false,suggestion);
        chosenFiles=null;
        suggest();assert.equal(mode(),'more');assert.equal(focus.text(),summaryLine());
        assert.equal(grid().items[0].attr('aria-pressed'),'true');
        assert.equal(grid().items[1].attr('aria-pressed'),'false');
        controller.back();assert.ok(root.removed);assert.equal(chosenFiles,null);
        const original=t.files[20].name;
        t.files[20].name='Changed.S01E21.mkv';
        suggest();assert.equal(mode(),'episodes');controller.back();assert.equal(chosenFiles,null);
        t.files[20].name=original;
        suggest();press();assert.deepEqual(chosenFiles,{hash:t.hash,ids:[20],opened:500,choice:'files-token'});assert.ok(root.removed);
        t.history=saved;
        console.log('Suggested download: explicit confirmation, cancel and stale name OK');
    }
    const pendingTask={...a,hash:'9'.repeat(40),state:'stoppedDL',pick:true};
    sample.push(pendingTask);l.Component={};
    const draftPicker=()=>openDetails(pendingTask.hash,'content',tv,false,false,undefined,false,'initial');
    draftPicker();assert.equal(mode(),'more');controller.back();assert.ok(root.removed);
    assert.deepEqual(discarded,[{hash:pendingTask.hash,selection:'initial',confirm:true}]);
    draftPicker();press();controller.back();assert.equal(discarded.length,2);
    draftPicker();assert.equal(summaryLine(),'Скачать');press();
    controller.up();press();assert.deepEqual(chosenFiles,{hash:pendingTask.hash,ids:[0],selection:'initial'});
    assert.ok(root.removed);assert.equal(discarded.length,2);
    pendingTask.state='queuedDL';
    const oldRoot=root;
    draftPicker();assert.match(askBox.find('p').text(),/очеред|слота/);
    pendingTask.state='metaDL';
    for(let i=0;i<10;i++)timer();
    assert.match(askBox.find('p').text(),/участников/);
    assert.equal(discarded.length,2);assert.equal(root,oldRoot);
    pendingTask.state='stoppedDL';timer();
    assert.ok(askBox.removed);assert.equal(mode(),'more');
    assert.equal(summaryLine(),'Скачать');controller.back();
    assert.equal(discarded.length,3);
    const cancelledRoot=root;
    pendingTask.state='metaDL';draftPicker();
    holdFiles=true;timer();controller.back();
    assert.equal(discarded.length,4);assert.ok(askBox.removed);
    pendingTask.state='stoppedDL';delayedFiles();holdFiles=false;
    assert.equal(root,cancelledRoot);
    assert.equal(discarded.length,4);
    assert.equal(deadline,null);
    const before=aborted;
    holdFiles=true;draftPicker();assert.ok(deadline);
    deadline();assert.equal(deadline,null);assert.equal(aborted,before+1);
    delayedFiles();holdFiles=false;assert.equal(discarded.length,5);assert.equal(root,cancelledRoot);
    const full=()=>openDetails(pendingTask.hash,'content',tv,false,false,undefined,false,'initial',true);
    full();
    assert.deepEqual(chosenFiles,{hash:pendingTask.hash,selection:'initial',allFiles:true});
    assert.equal(root,cancelledRoot);
    pendingTask.short=true;
    full();
    assert.equal(mode(),'more');assert.equal(summaryLine(),'Скачать');
    controller.back();assert.equal(discarded.length,6);
    console.log('Metadata: queue, delayed list beyond six reads, Back, late callback and no duplicate discard OK');
    console.log('Initial and additional selection: explicit action, cancel, discard, retry and exact IDs OK');
    console.log('Inline grid: arrow-only tabs, releases, review, cancel, theme, history and movies OK');
    // The card cache is older than the last exit on the other box. Resume reselects
    // from the fresh server state. Explicit selection refreshes times only.
    sample.splice(0,sample.length,{...one,zidoo:false,history:{}},{...three,zidoo:false,history:{}});
    const [s1,s3]=sample;
    l.Player={play:d=>started=d};
    l.Utils={hash:x=>x};
    l.Timeline={view:hash=>({hash})};
    s1.history[5]={time:1020,duration:1440,percent:71,rev:30};
    l.reload();
    const oldResume={hash:s1.hash,id:5,rev:30};
    open(tv,'content');assert.equal(tile(),'Серия 6');
    const originalCell=focus, originalList=s1.files;
    s1.history[5].time=1040;s1.historyRev=31;
    timer();assert.equal(focus,originalCell);assert.equal(focus.find('small').text(),'17:20');
    const rotate=()=>{
        instance+='x';
        s1.files=originalList.map(f=>({...f,url:'/'+instance+'/'+f.id}));
    };
    rotate();timer();assert.equal(focus,originalCell);
    rotate();press();
    assert.equal(started.episode,6);assert.equal(started.url,'http://nas.test/'+instance+'/5');
    assert.ok(started.playlist.every(e=>e.url.includes('/'+instance+'/')));
    started=null;
    s1.zidoo=true;allowSmb=true;
    open(tv,'content',null,oldResume);rotate();press();
    assert.deepEqual(smbRequest,{url:'/'+instance+'/5'});assert.equal(started,null);
    allowSmb=false;s1.zidoo=false;
    open(tv,'content',null,oldResume);rotate();holdFiles=true;press();
    active={component:'full'};delayedFiles();holdFiles=false;assert.equal(started,null);
    s1.files=originalList;
    console.log('Server rotation, remote history, SMB, pending launch and Activity ownership OK');
    s3.history[7]={time:480,duration:1440,percent:33,rev:31};
    open(tv,'content',oldResume);
    assert.equal(started.season,3);assert.equal(started.episode,8);
    assert.equal(started.timeline.time,480);
    assert.equal(started.playlist.length,11);
    started=null;
    open(tv,'content');assert.equal(tile(),'Серия 8');
    s3.history[7]={time:915,duration:1440,percent:64,rev:32};
    s3.history[8]={time:112,duration:1440,percent:8,rev:33};
    press();
    assert.equal(started.episode,8);assert.equal(started.timeline.time,915);
    assert.equal(started.playlist[8].timeline.time,112);
    started=null;
    open(tv,'content',{hash:s3.hash,id:7},null,false,null,true);
    assert.equal(started.episode,8);assert.equal(started.timeline.time,0);
    assert.equal(started.timeline.percent,0);assert.equal(started.playlist[8].timeline.time,112);
    assert.equal(s3.history[7].time,915);
    started=null;
    s1.history={};s3.history={};
    open(tv,'content',oldResume);
    assert.equal(started,null);
    assert.equal(tile(),'Серия 1');controller.back();
    console.log('Stale Continue, lower time on a newer episode, open grid, explicit choice and reset OK');
    const bonus=part('a',['S03E01.mkv','Season 3/Bonus.mkv','Unselected.mkv','Notes.txt']);
    bonus.name='Pack A';bonus.files[2].priority=0;bonus.files[3].video=false;
    const special=part('b',['Bonus.mkv']);special.name='Pack B';
    sample.splice(0,sample.length,bonus,special);l.reload();open(tv,'content');
    controller.up();controller.right();assert.equal(focus.text(),'Другие файлы · 2');
    controller.down();assert.equal(tile(),'Bonus.mkv');assert.match(focus.find('em').text(),/Раздача 1 · Pack A/);
    assert.match(root.find('.ln-foot').text(),/Season 3\/Bonus.mkv/);
    controller.right();assert.match(focus.find('em').text(),/Раздача 2 · Pack B/);
    const other=testApi.seasonGroups([bonus,special])[1];
    assert.equal(testApi.seasonQueue(other,other.items[1].best,'Show').items.length,1);
    controller.back();
    const first={...s3,history:Object.fromEntries(s3.files.map((_,i)=>[i,{rev:i+1,percent:100}]))};
    const twelve=part('e',['Kusuriya no Hitorigoto S3 [WEBRip-HEVC 1080p]/Kusuriya no Hitorigoto S3 - 12.mkv']);
    sample.splice(0,sample.length,first,twelve);l.reload();open(tv,'content',{hash:first.hash,id:10});
    assert.equal(started.episode,12);assert.equal(started.season,3);assert.equal(started.playlist.length,12);
    started=null;
    // A season can span releases. The calendar must not enter the playback queue.
    let pendingDates, queries=0, search;
    l.Api={img:path=>'https://images.test'+path,seasons(movie,ns,done){queries++;assert.equal(movie.id,220542);assert.equal(ns[0],3);pendingDates=done;}};
    active={component:'full',movie:{id:220542,name:'Монолог фармацевта',original_name:'Kusuriya'}};
    l.Activity.push=x=>search=x;
    sample.splice(0,sample.length,s3);
    s3.tracks=s3.files.map(f=>({...f,ready:true}));s3.ready=11;
    s3.history[8]={time:298,duration:1428,percent:21,rev:40};
    l.reload();l.reload();
    open(tv,'content');
    assert.equal(tile(),'Серия 9');assert.equal(queries,1);assert.equal(grid().items.length,11);
    const episodes=Array.from({length:13},(_,i)=>({episode_number:i+1,season_number:3,air_date:i===12?'2099-12-29':'2020-12-20'}));
    episodes[8].still_path='/one.jpg';
    const replyDates=()=>pendingDates({3:{season_number:3,episodes,episode_count:20}});
    replyDates();
    const still=focus.find('img'), onLoad=still.handlers.load;
    assert.equal(still.attr('src'),'https://images.test/one.jpg');
    Object.assign(still[0],{complete:true,naturalWidth:60});
    onLoad.call(still[0]);assert.equal(still[0].style.opacity,1);
    now+=7*3600000;episodes[8].still_path='/two.jpg';l.reload();replyDates();
    assert.equal(still.handlers.load,onLoad);assert.equal(still[0].style.opacity,0);
    assert.equal(still.attr('src'),'https://images.test/two.jpg');
    now+=7*3600000;delete episodes[8].still_path;l.reload();replyDates();
    assert.equal(still.attr('src'),undefined);assert.equal(still[0].style.opacity,0);
    assert.equal(tile(),'Серия 9');assert.equal(grid().items.length,20);
    assert.match(root.find('.ln-header span').text(),/^Скачано 11 из 20 серий/);
    assert.equal(grid().items[11].find('small').text(),'Найти серию');
    assert.match(grid().items[12].find('small').text(),/29 декабря/);
    assert.equal(grid().items[19].find('small').text(),'Дата уточняется');
    controller.down();controller.left();assert.equal(tile(),'Серия 13');press();assert.equal(search,undefined);
    focus.handlers['hover:long']();assert.equal(mode(),'episodes');
    controller.left();assert.equal(tile(),'Серия 12');assert.match(root.find('.ln-foot').text(),/Вышла 12-я серия/);
    press();assert.equal(search.component,'torrents');assert.equal(search.movie.id,220542);
    assert.equal(search.search,'Монолог фармацевта');assert.ok(root.removed);
    open(tv,'content');press();
    assert.equal(started.episode,9);assert.equal(started.playlist.length,11);
    assert.equal(queries,3);
    console.log('Calendar: 11 local, 12 released, 13 dated, 20 planned, remote search, delayed reply, focus and playlist OK');
    // Keep counters out of the action row on TV. Only confirmed releases are marked.
    {
        l.Controller.enabled=()=>({name:'ln_seasons'});
        open(tv,'content');controller.up();controller.up();
        const seasonTab=focus, history=structuredClone(s3.history);
        function seasonAction(title,subtitle,cancel=false){
            drawerOpts=null;
            seasonTab.handlers['hover:long']();
            assert.equal(drawerOpts.title,'Сезон 3');
            assert.equal(drawerOpts.subtitle,'Монолог фармацевта · Вышло 12 серий'+subtitle);
            assert.deepEqual(Array.from(drawerOpts.rows,r=>[r.title,r.subtitle]),[[title,undefined]]);
            focus=null;
            drawerOpts.closed();
            if(cancel)drawerOpts.cancel();else drawerOpts.rows[0].run();
            assert.equal(focus,seasonTab);
        }
        seasonAction('Отметить просмотренным','',true);
        assert.deepEqual(seasonWrites,[]);
        seasonAction('Отметить просмотренным','');
        assert.equal(focus.text(),'Сезон 3 ✓');
        assert.match(grid().items[11].attr('aria-label'),/Просмотрено/);
        assert.doesNotMatch(grid().items[12].attr('aria-label'),/Просмотрено/);
        seasonAction('Снять отметки сезона',' · Отмечено вручную 12');
        assert.equal(focus.text(),'Сезон 3');
        assert.doesNotMatch(grid().items[11].attr('aria-label'),/Просмотрено/);
        assert.deepEqual(seasonWrites,[
            {key:tv,season:3,instance,rev:0,action:'mark',episodes:Array.from({length:12},(_,i)=>i+1)},
            {key:tv,season:3,instance,rev:1,action:'clear',episodes:[]}
        ]);
        assert.deepEqual(s3.history,history);
        controller.back();delete l.Controller.enabled;
        console.log('Season drawer: short actions, counters, cancel, mark and clear released episodes OK');
    }
    sample.splice(0,sample.length,{...film,files:[],state:'metaDL'});
    win.__lampaNAS2=win.__lampaVault=false;l.Component=null;
    runView(f.replace('/*NAS_V2_CONFIG*/null',JSON.stringify({preview:true,server:'http://nas.test',origins:['http://nas.test']})));
    open(cinema.key,'content');assert.equal(tile(),'Назад');assert.equal(mode(),'task');
    sample[0]=film;timer();assert.equal(mode(),'film');assert.equal(tile(),'▶ Смотреть');
    tab(true);assert.equal(tile(),'▶ Смотреть');controller.back();assert.ok(root.removed);
    console.log('Preview: empty film list, back, automatic recovery and compact Tab focus OK');
}

// Delayed metadata, duplicates and gaps in the middle must not produce phantom news.
{
    let api, fetches=0, callback, mark, detail, badgeText;
    const mock={Api:{seasons(card,n,cb){fetches++;callback=cb;}},Listener:{follow(){}},Storage:{field:()=> 'tmdb'}};
    const view={insertBefore(el){mark=el;el.remove=()=>{mark=null}}};
    const element={classList:{contains:s=>s==='card'},card_data:{id:220542,name:'Show'},
        querySelector:s=>s==='.card__view'?view:s==='.ln-disk'?mark:null};
    const notice={length:0,first(){return this},text(v){if(v===undefined)return detail;detail=v;return this},
        appendTo(){this.length=1;return this},remove(){detail=null;this.length=0}};
    const badge={attr:k=>k==='data-ln'?tv:'catalog',closest:()=>({find:()=>notice}),
        text(v){if(v===undefined)return badgeText;badgeText=v},toggle(){}};
    const doc={createElement(){return {lastElementChild:{},getAttribute(k){return this[k]},
        setAttribute(k,v){this[k]=v}}}};
    function jq(s){
        if(s===badge)return badge;
        if(s.includes('ln-air'))return notice;
        return {each(fn){if(s==='.card')fn.call(element);if(s==='.ln-badge')fn.call(badge)}};
    }
    vm.runInNewContext(instrument(f,'expose({updateLibrary,cardActions,seasonInfo,seasonPlan,useHints,airDate,seasonData,listedSeasons,splitSeasonInfo});'),
        {window:{Lampa:mock,jQuery:jq},document:doc,location:{},setTimeout,clearTimeout,expose:x=>api=x});
    const task=(h,numbers)=>({key:tv,hash:h,total:numbers.length,ready:numbers.length,progress:1,
        tracks:numbers.map((n,id)=>({name:'S03E'+n+'.mkv',id,ready:true}))});
    const rows=[task('a',[1,2,3,4,5,6]),task('b',[6,8,9,10,11])];
    const reload=()=>api.updateLibrary({items:rows});
    reload();reload();
    assert.equal(fetches,1);assert.equal(mark['aria-label'],'Скачано · 10 серий');assert.equal(mark.lastElementChild.textContent,'');
    callback({3:{season_number:3,episodes:[{episode_number:7,air_date:'2020-02-01'},
        {episode_number:12,air_date:'2020-02-12'},{episode_number:13,air_date:'2099-12-29'}]}});
    assert.equal(mark.lastElementChild.textContent,'+1');
    assert.match(mark['aria-label'],/Вышла 12-я серия/);
    assert.equal(detail,'+1');
    assert.equal(badgeText,'');
    rows[0].size=9.5*1024**3;reload();assert.equal(badgeText,'9,5\u00a0ГБ');
    api.useHints(tv,api.seasonInfo({seasons:[{season_number:3,episode_count:20}]}));
    assert.equal(api.seasonPlan(tv,3).entries.length,20);
    {
        const done=n=>({...task('x',[n]),history:{0:{rev:92,percent:100}},watch:{rev:92}});
        assert.equal(api.cardActions(tv,[done(11)]).title,'Найти серию 12');
        assert.match(api.cardActions(tv,[done(12)]).hint,/29 декабря/);
        assert.equal(api.cardActions(tv,[done(13)]).next,undefined);
        assert.equal(api.cardActions(tv,[done(11),task('y',[12])]).resume.hash,'y');
        assert.equal(api.cardActions(tv,[done(11),{...task('y',[]),extras:[{id:7,name:'S03E12.mkv'}]}]).next.id,7);
        assert.equal(api.cardActions(tv,[done(11),{key:tv,hash:'z'}]).next,undefined);
    }
    const listed=m=>Array.from(api.listedSeasons(api.seasonInfo(m)));
    assert.deepEqual(listed({seasons:[{season_number:2},{season_number:0,episode_count:3},{season_number:1},
        {season_number:2},{season_number:-1},{season_number:1000},null]}),[0,1,2]);
    assert.deepEqual(listed({number_of_seasons:2,seasons:[{season_number:0,episode_count:0}]}),[1,2]);
    assert.deepEqual(listed({last_episode_to_air:{season_number:3,episode_number:8}}),[]);
    assert.deepEqual(listed({seasons:[{season_number:1},{season_number:2}]}),[1,2]);
    const raw=api.seasonInfo({seasons:[{season_number:0,episode_count:26},{season_number:1,episode_count:38}],
        last_episode_to_air:{season_number:1,episode_number:38}});
    const original=Array.from({length:38},(_,i)=>({episode_number:i+1}));
    mock.Utils={splitEpisodesIntoSeasons(list){
        assert.equal(list,original);
        return {1:list.slice(0,28),2:list.slice(28)};
    }};
    const split=api.splitSeasonInfo(raw,{seasons_count:2,episodes_original:original});
    assert.deepEqual(JSON.parse(JSON.stringify(split)),{0:{count:26},1:{count:28},2:{count:10}});
    assert.equal(raw[1].count,38);
    assert.equal(api.splitSeasonInfo(split,{seasons_count:2}),split);
    assert.equal(api.splitSeasonInfo(raw,{seasons_count:1}),raw);
    const partial=api.splitSeasonInfo(raw,{seasons_count:2,season_number:2,episodes:original.slice(28)});
    assert.equal(partial[1].count,0);assert.equal(partial[2].count,10);
    const calendars=api.seasonData({episode_count:38,seasons_count:2,episodes:original.slice(0,28)},1);
    assert.equal(calendars.count,28);assert.equal(calendars.split,2);
    assert.equal(api.airDate('2026-02-30'),'');
    assert.equal(api.seasonData({season_number:1,episodes:[{episode_number:18}]},3),undefined);
    assert.equal(api.seasonData({episodes:[{episode_number:100001}]},3),undefined);
    const twelve=task('c',[12]);twelve.tracks[0].ready=false;twelve.ready=0;rows.push(twelve);
    reload();assert.equal(detail,null);assert.equal(mark['aria-label'],'Скачано · 10 серий');assert.equal(mark.lastElementChild.textContent,'');
    twelve.ready=1;twelve.tracks[0].ready=true;reload();
    assert.equal(mark['aria-label'],'Скачано · 11 серий');assert.equal(mark.lastElementChild.textContent,'');assert.equal(fetches,1);
    rows.pop();rows.push({...task('x',[1]),tracks:[{id:1,name:'Unknown.mkv',ready:true}]});
    reload();assert.equal(detail,null);
    api.updateLibrary({items:[]});assert.equal(mark,null);
    assert.equal(api.seasonPlan(tv,3),undefined);
    console.log('Feed and Downloads: release count, gap, duplicate, hints, future, malformed dates, ambiguity, in-flight and removal OK');
}

// Drive the real calendar queue through the local Viewed list. No files,
// Timeline points, preloaded season hints or network access are required.
{
    const hour=3600000, marked=new Date(2026,0,10,12).getTime();
    let now=marked+10*24*hour;
    class Clock extends Date{
        constructor(...args){super(...(args.length?args:[now]));}
        static now(){return now;}
    }
    const card=id=>({id,name:'Show '+id,media_type:'tv'});
    const episode=(number,date)=>({season_number:1,episode_number:number,air_date:date});
    const past=id=>({...card(id),last_episode_to_air:episode(1,'2026-01-03')});
    function open(count,store={}){
        let api, active;
        const ids=Array.from({length:count},(_,i)=>i+1), pending=[];
        const mock={Favorite:{full:()=>({card:ids.map(card),viewed:ids})},Activity:{active:()=>active},
            Storage:{field:k=>k==='source'?'tmdb':'ru',get:k=>store[k],set:(k,v)=>store[k]=JSON.parse(JSON.stringify(v))},
            TMDB:{key:()=>''},Api:{
                list({url,source},ok,fail){pending.push({url,source,id:Number(/tv\/(\d+)/.exec(url)[1]),ok,fail});},
                seasons(movie,ns,ok){pending.push({id:movie.id,seasons:Array.from(ns),ok});}
            }};
        vm.runInNewContext(instrument(f,`
            L=window.Lampa;jq=window.jQuery;
            expose({vaultEntries,vaultSetDates,cardActions,remember,updateCalendars});
        `,true),{window:{Lampa:mock,jQuery:jq},location:{},Date:Clock,setTimeout:fn=>fn,clearTimeout(){},expose:x=>api=x});
        api.vaultSetDates(Object.fromEntries(ids.map(id=>['mark:'+id+':tv',marked])));
        return {pending,entries:api.vaultEntries,refresh:api.updateCalendars,remember:api.remember,
            focus(id){active={movie:card(id)};return api.cardActions('ln-tv-'+id,[]);}};
    }
    const store={};
    let app=open(1,store);
    app.entries();app.entries();
    assert.equal(app.pending.length,1);
    const primary=app.pending.shift();
    assert.equal(primary.url,'tv/1');
    primary.ok(past(2)); // A different title is not a successful lookup.
    const fallback=app.pending.shift();
    assert.equal(fallback.source,'cub');assert.match(fallback.url,/^3\/tv\/1\?/);
    fallback.ok({...past(1),next_episode_to_air:episode(2,'2026-02-01')});
    primary.ok(past(1)); // A late reply cannot overwrite the fallback.
    assert.equal(app.entries()[0].airDate,'2026-02-01');
    now+=5*hour;
    app=open(1,store);
    assert.equal(app.entries()[0].airDate,'2026-02-01');
    assert.equal(app.pending.length,0);
    now+=hour;
    app.refresh();
    assert.equal(app.entries()[0].airDate,'2026-02-01'); // Keep cached data during revalidation.
    app.pending.shift().ok({...card(1),last_episode_to_air:episode(4,'2026-01-18')});
    const sparse=app.entries()[0];
    assert.ok(sparse.fresh);assert.equal(sparse.quick,undefined);
    app.entries();
    assert.equal(app.pending.length,1);
    const details=app.pending.shift();
    assert.deepEqual(details.seasons,[1]);
    details.ok({1:{season_number:1,episodes:['03','11','14','18'].map((day,i)=>episode(i+1,'2026-01-'+day))}});
    const first=app.entries()[0].quick;
    assert.equal(first.action,'search');assert.equal(first.number,2);
    assert.equal(app.pending.length,0);

    // Both providers fail. Background calls back off, but opening the card
    // can retry sooner. Fresh full-card metadata beats this in-flight result.
    app=open(1);app.entries();
    app.pending.shift().fail();app.pending.shift().fail();
    assert.ok(app.entries()[0].watched);
    assert.equal(app.pending.length,0);
    now+=hour;
    app.entries();assert.equal(app.pending.length,0);
    app.focus(1);
    assert.equal(app.pending.length,1);
    const old=app.pending.shift();
    app.remember({...past(1),next_episode_to_air:episode(2,'2026-02-05')},'ln-tv-1',null,true);
    old.ok(past(1));
    assert.equal(app.entries()[0].airDate,'2026-02-05');
    app=open(14);app.entries();
    assert.deepEqual(app.pending.map(r=>r.id),[1,2]);
    app.focus(14);app.focus(14); // Explicit opens bypass a full background batch.
    assert.equal(app.pending.length,2);
    app.pending.shift().ok(past(1));
    assert.deepEqual(app.pending.map(r=>r.id),[2,14]);
    const seen=[];
    function drain(){
        while(app.pending.length){
            assert.ok(app.pending.length<=2);
            const job=app.pending.shift();
            seen.push(job.id);
            job.ok(past(job.id));
        }
    }
    drain();
    assert.deepEqual(seen,[2,14,3,4,5,6,7,8,9,10,11,12]);

    // At hour six the first twelve have expired. Restarting Lampa must
    // still give the seventh batch its turn instead of starting over.
    const saved={};
    seen.length=0;
    app=open(84,saved);
    for(let batch=0;batch<7;batch++){
        if(batch===6)app=open(84,saved);
        else if(batch)app.refresh();
        app.entries();app.entries();drain();
        assert.equal(seen.length,12*(batch+1));
        app.entries();assert.equal(app.pending.length,0);
        now+=hour;
    }
    assert.deepEqual(seen,Array.from({length:84},(_,i)=>i+1));
    console.log('Viewed calendar: provider fallback, cache, season details, priority and seven batches across restart OK');
}

// URL handling must not add anything to qBittorrent on parser errors.
{
  let event, trace=[], wire, error, badge='',notice;
  const ui={...L,Component:null,Menu:{addButton(){}},Listener:{follow(k,f){if(k==='torrent')event=f}},
      Noty:{show(v){notice=v}},Activity:{active:()=>activeCard}};
  class Http{
    open(m,url){this.url=url;this.m=m}
    setRequestHeader(){}
    send(s){
      if(this.m==='GET'){
        trace.push('GET');
        if(error)return this[error]();
        this.status=wire.status;
        this.response=Buffer.from(wire.body);this.response.size=this.response.length;
      }else{
        const body=JSON.parse(s);
        trace.push([this.url,body]);
        this.status=200;this.responseText=JSON.stringify(this.url==='/_nas/add'?{error:'test stop'}:{items:[]});
      }
      this.onload();
    }
  }
  class Reader{
    readAsText(blob){this.result=blob.toString();this.onload()}
    readAsDataURL(blob){this.result='data:;base64,'+blob.toString('base64');this.onload()}
  }
  vm.runInNewContext(fs.readFileSync('plugin.js','utf8'),{window:{Lampa:ui,jQuery:jq,appready:true},
    document:{addEventListener(){},createElement(){return {protocol:'https:'}}},location:{protocol:'http:',host:'nas'},
    XMLHttpRequest:Http,FileReader:Reader,setInterval(){}});
  const direct='magnet:?xt=urn:btih:'+hash, link='https://example.test/secret?key=private';
  function run(element,body='',status=200,failure=null,index=1){
    wire={body,status};trace=[];error=failure;notice='';
    element.Tracker='nnmclub.to';
    event({type:'render',element,item:{find:()=>({length:1,hasClass:()=>false,addClass:()=>({append(t){badge=t}})})}});
    const menu=[];event({type:'onlong',element,menu});menu[index].onSelect();
    return trace[trace.length-1];
  }
  for(const alt of [{Link:direct},{Magnet:direct},{magnet:direct},{downloadUrl:encodeURIComponent(direct)}]){
    let [path,d]=run({MagnetUri:link,...alt});assert.equal(path,'/_nas/add');assert.equal(d.uri,direct);
    assert.equal(d.pick,true);assert.equal(trace.length,1);assert.match(badge,/magnet/);
  }
  for(const body of [direct,JSON.stringify({MagnetUri:direct}),JSON.stringify(direct)]){
    let [path,d]=run({Link:link},body);assert.equal(path,'/_nas/add');assert.equal(d.uri,direct);assert.equal(d.pick,true);
    assert.equal(trace[0],'GET');assert.match(badge,/torrent/);
  }
  const nnmLink='http://192.168.10.20:9118/nnmclub/parsemagnet?id=4321&apikey=secret';
  for(const idx of [0,1,2]){
    const [url,d]=run({Link:nnmLink},'',200,null,idx);
    assert.equal(trace.length,1);assert.equal(badge,' · Lampac');
    assert.equal(url,idx===2?'/_nas/nnm-check':'/_nas/add');
    assert.deepEqual(d,idx===2?{topic:'4321'}:{topic:'4321',key:'ln-tv-123',pick:idx===1});
  }
  assert.equal(run({Link:nnmLink,MagnetUri:direct})[1].uri,direct);
  assert.equal(run({Link:nnmLink.replace('4321','4x')},'',403)[1].reason,'http403');
  const binary='d4:infod4:name1:x6:pieces20:01234567890123456789ee';
  assert.equal(run({Link:link},binary)[1].blob,Buffer.from(binary).toString('base64'));
  for(const [body,status,err,code] of [['',403,null,'http403'],['',200,null,'empty'],['<html>'+direct,200,null,'html'],
    ['bad',200,null,'format'],['',0,'onerror','network'],['',0,'ontimeout','timeout'],['{"error":"'+direct+'"}',200,null,'format']]){
    for (const index of [0,1]){
      const [path,d]=run({Link:link},body,status,err,index);assert.equal(path,'/_nas/parser');
      assert.deepEqual(d,{reason:code,pick:index===1,nnm:true});assert.ok(notice);assert.equal(trace.length,2);
    }
  }
  assert.equal(run({hash})[1].reason,'missing');
  console.log('Parser metadata, both menu actions and private diagnostics OK');
}
// Explicit TorrServer is independent of the global Lampa server and credentials.
{
    const origin='http://client.test', base='http://stream.test:8090/ts', queue=[];
    let api,played,failed,box;
    const js=instrument(f.replace('/*NAS_V2_CONFIG*/null',JSON.stringify({server:origin,origins:[origin],torrServerUrl:base})),'L=window.Lampa;expose(prepareOnline);',true);
    class Http{
        open(method,url){this.url=url;this.headers={};}
        setRequestHeader(k,v){this.headers[k]=v;}
        send(body){this.data=JSON.parse(body);queue.push(this);}
        abort(){this.aborted=true;}
        reply(r){this.status=200;this.readyState=4;this.responseText=JSON.stringify(r);this.onload();}
    }
    const native={url(){assert.fail('native settings accessed');}};
    vm.runInNewContext(js,{window:{Lampa:{Torserver:native}},location:{protocol:'http:',host:'client.test'},
        XMLHttpRequest:Http,setTimeout:()=>1,clearTimeout(){},expose:fn=>api=fn});
    const file={id:3,name:'A/01 #1.mkv',size:50},link='magnet:?xt=urn:btih:'+hash;
    function start(){
        box={};played=failed=null;
        api({hash,key:tv,name:'Private title'},file,box,url=>{played=url;box.stop()},msg=>{failed=msg;box.stop()});
        assert.equal(queue.length,1);assert.equal(queue[0].url,'/_nas/online');
        queue.shift().reply({link,proof:'not-forwarded'});
        const x=queue.shift();
        assert.equal(x.url,base+'/torrents');
        assert.deepEqual(x.data,{action:'add',link,save_to_db:false});
        assert.deepEqual(Object.keys(x.headers),['Content-Type']);
        return x;
    }
    assert.equal(queue.length,0);
    start().reply({hash});
    let get=queue.shift();
    assert.equal(get.url,base+'/torrents');assert.deepEqual(get.data,{action:'get',hash});
    const result={hash,file_stats:[{id:12,path:file.name,length:50}]};
    get.reply(result);
    assert.equal(played,base+'/stream/01%20%231.mkv?link='+hash+'&index=12&play');
    start().ontimeout();assert.match(failed,/TORRSERVER_URL/);assert.equal(played,null);
    const late=start();box.stop();assert.ok(late.aborted);late.reply(result);
    assert.equal(played,null);assert.equal(queue.length,0);
    console.log('TorrServer override, no credential forwarding, timeout, cancellation and stream URL OK');
}
// Test the actual server configuration embedded into an independently loaded plugin.
{
    const origin='http://nas.test:9121', other='http://client.test', wire=[], menus={}, seen={};
    const js=f.replace('/*NAS_V2_CONFIG*/null',JSON.stringify({server:origin,origins:[origin,other],preview:true,version:fs.readFileSync('VERSION','utf8').trim(),zidoo:true}));
    let modal,api;
    class Remote {
        open(m,url){this.url=url;wire.push([m,url]);}
        setRequestHeader(){}
        send(){
            this.status=200;
            this.responseText=JSON.stringify(this.url.endsWith('/status')?{version:fs.readFileSync('VERSION','utf8').trim(),zidoo:'idle',interval:10,catalog:'qBittorrent'}:{items:[]});
            this.onload();
        }
    }
    const prefs={ln_device_zidoo_smb:'1'};
    const w={Lampa:{...L,Menu:{addButton(i,t,fn){menus[t]=fn}},Listener:{follow(n,fn){seen[n]=fn}},
        Select:{show(next){modal=next}}},appready:true,jQuery:$mock,
        localStorage:{getItem:k=>prefs[k],setItem:(k,v)=>prefs[k]=v}};
    function boot(win,host){
        vm.runInNewContext(instrument(js,'expose({seasonQueue,seasonGroups,useSmb});'),{window:win,
            document:{addEventListener(){}},location:{protocol:'http:',host},XMLHttpRequest:Remote,setInterval(){},expose(v){api=v}});
    }
    boot({...w,__lampaNAS1:true},'client.test');
    boot({...w,__lampaNAS2:true},'client.test');
    boot({...w},'legacy.test:9118');
    assert.equal(wire.length,0);
    boot(w,'client.test');
    boot(w,'client.test');
    assert.equal(wire.length,1);
    assert.deepEqual(wire[0],['POST',origin+'/_nas/list']);
    assert.equal(seen.torrent,undefined);
    assert.equal(api.useSmb({zidoo:false}),false);
    const group=api.seasonGroups([one])[0], queue=api.seasonQueue(group,group.items[5].best,'Demo');
    assert.equal(queue.items.length,24);
    assert.equal(queue.selected.url,origin+one.files[5].url);
    assert.deepEqual(Object.keys(menus),['Vault']);
    assert.equal(prefs.ln2_device_zidoo_smb,undefined);
    assert.equal(prefs.ln_device_zidoo_smb,'1');
    const url=origin+'/lampa-vault.js', oldUrl=origin+'/lampa-nas.js';
    const entry={url,status:1}, foreign={url:other+'/lampa-vault.js',status:1};
    const legacy={url:oldUrl,status:1,name:'Lampa NAS 2.0'}, saves=[];
    function install(entries){
        const Plugins={get:()=>entries.slice(),save(row){saves.push(row)}};
        boot({...w,__lampaVault:false,__lampaNAS2:false,Lampa:{...w.Lampa,Plugins}},'client.test');
    }
    install([foreign,entry]);
    assert.deepEqual(entry,{url,name:'Lampa Vault',status:1});
    assert.deepEqual(foreign,{url:other+'/lampa-vault.js',status:1});
    install([legacy]);
    assert.deepEqual(legacy,{url:oldUrl,name:'Lampa Vault',status:1});
    entry.name='Мой NAS';
    install([entry]);
    assert.equal(entry.name,'Мой NAS');
    const disabled={url,status:0};
    install([disabled]);
    install([foreign]);
    install([{url,status:1},{url,status:1}]);
    install([{url,status:1},{url:oldUrl,status:1}]);
    assert.deepEqual(disabled,{url,status:0});
    assert.deepEqual(saves,[entry,legacy]);
    console.log('V2 separate extension, allowlist, preview, settings, Xiaomi/Zidoo routes OK');
}
