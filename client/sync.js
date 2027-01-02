// The local profile uses Lampa's own storage. Never write into a CUB profile,
// copy player links, or treat an empty device as a request to clear the NAS.
function homeSync(){
    if(!config || config.syncOrigin!==page || !L.Storage || !L.Favorite ||
       !L.Favorite.full || !L.Favorite.read || !L.Timeline || !L.Timeline.read || !L.Timeline.filename)return;
    var lists=['history','like','book','wath'], marks=['look','viewed','scheduled','continued','thrown'];
    var slot='ln2_home_'+origin, state=L.Storage.get(slot,'{}')||{};
    var busy=false, merging=false, timer, seeds=null, warned=false, cloud=false, redraw=false;
    var datesLoaded=false;
    // Older clients could keep a current cursor after Lampac replaced the
    // local lists. Replay the server once, without re-seeding from that copy.
    var out=state.out || {}, cursor=state.restored && state.typed ? state.cursor || 0 : 0, offset=state.offset || 0;
    // Keep the deferral boundary across a restart without a connection.
    // The next profile response supplies the authoritative server date.
    var deferrals=state.deferrals||{};
    Object.keys(deferrals).forEach(function(key){vaultDates[key]=deferrals[key];});
    function rememberMark(key,value,at){
        if(key.indexOf('mark:')!==0)return;
        if(value && value.mark==='scheduled' && at)deferrals[key]=at;
        else delete deferrals[key];
    }
    vaultTwins=state.twins||Object.create(null);
    vaultTwinActions={toggle:function(type,card){
        var other=vaultTwins[movieKey(card)];
        editTwin(type,card,!!(other && other[type]));
    },remove:function(type,card){editTwin(type,card,true);}};
    function local(){
        var enabled=vaultLocal();
        if(!enabled && !cloud)note('Синхронизация NAS приостановлена. В Lampa включена синхронизация CUB.');
        cloud=!enabled;
        return enabled;
    }
    // Torrents and Online pass a history limit to Favorite.add. Its eviction
    // events look just like manual removals, so prevent eviction at the source.
    var add=L.Favorite.add;
    if(typeof add==='function'){
        try{
            L.Favorite.add=function(type,card,limit){
                if(type==='history' && limit && vaultLocal()){
                    arguments[2]=0;
                    var active=L.Activity && L.Activity.active && L.Activity.active();
                    // The native torrent picker adds history before opening
                    // the player. Keep only the public movie fields until play.
                    if(active && active.component==='torrents' && vaultKnown(card) &&
                       movieKey(active.movie)===movieKey(card) && (L.PlayerVideo && L.PlayerVideo.listener ||
                       L.Android && L.Android.openPlayer)){
                        var history=favorite(type,card,false,stamp());
                        if(history){
                            pendingHistory={card:Object.assign({id:card.id,media_type:movieKey(card).split('-')[1]},
                                history.value),at:Date.now()};
                            return;
                        }
                    }
                }
                return add.apply(this,arguments);
            };
        }catch(e){ /* Some Lampa builds expose a read-only API. */ }
    }
    function persist(){
        L.Storage.set(slot,{out:out,cursor:cursor,imported:state.imported,offset:offset,restored:state.restored,
            typed:true,twins:vaultTwins,deferrals:deferrals},true);
    }
    function stamp(){return Math.max(1,Date.now()+offset);}
    function favorite(type,card,remove,at){
        var mark=marks.indexOf(type)>=0;
        if(!card || (!mark && lists.indexOf(type)<0) || !/^[1-9]\d{0,13}$/.test(card.id))return;
        if(card.source && card.source!=='cub' && card.source!=='tmdb')return;
        var key=vaultListKey(mark?'mark':type,movieKey(card));
        if(remove && !vaultKnown(card))key=(mark?'mark':type)+':'+card.id;
        if(remove)return {key:key,at:at,value:null};
        var d=cardData(card,movieKey(card));
        if(!d || typeof d.title!=='string')return;
        var value={source:d.source,vote_average:d.vote_average};
        ['title','original_title','name','original_name','original_language','overview'].forEach(function(k){
            if(typeof d[k]==='string' && d[k])value[k]=d[k].slice(0,k==='overview'?1200:240);
        });
        ['poster_path','backdrop_path'].forEach(function(k){
            if(/^\/[\w-]{1,128}\.(jpg|jpeg|png|webp)$/.test(d[k]))value[k]=d[k];
        });
        ['release_date','first_air_date'].forEach(function(k){
            if(/^[0-9-]{4,10}$/.test(d[k]))value[k]=String(d[k]);
        });
        if(Array.isArray(d.genre_ids))value.genre_ids=d.genre_ids.filter(function(n){return typeof n==='number';}).slice(0,32);
        if(mark)value.mark=type;
        return {key:key,at:at,value:value};
    }
    // Native Favorite stores one card per numeric ID. Keep only the second
    // title of a movie/TV collision in Vault, never fake a native TMDB ID.
    function applyTwin(key,type,data){
        var other=vaultTwins[key] || {};
        if(type==='mark')marks.forEach(function(mark){delete other[mark];});
        else delete other[type];
        if(data){
            other[data.mark||type]=true;
            other.card={id:Number(key.split('-')[2])};
            Object.keys(data).forEach(function(k){other.card[k]=data[k];});
            delete other.card.mark;
            delete other.card.historyTail;
            vaultTwins[key]=other;
        }else if(!lists.concat(marks).some(function(k){return other[k];}))delete vaultTwins[key];
    }
    function editTwin(type,card,remove){
        var item=favorite(type,card,remove,stamp());
        if(!item || !local())return;
        applyTwin(movieKey(card),item.key.split(':')[0],item.value);
        vaultDates[item.key]=remove?0:item.at;
        enqueue(item);
        L.Listener.send('state:changed',{target:'favorite',reason:'sync'});
    }
    function timeline(hash,road,at){
        if(!/^[1-9]\d{0,13}$/.test(hash) || (activePlay && activePlay.byHash && hash in activePlay.byHash))return;
        if(typeof road==='number')road={percent:road};
        if(!road || typeof road!=='object' || road.profile>0 ||
           (road.percent===undefined && road.time===undefined))return;
        // Some online players report a percentage without a seek position.
        // Preserve that distinction, including an explicit reset to zero.
        var p={percent:Number(road.percent)||0,time:Math.round(road.time||0),duration:Math.round(road.duration||0)};
        if(!(p.percent>=0 && p.percent<=100 && p.duration>=0 && p.duration<=604800 &&
            p.time>=0 && p.time<=(p.duration || 604800)))return;
        if(typeof road.card==='string' && /^[a-z0-9_]{1,64}$/.test(road.card)){
            p.card=road.card;
            if(typeof road.season==='number')p.season=road.season;
            if(typeof road.episode==='number')p.episode=road.episode;
        }
        return {key:'time:'+hash,at:at,value:p};
    }
    function initial(){
        var fav=L.Favorite.full(), cards=Object.create(null), reserved=Object.create(null), list=[];
        (fav.card||[]).forEach(function(c){cards[c.id]=c;});
        lists.concat(marks).forEach(function(type){
            // Lampa stores newest first. Replay oldest first to preserve the order.
            (fav[type]||[]).slice().reverse().forEach(function(id){
                var item=favorite(type,cards[id],false,0);
                if(item)list.push(item);
            });
        });
        // The download player has a separate, authoritative history in progress.
        if(L.Utils && L.Utils.hash)cache.forEach(function(t){
            (t.tracks||[]).forEach(function(f){
                reserved[L.Utils.hash(timelinePrefix+t.hash+'/'+f.id)]=true;
            });
        });
        var viewed=L.Storage.get('file_view','{}')||{};
        Object.keys(viewed).forEach(function(hash){
            if(reserved[hash])return;
            var road=viewed[hash], updated=Number(road && road.updated);
            var item=timeline(hash,road,updated>0 && updated<9e15?Math.floor(updated):0);
            if(item)list.push(item);
        });
        return list;
    }
    function merge(rows,sent){
        if(!rows.length)return;
        var fav=L.Favorite.full(), viewed=L.Storage.get('file_view','{}')||{};
        var changed=false, times=false, removed=Object.create(null);
        rows.forEach(function(row){
            var key=row[0], data=row[1], pair=key.split(':'), type=pair[0], id=pair[1];
            // A local edit made while this request was in flight is still pending.
            var oldKey=type+':'+id;
            if(out[key] && out[key]!==sent[key] || out[oldKey] && out[oldKey]!==sent[oldKey])return;
            if(!pair[2] && !data && (out[oldKey+':movie'] || out[oldKey+':tv']))return;
            if(type==='mark')rememberMark(key,data,vaultDates[key]);
            if(type==='time'){
                if(activePlay && activePlay.byHash && id in activePlay.byHash)return;
                var old=viewed[id];
                if(old && samePoint(old,data) && old.card===data.card && old.season===data.season &&
                   old.episode===data.episode && old.updated===data.updated)return;
                viewed[id]=data;
                times=true;
                return;
            }
            var groups=type==='mark'?marks:[type], target=data && (data.mark || type);
            var card=fav.card.find(function(c){return String(c.id)===id;});
            var fullKey=pair[2]?'ln-'+pair[2]+'-'+id:data && movieKey(data);
            if(fullKey && (card && movieKey(card)!==fullKey || vaultTwins[fullKey] && !card)){
                applyTwin(fullKey,type,data);
                changed=true;
                return;
            }
            if(fullKey && vaultTwins[fullKey]){
                // Lampa may have made this title native after its twin was removed.
                lists.concat(marks).forEach(function(group){
                    var ids=fav[group] || (fav[group]=[]);
                    if(vaultTwins[fullKey][group] && !ids.some(function(n){return String(n)===id;}))ids.push(card.id);
                });
                delete vaultTwins[fullKey];
                changed=true;
            }
            var tail=type==='history' && data && data.historyTail;
            if(tail)delete data.historyTail;
            groups.forEach(function(group){
                var ids=fav[group] || (fav[group]=[]);
                var pos=ids.findIndex(function(n){return String(n)===id;});
                if(group===target && card && (tail?pos===ids.length-1 && pos>=0:pos===0))return;
                if(pos>=0){ids.splice(pos,1);removed[id]=true;changed=true;}
                if(group===target){
                    if(!card){
                        card=data;
                        delete card.mark;
                        fav.card.push(card);
                    }
                    if(tail)ids.push(card.id);
                    else ids.unshift(card.id);
                    changed=true;
                }
            });
        });
        if(times){
            L.Storage.set('file_view',viewed,true);
            L.Timeline.read();
        }
        if(changed){
            lists.concat(marks).forEach(function(type){
                (fav[type]||[]).forEach(function(id){delete removed[id];});
            });
            fav.card=fav.card.filter(function(c){return !removed[c.id];});
            L.Storage.set('favorite',fav,true);
            // read() normally replaces every activity, including an open player.
            L.Favorite.read(true);
            L.Listener.send('state:changed',{target:'favorite',reason:'sync'});
            redraw=true;
        }
    }
    function refreshRows(){
        if(!redraw || document.hidden || !L.Activity || !L.Activity.all || !L.Controller || !L.Controller.enabled)return;
        var control=L.Controller.enabled();
        if(!control || control.name!=='content')return;
        redraw=false;
        L.Activity.all().forEach(function(o){
            if((o.component==='main' || o.component==='favorite') && o.activity && o.activity.refresh)
                o.activity.refresh();
        });
    }
    function schedule(ms){
        if(!timer)timer=setTimeout(function(){timer=null;poll();},ms);
    }
    function failed(){
        busy=false;
        if(!warned)note('Синхронизация NAS недоступна. Изменения сохранены на устройстве.');
        warned=true;
    }
    function poll(){
        if(busy || !local())return;
        if(!state.imported && !seeds)seeds=initial();
        var seed=!!(seeds && seeds.length), sent=Object.create(null);
        var batch=seed?seeds.slice(0,64):Object.keys(out).slice(0,64).map(function(k){return sent[k]=out[k];});
        busy=true;
        call('sync',{since:cursor,changes:batch,seed:seed,dates:!datesLoaded,typed:true},function(res){
            busy=false;
            if(!local())return;
            if(res.reset){
                cursor=0;state.imported=false;state.restored=false;datesLoaded=false;vaultDates=Object.create(null);seeds=null;
                persist();schedule(50);return;
            }
            offset=res.now-Date.now();
            if(seed){
                seeds.splice(0,batch.length);
            }else{
                // Skip dates for the same in-flight edits that merge() skips.
                Object.keys(res.dates||{}).forEach(function(key){
                    if(out[key] && out[key]!==sent[key])delete res.dates[key];
                });
                vaultSetDates(res.dates);datesLoaded=true;
                merging=true;
                try{merge(res.items,sent);}
                catch(e){failed();return;}
                finally{merging=false;}
                batch.forEach(function(item){
                    if(out[item.key]===item)delete out[item.key];
                    if(item.external && res.items.some(function(row){
                        return row[0]===item.key && row[1] && row[1].card===item.value.card &&
                            row[1].episode===item.value.episode && row[1].season===item.value.season &&
                            samePoint(row[1],item.value);
                    }))diagnostic('external',{event:'saved'});
                });
                var dirty=!state.imported || batch.length || cursor!==res.since || !state.restored;
                cursor=res.since;
                state.imported=true;
                if(!res.more)state.restored=true;
                if(dirty)persist();
            }
            warned=false;
            if(seed || res.more || Object.keys(out).length)schedule(50);
            else refreshRows();
        },failed);
    }
    function enqueue(item){
        if(!item)return;
        if(item.key.indexOf('mark:')===0){
            vaultDates[item.key]=item.value?item.at:0;
            rememberMark(item.key,item.value,item.at);
        }
        // Rewatching A after B in one batch must leave A first in History.
        delete out[item.key];
        out[item.key]=item;
        persist();
        if(!warned)schedule(350);
        return true;
    }
    installInfuse(favorite);
    externalReturn=externalPlayer(stamp,function(hash,road,at){
        var item=timeline(hash,road,at);
        if(!item || out[item.key])return;
        item.external=true;
        return enqueue(item);
    });
    L.Listener.follow('state:changed',function(e){
        if(merging || applying || e.reason!=='update' || !local())return;
        if(e.target==='timeline' && e.data){
            var hash=e.data.hash, road=e.data.road, item=timeline(hash,vaultOnlinePoint(hash,road),stamp());
            if(item && externalReturn && externalReturn.entry(hash) && item.value.card){
                if(externalReturn.preview(hash,road))return;
                item.external=true;
            }else if(item && watchClock && watchClock.external && watchClock.hash===String(hash) &&
                (!watchClock.returnedAt || Date.now()-watchClock.returnedAt<60000) && (road.time || road.percent)){
                if(watchClock.replay || !wallElapsed(watchClock.at,watchClock.returnedAt)){
                    undoPreview(hash,road,watchClock.before,watchClock.before && watchClock.before.updated);
                    return;
                }
                confirmHistory(watchClock.card);
                watchClock.card=null;
            }
            if(enqueue(item) && item.external)externalReturn.consumed(hash);
        }
        if(e.target==='favorite')enqueue(favorite(e.type,e.card,e.method==='remove',stamp()));
    });
    document.addEventListener('visibilitychange',function(){
        if(!document.hidden || Object.keys(out).length)poll();
    });
    poll.needsRetry=function(){return !cloud && (!state.imported || warned || Object.keys(out).length>0);};
    return poll;
}
