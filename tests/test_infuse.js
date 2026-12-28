'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
const instrument=require('./harness');
const source=fs.readFileSync('plugin.js','utf8');
const page='http://test:9118', server='http://test:9121';
const hash='b'.repeat(40), proof='c'.repeat(64), online={session:34,proof};
const callback=server+'/_nas/infuse/'+'d'.repeat(32);
const localUrl=server+'/_nas/play/'+hash+'/7/'+'a'.repeat(64)+'/S01E02%20%26%20HD.mkv';
const stream='http://test:8090/stream/S01E02%20%26%20HD.mkv?link='+hash+'&index=12&play';

function launch({torrent=false,restart=false,replay=false,platform='apple',preview=false,
    syncOrigin=page,player=torrent?'inner':'infuse',player_torrent=torrent?'infuse':'inner'}={}){
    const assigned=[], native=[], lists=[], requests=[];
    const location=new URL(page);
    location.assign=url=>assigned.push(url);
    const fields={player,player_torrent};
    const Lampa={
        Controller:{toggle(){}},Noty:{show(){}},
        Platform:{is:name=>name===platform},
        Storage:{field:key=>fields[key],get(){},set(){}},
        Player:{play:item=>native.push(item),playlist:items=>lists.push(items)},
        Utils:{hash:key=>Number(key.split('/').pop())},
        Timeline:{view:hash=>({hash,profile:0})}
    };
    class Wire{
        open(method,url){assert.equal(method,'POST');this.url=url;}
        setRequestHeader(){}
        send(body){
            if(this.url===server+'/_nas/infuse'){
                requests.push({body:JSON.parse(body),wire:this});
                return;
            }
            assert.equal(this.url,server+'/_nas/playback');
            this.status=200;this.responseText='{"ok":true}';this.onload();
        }
    }
    const config={server,origins:[page],preview,syncOrigin};
    const js=source.replace('/*NAS_V2_CONFIG*/null',JSON.stringify(config));
    let play;
    vm.runInNewContext(instrument(js,'L=window.Lampa; expose(playReady);',true),{
        window:{Lampa,location},location,document:{hidden:false},URL,XMLHttpRequest:Wire,expose:f=>play=f
    });
    const file={id:7,name:'S01E02.mkv'};
    const task={hash,history:{7:{rev:42,time:replay?1200:120,duration:1200,percent:replay?100:10}}};
    const selected={title:'Episode 2',season:1,episode:2,url:torrent?stream:localUrl};
    if(torrent){
        // TorrServer's stream index (12) is not the Vault file id (7).
        selected.torrent_hash=hash;
        play(selected,[selected],'content',task,[file],null,restart,online);
    }else{
        // The selected episode belongs to the second torrent in a mixed playlist.
        const first={hash:'e'.repeat(40),history:{}};
        const items=[{title:'Episode 1',season:1,episode:1,url:server+'/first'},selected];
        play(selected,items,'content',first,[{id:2,name:'S01E01.mkv'},file],[first,task],restart);
    }
    return {assigned,native,lists,requests};
}

for(const opts of [{},{torrent:true},{restart:true},{replay:true}]){
    const {assigned,native,lists,requests}=launch(opts);
    assert.equal(requests.length,1);
    assert.deepEqual(assigned,[]);
    assert.deepEqual(native,[]);
    const {wire,body}=requests[0], url=opts.torrent?stream:localUrl;
    assert.deepEqual(body,{hash,id:7,rev:42,url,restart:!!opts.restart,replay:!!opts.replay,
        ...(opts.torrent?{online}:{})});
    const position=opts.restart || opts.replay?0:137;
    wire.status=200;
    wire.responseText=JSON.stringify({ok:true,callback,position});
    wire.onload();
    assert.equal(assigned.length,1);
    const link=new URL(assigned[0]);
    assert.equal(link.protocol+'//'+link.host+link.pathname,'infuse://x-callback-url/play');
    assert.equal(link.searchParams.get('url'),url);
    assert.equal(link.searchParams.get('position'),String(position));
    assert.equal(link.searchParams.get('x-success'),callback);
    assert.equal(link.searchParams.get('x-error'),callback);
    assert.ok(!assigned[0].includes(proof));
    assert.deepEqual(native,[]);
    assert.deepEqual(lists,[]);
}

