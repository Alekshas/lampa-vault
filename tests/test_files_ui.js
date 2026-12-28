'use strict';
const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const instrument=require('./harness');
const events=[], key='ln-tv-42', hash='a'.repeat(40);
let api, metadata;
function endpoint(route,data,done){
    events.push({route,...structuredClone(data)});
    if(route==='add')return done({hash,pick:true,selection:'fixture'});
    if(route==='files')return done(metadata);
    if(route==='discard'||route==='choose'||route==='prefer')return done({ok:true});
    assert.fail('Unexpected endpoint '+route);
}
vm.runInNewContext(instrument(fs.readFileSync('plugin.js','utf8'),`
    L={Activity:{active:function(){return null;}},Controller:{toggle:function(){}},Noty:{show:function(){}}};
    customServer='http://torrserver.invalid';
    call=endpoint;
    refresh=function(){};
    expose({seasonGroups,groupRows,summary,continuation,watchTracks,restoreFile,prepareArchive,seasonQueue,videoQuality,saveSourceChoice});
`,true),{window:{},location:{protocol:'http:',host:'vault.invalid'},endpoint,expose:x=>api=x,setTimeout,clearTimeout});

const file=(id,name)=>({id,name,video:true,priority:1,archived:true,online:true,size:1200,url:'',progress:0});
for(const [path,title,label] of [
    ['Teach.You.S01E02.1080p.NF.mkv','Release 2160p','1080p'],
    ['Series 2160p/S01E02.mkv','Tracker','2160p'],
    ['S01E02.mkv','1920x1080','1080p'],
    ['4K/UHD/S01E02.mkv','','2160p'],
    ['S01E04_Full-HD.mkv','','1080p'],
    ['Episode.2160.mkv','Tracker',''],
    ['S01E02.mkv','1080p + 2160p',''],
    ['2160p/Season 1/S01E02.720p.mkv','','720p']
])assert.equal(api.videoQuality({name:title},file(0,path)),label);
const source={hash,key,name:'Release',state:'archived',archived:true,restorable:true,
    files:[file(0,'S02E03.mkv'),file(1,'S02E04.mkv')],
    history:{0:{rev:1,percent:100,duration:1440},1:{rev:2,percent:51,time:728,duration:1440}}};
// The default season returned by Lampa cannot override manual or explicit numbering.
for (const name of ['Episode 3.mkv','S02E03.mkv']){
    const series={...source,season:2,files:[{...file(0,name),season:1,episode:3}]};
    assert.equal(api.seasonGroups([series])[0].number,2);
}
source.watch=api.summary(source,true);
const point=api.continuation([source]);
assert.equal(point.id,1);
assert.equal(point.online,true);
assert.equal(point.time,728);
const group=api.seasonGroups([source])[0];
assert.equal(group.number,2);
assert.equal(group.ready,0);
assert.equal(api.seasonQueue(group,group.items[1].best,'Demo').items.length,0);
const alternate={...source,hash:'d'.repeat(40),state:'downloading',archived:false,history:{},
    files:[{...source.files[1],archived:false,progress:.4}]};
assert.equal(api.seasonGroups([source,alternate])[0].items[1].best.t,alternate);
alternate.files[0].url='/ready';
assert.equal(api.seasonGroups([alternate,source])[0].items[1].best.t,alternate);

// A restored single episode must not hide the rest of the saved release.
const partial={...source,archived:false,state:'stalledUP',files:[
    {...source.files[0],archived:false,online:false,progress:1,url:'/ready'},
    {...source.files[1],priority:0}, {...file(2,'S02E05.mkv'),archived:false,priority:0}
]};
const mixed=api.seasonGroups([partial])[0];
assert.deepEqual(Array.from(mixed.items,it=>it.episode),[3,4]);
assert.equal(mixed.ready,1);
assert.equal(api.continuation([partial]).time,728);
const catalog={...partial,files:undefined,tracks:[{id:0,name:'S02E03.mkv',ready:true}],extras:partial.files.slice(1)};
assert.equal(api.watchTracks(catalog).length,2);
assert.equal(api.continuation([catalog]).time,728);

