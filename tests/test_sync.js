const instrument=require('./harness');
// Real plugin and HTTP backend. Stub only the Lampa shell, media catalog and network failures.
const vm=require('node:vm'), assert=require('node:assert/strict');
const owner=require('node:fs').readFileSync('profile-owner.js','utf8');
function profileOwner(){
    const url='http://box:9121', src='http://box:9118/bookmark.js?v=1';
    function run({loaded,status,cloud,ready,legacy}={}){
        let notify,urls=[];
        const L={Account:{Permit:{sync:cloud}},Timeline:{filename:()=>'file_view'},
            Listener:{follow(k,f){notify=f}},Utils:{putScriptAsync(list){urls.push(...list)}},
            Plugins:{get:()=>status==null?[]:[{status,url:url+(legacy?'/lampa-nas.js':'/lampa-vault.js')}]}};
        const window={Lampa:L,appready:ready};
        vm.runInNewContext(owner,{window,document:{currentScript:{src}},location:{hostname:'box'}});
        if(!ready){
            assert.deepEqual(urls,[]);
            if(loaded)window.__lampaVaultProfile=url;
            notify({type:'ready'});
        }
        return urls;
    }
    for(const opts of [{loaded:true},{status:1,ready:true},{status:1,legacy:true}])
        assert.deepEqual(run(opts),[]);
    for(const opts of [{},{status:0,ready:true},{status:1,cloud:true}])
        assert.deepEqual(run(opts),[src+'&lampac_native=1']);
    console.log('PASS single profile writer, both plugin URLs, late load, disabled Vault and CUB');
}
const [server,client]=process.argv.slice(2);
assert.match(server,/^http:\/\/127\.0\.0\.1:\d+$/);
const slot='ln2_home_'+server;
const later=()=>new Promise(resolve=>setTimeout(resolve,35));
const card=id=>({id,title:'Demo '+id,source:'tmdb',url:'private',token:'private'});
// Same numeric string as Lampa.Utils.hash on a season/episode and original title.
const hash=s=>String(Math.abs(s.split('').reduce((n,c)=>(n*31+c.charCodeAt(0))|0,0)));
const empty=()=>({favorite:{card:[],history:[],like:[],book:[],wath:[]},file_view:{}});
function device(source,mem=empty(),opts={}){
    const events={},timers=[],pending=[],dom={},notices=[];
    let tick,api;
    const d={mem,notices,calls:0,requests:[],signals:[],...opts};
    const L={
        Menu:{addButton(){}},Activity:{all:()=>[],active:()=>({movie:d.movie,component:d.component})},Controller:{enabled:()=>({name:'content'})},
        Utils:{hash},Player:{listener:{follow(k,f){events[k]=f}}},
        Listener:{follow(k,fn){events[k]=fn},send(k,e){if(events[k])events[k](e)}},
        Storage:{get(k,def){return mem[k]??(def==='{}'?{}:def)},set(k,v){mem[k]=structuredClone(v)}},
        Favorite:{full:()=>mem.favorite,read(quiet){assert.equal(quiet,true)},add:opts.add},
        Timeline:{filename:()=>'file_view',read(){}},Noty:{show(s){notices.push(s)}},
        Account:{Permit:{sync:!!opts.cloud}}
    };
    if(opts.android)L.Android=d.android={
        openPlayer(url,data){d.beforeOpen=structuredClone(mem['lv_external_'+server]);return 'native'},
        timeCall(p){if(d.onTime)d.onTime(p)}
    };
    class Wire{
        headers={Origin:client};
        open(method,url){this.url=url}
        setRequestHeader(k,v){this.headers[k]=v}
        send(body){
            if(this.url===server+'/_nas/external'){
                const event=JSON.parse(body);
                assert.deepEqual(Object.keys(event),['event']);
                d.signals.push(event.event);
                this.status=200;this.responseText='{"ok":true}';return this.onload();
            }
            if(this.url===server+'/_nas/list'){
                this.status=200;this.responseText='{"items":[]}';return this.onload();
            }
            assert.equal(this.url,server+'/_nas/sync');
            assert.ok(!body.includes('private'));
            d.calls++;
            d.requests.push(JSON.parse(body));
            if(d.offline)return this.onerror();
            pending.push(fetch(this.url,{method:'POST',headers:this.headers,body}).then(async res=>{
                this.status=res.status;this.responseText=await res.text();
                assert.equal(res.headers.get('access-control-allow-origin'),client);
                assert.equal(res.status,200,this.responseText);
                if(d.drop){d.drop=false;return this.ontimeout()}
                if(d.hold){d.hold=false;d.release=()=>this.onload();return}
                this.onload();
            }));
        }
    }
    const document={hidden:false,addEventListener(k,f){(dom[k]??=[]).push(f)},
        createElement(){return {lastElementChild:{},getAttribute(k){return this[k]},setAttribute(k,v){this[k]=v}}}};
    vm.runInNewContext(instrument(source,`
        expose({feedCount,episodeCount,updateLibrary,vaultEntries,vaultInLater,vaultOnlineStart,vaultOnlinePoint,vaultTwinActions,
            calendar(key,show,day){calendarDay=day || dateKey();storeShow(key,seasonInfo(show));}});
    `),{
        window:{Lampa:L,appready:true,jQuery:()=>({each(){}})},location:new URL(client),document,
        Date:class extends Date {static now(){return Date.now()+(d.elapsed||0)}},
        setInterval(fn){tick=fn},setTimeout(fn){timers.push(fn);return 1},XMLHttpRequest:Wire,expose(x){api=x}
    });
    d.drain=async()=>{
        for(let i=0;i<60;i++){
            if(!timers.length && !pending.length)return;
            timers.splice(0).forEach(fn=>fn());
            await Promise.all(pending.splice(0));
        }
        assert.fail('Sync loop did not settle');
    };
    d.poll=()=>{tick();return d.drain()};
    d.watch=(id,time)=>{
        const road={time,duration:1000,percent:time/10,card:'tv_7',episode:id,season:3,updated:Date.now()};
        mem.file_view[id]=road;
        L.Listener.send('state:changed',{target:'timeline',reason:'update',data:{hash:id,road}});
    };
    d.change=(type,id,remove=false,movie=card(id))=>{
        const f=mem.favorite;
        f[type]=(f[type]||[]).filter(n=>n!==id);
        if(!remove){
            if(!f.card.find(c=>c.id===id))f.card.push(movie);
            f[type].unshift(id);
        }
        L.Listener.send('state:changed',{target:'favorite',reason:'update',type,card:movie,method:remove?'remove':'add'});
    };
    d.events=events;
    d.visibility=hidden=>{document.hidden=hidden;dom.visibilitychange.forEach(fn=>fn())};
    d.favorite=L.Favorite;
    d.permit=L.Account.Permit;
    d.api=api;
    d.visible=target=>dom.visible.forEach(fn=>fn({target}));
    return d;
}

