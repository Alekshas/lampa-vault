'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
const instrument=require('./harness');
const source=fs.readFileSync('plugin.js','utf8');

function device({cloud=false,preview=false,local=true}={}){
    const calls=[], launched=[], memory={};
    let hooks;
    const Lampa={
        Account:{Permit:{sync:cloud}},Activity:{active:()=>({})},Utils:{hash:()=>88},
        Android:{openPlayer(){launched.push(calls.length);return 'player';}},
        Storage:{get(k){return memory[k]},set(k,v){memory[k]=v}}
    };
    class Wire{
        open(method,path){this.path=path}
        setRequestHeader(){}
        send(body){
            if(this.path==='/_nas/source')calls.push(JSON.parse(body));
            this.status=200;this.responseText='{"ok":true}';this.onload();
        }
    }
    vm.runInNewContext(instrument(source,`
        config={syncOrigin:local?page:'elsewhere'};
        preview=disabled;
        L=window.Lampa;
        externalPlayer(Date.now,function(){});
        capture({start:vaultOnlineStart,event:vaultTorrentEntered});
    `,true),{window:{Lampa},location:{protocol:'http:',host:'test'},XMLHttpRequest:Wire,local,
        document:{hidden:true,addEventListener(){}},disabled:preview,capture:h=>hooks=h});
    return {...hooks,android:Lampa.Android,calls,launched,memory};
}
const hash='a'.repeat(40);
const movie={id:70,source:'tmdb',title:'Film',original_title:'Demo'};
const tv={...movie,media_type:'tv',name:'Series',number_of_seasons:3};
const file={torrent_hash:hash.toUpperCase(),path:'folder/film.mkv',length:1290420,id:2,
    title:'private',url:'private',headers:{secret:'private'},timeline:{hash:88}};
const entry=(type,element,card=movie,items=[element])=>({type,element,params:{movie:card},items});
const expected={key:'ln-movie-70',hash,id:2,name:file.path,size:file.length};

const android=device();
for(const type of ['render','onfocus','onlong'])android.event(entry(type,file));
assert.deepEqual(android.calls,[]);
assert.equal(android.android.openPlayer(file.url,file),'player');
assert.deepEqual(android.launched,[1]); // no return callback, no timecode needed
android.start(file,true);
android.event(entry('onenter',file));
assert.deepEqual(android.calls,[expected]);
assert.ok(!JSON.stringify(android.memory).includes('private'));

const web=device();
const items=[1,2].map(n=>({...file,id:n,season:0,episode:n,path:'Show/S00E0'+n+'.mp4'}));
items.forEach(f=>web.event(entry('render',f,tv,items)));
web.start(items[0]);
web.event(entry('onenter',items[0],tv,items));
assert.deepEqual(web.calls,[{...expected,key:'ln-tv-70',name:items[0].path,id:1,season:0,episode:1}]);
web.start(items[1]); // automatic transition in the web player
assert.deepEqual(web.calls[1],{...expected,key:'ln-tv-70',name:items[1].path,season:0,episode:2});
const unknown={...file,timeline:undefined,path:'Show/3588.mkv',episode:0};
const raw=device();
raw.event(entry('render',unknown,tv));
raw.android.openPlayer(unknown.url,unknown);
assert.deepEqual(raw.launched,[1]);
assert.deepEqual(raw.calls,[{...expected,key:'ln-tv-70',name:unknown.path}]);
const fallback=device();
fallback.event(entry('onenter',file));
assert.deepEqual(fallback.calls,[expected]);

const rejected=device();
rejected.start(file,true); // no association with a rendered list
for(const patch of [{path:'http://example.test/movie.mkv'},{path:'../private.mkv'},
    {path:'magnet:?xt=private'},{length:0},{id:-1},{is_private:true},{isonline:true},
    {timeline:{profile:1}},{torrent_hash:'invalid'},{torrent_hash:'b'.repeat(64)}]){
    rejected.event(entry('onenter',{...file,...patch}));
}
for(const bad of [{...movie,id:0},{...movie,source:'foreign'}])rejected.event(entry('onenter',file,bad));
rejected.event(entry('onenter',file,movie,[{...file}]));
rejected.event(entry('onenter',file,movie,[file,{...file}]));
assert.deepEqual(rejected.calls,[]);
for(const opts of [{cloud:true},{preview:true},{local:false}]){
    const disabled=device(opts);
    disabled.event(entry('onenter',file));
    assert.deepEqual(disabled.calls,[]);
}
console.log('PASS selected torrent source before ViMu, web transitions, unnumbered files and profile isolation');