// Unnumbered files retain their absolute file identities and independent row boundaries.
const a={...source,files:[file(0,'След.3588.mkv'),file(1,'След.3589.mkv')]};
const b={...source,hash:'b'.repeat(40),history:{},files:[file(0,'След.3590.mkv')]};
const other=api.seasonGroups([a,b])[0];
assert.equal(other.number,-1);
assert.equal(api.continuation([a,b]).hash,a.hash);
const lines=api.groupRows(other,5);
assert.equal(lines[0].end,1);
assert.equal(lines[2].start,2);
assert.equal(api.groupRows(other,1)[1].start,1);
const movie={...a,key:'ln-movie-12',files:[file(1,'Film.mkv')]};
assert.equal(api.summary(movie,true).resume.online,true);

// Neither a private source nor one with a different manifest may auto-play or select anything.
const unavailable={...a,restorable:false,files:a.files.map(f=>({...f,online:false}))};
assert.equal(api.continuation([unavailable]),undefined);
api.restoreFile(unavailable,unavailable.files[0],'content');
assert.equal(events.length,0);
const identity={id:1,name:'S02E04.mkv',size:1200};
const selection={hash,ids:[1],selection:'fixture',restore:identity};
const add={route:'add',archive:hash,key,pick:true,restore:identity};
metadata={hash,key,pick:true,state:'stoppedDL',files:[{...identity,video:true}]};
api.restoreFile(source,source.files[1],'content');
assert.deepEqual(events.splice(0),[add,{route:'files',hash,selection:'fixture'},{route:'choose',...selection}]);
metadata.files[0].name='Different.mkv';
api.restoreFile(source,source.files[1],'content');
assert.deepEqual(events.splice(0).map(e=>e.route),['add','files','discard']);
api.restoreFile(partial,partial.files[1],'content');
assert.deepEqual(events.splice(0),[{route:'choose',...selection,selection:undefined}]);
// Only a TorrServer-only archive may acquire a new local file index.
const torrent={...source,torrserverArchive:true};
metadata.files=[{...identity,id:7,name:'Series/'+identity.name,video:true}];
api.restoreFile(source,source.files[1],'content');
assert.deepEqual(events.splice(0).map(e=>e.route),['add','files','discard']);
api.restoreFile(torrent,torrent.files[1],'content');
assert.deepEqual(events.splice(0),[add,{route:'files',hash,selection:'fixture'},{route:'choose',...selection,ids:[7]}]);
metadata.files.push({...identity,video:true});
api.restoreFile(torrent,torrent.files[1],'content');
assert.deepEqual(events.splice(0).map(e=>e.route),['add','files','discard']);

// Opening the archive picker must never auto-start a download. It can expose
// many more files than the original TorrServer playback captured.
{
    const saved={...source,sourceRev:9,files:[source.files[0]]};
    const request={route:'add',archive:hash,key,pick:true,sourceRev:9};
    metadata={hash,key,state:'stoppedDL',pick:true,fileCount:3,fullSize:2500,files:source.files};
    let completed=0, rejected=0;
    const open=(t,active=true)=>api.prepareArchive(t,()=>active,(row,token)=>{
        assert.equal(row.fullSize,2500);assert.equal(token,'fixture');completed++;
    },()=>rejected++);
    open(saved);
    assert.deepEqual(events.splice(0),[request,{route:'files',hash,selection:'fixture'}]);
    open({...saved,qbtOffline:true});open({...saved,restorable:false});open({...saved,archived:false});
    assert.deepEqual(events,[]);
    open(saved,false);
    assert.deepEqual(events.splice(0).map(e=>e.route),['add','discard']);
    for(const override of [{key:'ln-tv-21'},{pick:false},{hash:b.hash},{fullSize:0}]){
        const valid=metadata;
        metadata={...metadata,...override};
        open(saved);
        assert.deepEqual(events.splice(0).map(e=>e.route),['add','files','discard']);
        metadata=valid;
    }
    assert.equal(completed,1);assert.equal(rejected,7);
}

// Exact file links beat filename inference. Preferences are per episode,
// never a blanket preference for all files in the latest release.
const links={...source,history:{},files:source.files.map((f,i)=>({...f,name:'Clip'+i+'.mkv',
    season:2,episode:3+i,lastUsed:[3,1][i]}))};