function feed(d){
    const {updateLibrary,feedCount,episodeCount}=d.api;
    const task=(hash,names)=>({key:'ln-tv-7',hash,name:'Demo',ready:names.length,
        tracks:names.map((name,id)=>({name:name+'.mkv',id,ready:true}))});
    const a=task('a',['S01E01','S01E02']), b=task('b',['S01E01','S02E02']);
    b.tracks.push({id:3,name:'S01E03.mkv',ready:false});
    updateLibrary({items:[a,b,{...task('c',['S01E04']),pick:true},{key:'ln-movie-7',hash:'d',ready:1}]});
    assert.equal(feedCount('ln-tv-7'),3);
    assert.equal(feedCount('ln-movie-7'),1);
    assert.deepEqual([1,4,11,21,112].map(episodeCount),['1 серия','4 серии','11 серий','21 серия','112 серий']);
    let mark;
    const view={insertBefore(el){mark=el;el.remove=()=>{mark=null}}};
    const element={classList:{contains:s=>s==='card'},card_data:{id:7,name:'Demo'},
        querySelector:s=>s==='.card__view'?view:s==='.ln-disk'?mark:null};
    d.visible(element);
    assert.equal(mark['aria-label'],'Скачано · 3 серии');assert.equal(mark.lastElementChild.textContent,'');
    assert.match(mark.innerHTML,/svg/);
    element.card_data={id:7,title:'Film'};
    d.visible(element);
    assert.equal(mark['aria-label'],'Скачано');
    assert.equal(mark.lastElementChild.textContent,'');
    updateLibrary({items:[]});
    d.visible(element);
    assert.equal(mark,null);
    console.log('PASS feed disk, unique episodes by season, film, draft, unfinished, deletion and plural forms');
}

