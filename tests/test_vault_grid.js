'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const instrument=require('./harness');
let api;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),
    'capture({vaultList,vaultLabel,vaultDate,vaultTabs,notices});',true),{
    window:{}, location:{},capture:v=>api=v
});
const {vaultList,vaultLabel,vaultDate,vaultTabs,notices}=api;
const active={state:'stalledUP',ready:1,total:1,progress:1,size:8192,left:0};
const partial={...active,state:'downloading',progress:.5,size:32768,left:16384};
const time=new Date(2025,0,12,13).getTime();
const base={rows:[],archives:[],added:2,updated:1,lastWatched:0,card:{title:'Без названия'}};
const movie={...base,key:'ln-movie-7',card:{title:'Кино',release_date:'1997-04-04',vote_average:9},
    rows:[partial],liked:true,watched:true,lastWatched:time};
const removed={...base,key:'ln-tv-7',card:{title:'Сериал',first_air_date:'2023-02-02',vote_average:7},
    archives:[{...active,archived:true}],stream:true,caption:'С2 · Серия 4 · 12:08',
    watching:true,lastWatched:time+10,updated:8,added:8};
const fresh={...base,key:'ln-tv-99',card:null,rows:[{...active,name:'Другие файлы'}],watching:true,updated:2};
const queued={...base,key:'ln-movie-3',later:true};
const list=[movie,removed,fresh,queued];
const result=(tab,type=0,order=0,liked=false)=>vaultList(list,tab,type,order,liked).map(v=>v.key);
assert.deepEqual(Array.from(vaultTabs),['Смотрю','Скачанные','На потом','Просмотрено','Все']);
assert.deepEqual(result(0),[removed.key,fresh.key]);
assert.deepEqual(result(1,0,7),[movie.key,fresh.key]);
assert.deepEqual(result(2),[queued.key]);
assert.deepEqual(result(3),[movie.key]);
assert.equal(result(4).length,4);
assert.deepEqual(result(4,0,0,true),[movie.key]);
assert.deepEqual(result(1,1,7,true),[movie.key]);
assert.deepEqual(result(0,0,0,true),[]);
assert.deepEqual(result(0,1),[]);
assert.deepEqual(result(1,2),[fresh.key]);
assert.equal(result(4,0,1)[0],removed.key);
assert.equal(result(4,0,2)[0],removed.key);
assert.equal(result(4,0,3)[0],movie.key);
assert.equal(result(4,0,5)[0],removed.key);
assert.equal(result(4,0,6)[0],movie.key);
assert.equal(vaultDate(time),'12 января 2025');
assert.equal(vaultDate(0),'');
assert.equal(vaultLabel(movie,1).pct,50);
assert.equal(vaultLabel(movie,1).text,'50% · 16,0\u00a0КБ');
{
    const gb=1024**3, done={...active,size:32*gb};
    const dl={...partial,size:80*gb,left:Math.round(78.4*gb),progress:.02};
    const info=(...rows)=>vaultLabel({...movie,rows},1);
    assert.equal(info(done,dl).text,'2% · 33,6\u00a0ГБ');
    assert.equal(info(done,{...dl,progress:0,left:dl.size}).pct,0);
    assert.equal(info(done,dl,{...partial,size:20*gb,left:10*gb}).pct,11);
    for(const state of ['pausedDL','stoppedDL','queuedDL','stalledDL']){
        assert.equal(info({...partial,state},dl,done).pct,2);
        assert.equal(info({...partial,state},done).pct,undefined);
    }
    assert.equal(info({...dl,state:'pausedDL'},{...partial,state:'queuedDL'}).text,'В очереди');
    assert.equal(info(done,dl,{...partial,state:'error'}).text,'Ошибка загрузки');
    assert.equal(info(done,{...done,size:80*gb}).text,'112,0\u00a0ГБ');
}
assert.equal(vaultLabel(movie,3).text,'12 января 2025');
assert.equal(vaultLabel(removed,2).text,'2023');
assert.equal(vaultLabel(removed,0).mark,'stream');
assert.equal(vaultLabel(removed,0).text,removed.caption);
assert.equal(vaultLabel(queued,4).tone,'later');
for(const change of [{rows:[partial]},{rows:[active]},{watching:true},{watched:true}]){
    const imported={...queued,...change};
    assert.equal(vaultList([imported],2,0,0).length,0);
    assert.equal(vaultList([imported],4,0,0).length,1);
    assert.notEqual(vaultLabel(imported,4).tone,'later');
    assert.equal(imported.later,true);
}
assert.equal(vaultList([{...queued,archives:removed.archives}],2,0,0).length,1);
notices[fresh.key]={label:'Вышла 12-я серия'};
assert.equal(vaultLabel(fresh,0).tone,'fresh');
assert.equal(vaultLabel(fresh,4).mark,'');
assert.equal(vaultLabel({...fresh,caption:'Смотрю'},0).text,'');
assert.equal(vaultLabel(fresh,1).text,'8,0\u00a0КБ');
assert.equal(list[0],movie);
console.log('Library tabs, typed keys, filters, sorting, archived sources and transfer labels OK');

