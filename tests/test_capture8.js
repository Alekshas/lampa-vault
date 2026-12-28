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