async function main(){
    profileOwner();
    const source=await (await fetch(server+'/lampa-vault.js')).text();
    const cloud=device(source,empty(),{cloud:true});
    cloud.watch(7,15);await cloud.poll();
    assert.equal(cloud.calls,0);
    feed(cloud);
    const seed=empty();
    for(let i=100;i<330;i++)seed.file_view[i]=i%100;
    seed.favorite.card=[card(22),card(23)];
    seed.favorite.history=[23,22];
    const a=device(source,seed);
    await a.drain();
    const b=device(source);
    await b.drain();
    assert.equal(Object.keys(b.mem.file_view).length,231);
    assert.deepEqual(b.mem.favorite.history,[23,22]);
    assert.ok(!JSON.stringify(b.mem).includes('private'));
    console.log('PASS multiple pages, initial history order, metadata filtering and CUB isolation');
    a.watch(7,790);a.change('book',12);a.change('history',43);
    await later();
    b.watch(7,240);b.watch(8,150);b.change('like',12);
    await Promise.all([a.drain(),b.drain()]);
    await Promise.all([a.poll(),b.poll()]);
    for(const d of [a,b]){
        assert.equal(d.mem.file_view[7].time,240);
        assert.equal(d.mem.file_view[8].time,150);
        assert.equal(d.mem.favorite.history[0],43);
        assert.deepEqual(d.mem.favorite.book,[12]);
        assert.deepEqual(d.mem.favorite.like,[12]);
    }
    for(const d of [a,b]){
        const rows=d.api.vaultEntries();
        const film=rows.find(e=>e.key==='ln-movie-12');
        assert.equal(film.liked,true);
        assert.equal(film.watching,false);
        assert.ok(film.updated>0);
        const recent=rows.find(e=>e.key==='ln-movie-43');
        assert.ok(recent.lastWatched>0);
        assert.equal(recent.watching,false);
    }
    const fromCursor=device(source,structuredClone(b.mem));
    await fromCursor.drain();
    assert.ok(fromCursor.api.vaultEntries().find(e=>e.key==='ln-movie-43').lastWatched>0);
    assert.equal(cloud.api.vaultEntries().length,0);
    console.log('PASS profile dates on existing cursor, bookmarks, local history and cloud boundary');
    a.hold=true;a.watch(7,250);await a.drain();
    await later();
    a.watch(7,400);a.release();await a.drain();await b.poll();
    assert.equal(b.mem.file_view[7].time,400);
    console.log('PASS two viewers, same and different episodes, rewind and edit during response');
    await later();
    a.offline=true;a.watch(7,700);a.watch(8,90);a.change('book',14);
    await a.drain();await a.poll();
    assert.equal(a.notices.length,1);
    assert.equal(Object.keys(a.mem[slot].out).length,3);
    await later();
    b.watch(7,120);b.change('book',12,true);await b.drain();
    const c=device(source,structuredClone(a.mem),{offline:true});
    await c.drain();c.offline=false;await c.poll();await b.poll();
    assert.equal(c.mem.file_view[7].time,120);
    assert.equal(b.mem.file_view[8].time,90);
    assert.deepEqual(c.mem.favorite.book,[14]);
    assert.deepEqual(b.mem.favorite.book,[14]);
    assert.deepEqual(c.mem[slot].out,{});
    const old=empty();
    old.favorite.card=[card(12)];old.favorite.book=[12];
    const fresh=device(source,old);await fresh.drain();
    assert.deepEqual(fresh.mem.favorite.book,[14]);
    assert.deepEqual(fresh.mem.favorite.like,[12]);
    // Simulate a pre-upgrade cursor whose profile was replaced by Lampac.
    const damaged=structuredClone(c.mem);
    delete damaged[slot].restored;
    damaged.favorite=empty().favorite;
    damaged.favorite.card=[card(12)];damaged.favorite.book=[12];
    damaged.file_view={};
    const repair=device(source,damaged,{offline:true});
    await repair.drain();
    assert.ok(!damaged[slot].restored);
    repair.change('wath',709);
    await repair.drain();
    repair.offline=false;
    await repair.poll();
    assert.equal(repair.requests[0].since,0);
    assert.ok(repair.requests.every(r=>!r.seed));
    assert.ok(repair.requests.length>=4);
    assert.deepEqual(damaged.favorite.book,[14]);
    assert.deepEqual(damaged.favorite.wath,[709]);
    assert.deepEqual(damaged.favorite.history,[43,23,22]);
    assert.equal(damaged.file_view[7].time,120);
    assert.equal(damaged[slot].restored,true);
    const reload=device(source,structuredClone(damaged));
    await reload.drain();
    assert.equal(reload.requests.length,1);
    assert.equal(reload.requests[0].since,damaged[slot].cursor);
    assert.deepEqual(reload.mem.favorite,damaged.favorite);
    console.log('PASS stale cursor repair, offline edits, tombstones and incremental reload');
    await later();
    c.drop=true;c.watch(7,314);await c.drain();
    assert.ok(c.mem[slot].out['time:7']);
    await b.poll();assert.equal(b.mem.file_view[7].time,314);
    const rev=b.mem[slot].cursor;
    await c.poll();
    assert.equal(c.mem[slot].cursor,rev);
    assert.deepEqual(c.mem[slot].out,{});
    await later();
    c.watch(7,0);await c.drain();await b.poll();
    assert.equal(b.mem.file_view[7].time,0);
    console.log('PASS outage, offline restart, reconnect, deletion, lost acknowledgement, retry and explicit zero');
    await externalTorrent(source);
    await externalRestart(source);
    await longHistory(source);
    await sameId(source);
    await waitingSync(source);
    await viewedSync(source);
    await deferredSync(source);
}