// The native results may render before the first Vault list arrives.
{
    const key='ln-tv-70', magnet='magnet:?xt=urn:btih:'+hash;
    let active={component:'torrents',movie:tv}, api, writes=0;
    const hints=new Set(), calls=[], Lampa={Activity:{active:()=>active},
        Controller:{enabled:()=>({name:'content'}),toggle(){}}};
    function jq(q){
        if(q==='.ln-torrent-hint')return {each(fn){hints.forEach(node=>fn.call(node));}};
        if(!q.startsWith('<span'))return {each(){}};
        let value='', badge;
        const node={get textContent(){return value},set textContent(v){writes++;value=v;}};
        return {0:node,length:1,appendTo(parent){badge=parent;badge.hint=this;hints.add(node);return this;},
            remove(){delete badge.hint;hints.delete(node);}};
    }
    vm.runInNewContext(instrument(source,
        'L=window.Lampa;jq=window.jQuery;openFiles=open;details=more;expose({torrentActions,updateLibrary,torrentHash});',true),
        {window:{Lampa,jQuery:jq},location:{protocol:'http:',host:'test'},expose:a=>api=a,
            open:(...args)=>calls.push(args),more:(...args)=>calls.push(args)});
    const badge={length:1,hasClass(){return !!this.label},addClass(){return this},append(label){this.label=label},
        find(){return this.hint || {length:0}}};
    function render(element={MagnetUri:magnet}){
        api.torrentActions({type:'render',element,item:{find:()=>badge}});
        return badge.hint?.[0].textContent || '';
    }
    function menu(){
        const menu=[{title:'Оригинал'}];
        api.torrentActions({type:'onlong',element:{MagnetUri:magnet},menu});
        return menu;
    }
    const track={id:1,name:'S01E01.mkv',ready:true};
    const live={hash,key,total:1,ready:1,tracks:[track],extras:[{id:2,name:'S01E02.mkv'}]};
    const saved={hash,key,archived:true,torrserverArchive:true,tracks:[{...track,ready:false,lastUsed:10}]};
    const list=(items=[],archives=[])=>api.updateLibrary({items,archives,free:1000});
    assert.equal(render(),'');
    list([live]);
    assert.equal(badge.hint[0].textContent,' · Скачано 1 из 2');
    list([live]);render();
    assert.equal(writes,1);
    assert.equal(hints.size,1);
    assert.equal(api.torrentHash('magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),'00443214c74254b635cf84653a56d7c675be77df');
    assert.equal(render({MagnetUri:encodeURIComponent(magnet.toUpperCase().replace('XT=','xt='))}),' · Скачано 1 из 2');
    assert.equal(render({MagnetUri:'magnet:?xt=urn:btmh:1220&xt=urn%3Abtih%3A'+hash}),' · Скачано 1 из 2');
    for(const uri of [magnet+'&xt=urn:btih:'+hash,magnet+'0',magnet+'&%78t=urn:btih:x',
        'magnet:?dn=?xt=urn:btih:'+hash,'magnet:?xt=%zz','https://example.test/download.torrent']){
        assert.equal(render({hash,MagnetUri:uri}),'');
    }
    const rows=menu();
    assert.deepEqual(rows.map(x=>x.title),['Файлы','Докачать серии','Оригинал']);
    rows[0].onSelect();rows[1].onSelect();
    assert.deepEqual(calls,[[key,'content',true],[hash,'content',key,true]]);
    active={component:'torrents',movie};
    rows[1].onSelect();
    assert.equal(calls.length,2);
    assert.equal(render(),'');
    assert.equal(menu()[0].title,'Скачать на NAS');
    list([{hash,key:'ln-movie-70',total:2,ready:2,moreVideos:true}]);
    assert.equal(render(),' · Скачано 2');
    assert.deepEqual(menu().map(x=>x.title),['Файлы','Докачать файлы','Оригинал']);
    list([live]);
    active={component:'full',movie:tv};assert.equal(render(),'');
    active={component:'torrents',movie:{...tv,media_type:'movie'}};assert.equal(render(),'');
    active={component:'torrents',movie:tv};
    list([{...live,failure:'binding'}]);assert.equal(render(),'');
    list([{...live,pick:true}]);assert.equal(render(),'');
    list([{...live,ready:0,extras:[]}]);assert.equal(render(),' · В Vault');
    assert.deepEqual(menu().map(x=>x.title),['Файлы','Оригинал']);
    list([], [saved]);assert.equal(render(),' · Раздача сохранена');
    list([], [{...saved,history:{8:{rev:1,time:40}}}]);assert.equal(render(),' · Раздача сохранена');
    list([], [{...saved,history:{1:{rev:1,time:40}}}]);assert.equal(render(),' · Вы смотрели');
    assert.deepEqual(menu().map(x=>x.title),['Файлы','Скачать на NAS','Выбрать серии','Оригинал']);
    list();assert.equal(badge.hint[0].textContent,'');
    console.log('PASS exact torrent and card match, live/archive hints, native menu and scoped selection');
}