for(const opts of [{platform:'android'},{platform:'browser'},{preview:true},{syncOrigin:''},
    {player:'inner',player_torrent:'infuse'},{torrent:true,player:'infuse',player_torrent:'vlc'},
    {failure:true},{failure:true,torrent:true}]){
    const {assigned,native,lists,requests}=launch(opts);
    if(opts.failure){
        assert.equal(requests.length,1);
        assert.deepEqual(native,[]);
        requests[0].wire.onerror();
    }else assert.deepEqual(requests,[]);
    assert.deepEqual(assigned,[]);
    assert.equal(native.length,1);
    assert.equal(native[0].url,opts.torrent?stream:localUrl);
    assert.equal(native[0].timeline.time,120);
    assert.equal(lists.length,1);
    assert.equal(lists[0].length,opts.torrent?1:2);
}
console.log('PASS Infuse launch, selected Vault file, TorrServer mapping, profile isolation and fallback');

function nativeTorrent({cloud=false,foreign=false,duplicate=false,player='infuse',wrongHash=false}={}){
    const assigned=[], requests=[], listeners={};
    let aborted=0;
    const location=new URL(page);
    location.assign=url=>assigned.push(url);
    const movie={id:70,name:'Show',original_name:'Demo',media_type:'tv',source:'tmdb'};
    const data={id:12,torrent_hash:hash,url:stream.replace('&play','&preload'),
        season:1,episode:2,timeline:{hash:wrongHash?89:88,profile:0},path:'S01E02.mkv'};
    const items=[data];
    if(duplicate){
        items.push({...data,id:13,timeline:{...data.timeline}});
        data.playlist=items.map(f=>({url:f.url,timeline:f.timeline}));
    }
    const active={component:'torrents',movie};
    const Lampa={
        Account:{Permit:{sync:cloud}},Activity:{active:()=>active},
        Platform:{is:name=>name==='apple'},Utils:{hash:name=>name==='12Demo'?88:0},
        Storage:{field:key=>key==='player_torrent'?player:'inner',get:()=>({})},
        Player:{listener:{follow:(key,handler)=>listeners[key]=handler}},
        Timeline:{filename:()=> 'file_view'},Noty:{show(){}}
    };
    class Wire{
        open(method,url){assert.equal(method,'POST');assert.equal(url,server+'/_nas/infuse');}
        setRequestHeader(){}
        send(body){
            requests.push(JSON.parse(body));
            this.status=200;
            this.responseText=JSON.stringify({ok:true,callback,position:72});
            this.onload();
        }
    }
    const js=source.replace('/*NAS_V2_CONFIG*/null',JSON.stringify({server,origins:[page],syncOrigin:page}));
    vm.runInNewContext(instrument(js,`
        L=window.Lampa;
        installInfuse(favorite);
        pendingHistory={card:movie,at:Date.now()};
        vaultTorrentEntered({type:'render',element:items[0],items:items,params:{movie:movie}});
    `,true),{window:{Lampa,location},location,document:{hidden:false},URL,XMLHttpRequest:Wire,movie,items,
        favorite:(type,card,remove,at)=>({key:'history:70:tv',value:{name:card.name,source:card.source},at})});
    listeners.create?.({data:foreign?{...data}:data,abort(){aborted++;}});
    return {assigned,requests,aborted};
}
{
    const {assigned,requests,aborted}=nativeTorrent();
    assert.equal(aborted,1);
    assert.equal(requests.length,1);
    const {history,...request}=requests[0];
    assert.deepEqual(request,{hash,url:stream,timeline:'88',item:{card:'tv_70',season:1,episode:2}});
    assert.deepEqual(history,{name:'Show',source:'tmdb'});
    assert.equal(assigned.length,1);
    const link=new URL(assigned[0]);
    assert.equal(link.searchParams.get('url'),stream);
    assert.equal(link.searchParams.get('position'),'72');
    assert.equal(link.searchParams.get('x-success'),callback);
    assert.equal(link.searchParams.get('x-error'),callback);
}
for(const opts of [{cloud:true},{foreign:true},{duplicate:true},{wrongHash:true},{player:'vlc'}]){
    assert.deepEqual(nativeTorrent(opts),{assigned:[],requests:[],aborted:0});
}
console.log('PASS Infuse native torrent selection, unrelated launches, duplicate hashes and CUB isolation');