async function deferredSync(source){
    const film=card(815), key='ln-movie-815', id=hash('Deferred movie');
    const a=device(source), b=device(source);
    await Promise.all([a.drain(),b.drain()]);
    async function watch(d,time){
        await later();
        const road={time,duration:6000,percent:Math.round(time/60),card:'movie_815',updated:Date.now()};
        d.mem.file_view[id]=road;
        d.events['state:changed']({target:'timeline',reason:'update',data:{hash:id,road}});
        await d.drain();
    }
    function check(d,time,waiting){
        const row=d.api.vaultEntries().find(e=>e.key===key);
        assert.ok(row.book);
        assert.equal(row.progress.time,time);
        assert.equal(row.watching,!waiting);
        assert.equal(d.api.vaultInLater(row),waiting);
    }
    a.change('book',film.id);
    await watch(a,600);
    await b.poll();
    check(b,600,false);
    await later();
    b.offline=true;
    b.change('scheduled',film.id);
    await b.drain();
    const restarted=device(source,structuredClone(b.mem),{offline:true});
    await restarted.drain();
    check(restarted,600,true);
    restarted.offline=false;
    await restarted.poll();
    await a.poll();
    check(a,600,true);
    const cold=device(source,structuredClone(a.mem),{offline:true});
    await cold.drain();
    check(cold,600,true);
    await later();
    a.change('history',film.id);
    await a.drain();await restarted.poll();
    check(restarted,600,true);
    // Saving a newer position, even after a rewind, ends the deferral.
    await watch(a,480);
    await restarted.poll();
    for(const d of [a,restarted]){
        check(d,480,false);
        assert.deepEqual(d.mem[slot].out,{});
    }
    // An older reply must not apply its date to a new local deferral.
    const reload=device(source,structuredClone(a.mem),{hold:true});
    await reload.drain();
    await later();
    reload.change('scheduled',film.id);
    reload.release();
    check(reload,480,true);
    await reload.drain();await restarted.poll();
    check(restarted,480,true);
    console.log('PASS deferred movie, offline restart, two devices, rewind and delayed response');
}

async function viewedSync(source){
    const show={id:813,name:'North',media_type:'tv',source:'tmdb'}, key='ln-tv-813';
    const a=device(source), b=device(source);
    await Promise.all([a.drain(),b.drain()]);
    // Send an old mark through the real profile endpoint, before any file,
    // history or episode is known. The catalogue is local to each device.
    a.elapsed=Date.UTC(2001,3,1,12)-Date.now();
    a.change('viewed',show.id,false,show);
    a.elapsed=0;
    a.api.vaultTwinActions.toggle('book',card(show.id));
    await a.drain();await b.poll();
    function check(d,status){
        const rows=d.api.vaultEntries(), tv=rows.find(e=>e.key===key);
        const film=rows.find(e=>e.key==='ln-movie-813');
        assert.ok(d.api.vaultInLater(film) && !film.progress);
        assert.ok(tv.viewed && !tv.continued && !tv.look);
        assert.equal(tv.rows.length+tv.archives.length,0);
        assert.deepEqual(['watched','waiting','watching'].filter(field=>tv[field]),[status]);
        return tv;
    }
    const finale={season_number:2,episode_number:10,air_date:'2001-03-30'};
    const premiere={season_number:3,episode_number:1,air_date:'2001-04-04'};
    const released={last_episode_to_air:premiere};
    for(const d of [a,b]){
        assert.equal(check(d,'watched').progress,undefined);
        d.api.calendar(key,{last_episode_to_air:finale,next_episode_to_air:premiere},premiere.air_date);
        const pending=check(d,'waiting');
        assert.equal(pending.airDate,premiere.air_date);
        assert.equal(pending.quick,undefined);
        d.api.calendar(key,released,premiere.air_date);
        const fresh=check(d,'waiting');
        assert.ok(fresh.fresh);
        assert.deepEqual([fresh.quick.action,fresh.quick.season,fresh.quick.number],['search',3,1]);
        assert.deepEqual(d.mem[slot].out,{},'catalogue changes must not rewrite a shared mark');
    }
    // Reload from an existing cursor. The server must supply the original
    // date even though the initial response contains no new mark event.
    const resumed=device(source,structuredClone(b.mem));
    await resumed.drain();
    resumed.api.calendar(key,released);
    assert.ok(check(resumed,'waiting').fresh);
    async function watch(season,episode){
        const road={card:'tv_813',season,episode,time:90,duration:600,percent:15};
        resumed.events['state:changed']({target:'timeline',reason:'update',
            data:{hash:hash(''+season+episode+show.name),road}});
        await resumed.drain();await a.poll();
    }
    await watch(2,9);
    for(const d of [a,resumed])assert.ok(check(d,'waiting').fresh);
    await watch(3,1);
    for(const d of [a,resumed])assert.equal(check(d,'watching').caption,'С3 · Серия 1 · 01:30');
    await later();
    a.change('viewed',show.id,true,show);
    a.change('viewed',show.id,false,show);
    await a.drain();await resumed.poll();
    for(const d of [a,resumed])assert.equal(check(d,'watched').progress.time,90);
    console.log('PASS synced show mark, premiere without files, replay, Timeline, mark renewal and same-ID film');
}

