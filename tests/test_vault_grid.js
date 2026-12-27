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
const result=(tab,type=0,order=0)=>vaultList(list,tab,type,order).map(v=>v.key);
assert.deepEqual(Array.from(vaultTabs),['Все','Смотрю','Скачанные','Хочу посмотреть','Просмотрено','Нравится']);
assert.equal(result(0).length,4);
assert.deepEqual(result(1),[removed.key,fresh.key]);
assert.deepEqual(result(2,0,7),[movie.key,fresh.key]);
assert.deepEqual(result(3),[queued.key]);
assert.deepEqual(result(4),[movie.key]);
assert.deepEqual(result(5),[movie.key]);
assert.deepEqual(result(1,1),[]);
assert.deepEqual(result(2,2),[fresh.key]);
assert.equal(result(0,0,1)[0],removed.key);
assert.equal(result(0,0,2)[0],removed.key);
assert.equal(result(0,0,3)[0],movie.key);
assert.equal(result(0,0,5)[0],removed.key);
assert.equal(result(0,0,6)[0],movie.key);
assert.equal(vaultDate(time),'12 января 2025');
assert.equal(vaultDate(0),'');
assert.equal(vaultLabel(movie,2).pct,50);
assert.equal(vaultLabel(movie,2).text,'50% · 16,0\u00a0КБ');
assert.equal(vaultLabel(movie,5).text,'12 января 2025');
assert.equal(vaultLabel(removed,1).mark,'stream');
assert.equal(vaultLabel(removed,1).text,removed.caption);
assert.equal(vaultLabel(queued,0).tone,'later');
notices[fresh.key]={label:'Вышла 12-я серия'};
assert.equal(vaultLabel(fresh,1).tone,'fresh');
assert.equal(vaultLabel(fresh,0).mark,'disk');
assert.equal(vaultLabel(fresh,2).text,'8,0\u00a0КБ');
assert.equal(list[0],movie);
console.log('Library tabs, typed keys, filters, sorting, archived sources and transfer labels OK');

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