const second={...source,hash:'f'.repeat(40),files:source.files.map(f=>({...f,lastUsed:2}))};
const picks=()=>api.seasonGroups([second,links])[0].items.map(it=>it.best.t.hash);
assert.deepEqual(Array.from(picks()),[links.hash,second.hash]);
assert.equal(api.watchTracks(links)[0].episode,3);
assert.equal(api.watchTracks(links)[0].lastUsed,3);
links.files[0].online=false;
assert.equal(picks()[0],second.hash);
assert.equal(api.seasonGroups([second,partial])[0].items[0].best.t,partial);
console.log('Saved sources, partial restore, exact selection, cancellation and grouped file rows OK');

// Keep the translation for this season, but never seek into another encode.
{
    const make=(hash,numbers)=>({hash,key,history:{},files:numbers.map((num,id)=>({
        id,name:'S0'+num+'.mkv',video:true,priority:1,url:'/file/'+hash+'/'+id
    }))});
    const a=make('a',['1E01','1E02','1E03','2E01']), b=make('b',['1E01','1E02','1E03','2E01']);
    const rows=[a,b], best=()=>api.seasonGroups(rows);
    b.history[0]={rev:11,percent:100,time:1372};
    rows.forEach(t=>t.watch=api.summary(t,true));
    assert.equal(api.continuation(rows).hash,b.hash);
    assert.equal(best()[0].items[1].best.t,b);
    assert.equal(best()[1].items[0].best.t,a);
    const g=best()[0], play=api.seasonQueue(g,g.items[1].variants[0],'Demo');
    assert.equal(play.tasks.at(-1),a);
    a.history[1]={rev:9,percent:35,time:495};
    assert.equal(api.continuation(rows).hash,a.hash);
    assert.equal(best()[0].items[1].best.t,a);
    delete a.history[1];
    b.files[1].url='';
    assert.equal(api.continuation(rows).hash,a.hash);
    assert.equal(best()[0].items[1].best.t,a);
    console.log('Season preference, explicit playlist choice, missing variant and exact progress OK');
}

{
    const make=(hash,quality)=>({hash,key,history:{},files:['01E01','01E02','01E03','01E04','02E01'].map((num,id)=>({
        id,name:'S'+num+'.'+quality+'.mkv',size:1200,video:true,priority:1,url:'/file/'+hash+'/'+id
    }))});
    const a=make('a','1080p'), b=make('b','2160p'), c=make('c','2160p');
    a.history[0]={rev:11,percent:100,time:1372};
    b.files[0].priority=0;
    a.files[1].lastUsed=200;
    b.files[1].lastUsed=100;
    const rows=[a,b,c], first=()=>api.seasonGroups(rows)[0];
    rows.forEach(t=>t.watch=api.summary(t,true));
    const choice={key,hash:b.hash,id:1,name:b.files[1].name,size:1200,season:1,quality:'2160p'};
    const before=first();
    assert.equal(before.items[1].best.t,a);
    const manual={...choice,manual:true};
    const play=api.seasonQueue(before,before.items[1].variants[1],'Demo',manual);
    assert.equal(play.tasks.at(-1),b);
    events.length=0;
    api.saveSourceChoice(null);
    assert.equal(events.length,0);
    api.saveSourceChoice(manual);
    assert.deepEqual(events,[{route:'prefer',...choice}]);
    b.preferredSeasons=[{season:1,quality:'2160p'}];
    assert.equal(api.continuation(rows).hash,b.hash);
    assert.equal(first().items[1].best.t,b);
    assert.equal(api.seasonGroups(rows)[1].items[0].best.t,a);
    assert.equal(api.seasonGroups([c,b,a])[0].items[1].best.t,b);
    b.files[1].url='';
    b.files[1].online=true;
    assert.equal(first().items[1].best.t,c);
    c.files[1].priority=0;
    assert.equal(api.continuation(rows).hash,a.hash);
    const fallback=first();
    assert.equal(fallback.items[1].best.t,a);
    assert.equal(api.seasonQueue(fallback,fallback.items[1].best,'Demo').tasks.at(-1),b);
    b.files[1].url='/ready';
    assert.equal(first().items[1].best.t,b);
    a.history[1]={rev:12,percent:22,time:495};
    assert.equal(api.continuation(rows).hash,a.hash);
    assert.equal(first().items[1].best.t,a);
    assert.equal(first().items[2].best.t,b);
    assert.deepEqual(b.history,{});
    console.log('Manual season source, quality fallback, local readiness and isolated timecodes OK');
}