async function waitingSync(source){
    // A card from the CUB catalogue is still a local bookmark with CUB sync off.
    const show={id:812,name:'Weekend',original_name:'Weekend',media_type:'tv',source:'cub'};
    const a=device(source), b=device(source,empty(),{movie:show});
    await Promise.all([a.drain(),b.drain()]);
    a.change('book',show.id,false,show);
    a.api.vaultTwinActions.toggle('book',card(show.id));
    await a.drain();await b.poll();
    function check(d,expected){
        const rows=d.api.vaultEntries(), tv=rows.find(e=>e.key==='ln-tv-812');
        const film=rows.find(e=>e.key==='ln-movie-812');
        assert.ok(d.api.vaultInLater(film));
        assert.equal(film.progress,undefined);
        assert.ok(d.mem.favorite.book.includes(show.id));
        assert.equal(tv.book,true);
        const tabs={later:d.api.vaultInLater(tv),waiting:tv.waiting,watching:tv.watching,watched:tv.watched};
        assert.deepEqual(Object.keys(tabs).filter(key=>tabs[key]),[expected]);
        return tv;
    }
    check(b,'later');
    a.change('continued',show.id,false,show);
    await a.drain();await b.poll();
    for(const d of [a,b])check(d,'waiting');
    const cloud=device(source,structuredClone(a.mem),{cloud:true});
    cloud.change('book',show.id,true,show);
    await cloud.poll();
    assert.equal(cloud.calls,0);
    assert.equal(cloud.api.vaultEntries().length,0);

    // A launch or a history record alone does not end the wait.
    const id=hash('21'+show.original_name);
    b.events.external({season:2,episode:1,torrent_hash:'b'.repeat(40),timeline:{hash:id}});
    b.change('history',show.id,false,show);
    await b.drain();await a.poll();
    assert.equal(check(a,'waiting').progress,undefined);
    await later();
    b.elapsed=35000;
    b.events['state:changed']({target:'timeline',reason:'update',
        data:{hash:id,road:{time:120,duration:600,percent:20}}});
    await b.drain();await a.poll();
    const reload=device(source,structuredClone(a.mem));
    await reload.drain();
    for(const d of [a,b,reload]){
        const tv=check(d,'watching');
        assert.equal(tv.caption,'С2 · Серия 1 · 02:00');
        assert.equal(tv.continued,true,'a derived transition must not overwrite the shared mark');
    }
    await later();
    a.change('viewed',show.id,false,show);
    await a.drain();await b.poll();
    for(const d of [a,b]){
        const tv=check(d,'watched');
        assert.ok(!tv.continued);
        assert.equal(tv.progress.time,120);
    }
    // An explicit later wait takes priority over that same stored position, even on restart.
    await later();
    a.change('continued',show.id,false,show);
    await a.drain();await b.poll();
    const restarted=device(source,structuredClone(b.mem));
    await restarted.drain();
    for(const d of [a,b,restarted])assert.equal(check(d,'waiting').progress.time,120);
    console.log('PASS local bookmarks, waiting for a series, synced Timeline, separate film and CUB profile');
}

