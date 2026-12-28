// Ordinary Lampa torrents use Timeline, not Vault's per-file /progress queue.
// Android can deliver a result before appready, after Lampa has lost the original
// callback. Keep only the numeric result until the local profile is ready.
var pendingAndroid=[], externalReturn;
// Only handle a native selection we can match to its original rendered card.
// Vault files, arbitrary video URLs and the cloud profile never use this path.
function installInfuse(favorite){
    if(!L.Player || !L.Player.listener || !L.Player.listener.follow || !renderedTorrents ||
       !L.Platform || !L.Platform.is || !L.Platform.is('apple'))return;
    var passing=false;
    L.Player.listener.follow('create',function(event){
        var data=event && event.data, row=data && renderedTorrents.get(data);
        if(passing || !row || !useInfuse(true) || !vaultLocal() || typeof event.abort!=='function' ||
           !data.timeline || data.timeline.profile>0 || data.launch_player || data.quality ||
           data.isonline || data.private || data.is_private || !/^[a-f0-9]{40}$/i.test(data.torrent_hash) ||
           !infuseStream(data.url,data.torrent_hash))return;
        var hash=String(data.timeline.hash);
        if(!/^[1-9]\d{0,13}$/.test(hash))return;
        vaultMatchPlaylist(data,row.movie,row.items);
        var item=recentOnline[hash], viewed=L.Storage.get('file_view','{}')||{};
        if(!item || vaultPointMismatch(viewed[hash],item))return;
        var request={url:data.url.replace('&preload','&play'),hash:data.torrent_hash.toLowerCase(),timeline:hash,item:item};
        var card=takeHistory(data);
        var history=card && favorite('history',card,false,Date.now());
        if(history)request.history=history.value;
        event.abort();
        launchInfuse(request,function(){
            passing=true;
            try{L.Player.play(data);}finally{passing=false;}
        });
    });
}
// Lampa writes file_view before it signals a Timeline update. Undo only the
// matching unconfirmed result, never a later sync or a manual reset.
function undoPreview(hash,road,before,updated){
    var viewed=L.Storage.get('file_view','{}')||{}, current=viewed[hash];
    if(!current || current.profile>0 || (current.updated||0)!==(updated||0) ||
       !samePoint(current,road))return;
    if(before && started(before))viewed[hash]=before;
    else delete viewed[hash];
    applying++;
    try{L.Storage.set('file_view',viewed,true);L.Timeline.read(true);}
    finally{applying--;}
}
function watchAndroidReturn(){
    if(!config || config.syncOrigin!==page || !L.Android || typeof L.Android.timeCall!=='function')return;
    var original=L.Android.timeCall;
    try{
        L.Android.timeCall=function(p){
            var value=original.apply(this,arguments);
            if(p && p.hash){
                if(externalReturn)externalReturn.result(p);
                else if(!installed && pendingAndroid.length<64 && /^\d{1,14}$/.test(p.hash)){
                    pendingAndroid.push({hash:String(p.hash),time:Number(p.time),
                        duration:Number(p.duration),percent:Number(p.percent)});
                }
            }
            return value;
        };
    }catch(e){ /* Read-only platform bridge. The normal Timeline listener remains active. */ }
}
function externalPlayer(stamp,savePoint){
    if(!L.Android || typeof L.Android.openPlayer!=='function')return;
    var slot='lv_external_'+origin, original=L.Android.openPlayer;
    var session, hidden=false, waiting=false;
    function report(event){
        if(vaultLocal())diagnostic('external',{event:event});
    }
    function store(value){
        session=value;
        try{L.Storage.set(slot,value||null,true);}catch(e){}
    }
    function valid(){
        return session && vaultLocal() && session.at>0 && session.at<=stamp()+60000 &&
            stamp()-session.at<12*3600000 && (!session.until || stamp()<session.until) &&
            session.items && typeof session.items==='object';
    }
    function start(data){
        if(session)store(null);
        hidden=waiting=false;
        if(!data || !data.torrent_hash || !vaultLocal())return;
        // A selected file can still be replayed when Lampa has no Timeline.
        vaultOnlineStart(data,true);
        if(!data.timeline){report('unmatched');return;}
        var hash=String(data.timeline.hash);
        if(activePlay && activePlay.byHash && hash in activePlay.byHash)return;
        var rendered=renderedTorrents && renderedTorrents.get(data);
        if(rendered)vaultMatchPlaylist(data,rendered.movie,rendered.items);
        var selected=recentOnline[hash];
        if(!selected){report('unmatched');return;}
        var items=Object.create(null), viewed=L.Storage.get('file_view','{}')||{};
        // Bound storage even for multi-year torrents. Always include the selected file.
        var hashes=[hash], playlist=Array.isArray(data.playlist)?data.playlist:[];
        var first=playlist.findIndex(function(p){return p && p.timeline && String(p.timeline.hash)===hash;});
        for(var i=1;i<playlist.length && hashes.length<64;i++){
            var p=playlist[(first+i)%playlist.length];
            var id=p && p.timeline && String(p.timeline.hash);
            if(id && id!==hash && recentOnline[id])hashes.push(id);
        }
        hashes.forEach(function(id){
            var item=recentOnline[id], old=viewed[id]||{};
            if(!/^[1-9]\d{0,13}$/.test(id) || vaultPointMismatch(old,item))return;
            items[id]={card:item.card,season:item.season,episode:item.episode,
                updated:old.updated||0,before:normalized(old.percent,old.time,old.duration)};
        });
        if(!items[hash]){report('unmatched');return;}
        store({at:stamp(),started:Date.now(),items:items,history:takeHistory(data)});
        waiting=true;
        report('launch');
    }
    function entry(hash){
        if(!valid() || !/^[1-9]\d{0,13}$/.test(hash))return;
        var e=session.items[hash];
        if(!e || !e.before || !/^(movie|tv)_[1-9]\d{0,13}$/.test(e.card))return;
        if(e.card.indexOf('tv_')===0 && (e.season==null || !vaultEpisode(e.season,e.episode)))return;
        if(activePlay && activePlay.byHash && hash in activePlay.byHash)return;
        return e;
    }
    function consumed(hash){
        if(!entry(hash))return;
        var card=session.history;
        delete session.history;
        waiting=false;
        delete session.items[hash];
        // Android can report several episodes in one batch. Do not retain an
        // unfinished playlist for the next unrelated visit to the app.
        session.until=stamp()+60000;
        store(Object.keys(session.items).length?session:null);
        report('result');
        confirmHistory(card);
    }
    function preview(hash,road){
        var item=entry(hash);
        if(!item || !road || vaultPointMismatch(road,item) || !(road.time || road.percent))return false;
        if(!finished(item.before) && wallElapsed(session.started || session.at,session.returnedAt))return false;
        if(!session.returnedAt){
            session.returnedAt=Date.now();
            session.until=stamp()+60000;
            store(session);
        }
        var old=vaultLinkedPoint(item,item.before);
        old.updated=item.updated;
        undoPreview(hash,road,old,item.updated);
        return true;
    }
    function recover(hash,road,silent){
        var item=entry(hash);
        if(!item || !road || road.received || vaultPointMismatch(road,item))return;
        var local=silent?road:(L.Storage.get('file_view','{}')||{})[hash];
        if(vaultPointMismatch(local,item) || local && local.updated && local.updated!==item.updated)return;
        if(!(road.time>0 && road.duration>0 && road.time<=road.duration && road.duration<=604800))return;
        var point=normalized(road.percent,road.time,road.duration);
        if(silent && samePoint(point,item.before) || preview(hash,road))return;
        // The launch date, not the restart date, fences off newer edits on another device.
        if(savePoint(hash,vaultLinkedPoint(item,point),session.at))consumed(hash);
    }
    function result(p){
        // A live timeCall fires state:changed synchronously and consumes its item.
        if(p && entry(p.hash))recover(String(p.hash),p,false);
    }
    function inspect(event){
        if(!valid())return;
        var current=session;
        if(!current.until){
            current.returnedAt=Date.now();
            current.until=stamp()+60000;
            store(current);
        }
        if(event)report(event);
        function scan(){
            if(current!==session || !valid())return;
            var viewed=L.Storage.get('file_view','{}')||{};
            Object.keys(current.items).forEach(function(hash){recover(hash,viewed[hash],true);});
        }
        scan();
        setTimeout(function(){
            if(current!==session || document.hidden || !valid())return;
            scan();
            if(waiting)report('empty');
        },1600);
    }
    try{
        L.Android.openPlayer=function(url,data){
            try{start(data);}catch(e){store(null);}
            return original.apply(this,arguments);
        };
    }catch(e){return;}
    document.addEventListener('visibilitychange',function(){
        if(document.hidden){hidden=!!session;return;}
        if(hidden){hidden=false;inspect('visible');}
    });
    try{session=L.Storage.get(slot,'{}');}catch(e){}
    if(valid()){
        waiting=true;
        report('restart');
        pendingAndroid.forEach(result);
        if(session)inspect();
    }else if(session && session.at)store(null);
    pendingAndroid=[];
    return {result:result,consumed:consumed,entry:entry,preview:preview};
}
