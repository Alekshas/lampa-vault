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
assert.deepEqual(Array.from(vaultTabs),['Смотрю','Скачанные','На потом','Продолжение следует','Просмотрено','Все']);
const watchedTab=vaultTabs.indexOf('Просмотрено'), allTab=vaultTabs.indexOf('Все');
assert.deepEqual(result(0),[removed.key,fresh.key]);
assert.deepEqual(result(1,0,7),[movie.key,fresh.key]);
assert.deepEqual(result(2),[queued.key]);
assert.deepEqual(result(watchedTab),[movie.key]);
assert.equal(result(allTab).length,4);
assert.deepEqual(result(allTab,0,0,true),[movie.key]);
assert.deepEqual(result(1,1,7,true),[movie.key]);
assert.deepEqual(result(0,0,0,true),[]);
assert.deepEqual(result(0,1),[]);
assert.deepEqual(result(1,2),[fresh.key]);
assert.equal(result(allTab,0,1)[0],removed.key);
assert.equal(result(allTab,0,2)[0],removed.key);
assert.equal(result(allTab,0,3)[0],movie.key);
assert.equal(result(allTab,0,5)[0],removed.key);
assert.equal(result(allTab,0,6)[0],movie.key);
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
assert.equal(vaultLabel(movie,watchedTab).text,'12 января 2025');
assert.equal(vaultLabel(removed,2).text,'2023');
assert.equal(vaultLabel(removed,0).mark,'stream');
assert.equal(vaultLabel(removed,0).text,removed.caption);
assert.equal(vaultLabel(queued,allTab).tone,'later');
for(const change of [{rows:[partial]},{rows:[active]},{watching:true},{watched:true}]){
    const imported={...queued,...change};
    const visible=!!change.rows;
    assert.equal(vaultList([imported],2,0,0).length,visible?1:0);
    assert.equal(vaultList([imported],allTab,0,0).length,1);
    assert.equal(vaultLabel(imported,allTab).tone==='later',visible);
    assert.equal(imported.later,true);
}
assert.equal(vaultList([{...queued,archives:removed.archives}],2,0,0).length,1);
notices[fresh.key]={label:'Вышла 12-я серия'};
assert.equal(vaultLabel(fresh,0).tone,'fresh');
assert.equal(vaultLabel(fresh,allTab).mark,'');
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
    ['Продолжить','Файлы','Отложить на потом','Убрать из «Смотрю»','Продолжение следует','Просмотрено','Нравится']);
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
// Eligibility for Later is separate from the user's saved list membership.
function tabsFor(entry){
    return Array.from(vaultTabs).filter((_,tab)=>vaultList([entry],tab,0,0).length);
}
{
    const ready={...active,key:movie.key}, book={book:[7]};
    for(const mark of ['book','wath','scheduled']){
        assert.deepEqual(tabsFor(profile.entry({[mark]:[7]})),['На потом','Все']);
    }
    for(const state of ['downloading','pausedDL','metaDL']){
        assert.deepEqual(tabsFor(profile.entry({},[],[{...dl,state,ready:0}])),['Скачанные','Все']);
    }
    assert.deepEqual(tabsFor(profile.entry({},[],[dl])),['Скачанные','На потом','Все']);
    assert.deepEqual(tabsFor(profile.entry({},[],[ready,ready])),['Скачанные','На потом','Все']);
    assert.deepEqual(tabsFor(profile.entry(book,[],[local])),['Смотрю','Скачанные','Все']);
    assert.deepEqual(tabsFor(profile.entry({...book,viewed:[7]},[],[ready])),['Скачанные','Просмотрено','Все']);
    assert.deepEqual(tabsFor(profile.entry(book,[{...road,percent:90}],[ready])),['Скачанные','Просмотрено','Все']);
    assert.deepEqual(tabsFor(profile.entry(book,[],[ready])),['Скачанные','На потом','Все']);
    assert.deepEqual(book.book,[7]);
    assert.deepEqual(tabsFor(profile.entry({history:[7]})),['Все']);
}
console.log('Later: explicit bookmarks, first playable download, independent progress and watch status OK');
assert.equal(profile.entry({},[road],[local]).quick.id,0);
assert.equal(profile.entry({},[{...road,updated:35}],[local]).quick,undefined);
assert.equal(profile.entry({viewed:[7]},[],[local]).quick,undefined);
assert.equal(profile.entry({look:[7]}).quick,undefined);
const show={card:[{id:7,name:'Series',media_type:'tv'}]};
const seen={...local,key:'ln-tv-7',lastWatched:Date.UTC(2022,4,1),watch:{rev:3},history:{0:{rev:3,percent:100}},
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
    capture(function(rows,plans,view,marks,markedAt,mode,day,details){
        fav=Object.assign({card:[{id:7,name:'Series',media_type:'tv'}]},marks);
        timeline=view||[];
        vaultDates['mark:7:tv']=markedAt;
        calendarDay=day||'';
        seasonHints[key]=plans;
        calendars=Object.create(null);
        Object.keys(details||{}).forEach(function(n){
            calendars[key+':'+n]={data:seasonData(details[n],Number(n))};
        });
        cache=rows.filter(function(r){return !r.archived;});
        archiveRows=rows.filter(function(r){return r.archived;});
        byArchive[key]=archiveRows;
        if(mode==='card')return cardActions(key,rows);
        if(mode==='home')return homeContinuations();
        if(mode)return vaultContinuation(key,rows,mode==='suggest');
        return vaultEntries()[0];
    });
`,true),{window:{},location:{},capture:v=>seasons=v});
const finale={...seen,hash:'final',lastWatched:10};
const premiere={3:{count:11},4:{count:10,last:{number:1,date:'2021-01-19'}}};
const newShow=seasons([finale],premiere);
assert.equal(newShow.caption,'Вышла · С4 · Серия 1');
assert.equal(newShow.quick.action,'search');
assert.equal(newShow.quick.season,4);
assert.equal(newShow.quick.number,1);
assert.equal(vaultLabel(newShow,vaultTabs.indexOf('Продолжение следует')).mark,'search');
assert.equal(vaultLabel(newShow,allTab).text,newShow.caption);
assert.ok(seasons([{...finale,archived:true}],premiere).waiting);
assert.ok(!seasons([finale],{...premiere,3:{}}).watching);
assert.ok(!seasons([finale],{...premiere,3:{count:12}}).watching);
assert.ok(!seasons([finale],{...premiere,4:{count:12,next:{number:1,date:'2099-01-01'}}}).watching);
assert.ok(!seasons([finale],{...premiere,4:{count:12}}).watching);
assert.ok(!seasons([finale],premiere,[],{thrown:[7]}).watching);
assert.ok(!seasons([finale],premiere,[],{viewed:[7]}).watching);
assert.ok(!seasons([finale],premiere,[],{viewed:[7]},Date.UTC(2022,4,1)).watching);
assert.ok(seasons([finale],premiere,[],{viewed:[7]},Date.UTC(2020,4,1)).waiting);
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
// The newer Timeline episode rules out the old premiere. The next undated
// episode is information only, never a playable file or an action button.
const pastPremiere=[{...viewedFinale,season:4,episode:2}];
const undated=fullCard([finale],pastPremiere,'card');
assert.equal(undated.next,undefined);
assert.equal(undated.title,undefined);
assert.equal(fullCard([finale],pastPremiere,'play'),undefined);
assert.deepEqual({...undated.upcoming},{action:'date',date:'',season:4,number:3});
console.log('Confirmed season finales, search, download, local/archived sources and private profile exclusions OK');

// Use the same calendar and drawer decisions for Vault files, retained
// sources and ordinary Timeline views. Neither a release nor a mark edits time.
{
    const before=Date.UTC(2019,6,1), after=Date.UTC(2022,6,1);
    const waiting={continued:[7],book:[7]}, available={3:released};
    const planned={3:{count:12,next:{number:12,date:'2099-03-01'}}};
    const newSeason={3:{count:11},4:{count:10,next:{number:1,date:'2099-04-04'}}};
    const waitingTab=vaultTabs.indexOf('Продолжение следует');
    const waitingList=['Продолжение следует','Все'];
    const waitingWithFile=['Скачанные',...waitingList];
    const announced={3:{count:12,next:{number:12,date:'2025-06-11'}}};
    assert.ok(seasons([finale],announced,[],waiting,before,null,'2025-06-11').waiting);
    const aired=seasons([finale],announced,[],waiting,before,null,'2025-06-12');
    assert.equal(vaultLabel(aired,waitingTab).text,'Вышла · С3 · Серия 12');
    assert.equal(aired.quick.action,'search');
    for(const [rows,view] of [[[finale],[]],[[{...finale,archived:true}],[]],[[],[viewedFinale]]]){
        const upcoming=seasons(rows,planned,view);
        assert.deepEqual(tabsFor(upcoming),upcoming.rows.length?waitingWithFile:waitingList);
        assert.equal(upcoming.quick,undefined);
        assert.equal(vaultLabel(upcoming,waitingTab).mark,'date');
        assert.match(vaultLabel(upcoming,allTab).text,/С3 · Серия 12 · 1 марта/);
        assert.equal(vaultList([upcoming],waitingTab,1,0).length,0);
        assert.equal(vaultList([upcoming],waitingTab,2,0).length,1);
        assert.equal(seasons(rows,planned,view,{},0,'home').length,0);
        assert.match(seasons(rows,newSeason,view).caption,/С4 · Серия 1 · 4 апреля/);
        assert.equal(seasons(rows,{3:{count:11},4:{count:8}},view).caption,'Ожидается сезон 4');
        assert.equal(seasons(rows,{3:{count:11}},view).waiting,false);
        const pending=seasons(rows,{},view,waiting,before);
        assert.equal(pending.caption,'Дата выхода неизвестна');
        for(const [plan,season,number] of [[available,3,12],[premiere,4,1]]){
            const published=seasons(rows,plan,view,waiting,before);
            assert.ok(published.waiting && !published.watching && published.later);
            assert.equal(published.quick.action,'search');
            assert.equal(published.quick.season,season);
            assert.equal(published.quick.number,number);
            assert.equal(seasons(rows,plan,view,waiting,after).waiting,true);
            assert.equal(seasons(rows,plan,view,{},0,'play'),undefined);
        }
        assert.equal(seasons(rows,planned,view,{thrown:[7]}).waiting,false);
        assert.equal(seasons(rows,planned,view,{viewed:[7]}).waiting,false);
    }
    const ready12={key:seen.key,hash:'season3',tracks:[{id:2,name:'S03E12.mkv',ready:true}]};
    const local12={...ready12,watch:{rev:5},lastWatched:after,history:{2:{time:70,percent:15,rev:5}}};
    const saved=structuredClone(local12);
    assert.deepEqual(tabsFor(seasons([local12],{},[],waiting,after+1)),waitingWithFile);
    assert.equal(seasons([local12],{},[],waiting,after+1,'home').length,0);
    const resumed=seasons([local12],{},[],waiting,before);
    assert.deepEqual(tabsFor(resumed),['Смотрю','Скачанные','Все']);
    assert.equal(resumed.quick.poster.text,'С3 · Серия 12 · 01:10');
    assert.equal(seasons([local12],{},[],waiting,before,'home')[0].key,seen.key);
    assert.deepEqual(saved.history,local12.history);
    assert.deepEqual(waiting,{continued:[7],book:[7]});
    const plain={...local12,tracks:[{...local12.tracks[0],name:'12.mkv'}]};
    assert.equal(seasons([plain],{},[],waiting,before).waiting,true);
    // A confirmed Timeline episode may lead to an exact local copy even
    // without a calendar. Do not select an unnumbered or ambiguous file.
    assert.equal(seasons([ready12],{},[viewedFinale]).quick.hash,ready12.hash);
    const ambiguous={...ready12,tracks:plain.tracks};
    const firstSeason=[{...viewedFinale,season:1}];
    assert.equal(seasons([ambiguous],{1:released},firstSeason).quick,undefined);
    assert.equal(seasons([{...ambiguous,tracks:[],extras:ambiguous.tracks}],{1:released},firstSeason).quick,undefined);
    assert.equal(seasons([plain],available,[{...viewedFinale,updated:after+1}]).quick.action,'search');
    assert.equal(fullCard([plain],[{...viewedFinale,updated:after+1}],'play'),undefined);
    const skipped={...ready12,tracks:[],extras:ready12.tracks};
    assert.equal(seasons([skipped],planned,[viewedFinale]).waiting,true);
    assert.equal(seasons([skipped],available,[viewedFinale]).quick.action,'download');
    const laterPoint={...viewedFinale,episode:12,updated:15};
    assert.equal(seasons([],available,[laterPoint,viewedFinale]).quick,undefined);
    assert.equal(seasons([{...finale,lastWatched:after}],planned,[laterPoint]).waiting,false);

    // Older progress on another copy must not mask a newer explicit reset.
    const oldCopy={...season4,hash:'old',history:{1:{rev:1,percent:100}},watch:{rev:1}};
    const resetCopy={...season4,hash:'reset',history:{1:{rev:2,percent:0,time:0}},watch:{rev:0}};
    for(const copies of [[oldCopy,resetCopy],[resetCopy,oldCopy]]){
        const rows=[finale,...copies];
        assert.equal(seasons(rows,premiere).quick?.hash,'reset');
        assert.equal(seasons(rows,newSeason).waiting,true);
    }
}
console.log('Waiting: same-season releases, premieres, manual overrides, home row and mixed sources OK');

// The mark on the whole series covers the local day of the mark, independently
// of the previous finale, which may be missing, unfinished or reset.
{
    const stamp=day=>new Date(2025,0,day,12).getTime();
    const marks={viewed:[7],book:[7]}, since=stamp(10), waiting=vaultTabs.indexOf('Продолжение следует');
    const tracked=(plans,{rows=[],view=[],at=since,mode,day='2025-01-20',details}={})=>
        seasons(rows,plans,view,marks,at,mode,day,details);
    const old={2:{count:10,date:'2024-10-12',last:{number:10,date:'2025-01-10'}}};
    const announced={...old,3:{count:0}};
    const future={...old,3:{count:2,next:{number:1,date:'2025-01-21'}}};
    const ready={2:{count:10,date:'2024-10-12'},3:{count:2,date:'2025-01-16',
        last:{number:1,date:'2025-01-16'},next:{number:2,date:'2025-01-23'}}};
    const waitingTabs=['Продолжение следует','Все'];
    assert.deepEqual(tabsFor(tracked({})),['Просмотрено','Все']);
    assert.deepEqual(tabsFor(tracked({...old,0:{count:1,date:'2025-01-14'}})),['Просмотрено','Все']);
    assert.equal(tracked(announced).caption,'Ожидается сезон 3');
    assert.deepEqual(tabsFor(tracked(future)),waitingTabs);
    assert.match(tracked(future).caption,/С3 · Серия 1 · 21 января/);
    assert.equal(tracked(future,{mode:'card'}).upcoming.season,3);
    assert.equal(tracked(future,{day:'2025-01-21'}).fresh,false);
    assert.equal(tracked(future,{day:'2025-01-22'}).fresh,true);
    assert.equal(tracked(ready,{day:'2025-01-16'}).fresh,true);
    assert.equal(tracked(ready,{mode:'card'}).next.action,'search');
    assert.equal(tracked(ready,{mode:'play'}),undefined);
    assert.equal(tracked(ready,{mode:'home'}).length,0);
    assert.equal(tracked(ready).caption,'Вышла · С3 · Серия 1');
    assert.equal(vaultLabel(tracked(ready),waiting).tone,'fresh');
    assert.equal(tracked(ready,{at:stamp(16)}).airDate,'2025-01-23');
    assert.equal(tracked(ready,{at:stamp(16)}).quick,undefined);
    assert.deepEqual(tabsFor(tracked({...old,3:{next:{number:1,date:'2025-01-10'}}})),['Просмотрено','Все']);
    assert.equal(seasons([],ready,[],{look:[7]},stamp(18)).watching,true);
    assert.equal(seasons([],ready,[],{book:[7]},since).waiting,false);

    const key='ln-tv-7', previous={key,hash:'previous',tracks:[
        {id:0,name:'S02E09.mkv',ready:true},{id:1,name:'S02E10.mkv',ready:true}],
        history:{0:{rev:1,percent:100},1:{rev:2,percent:0,time:0}},watch:{rev:1},lastWatched:stamp(8)};
    const local={key,hash:'third',tracks:[{id:2,name:'S03E01.mkv',ready:true}]};
    const rows=[previous,local], original=structuredClone(rows);
    assert.deepEqual(tabsFor(tracked(ready,{rows})),['Скачанные',...waitingTabs]);
    assert.equal(tracked(ready,{rows}).quick.hash,'third');
    assert.equal(tracked(ready,{rows,mode:'play'}).id,2);
    assert.equal(tracked(ready,{rows,mode:'home'}).length,0);
    assert.deepEqual(rows.map(({slots,...row})=>row),original);
    const replay={...previous,history:{0:{rev:7,time:65,percent:5}},watch:{rev:7},
        playedAt:{0:stamp(19)},lastWatched:stamp(19)};
    const started={...local,history:{2:{rev:3,time:120,percent:20}},watch:{rev:3},
        playedAt:{2:stamp(17)},lastWatched:stamp(17)};
    const manual={...started,playedAt:{},history:{2:{rev:3,percent:100}}};
    const reset={...local,hash:'reset',history:{2:{rev:4,percent:0,time:0}}};
    for(const tasks of [[replay],[manual],[started,reset],[{...started,playedAt:{2:since}}],
        [{...started,tracks:[{id:2,name:'01.mkv',ready:true}]}]]){
        const entry=tracked(ready,{rows:tasks});
        assert.ok(entry.waiting && entry.fresh && !entry.watching);
    }
    const resumed=tracked(ready,{rows:[started,replay]});
    assert.deepEqual(tabsFor(resumed),['Смотрю','Скачанные','Все']);
    assert.equal(resumed.quick.hash,'third');
    assert.equal(resumed.quick.poster.text,'С3 · Серия 1 · 02:00');
    assert.equal(tracked(ready,{rows:[started],mode:'home'})[0].key,key);
    const done={...started,history:{2:{rev:4,percent:95}}};
    assert.equal(tracked(ready,{rows:[done]}).airDate,'2025-01-23');
    const second=tracked(ready,{rows:[done],day:'2025-01-24'});
    assert.ok(second.waiting && second.fresh && !second.watching);
    assert.equal(second.quick.number,2);
    assert.deepEqual(marks,{viewed:[7],book:[7]});

    // A summary may skip several releases. Only an exact episode calendar
    // or a known predecessor can establish the first unwatched number.
    const batch={2:{count:5,date:'2025-01-01',last:{number:5,date:'2025-01-19'}}};
    const details={2:{episodes:[1,10,12,16,19].map((day,i)=>({
        episode_number:i+1,air_date:'2025-01-'+String(day).padStart(2,'0')}))}};
    const sparse=tracked(batch);
    assert.equal(sparse.caption,'Новые серии · С2');
    assert.equal(sparse.quick,undefined);
    assert.equal(tracked(batch,{mode:'card'}).title,undefined);
    const first=tracked(batch,{details});
    assert.equal(first.caption,'Вышла · С2 · Серия 3');
    assert.equal(first.quick.number,3);
    assert.equal(first.airDate,'2025-01-12');
    assert.equal(tracked(batch,{details,at:stamp(19)}).watched,true);
    // A later replay must not displace an episode already being watched.
    const activeEpisode={card:'tv_7',season:2,episode:4,updated:stamp(17),percent:20,time:90};
    const replayFinished={...activeEpisode,episode:3,updated:stamp(18),percent:100};
    for(const view of [[activeEpisode,replayFinished],[replayFinished,activeEpisode]]){
        const current=tracked(batch,{details,view});
        assert.deepEqual(tabsFor(current),['Смотрю','Все']);
        assert.equal(current.caption,'С2 · Серия 4 · 01:30');
        assert.equal(tracked(batch,{details,view,mode:'card'}).watching,true);
    }
    // Finishing E3 after E4 aired means E4 is a regular continuation.
    // If E4 came out later, it belongs to the release list instead.
    assert.ok(tracked(batch,{details,view:[replayFinished]}).watching);
    const weekly=tracked(batch,{details,view:[{...replayFinished,updated:stamp(14)}]});
    assert.ok(weekly.waiting && weekly.fresh);
    assert.equal(weekly.quick.number,4);
    const entries=[tracked(announced),tracked(future),first,tracked(ready),
        tracked({...old,3:{date:'2025-01-26'}})].map((e,i)=>({...e,key:'ln-tv-'+(i+1),added:i+1}));
    assert.deepEqual(vaultList(entries,waiting,0,0).map(e=>e.added),[4,3,2,5,1]);
    assert.deepEqual(vaultList(entries,waiting,0,1).map(e=>e.added),[5,4,3,2,1]);
}
console.log('Viewed series: date cutoff, announcements, first new episode, per-file playback and release sorting OK');

// Local-only Lampa has no server dates. Recreate the extension while retaining
// only Lampa's own storage to exercise the manual override across a restart.
{
    const memory={}, card=show.card[0];
    function reload(){
        let client;
        vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),`
            L={Favorite:{full:function(){return memory.favorite;}},Storage:{
                get:function(key){return memory[key] || {};},set:function(key,v){memory[key]=v;}
            }};
            expose({change:vaultStateChange,entry:function(){return vaultEntries()[0];}});
        `,true),{window:{},location:{},memory,expose:value=>{client=value;}});
        return client;
    }
    memory.favorite={...show,book:[7],continued:[7]};
    const point={...viewedFinale,percent:30,time:70};
    memory.file_view={23:point};
    reload().change({target:'favorite',reason:'update',type:'continued',method:'add',card});
    assert.equal(reload().entry().waiting,true);
    point.updated=Date.now()+1000;
    assert.equal(reload().entry().watching,true);
    assert.deepEqual(memory.favorite,{...show,book:[7],continued:[7]});
}
console.log('Local manual wait across restart and a later playing position OK');

// Verify the actual drawer action, including reapplying a mark that Lampa
// would otherwise toggle off. No profile server supplies the local date.
{
    const memory={favorite:{...show,viewed:[7]}}, changes=[];
    const day=n=>new Date(2025,0,n,12).getTime();
    function open(n){
        let client;
        vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),`
            Date.now=function(){return now;};
            calendarDay=dateKey(now);
            seasonHints['ln-tv-7']=calendarDay<'2025-01-15'?{2:{count:1,last:{number:1,date:'2025-01-02'}}}:
                {3:{count:1,last:{number:1,date:'2025-01-15'}}};
            function edit(type,card,remove){
                changes.push((remove?'-':'+')+type);
                memory.favorite[type]=remove?[]:[card.id];
                vaultStateChange({target:'favorite',reason:'update',type:type,method:remove?'remove':'add',card:card});
            }
            L={Favorite:{full:function(){return memory.favorite;},
                remove:function(type,card){edit(type,card,true);},
                toggle:function(type,card){edit(type,card,(memory.favorite[type]||[]).includes(card.id));}},
                Storage:{get:function(k){return memory[k]||{};},set:function(k,v){memory[k]=v;}}};
            var drawer;
            vaultDrawer=function(o){drawer=o;};
            expose({entry:function(){return vaultEntries()[0];},
                menu:function(){vaultLong({},memory.favorite.card[0],{watching:true});return drawer.rows;}});
        `,true),{window:{},location:{},document:{body:{contains:()=>false}},memory,changes,now:day(n),expose:v=>client=v});
        return client;
    }
    assert.ok(open(10).entry().watched);
    assert.equal(memory['lv_mark_ln-tv-7'].at,day(10));
    const after=open(16);
    assert.ok(after.entry().fresh);
    const menu=after.menu();
    assert.equal(menu[0].title,'Найти серию');
    assert.deepEqual(changes,[]);
    menu.find(row=>row.title==='Просмотрено').run();
    assert.deepEqual(changes,['-viewed','+viewed']);
    assert.equal(memory['lv_mark_ln-tv-7'].at,day(16));
    assert.ok(open(17).entry().watched);
    open(18).menu().find(row=>row.title==='Снять «Просмотрено»').run();
    assert.equal(memory['lv_mark_ln-tv-7'],null);
    assert.equal(open(19).entry().watched,false);
}
console.log('Local undated Viewed mark, reload, drawer renewal and removal OK');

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

// Exercise the rendered text, not just the data returned by vaultLabel.
// Keep native poster and focus nodes alive through repeated in-place updates.
{
    const empty={length:0,first(){return this;},remove(){}};
    class Element {
        constructor(classes=''){
            this[0]=this;this.length=1;
            this.classes=new Set(classes.split(' '));this.attrs={};this.style={};
            this.empty();
        }
        first(){return this;}
        closest(){return this.parent;}
        find(selector){
            for(const child of this.items){
                if(child.classes.has(selector.slice(1)))return child;
                const nested=child.find(selector);
                if(nested.length)return nested;
            }
            return empty;
        }
        querySelector(selector){return this.find(selector)[0];}
        append(child){this.items.push(child);child.parent=this;return this;}
        appendTo(parent){parent.append(this);return this;}
        insertAfter(bar){return this.appendTo(bar.parent);}
        children(){return this.items[0];}
        remove(){this.parent.items.splice(this.parent.items.indexOf(this),1);}
        empty(){this.value='';this.items=[];return this;}
        html(){return this.empty();} // Glyphs have no readable text.
        text(v){
            if(v===undefined)return this.value+this.items.map(child=>child.text()).join('');
            this.empty().value=v;return this;
        }
        toggleClass(name,on){if(on)this.classes.add(name);else this.classes.delete(name);return this;}
        attr(k,v){this.attrs[k]=v;return this;}
        removeAttr(k){delete this.attrs[k];return this;}
        css(k,v){this.style[k]=v;return this;}
    }
    function jq(markup){
        if(typeof markup!=='string')return markup;
        const node=new Element(/class="([^"]+)"/.exec(markup)?.[1]);
        if(markup.includes('><span></span>'))node.append(new Element());
        return node;
    }
    let ui, day=11;
    class Clock extends Date{
        constructor(...args){super(...(args.length?args:[2025,4,day,12]));}
        static now(){return +new Clock();}
    }
    const source=fs.readFileSync('plugin.js','utf8');
    vm.runInNewContext(instrument(source,`
        jq=window.jQuery;
        L={Favorite:{full:function(){return {card:[{id:7,name:'Series',media_type:'tv',vote_average:8.57}],viewed:[7]};}}};
        vaultDates['mark:7:tv']=+new Date(2025,4,10,12);
        seasonHints['ln-tv-7']={1:{count:1,next:{number:1,date:'2025-05-14'}}};
        capture({vaultPaint,vaultHint,cardActions,vaultEntries,bookmark:function(mark,updated){
            var fav={card:[{id:8,title:'Movie'}],book:[8]};
            fav[mark]=[8];
            vaultDates['mark:8:movie']=200;
            L.Favorite.full=function(){return fav;};
            L.Storage={get:function(key){return key==='file_view'?{12:{time:100,percent:10,updated:updated,card:'movie_8'}}:{};}};
        },notice:function(task){
            cache=[task];
            seasonHints[task.key]={3:{last:{number:12,date:'2025-05-14'}}};
            notices[task.key]=noticeFor(task.key);
        }});
    `,true),{window:{jQuery:jq},location:{},Date:Clock,capture:v=>ui=v});
    const card=new Element('card focus'), view=new Element('card__view').appendTo(card);
    const title=new Element('card__title').text('Series').appendTo(card);
    const panel=new Element('full-start__right'), bar=new Element('ln-actions').appendTo(panel);
    card.lvPoster={name:'Series'};
    const paint=(entry,tab)=>ui.vaultPaint(card,entry,vaultTabs.indexOf(tab));
    const track=()=>view.find('.lv-position-track');
    for(const [d,expected,released] of [[11,'С1 · Серия 1 · 14 мая',false],[15,'Вышла · С1 · Серия 1',true]]){
        day=d;
        const entry=ui.vaultEntries()[0];
        for(const tab of ['Продолжение следует','Все']){
            paint(entry,tab);
            assert.equal(view.text(),expected);
            assert.equal(view.find('.lv-position-text').classes.has('lv-news'),released);
            assert.equal(track().length,0);
            assert.equal(title.attrs['data-lv-score'],'8.6');
            assert.equal(title.text(),'Series');
            assert.ok(card.classes.has('lv-rated') && card.classes.has('focus'));
            assert.equal(card.find('.card__view'),view);
        }
        ui.vaultHint(bar,entry.key,[],ui.cardActions(entry.key,[]));
        assert.equal(panel.text(),expected);
        assert.equal(panel.find('.lv-hint').classes.has('lv-fresh'),released);
    }
    const watching={...removed,caption:'С12 · Серия 123 · 1:02:03',progress:{percent:42}};
    paint(watching,'Смотрю');
    assert.equal(view.text(),watching.caption);
    assert.equal(view.find('.lv-clock').text(),' · 1:02:03');
    assert.equal(track().children().style.width,'42%');
    assert.ok(!track().classes.has('lv-loading'));
    const gb=1024**3;
    const download={...movie,rows:[{...partial,size:16*gb,left:8*gb}]};
    paint({...movie,rows:[{...partial,size:16*gb,left:16*gb,progress:0}]},'Скачанные');
    assert.equal(track().children().style.width,'0%');
    paint(download,'Скачанные');
    assert.equal(view.text(),'50% · 8,0\u00a0ГБ');
    assert.ok(track().classes.has('lv-loading'));
    assert.equal(track().children().style.width,'50%');
    const line=view.find('.lv-position-text');
    paint({...download,card:{vote_average:9.6}},'Скачанные');
    assert.equal(title.attrs['data-lv-score'],'9.6');
    assert.equal(view.find('.lv-position-text'),line);
    paint({...movie,rows:[{...active,size:16*gb}]},'Скачанные');
    assert.equal(view.text(),'16,0\u00a0ГБ');
    assert.equal(track().length,0);
    paint({...queued,card:{release_date:'1997-04-04',vote_average:0}},'На потом');
    assert.equal(view.find('.lv-position').length,0);
    assert.equal(card.text(),'Series');
    assert.equal(title.attrs['data-lv-score'],undefined);
    assert.ok(!card.classes.has('lv-rated') && card.classes.has('focus'));

    // A dated continuation with local files is shown on the existing action.
    const planned={3:{count:12,next:{number:12,date:'2099-03-01'}}};
    const next=seasons([finale],planned,[],{},0,'card');
    assert.equal(next.next.action,'date');
    assert.match(next.hint,/^С3 · Серия 12 · 1 марта/);
    // The full page also shows notices for downloads without a Viewed mark.
    const task={...finale,key:'ln-tv-42',history:{}};
    ui.notice(task);
    ui.vaultHint(bar,task.key,[task],{});
    assert.equal(panel.text(),'Вышла · С3 · Серия 12');
    assert.ok(panel.find('.lv-hint').classes.has('lv-fresh'));
    for(const [mark,updated,text] of [['scheduled',100,'На потом'],['scheduled',210,'Смотрю'],['thrown',220,'']]){
        ui.bookmark(mark,updated);
        ui.vaultHint(bar,'ln-movie-8',[],{});
        assert.equal(panel.text(),text);
    }
    assert.match(source,/\.lv-rated \.card__vote\{display:none/);
    assert.match(source,/\.card__title\[data-lv-score\]:after\{content:attr\(data-lv-score\)/);
    assert.match(source,/\.lv-position-text\.lv-news\{color:#99f5c5/);
    assert.match(source,/\.lv-hint\.lv-fresh\{color:#99f5c5/);
}
console.log('Vault poster and full-card captions, ratings, download bars and in-place updates OK');

// Capture the same non-bubbling event that the native Favorites button handles.
for(const [panel,card,readOnly] of [['.full-start__buttons',{id:7,title:'Film'}],
    ['.full-start-new__buttons',{id:7,name:'Series',media_type:'tv'}],
    ['.full-start-new__buttons',{id:8,title:'Preview'},true]]){
    const hooks={}, permit={}, marks=[], activity={movie:card};
    let drawer, focus, native=0;
    const button={closest:selector=>selector==='.button--book'?[button]:[bar]};
    const bar={
        contains:node=>node===button, getAttribute:k=>bar[k],
        addEventListener(type,fn,capture){assert.equal(capture,true);bar[type]=fn;}
    };
    const buttons={0:bar,length:1,first(){return this;},hasClass:()=>false,
        addClass(){return this;},attr(k,v){bar[k]=v;}};
    const body={find(selector){assert.ok(selector.split(',').includes(panel));return buttons;}};
    function enter(target=button,type='hover:enter'){
        let stopped=false;
        bar[type]({type,target,stopImmediatePropagation(){stopped=true;}});
        if(!stopped)native++;
    }
    const app={Activity:{active:()=>activity},Account:{Permit:permit},Menu:{addButton(){}},
        Listener:{follow(k,fn){hooks[k]=fn;}},Utils:{trigger:enter},
        Controller:{enabled:()=>({name:'full'}),collectionFocus(node){focus=node;}},
        Favorite:{full:()=>({card:[card],book:[7]}),toggle:k=>marks.push(k),remove:k=>marks.push('-'+k)}};
    vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),`
        L=app; preview=!!readOnly; jq=function(node){return node;};
        updateButton=refresh=function(){};
        vaultDrawer=capture;
        setup();
    `,true),{app,readOnly,window:{},document:{addEventListener(){},body:bar},location:{},setInterval(){},
        capture:o=>{drawer=o;}});
    hooks.full({type:'complite',body,data:{movie:card}});
    if(readOnly){
        assert.equal(bar['hover:enter'],undefined);
        continue;
    }
    enter({closest:()=>[]});
    permit.sync=true;enter();permit.sync=false;
    activity.movie=card.name?{id:7,title:'Film'}:{id:7,name:'Series'};
    enter();activity.movie=card;
    assert.equal(native,3);
    assert.equal(drawer,undefined);
    enter({closest:()=>[button]});
    drawer.cancel();
    assert.equal(focus,button);
    const action=title=>drawer.rows.find(row=>row.title===title);
    focus=null;
    enter();action('Ещё').run();
    assert.equal(focus,button);
    assert.equal(native,4);
    enter();
    assert.equal(native,4);
    assert.ok(action('Убрать из «На потом»').checked);
    assert.equal(!!action('Продолжение следует'),!!card.name);
    assert.deepEqual(marks,[]);
    action(card.name?'Продолжение следует':'Просмотрено').run();
    assert.deepEqual(marks,[card.name?'continued':'viewed']);
}
const bundle=fs.readFileSync('plugin.js','utf8');
assert.match(bundle,/@media\(max-width:600px\)\{[^@]*?\.lv-drawer\{width:100%\}/);
assert.doesNotMatch(bundle,/@media\(max-aspect-ratio:1\/1\)\{[^@]*?\.lv-drawer\{width:100%\}/);
console.log('Full-card Favorites drawer, native fallback, focus and independent bookmark actions OK');

// A hold may target the artwork. Only the nearest poster can own that event.
{
    const show={id:7,title:'Show',first_air_date:'2025-01-14',source:'tmdb'};
    const marks=[], permit={}, fav={card:[show],look:[7]};
    let hold, drawer, focus, native;
    const app={Account:{Permit:permit},Favorite:{full:()=>fav,toggle:(k,card)=>marks.push([k,card])},
        Controller:{enabled:()=>({name:'content'}),collectionFocus(node){focus=node;}},
        Utils:{trigger(node,type){assert.equal(type,'hover:long');assert.equal(press(node),false);native=node;}}};
    vm.runInNewContext(instrument(bundle,`
        L=app; jq=function(node){return node;};
        vaultDrawer=onDrawer;
        capture(vaultHold);
    `,true),{app,window:{},document:{body:{contains:()=>true}},location:{},onDrawer:o=>{drawer=o;},capture:f=>{hold=f;}});
    function press(target){
        let stopped=false;
        hold({target,type:'hover:long',stopImmediatePropagation(){stopped=true;}});
        return stopped;
    }
    const node=(parentNode,...classes)=>({parentNode,classList:{contains:c=>classes.includes(c)},closest(){return [this];}});
    const poster={...node(null,'card','selector'),card_data:show};
    const art=node(node(poster,'card__view'),'card__img');
    assert.ok(press(art));
    const action=label=>drawer.rows.find(row=>row.title===label);
    assert.ok(action('Убрать из «Смотрю»'));
    drawer.cancel();
    assert.equal(focus,poster);
    action('Ещё').run();
    assert.equal(native,poster);
    assert.ok(press(art));
    action('Продолжение следует').run();
    assert.equal(marks[0][0],'continued');
    assert.equal(marks[0][1].media_type,'tv');
    assert.equal(marks[0][1].name,'Show');
    assert.equal(show.media_type,undefined);
    assert.equal(show.name,undefined);
    for(const card of [{...show,source:'cub'},{id:7,title:'Show',number_of_seasons:1},
        {id:7,title:'Show',seasons:[{season_number:1}]},{id:7,title:'Film',media_type:'movie'}]){
        assert.ok(press({...poster,card_data:card}));
        assert.equal(!!action('Продолжение следует'),card.media_type!=='movie');
        if(card.media_type==='movie')assert.ok(action('Смотрю'));
    }
    drawer=null;
    for(const other of [node(poster,'selector'),{...art,tagName:'BUTTON'},{...art,getAttribute:()=> 'button'},
        node(poster,'card'),{...poster,lvPoster:show},{...poster,lnCardHold:show},
        {...node(null,'card','card--collection'),card_data:show}])assert.equal(press(other),false);
    for(const changes of [{id:0},{gender:1},{lnLocal:true},{source:'external'},{media_type:'person'},
        {media_type:'movie'},{lnGroup:'ln-movie-7'},{first_air_date:'2025-02-31'}])
        assert.equal(press({...poster,card_data:{...show,...changes}}),false);
    permit.sync=true;
    assert.equal(press(art),false);
    assert.equal(drawer,null);
}
console.log('Nested poster holds, TV metadata, native controls, profile isolation and focus OK');

// Existing Timeline data can come from older clients, bypassing the playback clock.
// Both explicit card links and the legacy original-title hash must tolerate previews.
{
    const film={id:7,title:'Film',original_title:'Original Film'};
    let entry;
    vm.runInNewContext(instrument(bundle,`
        capture(function(marks,view,rows){
            cache=rows || [];
            L={Favorite:{full:function(){return Object.assign({card:[film],history:[7]},marks);}},
                Storage:{get:function(k){return k==='file_view'?view:{};}},
                Utils:{hash:function(title){return title===film.original_title?71:0;}}};
            return vaultEntries()[0];
        });
    `,true),{window:{},location:{},film,capture:v=>entry=v});
    for(const linked of [true,false]){
        const point={time:29,duration:5400,percent:1,updated:50};
        if(linked)point.card='movie_7';
        const view={71:point}, before=JSON.stringify(view);
        assert.deepEqual(tabsFor(entry({},view)),['Все'],linked?'linked preview':'legacy preview');
        assert.deepEqual(tabsFor(entry({book:[7]},view)),['На потом','Все']);
        assert.deepEqual(tabsFor(entry({},view,[{...active,key:movie.key}])),['Скачанные','На потом','Все']);
        assert.deepEqual(tabsFor(entry({look:[7]},view)),['Смотрю','Все']);
        assert.deepEqual(tabsFor(entry({viewed:[7]},view)),['Просмотрено','Все']);
        assert.equal(entry({},view,[local]).quick.id,0,'a preview cannot displace an older file position');
        assert.equal(JSON.stringify(view),before);
        assert.equal(entry({},{71:{...point,time:1,percent:0}}).watching,false);
        assert.equal(entry({},{71:{...point,time:28,duration:9000,percent:0}}).watching,false);
        assert.equal(entry({},{71:{...point,time:30}}).watching,true);
        assert.equal(entry({},{71:{...point,time:0,percent:100}}).watched,true);
    }
}
console.log('Short movie previews, Timeline hashes, exact 30-second boundary and manual marks OK');

// Use Lampa's exclusive viewing marks and independent bookmarks. Recreate
// the extension between actions to keep only the profile and file history.
for(const tv of [false,true])for(const downloaded of [false,true]){
    const card=tv?{id:7,name:'Series',media_type:'tv'}:{id:7,title:'Film',media_type:'movie'};
    const favorite={card:[card],history:[7]};
    if(!downloaded)favorite.book=[7];
    const memory={favorite,file_view:{}}, files=[];
    let now=time;
    function save(seconds,at,rev){
        const point={time:seconds,duration:1800,percent:Math.floor(seconds/18)};
        if(downloaded){
            files[0]={...active,key:tv?'ln-tv-7':'ln-movie-7',hash:'copy',
                tracks:[{id:4,name:tv?'S02E03.mkv':'Film.mkv',ready:true}],
                history:{4:{...point,rev}},lastWatched:at,playedAt:{4:at}};
        }else memory.file_view[71]={...point,updated:at,...(tv?{card:'tv_7',season:2,episode:3}:{card:'movie_7'})};
    }
    function load(){
        let client;
        vm.runInNewContext(instrument(bundle,`
            Date.now=clockNow;
            cache=files.slice();
            cache.forEach(function(t){t.watch=summary(t,true);});
            var fav=memory.favorite, marks=['look','viewed','continued','scheduled','thrown'], drawer;
            function edit(type,card,remove){
                fav[type]=remove?[]:[card.id];
                vaultStateChange({target:'favorite',reason:'update',type:type,method:remove?'remove':'add',card:card});
            }
            L={Favorite:{full:function(){return fav;},
                remove:function(type,card){edit(type,card,true);},
                toggle:function(type,card){
                    if(marks.includes(type))marks.forEach(function(old){
                        if(old!==type && (fav[old]||[]).includes(card.id))edit(old,card,true);
                    });
                    edit(type,card,(fav[type]||[]).includes(card.id));
                }},
                Storage:{get:function(k){return memory[k]||{};},set:function(k,v){memory[k]=v;}}};
            vaultDrawer=function(o){drawer=o;};
            expose({entry:function(){return vaultEntries()[0];},change:vaultStateChange,
                menu:function(){vaultLong({},fav.card[0],{watching:vaultEntries()[0].watching});return drawer.rows;}});
        `,true),{window:{},location:{},document:{body:{contains:()=>false}},memory,files,
            clockNow:()=>now,expose:v=>client=v});
        return client;
    }
    const watching=downloaded?['Смотрю','Скачанные','Все']:['Смотрю','Все'];
    const later=downloaded?['Скачанные','На потом','Все']:['На потом','Все'];
    const hidden=downloaded?['Скачанные','Все']:['Все'];
    const defer='Отложить на потом', hide='Убрать из «Смотрю»';
    function check(client,tabs,seconds){
        const entry=client.entry();
        assert.deepEqual(tabsFor(entry),tabs);
        assert.equal(entry.progress.time,seconds);
        if(downloaded){
            assert.equal(entry.rows[0].hash,'copy');
            assert.equal(entry.rows[0].tracks[0].id,4);
        }else assert.deepEqual(favorite.book,[7]);
    }
    function choose(client,title){
        const rows=client.menu(), action=rows.find(r=>r.title===title);
        assert.ok(action,title+' missing from '+rows.map(r=>r.title).join(', '));
        if(title===defer)assert.ok(rows.some(r=>r.title===hide));
        const snapshot=()=>JSON.stringify([memory.file_view,files.map(t=>[t.history,t.playedAt,t.tracks])]);
        const before=snapshot();
        action.run();
        assert.equal(snapshot(),before);
    }
    save(600,now-60000,1);
    let client=load();
    check(client,watching,600);
    choose(client,defer);
    check(client,later,600);
    now+=60000;
    client=load();
    // Opening the card or refreshing history does not prove a new playback.
    client.change({target:'favorite',reason:'update',type:'history',method:'add',card});
    check(client,later,600);
    if(downloaded && tv){
        files[0].history[5]={time:1800,duration:1800,percent:100,rev:2};
        files[0].lastWatched=now;
        // A manual check changes lastWatched, but the file is absent from playedAt.
        assert.deepEqual(tabsFor(load().entry()),later);
        delete files[0].history[5];
    }
    save(665,now,2);
    client=load();
    check(client,watching,665);
    now+=60000;
    choose(client,defer);
    check(client,later,665);
    client=load();
    check(client,later,665);
    choose(client,'Смотрю');
    check(client,watching,665);
    choose(client,hide);
    check(client,hidden,665);
    now+=60000;
    save(730,now,3);
    client=load();
    check(client,hidden,730);
    choose(client,'Смотрю');
    check(client,watching,730);
    if(!tv){
        const stale=client.menu().find(r=>r.title===defer);
        now+=60000;
        save(1800,now,4);
        if(!downloaded)stale.run();
        const done=load();
        assert.ok(done.entry().watched);
        assert.ok(!done.menu().some(row=>row.title===defer || row.title==='Убрать из «На потом»'));
        assert.ok(!(favorite.scheduled||[]).length);
    }
}
console.log('Defer vs hide, reload, automatic and manual resume for movies, episodes, files and Timeline OK');