async function sameId(source){
    const show={id:48,title:'Series',media_type:'tv',source:'tmdb'};
    const film=card(48);
    const a=device(source);
    await a.drain();
    a.change('wath',48,false,film);
    await a.drain();
    a.api.vaultTwinActions.toggle('wath',show);
    await a.drain();
    const b=device(source);
    await b.drain();
    function titles(d){
        return Array.from(d.api.vaultEntries()).filter(e=>e.later && e.card.id===48).map(e=>e.key).sort();
    }
    assert.deepEqual(titles(b),['ln-movie-48','ln-tv-48']);
    assert.deepEqual(b.mem.favorite.wath.filter(n=>n===48),[48]);
    const reload=device(source,structuredClone(b.mem));
    await reload.drain();
    assert.deepEqual(titles(reload),titles(b));
    await later();
    reload.api.vaultTwinActions.toggle('wath',show);
    await reload.drain();
    await a.poll();
    assert.deepEqual(titles(a),['ln-movie-48']);
    console.log('PASS distinct movie/TV bookmarks with the same numeric ID, reload and independent removal');
}

async function externalRestart(source){
    const slot='lv_external_'+server, opts={android:true};
    const movie={...card(809),name:'TV',original_title:'Demo season',number_of_seasons:1};
    const files=Array.from({length:80},(_,i)=>({episode:i+1,season:1,torrent_hash:'a'.repeat(40),
        title:'private',url:'private',timeline:{hash:hash('1'+(i+1)+movie.original_title)}}));
    const file=files[75], id=file.timeline.hash, next=files[76].timeline.hash;
    file.playlist=files.map(({timeline,url})=>({timeline,url}));
    function launch(tv){
        tv.events.torrent_file({type:'render',element:file,params:{movie},items:files});
        assert.equal(tv.android.openPlayer('private',file),'native');
        const checkpoint=tv.beforeOpen;
        assert.equal(checkpoint.items[id].episode,76);
        assert.equal(checkpoint.items[next].episode,77);
        assert.ok(Object.keys(checkpoint.items).length<=64);
        assert(!JSON.stringify(checkpoint).includes('private'));
        tv.events.external(file);
        tv.events.torrent_file({type:'onenter',element:file,params:{movie},items:files});
    }
    const point=(time,hash=id)=>({hash,time,duration:1200,percent:time/12});
    let tv=device(source,empty(),opts);
    await tv.drain();launch(tv);
    const idle=structuredClone(tv.mem);
    idle[slot].started-=35000;
    let restarted=device(source,structuredClone(idle),opts);
    await restarted.drain();
    assert.deepEqual(restarted.signals,['restart','empty']);
    assert(!restarted.mem.file_view[id]);
    restarted.android.timeCall(point(60));
    restarted.android.timeCall(point(120));
    await restarted.drain();
    assert.equal(restarted.mem.file_view[id].time,60);
    assert.equal(restarted.mem.file_view[id].episode,76);
    assert.deepEqual(restarted.signals.slice(-2),['result','saved']);
    const fresh=device(source);
    await fresh.drain();
    assert.equal(fresh.mem.file_view[id].card,'tv_809');
    assert.equal(fresh.mem.file_view[id].time,60);
    const expired=structuredClone(idle);
    expired[slot].at-=13*3600000;
    for(const [mem,config] of [[expired,opts],[structuredClone(idle),{...opts,cloud:true}]]){
        const stale=device(source,mem,config);
        stale.android.timeCall(point(132));
        await stale.drain();
        assert(!stale.signals.includes('result'));
    }
    await later();
    tv=device(source,structuredClone(fresh.mem),opts);await tv.drain();launch(tv);
    // Lampa updates an existing road in place, keeping its old sync date.
    tv.mem[slot].started-=35000;
    Object.assign(tv.mem.file_view[id],point(144));
    const silent=device(source,tv.mem,opts);
    await silent.drain();
    assert.equal(silent.mem.file_view[id].time,144);
    assert(silent.signals.includes('saved'));
    await later();launch(silent);
    const lost=structuredClone(silent.mem);
    lost[slot].started-=35000;
    await later();
    // Another device seeks after launch. A late result must not overwrite it.
    const rewind={...point(24),card:'tv_809',season:1,episode:76};
    fresh.events['state:changed']({target:'timeline',reason:'update',data:{hash:id,road:rewind}});
    await fresh.drain();
    const race=device(source,lost,opts);
    race.android.timeCall(point(240));
    await race.drain();await fresh.poll();
    assert.equal(fresh.mem.file_view[id].time,24);
    assert.equal(race.mem.file_view[id].time,24);
    assert(!race.signals.includes('saved'));
    const regular=device(source,empty(),opts);await regular.drain();launch(regular);
    regular.visibility(true);
    regular.elapsed=35000;
    regular.onTime=p=>regular.events['state:changed']({target:'timeline',reason:'update',data:{hash:p.hash,road:p}});
    regular.android.timeCall(point(84,next));regular.visibility(false);
    await regular.drain();
    assert.equal(regular.mem.file_view[next].episode,77);
    assert.equal(regular.requests.flatMap(r=>r.changes).filter(c=>c.key==='time:'+next).length,1);
    assert(regular.signals.includes('visible'));
    assert.equal(regular.api.vaultOnlinePoint(id,{...rewind,card:'tv_810'}),undefined);
    assert.equal(regular.api.vaultOnlinePoint(id,{...rewind,episode:77}),undefined);
    const recorded=[];
    const clip=device(source,empty(),{...opts,movie,component:'torrents',add:(type,card)=>recorded.push([type,card.id])});
    await clip.drain();
    const previous=structuredClone(clip.mem.file_view[id]);
    clip.favorite.add('history',movie,100);
    launch(clip);
    clip.visibility(true);clip.elapsed=15000;
    Object.assign(clip.mem.file_view[id],point(720));
    clip.visibility(false);
    clip.elapsed=39000;
    clip.onTime=p=>clip.events['state:changed']({target:'timeline',reason:'update',data:{hash:p.hash,road:p}});
    clip.android.timeCall(point(720));
    await clip.drain();
    assert.equal(clip.mem.file_view[id].time,previous.time,'a delayed callback must not turn a preview into a watch');
    assert.deepEqual(recorded,[]);
    assert(!clip.requests.some(r=>r.changes.length));
    clip.favorite.add('history',movie,100);
    launch(clip);
    clip.elapsed+=31000;
    clip.android.timeCall(point(580));
    await clip.drain();
    assert.deepEqual(recorded,[['history',movie.id]]);
    assert.equal(clip.mem.file_view[id].time,580);
    const cold=structuredClone(clip.mem);
    launch(clip);
    cold[slot]=structuredClone(clip.mem[slot]);
    cold[slot].started=Date.now()+clip.elapsed-4000;
    Object.assign(cold.file_view[id],point(900));
    const preview=device(source,cold,{...opts,elapsed:clip.elapsed});
    await preview.drain();
    assert.equal(preview.mem.file_view[id].time,580);
    assert(!preview.signals.includes('saved'));
    console.log('PASS ViMu preview, delayed callback, confirmed play and cold restart');
    console.log('PASS Android before launch, restart with and without result, silent local change, duplicate, TTL and newer edit');
}