// Holding OK opens the drawer. Playing or searching requires a second, explicit choice.
function posterActions(quick){
    let rows;
    const calls=[];
    vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),`
        L={Favorite:{toggle:function(type){record(type);}}};
        vaultEntries=function(){return [{key:'ln-tv-9',watching:true,autoWatching:true,quick:quick}];};
        fileMatches=function(){return [{}];};
        vaultDrawer=function(o){capture(o.rows);};
        openSeasons=function(key,where,resume,remembered,startTasks,picker,restart,suggestion){
            record(suggestion || [key,where,resume.id,resume.quick]);
        };
        findRelease=function(key){record(key);};
        vaultLong({}, {id:9,lnGroup:'ln-tv-9',name:'Series'}, {watching:true,where:'content'});
    `,true),{window:{},location:{},quick,capture:r=>rows=r,record:v=>calls.push(v)});
    assert.deepEqual(calls,[]);
    return {rows,calls};
}
const held=posterActions({hash:'x',id:7,label:'С2 · Серия 5 · 02:30'});
assert.deepEqual(Array.from(held.rows,r=>r.title),
    ['Продолжить','Файлы','Убрать из «Смотрю»','Просмотрено','Нравится']);
held.rows[0].run();
assert.deepEqual(Array.from(held.calls[0]),['ln-tv-9','content',7,true]);
const release=posterActions({action:'search',season:2,number:6});
assert.equal(release.rows[0].title,'Найти серию');
release.rows[0].run();
assert.deepEqual(release.calls,['ln-tv-9']);
const offered={action:'download',season:2,number:6,hash:'abc',id:10,name:'S02E06.mkv'};
const pick=posterActions(offered);
assert.equal(pick.rows[0].title,'Докачать серию');
assert.equal(pick.rows[0].subtitle,'С2 · Серия 6');
pick.rows[0].run();
assert.deepEqual(pick.calls,[offered]);
console.log('Hold opens actions before local playback or episode search');

let home;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    var main={component:'main',activity:{}}, redraws=0, controller='items_line';
    L={Activity:{active:function(){return main;},all:function(){return [main];},replace:function(){redraws++;}},
        Controller:{enabled:function(){return {name:controller};}}};
    idle.lastInput=0;
    capture({homeTransfer, list:function(items){cache=items;return transferKeys(homeTransfers());},
        show:function(){shownDownloads=transferKeys(homeTransfers());},
        tick:function(name){controller=name;refreshHome();return redraws;}});