async function longHistory(source){
    const tv=device(source,empty(),{add(type,item,limit){
        // Like Lampa, publish identical removals for overflow and manual edits.
        assert.equal(this,tv.favorite);
        tv.change(type,item.id);
        if(limit)for(const id of tv.mem.favorite[type].slice(limit))tv.change(type,id,true);
    }});
    await tv.drain();
    for(let id=10001;tv.mem.favorite.history.length<113;id++)tv.change('history',id);
    await tv.drain();
    const prior=tv.mem.favorite.history.slice();
    tv.favorite.add('history',card(20001),100);
    await tv.drain();
    const other=device(source);
    await other.drain();
    assert.deepEqual(other.mem.favorite.history,[20001,...prior]);
    assert(!tv.requests.some(r=>r.changes.some(c=>c.key.startsWith('history:')&&c.value===null)));
    tv.change('history',prior.at(-1),true);
    await tv.drain();await other.poll();
    assert.deepEqual(other.mem.favorite.history,[20001,...prior.slice(0,-1)]);
    const last=prior.at(-1), key='history:'+last;
    const snapshot=await fetch(server+'/_nas/sync',{method:'POST',
        headers:{Origin:client,'X-Lampa-Vault':'1','Content-Type':'application/json'},
        body:JSON.stringify({since:other.mem[slot].cursor-1,changes:[],dates:true})});
    const removedAt=(await snapshot.json()).dates[key];
    assert.ok(removedAt);
    const restore={key,at:0,restoreRemovedAt:removedAt,value:{title:'Recovered',source:'tmdb'}};
    async function recover(changes,status){
        const r=await fetch(server+'/_nas/sync',{method:'POST',
            headers:{Origin:client,'X-Lampa-Vault':'1','Content-Type':'application/json'},
            body:JSON.stringify({since:0,changes})});
        assert.equal(r.status,status);
    }
    await recover([{...restore,key:'wath:'+last}],400);
    await recover([restore,{...restore,key:'history:20001'}],400);
    await recover([restore],200);
    await recover([restore],400);
    await other.poll();
    assert.deepEqual(other.mem.favorite.history,[20001,...prior]);
    const fresh=device(source);
    await fresh.drain();
    assert.deepEqual(fresh.mem.favorite.history,[20001,...prior]);
    assert(!fresh.mem.favorite.card.find(c=>c.id===last).historyTail);
    console.log('PASS conditional history restoration at the tail, atomic conflict and repeat protection');

    // Keep the receiver, extra arguments and return value of other plugins.
    const add=function(type,item,limit,extra){return [this===probe.favorite,limit,extra];};
    const probe=device(source,empty(),{add,cloud:true});
    assert.deepEqual(probe.favorite.add('history',card(1),100,'arg'),[true,100,'arg']);
    probe.permit.sync=false;
    assert.deepEqual(probe.favorite.add('history',card(1),100,'arg'),[true,0,'arg']);
    assert.deepEqual(probe.favorite.add('wath',card(1),100,'arg'),[true,100,'arg']);
    probe.permit.sync=true;
    assert.deepEqual(probe.favorite.add('history',card(1),100,'arg'),[true,100,'arg']);
    const disabled=device(source.replace('"syncOrigin":'+JSON.stringify(client),'"syncOrigin":null'),empty(),{add});
    assert.equal(disabled.favorite.add,add);
    console.log('PASS 113 history entries, torrent launch, manual removal, CUB and disabled sync');
}

async function externalTorrent(source){
    const tv=device(source);
    await tv.drain();
    const movie=tv.movie={...card(801),name:'Series',original_title:'Original',number_of_seasons:12};
    const file=episode=>({season:11,episode,torrent_hash:'a'.repeat(40),
        title:'private',url:'private',timeline:{hash:hash('11:'+episode+'Original')}});
    const now=file(2),next=file(3),other=file(4);
    // Lampa trims the Android playlist, then emits the full torrent_file items.
    now.playlist=[now,next].map(({title,url,timeline})=>({title,url,timeline}));
    tv.change('history',801,false,movie);
    tv.events.external(now);
    tv.elapsed=35000;
    const point={time:120,duration:300,percent:40};
    const linked=f=>tv.api.vaultOnlinePoint(f.timeline.hash,point);
    assert.equal(linked(now).episode,2);
    assert.equal(linked(next),point);
    const entered={type:'onenter',element:now,items:[now,next,other],params:{movie}};
    tv.events.torrent_file({...entered,element:{...now}});
    assert.equal(linked(next),point);
    tv.events.torrent_file(entered);
    assert.equal(linked(other),point);
    assert.equal(linked(next).episode,3);
    const cub=device(source,empty(),{cloud:true,movie});
    cub.events.external(now);cub.events.torrent_file(entered);
    assert.equal(cub.api.vaultOnlinePoint(now.timeline.hash,point),point);
    assert.equal(cub.calls,0);
    await tv.drain();
    assert.equal(tv.mem.file_view[now.timeline.hash],undefined,'no invented point on player launch');
    const returned=(f,road)=>tv.events['state:changed']({target:'timeline',reason:'update',data:{hash:f.timeline.hash,road}});
    returned(now,{time:300,duration:300,percent:100});
    await tv.drain();await later();
    returned(next,point);
    await tv.drain();
    const second=device(source);
    await second.drain();
    const times=second.mem.file_view;
    assert.equal(times[now.timeline.hash].episode,2);
    assert.equal(times[next.timeline.hash].card,'tv_801');
    assert.equal(times[next.timeline.hash].season,11);
    assert.equal(times[next.timeline.hash].time,120);
    const entry=second.api.vaultEntries().find(e=>e.key==='ln-tv-801');
    assert.ok(entry.watching);
    assert.equal(entry.caption,'С11 · Серия 3 · 02:00');
    assert.equal(entry.quick,undefined);
    const duplicate={...now,playlist:[now.playlist[0],now.playlist[0]]};
    tv.events.external(duplicate);
    tv.events.torrent_file({...entered,element:duplicate});
    assert.equal(linked(now),point);
    assert.equal(linked(next),point);
    tv.events.external({...file(2),episode:0});
    assert.equal(linked(now),point);
    tv.events.external({...file(2),episode:9});
    assert.equal(linked(now),point);
    tv.events.external({...file(2),torrent_hash:undefined});
    assert.equal(linked(now),point);
    tv.movie=card(802);
    tv.movie.original_title='Movie';
    const film={timeline:{hash:hash('Movie')},torrent_hash:'b'.repeat(40),episode:0,season:0};
    tv.events.external(film);
    assert.equal(linked(film).card,'movie_802');
    assert.equal(linked(film).episode,undefined);
    console.log('PASS Android external torrent, exact episode identity, playlist return, film and profile sync');
}
main().catch(e=>{console.error(e);process.exitCode=1});