`,true),{window:{},document:{},location:{},capture:v=>home=v});
for(const state of ['downloading','forcedDL','metaDL','forcedMetaDL','allocating','error','missingFiles'])
    assert.ok(home.homeTransfer({...partial,state}),state);
for(const state of ['pausedDL','stoppedDL','queuedDL','stalledDL','checkingDL','moving','unknown'])
    assert.ok(!home.homeTransfer({...partial,state}),state);
assert.ok(home.homeTransfer({...active,ready:0}));
assert.ok(home.homeTransfer({...active,selectionStuck:true}));
assert.ok(!home.homeTransfer({...partial,pick:true}));
const dl={...partial,key:movie.key};
assert.equal(home.list([active,{...active,key:movie.key}]),'');
home.show();
assert.equal(home.list([active,dl,dl]),movie.key);
assert.equal(home.tick('lv_drawer'),0);
assert.equal(home.tick('items_line'),1);
home.show();
home.list([{...dl,progress:.9}]);
assert.equal(home.tick('items_line'),1);
home.list([{...active,key:movie.key}]);
assert.equal(home.tick('items_line'),2);
console.log('Home downloads appear for active transfers and errors only, without replacing dialogs');

let profile;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    capture({fileCaption, entry:function(marks,view,rows,plan){
        cache=rows||[];
        if(plan)seasonHints['ln-tv-7']={3:plan};
        L={Favorite:{full:function(){return Object.assign({card:[{id:7,title:'Film'}]},marks);}},
            Storage:{get:function(k){return k==='file_view'?view:{};}}};
        return vaultEntries()[0];
    }});
`,true),{window:{},location:{},capture:v=>profile=v});
const road={card:'movie_7',time:127,percent:45,updated:10};
assert.equal(profile.entry({history:[7]}).watching,false);
assert.equal(profile.entry({look:[7]}).watching,true);
assert.equal(profile.entry({continued:[7]}).watching,true);
assert.equal(profile.entry({},[road]).watching,true);
const local={...dl,history:{0:{rev:1,time:295,percent:45}},lastWatched:20,
    watch:{resume:{hash:'file',id:0,rev:1,label:'04:55'}}};
assert.equal(profile.entry({},[road],[local]).quick.id,0);
assert.equal(profile.entry({},[{...road,updated:35}],[local]).quick,undefined);
assert.equal(profile.entry({viewed:[7]},[],[local]).quick,undefined);
assert.equal(profile.entry({look:[7]}).quick,undefined);
const show={card:[{id:7,name:'Series',media_type:'tv'}]};
const seen={...local,key:'ln-tv-7',watch:{rev:3},history:{0:{rev:3,percent:100}},
    tracks:[{id:0,name:'S03E11.mkv',ready:true}]};
const released={last:{number:12,date:'2020-03-01'}};
const missing=profile.entry(show,[],[seen],released);
assert.ok(missing.watching);
assert.equal(missing.quick.action,'search');
assert.equal(vaultLabel(missing,0).mark,'search');
assert.equal(missing.caption,'С3 · Найти серию 12');
assert.ok(!profile.entry(show,[],[seen],{next:{number:12,date:'2099-03-01'}}).watching);
assert.ok(!profile.entry(show,[],[seen],{}).watching);
const more={...seen,extras:[{id:1,name:'S03E12.mkv'}]};
const choice=profile.entry(show,[],[more],released);
assert.ok(choice.watching);
assert.equal(choice.quick.action,'download');
assert.equal(choice.quick.id,1);
assert.equal(vaultLabel(choice,0).mark,'download');
assert.equal(choice.caption,'С3 · Докачать серию 12');
assert.ok(!profile.entry(show,[],[more],{next:{number:12,date:'2099-03-01'}}).watching);
assert.ok(!profile.entry(show,[],[{...seen,history:{}}],released).watching);
assert.equal(profile.entry(show,[],[{...seen,tracks:seen.tracks.concat({id:1,name:'S03E12.mkv',ready:true})}],released).quick.id,1);
assert.equal(profile.entry({thrown:[7]},[road]).watching,false);
assert.equal(profile.entry({viewed:[7]},[road]).watching,false);
assert.equal(profile.entry({},[{...road,percent:100}]).watched,true);
assert.equal(profile.entry({},[road],[{...dl,history:{0:{rev:1,time:295,percent:99}},lastWatched:20}]).watching,false);
assert.equal(profile.fileCaption({name:'Диск/След.3589.mkv'}),'Файл 3589');
assert.equal(profile.fileCaption({name:'2026.mp4'}),'2026');
assert.equal(profile.fileCaption({name:'TV.1080.mkv'}),'TV.1080');
console.log('Continue, explicit marks, finished movies, history and file numbers OK');

// The next season is only a recommendation. No click, playback or
// download should result from receiving catalogue data on its own.
let seasons;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    customServer='http://torrserver.invalid';
    var key='ln-tv-7', fav, timeline;
    L={Favorite:{full:function(){return fav;}},Storage:{get:function(k){return k==='file_view'?timeline:{};}}};
    capture(function(rows,plans,view,marks,markedAt,mode){
        fav=Object.assign({card:[{id:7,name:'Series',media_type:'tv'}]},marks);
        timeline=view||[];
        vaultDates['mark:7:tv']=markedAt;
        seasonHints[key]=plans;
        cache=rows.filter(function(r){return !r.archived;});
        archiveRows=rows.filter(function(r){return r.archived;});
        byArchive[key]=archiveRows;
        if(mode)return vaultContinuation(key,rows,mode==='suggest');
        return vaultEntries()[0];
    });
`,true),{window:{},location:{},capture:v=>seasons=v});
const finale={...seen,hash:'final',lastWatched:10};
const premiere={3:{count:11},4:{count:10,last:{number:1,date:'2021-01-19'}}};
const newShow=seasons([finale],premiere);
assert.equal(newShow.caption,'Новый сезон · С4 Э1');
assert.equal(newShow.quick.action,'search');
assert.equal(newShow.quick.season,4);
assert.equal(newShow.quick.number,1);
assert.equal(vaultLabel(newShow,0).mark,'search');
assert.equal(vaultLabel(newShow,0).position.text,newShow.caption);
assert.ok(seasons([{...finale,archived:true}],premiere).watching);
assert.ok(!seasons([finale],{...premiere,3:{}}).watching);
assert.ok(!seasons([finale],{...premiere,3:{count:12}}).watching);
assert.ok(!seasons([finale],{...premiere,4:{count:12,next:{number:1,date:'2099-01-01'}}}).watching);
assert.ok(!seasons([finale],{...premiere,4:{count:12}}).watching);
assert.ok(!seasons([finale],premiere,[],{thrown:[7]}).watching);
assert.ok(!seasons([finale],premiere,[],{viewed:[7]}).watching);
assert.ok(!seasons([finale],premiere,[],{viewed:[7]},Date.UTC(2022,4,1)).watching);
assert.ok(seasons([finale],premiere,[],{viewed:[7]},Date.UTC(2020,4,1)).watching);
assert.ok(!seasons([{...finale,tracks:[{id:0,name:'S00E11.mkv'}]}],premiere).watching);
const firstEpisode={id:1,name:'S04E01.mkv'};
const season4={hash:'new',key:seen.key,tracks:[{...firstEpisode,ready:true}]};
assert.equal(seasons([finale,season4],premiere).quick.hash,season4.hash);
const archived4={...season4,archived:true,tracks:[{...firstEpisode,online:true}]};
assert.equal(seasons([finale,archived4],premiere).quick.online,true);
assert.equal(seasons([{...finale,extras:[firstEpisode]}],premiere).quick.action,'download');
assert.ok(!seasons([finale,{...season4,history:{1:{percent:100,rev:1}}}],premiere).watching);
assert.ok(!seasons([finale,{...season4,tracks:[{id:1,name:'Unknown.mkv'}]}],premiere).watching);
const viewedFinale={card:'tv_7',season:3,episode:11,percent:100,updated:20};
assert.equal(seasons([],premiere,[viewedFinale]).quick.action,'search');
assert.equal(seasons([season4],premiere,[viewedFinale]).quick.hash,'new');
assert.ok(!seasons([],premiere,[{...viewedFinale,episode:undefined}]).watching);
assert.ok(!seasons([],premiere,[viewedFinale,{...viewedFinale,season:4,episode:1,updated:15}]).watching);
assert.ok(!seasons([finale],premiere,[{...viewedFinale,season:4,episode:1,percent:40}]).quick);
assert.ok(!seasons([],premiere,[viewedFinale],{thrown:[7]}).watching);
const fullCard=(rows,view,mode,marks={})=>seasons(rows,premiere,view,marks,0,mode);
assert.equal(fullCard([],[viewedFinale],'suggest').action,'search');
assert.equal(fullCard([],[viewedFinale],'play'),undefined);
assert.equal(fullCard([season4],[viewedFinale],'play').id,1);
assert.equal(fullCard([finale],[],'suggest',{thrown:[7]}),undefined);
assert.equal(fullCard([finale],[{...viewedFinale,season:4,episode:2}],'suggest'),undefined);
console.log('Confirmed season finales, search, download, local/archived sources and private profile exclusions OK');

let lookup;
const jobs=[];
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    var now=Date.now(), active;
    Date.now=function(){return now;};
    L={Activity:{active:function(){return active;}},Api:{seasons:function(card,ns,done){
        jobs.push({id:card.id,n:ns[0],done:done});
    }}};
    jq=function(){return {each:function(){}};};
    capture({offer:function(id,open){
        active=open?{movie:{id:id,name:'Demo'}}:null;
        return nextSeasonPoint([],1,2,'ln-tv-'+id);
    },tick:function(){now+=3600001;updateCalendars();}});
`,true),{window:{},location:{},jobs,setTimeout(){},clearTimeout(){},capture:v=>lookup=v});
for(let id=1;id<=15;id++)lookup.offer(id);
assert.equal(jobs.length,2);
lookup.offer(15,true);
jobs[0].done({1:{episodes:[{episode_number:1},{episode_number:2}]}});
assert.equal(jobs[2].id,15);
lookup.offer(1);
jobs[1].done({1:{episodes:[{episode_number:2}]}});
lookup.offer(2); // A sparse response does not establish a finale.
for(let i=2;i<jobs.length;i++){
    const job=jobs[i];
    if(job.id===1 && job.n===2)job.done({2:{episodes:[{episode_number:1,air_date:'2020-04-04'}]}});
    else job.done();
}
assert.equal(jobs.length,14); // 12 background titles, one explicit card, one second season.
assert.equal(lookup.offer(1).action,'search');
assert.equal(lookup.offer(2),undefined);
for(let id=1;id<=15;id++)lookup.offer(id);
assert.equal(jobs.length,14);
lookup.tick();
for(let id=1;id<=15;id++)lookup.offer(id);
assert.deepEqual(jobs.slice(14).map(job=>job.id),[13,14]);
console.log('Premiere lookup queue, foreground priority, sparse calendars, cache and next batch OK');

// Observe native playback only when an exact player hash proves ownership.
let events;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    L={Activity:{active:function(){return {movie:{id:45,source:'tmdb',name:'Series',original_title:'Original'}};}},
        Utils:{hash:function(v){return v==='24Original'?71:40;}}};
    capture({vaultOnlineStart,vaultOnlinePoint});
`,true),{window:{},location:{},capture:v=>events=v});
const data={timeline:{hash:71},url:'not-saved',season:2,episode:4}, position={time:120,duration:300,percent:40};
events.vaultOnlineStart(data);
assert.equal(events.vaultOnlinePoint(71,position).card,'tv_45');
assert.equal(events.vaultOnlinePoint(71,position).episode,4);
assert.ok(!JSON.stringify(events.vaultOnlinePoint(71,position)).includes(data.url));
assert.equal(events.vaultOnlinePoint(72,position),position);
events.vaultOnlineStart({...data,episode:5});
assert.equal(events.vaultOnlinePoint(71,position),position);

let resume;
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'), `
    customServer='http://torrserver.invalid';
    capture(function(rows){
        rows.forEach(function(t){t.watch=summary(t,true);});
        return continuation(rows);
    });
`,true),{window:{},location:{},capture:v=>resume=v});
const first={hash:'a',key:'ln-tv-42',archived:true,
    tracks:[{id:0,name:'S01E01.mkv',online:true},{id:1,name:'S01E02.mkv',online:true}],
    history:{0:{rev:1,time:300,percent:20}}};
const second={hash:'b',key:first.key,tracks:[{id:3,name:'S01E01.mkv',ready:true}],
    history:{3:{rev:2,time:1500,percent:100}}};
for(const rows of [[first,second],[second,first]]){
    const target=resume(rows);
    assert.equal(target.number,2);
    assert.equal(target.hash,first.hash);
}
first.history[0]={rev:3,time:75,percent:5};
assert.equal(resume([first,second]).label,'С1 · Серия 1 · 01:15');
second.history[3]={rev:4,time:0,percent:0};
assert.equal(resume([first,second]),undefined);
const other=t=>({...t,tracks:[{...t.tracks[0],name:'Другой файл.mkv'}]});
assert.equal(resume([other(first),other(second)]).hash,first.hash);
const watched={...second,history:{3:{rev:6,percent:100}},tracks:second.tracks.concat(
    {id:5,name:'S01E02.mkv',ready:true})};
watched.history[5]={rev:2,percent:100};
for(const percent of [0,20]){
    const target=resume([watched,{...first,history:{1:{rev:5,time:percent?45:0,percent}}}]);
    assert.equal(target.hash,first.hash);
    assert.equal(target.number,2);
    assert.equal(target.time,percent?45:0);
}
console.log('Latest episode revision wins across releases, including rewatch and reset, without merging unnamed files');

const unlabelled={hash:'u',key:first.key,tracks:[{id:12,name:'Возвращение.mkv',ready:true}],
    history:{12:{rev:1,time:1000,percent:40}}};
const stamp=(name,patch={})=>resume([{...unlabelled,tracks:[{...unlabelled.tracks[0],name}],...patch}]).poster;
assert.equal(stamp('S03E07.mkv').text,'С3 · Серия 7 · 16:40');
assert.equal(stamp('Episode 4.mkv').text,'Серия 4 · 16:40');
assert.equal(stamp('След.3589.mkv').text,'Файл 3589 · 16:40');
assert.equal(stamp('След/3587 - Матч-пойнт.mkv').text,'Файл 3587 · 16:40');
assert.equal(stamp('Возвращение.mkv').text,'16:40');
assert.equal(stamp('S03E07.mkv',{key:'ln-movie-42'}).text,'16:40');
assert.equal(stamp('TV.1080.mkv').text,'16:40');
assert.equal(stamp('1080 - Name.mkv').text,'16:40');
assert.equal(stamp('2025 - Name.mkv').text,'16:40');
const extras=[15,0,1,6,8,2,7,18,19].map(id=>({id,name:'Clip'+id+'.mkv'}));
const full={...unlabelled,extras};
const poster=resume([full]).poster;
assert.equal(poster.text,'Файл 7 · 16:40');
assert.equal(poster.percent,40);
const files=extras.map(f=>({...f,priority:0,video:true})).concat(
    {id:3,name:'Sound.ac3',priority:1,video:false},
    {id:4,name:'Words.srt',priority:1,video:false},
    {...unlabelled.tracks[0],priority:1,url:'/ready',video:true});
assert.equal(resume([{...unlabelled,tracks:undefined,files}]).poster.text,poster.text);
assert.equal(resume([{...full,torrserverArchive:true}]).poster.text,'16:40');
assert.equal(resume([first,{...full,history:{12:{rev:10,time:1000,percent:40}}}]).poster.text,poster.text);
const next=resume([{...second,history:{3:{rev:6,percent:100}}},{...first,
    tracks:[{id:1,name:'S01E02.mkv',online:true}],history:{}}]);
assert.equal(next.poster.text,'С1 · Серия 2');
assert.equal(next.poster.percent,0);
assert.equal(vaultLabel({...removed,quick:{poster}},0).text,poster.text);
assert.equal(vaultLabel({...removed,quick:{poster}},1).position,undefined);
console.log('Poster positions, original video order including skipped items, silent next episode and single-file clock OK');
