// The audio/video position is always authoritative on its original source.
// This projection combines Lampa's local profile with downloaded files without
// copying bookmarks into a CUB account or writing to a playback timeline.
var archiveRows=[], byArchive=Object.create(null), vaultDates=Object.create(null);
var vaultTwins=Object.create(null), vaultTwinActions;
function vaultListKey(list,key){
    var parts=key.split('-');
    return list+':'+parts[2]+':'+parts[1];
}
function fileMatches(key){
    var active=matches(key);
    return byArchive[key]?active.concat(byArchive[key]):active;
}
function vaultLocal(){
    return !(L.Account && L.Account.Permit && L.Account.Permit.sync) &&
        (!L.Timeline || !L.Timeline.filename || L.Timeline.filename()==='file_view');
}
function vaultFavorites(){
    return vaultLocal() && L.Favorite && L.Favorite.full ? L.Favorite.full() : {};
}
function vaultKnown(d){
    return d && /^[1-9]\d{0,13}$/.test(d.id) && d.gender===undefined &&
        (!d.media_type || d.media_type==='tv' || d.media_type==='movie') &&
        (!d.source || d.source==='tmdb' || d.source==='cub') && (d.title || d.name);
}
// Some catalogue rows supply title instead of name. Only fill in a missing
// type from TV metadata on this very card. Never look up a bare numeric ID.
function vaultProfileCard(d,key){
    if(d.media_type && key!=='ln-'+d.media_type+'-'+d.id || d.lnGroup && d.lnGroup!==key)return null;
    if(!d.media_type && !d.name && !d.original_name && d.title &&
        (airDate(d.first_air_date) || episodeNumber(d.number_of_seasons) ||
        Array.isArray(d.seasons) && d.seasons.some(function(s){return s && episodeNumber(s.season_number);})))
        d=Object.assign({},d,{media_type:'tv'});
    return cardData(d,key);
}
// Lampac passes the same original-title hash to Timeline as native Lampa.
// Only associate a reported position after verifying this exact player item.
// Never store a stream URL, headers, or the rest of the player payload.
var recentOnline=Object.create(null), externalTorrent=null;
var renderedTorrents=typeof WeakMap==='function'?new WeakMap():null;
var lastSource;
function vaultEpisode(season,episode){
    return season>=0 && season<=9999 && season%1===0 && episode>0 && episode<=9999 && episode%1===0;
}
// A native torrent selection is known before ViMu takes over, even if Android
// later kills Lampa. Only send the selected file from that exact torrent list.
function vaultCaptureSource(file,movie,items){
    if(preview || !config || config.syncOrigin!==page || !vaultLocal() || !vaultKnown(movie) ||
       !file || file.isonline || file.private || file.is_private || !Array.isArray(items) ||
       file.timeline && (file.timeline.profile>0 || activePlay && activePlay.byHash && file.timeline.hash in activePlay.byHash) ||
       items.indexOf(file)<0 || typeof file.torrent_hash!=='string' || !/^[a-f0-9]{40}$/i.test(file.torrent_hash) ||
       !(file.id>0 && file.id<=1000000) || typeof file.path!=='string' || typeof file.length!=='number' || file.length%1!==0 ||
       file.length<=0 || file.length>9007199254740991)return;
    var name=file.path.replace(/\\/g,'/').replace(/^\/+/, '');
    if(!name || name.length>4096 || /[\x00-\x1f\x7f?]|:\/\/|magnet:|(?:passkey|token|password|&tr)=|(?:^|\/)\.{1,2}(?:\/|$)/i.test(name) ||
       torrentFile({name:name,size:file.length},items)!==file)return;
    var row={key:movieKey(movie),hash:file.torrent_hash.toLowerCase(),id:file.id,name:name,size:file.length};
    var s=Number(file.season), ep=Number(file.episode);
    if(row.key.indexOf('ln-tv-')===0 && file.season!=null && vaultEpisode(s,ep)){
        row.season=s;row.episode=ep;
    }
    // openPlayer, external/start and onenter can all report the same launch.
    var token=row.key+'/'+row.hash+'/'+row.id, now=Date.now();
    if(lastSource && lastSource.token===token && now-lastSource.at<5000)return;
    var sent=lastSource={token:token,at:now};
    function failed(){if(lastSource===sent)lastSource=null;}
    try{
        call('source',row,function(){
            if(reading)reading.dirty=true;
            else if(!document.hidden)refresh();
        },failed);
    }catch(e){failed();}
}
function vaultRememberPoint(data,d){
    if(!vaultKnown(d) || !data.timeline || !data.timeline.hash)return;
    var key=movieKey(d), series=key.indexOf('ln-tv-')===0, season=Number(data.season), episode=Number(data.episode);
    if(series && (data.season==null || !vaultEpisode(season,episode)))return;
    var prefix=series?[season,season>10?':':'',episode].join(''):'';
    var hash=String(data.timeline.hash);
    if(activePlay && activePlay.byHash && hash in activePlay.byHash)return;
    if(![d.original_title,d.original_name].some(function(title){
        return !!title && String(L.Utils.hash(prefix+title))===hash;
    }))return;
    var item=recentOnline[hash]={card:key.slice(3).replace('-','_')};
    if(series){item.season=season;item.episode=episode;}
}
function vaultOnlineStart(data,external){
    recentOnline=Object.create(null);
    externalTorrent=null;
    var rendered=data && renderedTorrents && renderedTorrents.get(data);
    if(rendered)vaultCaptureSource(data,rendered.movie,rendered.items);
    if(!data || !data.timeline || !data.timeline.hash || !vaultLocal() ||
       !L.Activity || !L.Activity.active || !L.Utils || !L.Utils.hash)return;
    if(external){
        if(!data.torrent_hash || (activePlay && activePlay.byHash && data.timeline.hash in activePlay.byHash))return;
        if(typeof WeakMap==='function'){
            externalTorrent=new WeakMap();
            externalTorrent.set(data,true);
        }
        if(Array.isArray(data.playlist) && data.playlist.filter(function(p){
            return p && p.timeline && String(p.timeline.hash)===String(data.timeline.hash);
        }).length!==1)return;
    }
    var active=L.Activity.active();
    vaultRememberPoint(data,data.card || active && (active.movie||active.card));
}
// Android's playlist has no episode numbers. Lampa sends the full torrent
// items after Player.play. Join by the same launch and timeline objects only.
function vaultTorrentEntered(e){
    if(!e)return;
    if(e.type==='render' && renderedTorrents && e.element && e.params && e.params.movie){
        // Before Android opens the player its trimmed playlist already lacks episode numbers.
        renderedTorrents.set(e.element,{movie:e.params.movie,items:e.items});
        return;
    }
    if(e.type!=='onenter')return;
    // Also covers builds without render/start and unnumbered files without Timeline.
    vaultCaptureSource(e.element,e.params && e.params.movie,e.items);
    if(!externalTorrent || !externalTorrent.has(e.element))return;
    externalTorrent=null;
    vaultMatchPlaylist(e.element,e.params && e.params.movie,e.items);
}
function vaultMatchPlaylist(selected,d,items){
    if(!vaultLocal() || !vaultKnown(d) || !Array.isArray(items))return;
    var playlist=Array.isArray(selected.playlist)?selected.playlist:[selected];
    var unique=Object.create(null);
    playlist.forEach(function(p){
        if(!p || !p.timeline)return;
        var hash=p.timeline.hash;
        unique[hash]=hash in unique?null:p.timeline;
    });
    recentOnline=Object.create(null);
    items.forEach(function(p){
        if(p && p.torrent_hash===selected.torrent_hash && p.timeline && unique[p.timeline.hash]===p.timeline)
            vaultRememberPoint(p,d);
    });
}
function vaultPointMismatch(old,item){
    return old && (old.profile>0 || old.card && (old.card!==item.card ||
        old.episode!=null && (old.season!==item.season || old.episode!==item.episode)));
}
function vaultOnlinePoint(hash,road){
    var item=recentOnline[hash];
    if(!item || !road || road.profile>0 || !vaultLocal())return road;
    if(!vaultPointMismatch(road,item))return vaultLinkedPoint(item,road);
}
function vaultLinkedPoint(item,road){
    var point={time:road.time,duration:road.duration,percent:road.percent,updated:Date.now(),card:item.card};
    if(item.episode){point.episode=item.episode;point.season=item.season;}
    return point;
}
function vaultProfile(focus){
    var fav=vaultFavorites(), typed=Object.create(null), points=Object.create(null), ids=Object.create(null);
    var movies=Object.create(null), furthest=Object.create(null), episodes=Object.create(null);
    var viewed=vaultLocal() && L.Storage && L.Storage.get && L.Storage.get('file_view','{}') || {};
    function accept(key,p){
        if((focus && focus!==key) || !p || p.profile>0 || !started(p))return;
        // A short Timeline preview can arrive from an older client. Keep it
        // in Lampa, but don't let it override a movie's actual file position.
        if(key.indexOf('ln-movie-')===0 && !finished(p) && p.time>0 && p.time*1000<watchMinimum)return;
        if(key.indexOf('ln-tv-')===0){
            if(p.season==null || !vaultEpisode(p.season,p.episode))return;
            (episodes[key] || (episodes[key]=[])).push(p);
            // Replaying an earlier episode must not make its successor new.
            var last=furthest[key];
            if(!last || p.season>last.season || p.season===last.season && p.episode>last.episode)furthest[key]=p;
        }
        if(!points[key] || (p.updated||0)>=(points[key].updated||0))points[key]=p;
    }
    Object.keys(viewed).forEach(function(h){
        var p=viewed[h], m=p && /^(tv|movie)_([1-9]\d*)$/.exec(p.card);
        if(m)accept('ln-'+m[1]+'-'+m[2],p);
    });
    function register(d,native){
        if(!vaultKnown(d))return;
        var k=movieKey(d);
        if(focus && focus!==k)return;
        if(native)ids[d.id]=k;
        var card=vaultProfileCard(d,k);
        if(!card)return;
        if(card.media_type==='movie' && d.original_title && L.Utils && L.Utils.hash){
            var h=L.Utils.hash(d.original_title);
            movies[h]=h in movies && movies[h]!==k?null:k;
        }
        typed[k]={card:card,updated:0,added:0,lastWatched:0,rank:0};
    }
    (fav.card||[]).forEach(function(d){register(d,true);});
    var twins=vaultLocal()?Object.keys(vaultTwins):[];
    twins.forEach(function(k){register(vaultTwins[k].card,false);});
    // Older movie positions have only a title hash. Do not guess between
    // remakes or override a position explicitly associated with another card.
    Object.keys(movies).forEach(function(h){
        var p=viewed[h];
        if(movies[h] && p && !p.card)accept(movies[h],p);
    });
    var kinds=focus?['viewed','continued','look','thrown']:['like','wath','book','history','look','continued','viewed','scheduled','thrown'];
    kinds.forEach(function(type){
        function apply(key,i){
            var e=typed[key];
            if(!e)return;
            var at=vaultDates[vaultListKey(isMark(type)?'mark':type,key)]||0;
            e[type]=true;
            e.updated=Math.max(e.updated,at);
            e.added=e.added && at?Math.min(e.added,at):e.added||at;
            if(type==='history' || type==='viewed')e.lastWatched=Math.max(e.lastWatched,at);
            if(type==='history')e.rank=Math.max(1,1000000-i);
        }
        (fav[type]||[]).forEach(function(id,i){apply(ids[id],i);});
        twins.forEach(function(k){if(vaultTwins[k][type])apply(k,0);});
    });
    function isMark(type){return ['look','continued','viewed','scheduled','thrown'].indexOf(type)>=0;}
    return {typed:typed,points:points,furthest:furthest,episodes:episodes};
}
function vaultPlayedAt(t,id,p){
    return t.playedAt?t.playedAt[id]:t.watch && t.watch.rev===p.rev && t.lastWatched;
}
// A replay of an old episode cannot dismiss a new season. Keep the actual
// copy and its position, including when a later replay is on another device.
function vaultFollow(key,rows,profile){
    var e=profile.typed[key] || {};
    if(preview || e.thrown || !(e.viewed || e.continued || e.look) || key.indexOf('ln-tv-')!==0)return {};
    var at=vaultStatusDate(key,e), target=at && !e.look && episodeAfterMark(key,at), played;
    if(e.viewed && !target)return {at:at};
    var show=calendars[key+':show'];
    if(e.continued && !target && show && !show.until && !show.data)return {at:at};
    function consider(slot,p,time,t,f){
        if(!started(p) || !slot.season || !vaultEpisode(slot.season,slot.episode))return;
        if(target && target.uncertain && target.season===slot.season && target.number===slot.episode+1 && finished(p))
            target.uncertain=false;
        if(!time)return;
        if(at?time<=at:finished(p))return;
        if(target && (slot.season<target.season || slot.season===target.season && slot.episode<target.number))return;
        if(e.continued && at && !target){
            var plan=seasonPlan(key,slot.season), ep=plan && plan.entries[slot.episode-1];
            if(ep && ep.date && ep.date<=dateKey(at))return;
        }
        var old=played && played.slot;
        if(!old || slot.season>old.season || slot.season===old.season &&
            (slot.episode>old.episode || slot.episode===old.episode && time>played.time))
            played={slot:slot,p:p,time:time,t:t,f:f};
    }
    (profile.episodes[key]||[]).forEach(function(p){consider(p,p,p.updated);});
    var copies=Object.create(null);
    rows.forEach(function(t){
        if(t.pick || !t.history)return;
        watchTracks(t).forEach(function(f){
            var p=saved(t,f), slot=identify(t,f), id=slot.season+':'+slot.episode;
            if(!p.rev || !slot.season || !slot.episode)return;
            if(!copies[id] || copies[id].p.rev<p.rev)copies[id]={slot:slot,p:p,t:t,f:f};
        });
    });
    Object.keys(copies).forEach(function(id){
        var v=copies[id], t=v.t;
        consider(v.slot,v.p,vaultPlayedAt(t,v.f.id,v.p),t,v.f);
    });
    return {at:at,target:target,played:played};
}
function vaultAfterEpisode(key,rows,slot){
    var season=slot.season, number=slot.episode+1;
    var plan=continuationPlan(key,season,number), episode=plan && plan.entries[number-1], next;
    if(episode && !episode.aired && episode.date)return pendingEpisode(season,episode);
    if(rows.length)next=findSeasonTarget(rows,season,number);
    else if(episode && episode.aired)next={action:'search',season:season,number:number};
    else if(episode && (episode.date || plan.finalKnown))next=pendingEpisode(season,episode);
    if(!next && plan && plan.finalKnown && plan.count===slot.episode)
        next=nextSeasonPoint(rows,season,slot.episode,key);
    return next;
}
function vaultFollowPoint(key,rows,follow){
    var played=follow.played, target=follow.target;
    if(played){
        if(finished(played.p))return vaultAfterEpisode(key,rows,played.slot);
        if(played.f && (played.f.ready || canStream(played.f)))return seriesResume(played,played.p.rev);
        return;
    }
    if(!target)return;
    if(!target.aired)return pendingEpisode(target.season,target);
    if(target.uncertain)return {action:'news',season:target.season,airDate:target.date};
    var point=rows.length && findSeasonTarget(rows,target.season,target.number);
    // Unknown files remain available through Files. Never guess a copy.
    if(!point)point={action:'search',season:target.season,number:target.number};
    point.premiere=target.number===1 && target.season>1;
    point.airDate=target.date;
    return point;
}
function vaultContinuation(key,rows,suggest,profile,follow){
    if(preview || !/^ln-tv-\d+$/.test(key) || !L || !vaultLocal())return continuation(rows,suggest);
    profile=profile || vaultProfile(key);
    var p=profile.points[key], last=profile.furthest[key], e=profile.typed[key] || {};
    follow=follow || vaultFollow(key,rows,profile);
    if(e.viewed || e.continued && (follow.target || follow.played)){
        var tracked=vaultFollowPoint(key,rows,follow);
        if(tracked && (suggest || !tracked.action))return tracked;
        return;
    }
    var point=continuation(rows,suggest);
    if(point && point.premiere && e.thrown)point=undefined;
    // Only skip recommendations already covered by Timeline. A partial file
    // has its own resume position and must remain playable on this copy.
    if(point && point.season && last && (last.season>point.season ||
        last.season===point.season && last.episode>=point.number))point=undefined;
    if(!p || e.thrown)return point;
    if(rows.some(function(t){
        return (t.lastWatched && !(p.updated>t.lastWatched)) ||
            (!t.lastWatched && Object.keys(t.history||{}).length>0);
    }))return point;
    // A newer Timeline position supersedes an older file suggestion. Never
    // apply its time to a different copy, even when the episode numbers match.
    if(!finished(p) || !episodeNumber(p.season) || !episodeNumber(p.episode) ||
       last.season>p.season || last.episode>p.episode)return;
    var next=vaultAfterEpisode(key,rows,p);
    if(next && (suggest || !next.action))return next;
}
// Manual lists survive downloads, viewing and automatic calendar transitions.
function vaultCanWait(e){
    return !(e.watching || e.waiting || e.watched || e.progress && !e.deferred);
}
function vaultInLater(e){
    return (e.later || e.autoLater) && vaultCanWait(e);
}
function vaultEpisodeLabel(point){
    return 'С'+point.season+' · Серия '+point.number;
}
function vaultWaitingLabel(upcoming){
    if(!upcoming)return 'Дата выхода неизвестна';
    if(!upcoming.date && upcoming.number===1)return 'Ожидается сезон '+upcoming.season;
    return vaultEpisodeLabel(upcoming)+' · '+airLabel(upcoming.date);
}
function vaultReleaseDate(key,point,at){
    if(point && point.airDate)return !at || point.airDate>dateKey(at)?point.airDate:'';
    if(!point || !point.season || !point.number)return '';
    var plan=seasonPlan(key,point.season), episode=plan && plan.entries[point.number-1];
    return episode && episode.aired && at && episode.date>dateKey(at)?episode.date:'';
}
// Without a profile server Lampa keeps the mark, but not the time it was set.
// Only compare a local date with the same mark on the same typed card.
function vaultStatusDate(key,e){
    var at=vaultDates[vaultListKey('mark',key)];
    if(at || !L.Storage || !L.Storage.get || !e.viewed && config && config.syncOrigin===page)return at;
    var savedMark=L.Storage.get('lv_mark_'+key,'{}');
    if(savedMark && e[savedMark.type])return savedMark.at;
    // Older local marks have no timestamp. Start tracking from first sight
    // instead of treating the entire back catalogue as new.
    if(e.viewed && L.Storage.set){
        at=Date.now();
        try{L.Storage.set('lv_mark_'+key,{type:'viewed',at:at},true);}catch(ignore){}
        return at;
    }
    return 0;
}
// An explicit deferral is newer than the existing position. A visit to the
// full page, a manual checkmark or a calendar refresh is not a new play.
function vaultDeferred(key,rows,online){
    var at=vaultStatusDate(key,{scheduled:true});
    if(!at || online && online.updated>at)return false;
    return !rows.some(function(t){
        return !t.pick && Object.keys(t.history||{}).some(function(id){
            var p=t.history[id];
            return started(p) && vaultPlayedAt(t,id,p)>at;
        });
    });
}
function vaultEntries(onlyKey){
    var profile=vaultProfile(), all=profile.typed;
    function include(t){
        var key=groupKey(t);
        if(!all[key])all[key]={updated:0,added:0,lastWatched:0,rank:0};
    }
    cache.forEach(include);
    archiveRows.forEach(include);
    var keys=onlyKey?(all[onlyKey]?[onlyKey]:[]):calendarOrder(Object.keys(all));
    return keys.map(function(key){
        var e=all[key], rows=matches(key), archives=byArchive[key]||[], tasks=fileMatches(key);
        e.key=key;e.rows=rows;e.archives=archives;
        if(!e.card && L.Storage && L.Storage.get){
            var memo=L.Storage.get(cardSlot(key),'{}');
            if(memo && memo.data && memo.data.poster_path)e.card=memo.data;
        }
        var follow=vaultFollow(key,tasks,profile), played=follow.played;
        var latest, lastFile=0, point=vaultContinuation(key,tasks,true,profile,follow), online=profile.points[key];
        var upcoming=point && point.action==='date'?point:null;
        if(upcoming)point=null;
        tasks.forEach(function(t){
            var at=(t.addedOn||0)*1000;
            e.added=Math.max(e.added,at);
            lastFile=Math.max(lastFile,t.lastWatched||0);
            e.updated=Math.max(e.updated,at,t.archivedAt||0);
            Object.keys(t.history||{}).forEach(function(id){
                var p=t.history[id];
                if(started(p) && (!latest || p.rev>latest.rev))latest=p;
            });
        });
        if(online)e.lastWatched=Math.max(e.lastWatched,online.updated||0);
        e.lastWatched=Math.max(e.lastWatched,lastFile);
        e.updated=Math.max(e.updated,e.lastWatched) || (latest && latest.rev) || e.rank;
        e.orderWatched=e.lastWatched || (latest && latest.rev) || e.rank;
        e.liked=!!e.like;
        e.later=!!(e.book || e.wath || e.scheduled);
        e.autoLater=!e.thrown && rows.some(function(t){return !t.pick && t.ready>0;});
        var isTv=key.indexOf('ln-tv-')===0, fromProfile=online && (!latest || online.updated>lastFile);
        var p=fromProfile?online:latest, playedAt=fromProfile?online.updated:lastFile;
        if(played && !e.look){
            p=played.p;playedAt=played.time;fromProfile=!played.t;
            if(fromProfile)online=p;
        }
        var complete=p && finished(p), tracking=isTv && (e.viewed || e.continued) && !played;
        var onlineResume=fromProfile && !complete && !tracking;
        // Derive waiting from the same saved history on every device. Opening a
        // player, receiving a calendar response or rendering a tab never edits a mark.
        var released=isTv && vaultReleaseDate(key,point,tracking?follow.at:playedAt);
        var fresh=!!(point && !onlineResume && (released || point.premiere && !tracking));
        e.autoWatching=!!((isTv || !complete) && (point || onlineResume || played && !complete));
        e.autoWaiting=!!(isTv && !onlineResume && (upcoming || fresh));
        e.deferred=!!(e.scheduled && p && (isTv || !complete) && vaultDeferred(key,tasks,online));
        e.waiting=!!(isTv && !e.deferred && !e.thrown && (e.autoWaiting && (!e.look || played) ||
            e.continued && !(played && e.autoWatching)));
        e.watching=!!(!e.deferred && !e.waiting && !e.thrown && (!e.viewed || played) &&
            (e.autoWatching || e.look || !isTv && e.continued));
        // Finishing one episode is not proof of finishing a series.
        e.autoWatched=!!(!isTv && complete);
        e.watched=!!(e.viewed && !e.waiting && !e.watching || e.autoWatched);
        e.stream=!!(point && point.online || (!rows.length && archives.some(function(t){
            return (t.tracks||[]).some(canStream);
        })));
        e.progress=p;
        e.caption='';
        if(point && !onlineResume){
            if(point.premiere)e.caption=vaultReleaseLabel(point);
            else if(point.action==='download')e.caption='С'+point.season+' · Докачать серию '+point.number;
            else e.caption=point.action==='search'?'С'+point.season+' · Найти серию '+point.number:point.label;
            if((e.watching || e.waiting && fresh) && point.action!=='news')e.quick=point;
        }
        else if(onlineResume)e.caption=[online.season!=null?'С'+online.season:'',online.episode?'Серия '+online.episode:'',
            online.time?clock(online.time):online.percent+'%'].filter(Boolean).join(' · ');
        else if(e.watching)e.caption=notices[key]?'':'Смотрю';
        else if(!rows.length && archives.length)e.caption=e.stream?'Доступно онлайн':archives.some(function(t){return t.torrserverArchive;})?'Раздача сохранена':'Файлы удалены';
        if(e.waiting){
            e.fresh=fresh;
            e.airDate=fresh?released || point.airDate:upcoming && upcoming.date;
            e.caption=fresh?vaultReleaseLabel(point):vaultWaitingLabel(upcoming);
        }
        return e;
    });
}
function vaultReleaseLabel(point){
    if(!point.number || point.action==='news')return 'Новые серии · С'+point.season;
    return 'Вышла · '+vaultEpisodeLabel(point);
}
function vaultStateChange(e){
    if(!e || !vaultLocal())return;
    if(e.target==='favorite' && e.reason==='update' && e.card){
        var type=['like','history','wath','book'].indexOf(e.type)>=0?e.type:'mark';
        var key=movieKey(e.card), at=e.method==='remove'?0:Date.now();
        vaultDates[vaultListKey(type,key)]=at;
        if((e.type==='scheduled' || (e.type==='continued' || e.type==='look' || e.type==='viewed') && key.indexOf('ln-tv-')===0) &&
            (!config || config.syncOrigin!==page) && L.Storage && L.Storage.set){
            try{L.Storage.set('lv_mark_'+key,at?{type:e.type,at:at}:null,true);}catch(ignore){}
        }
    }
    if(e.target==='favorite' || e.target==='timeline')vaultGridRefresh();
    if(e.target==='favorite' && L.Component && document.querySelectorAll)
        jq('.ln-actions').each(function(){updateButton(this);});
}
function vaultSetDates(data){
    if(!data)return;
    var keys=Object.keys(data);
    keys.forEach(function(k){vaultDates[k]=data[k];});
    if(keys.length)vaultGridRefresh();
}
function vaultHint(bar,key,rows,state){
    var news=notices[key], text='', glyph='';
    var parent=bar.closest('.full-start-new__right,.full-start__right');
    if(!parent.length)return;
    var line=parent.find('.lv-hint').first(), fav=vaultFavorites(), id=key.split('-')[2];
    if((fav.card||[]).some(function(d){return String(d.id)===id && movieKey(d)!==key;}))fav={};
    function has(type){
        if(vaultLocal() && vaultTwins[key])return !!vaultTwins[key][type];
        return (fav[type]||[]).some(function(i){return String(i)===id;});
    }
    var listed=(has('scheduled') || has('book') || has('wath')) && vaultEntries(key)[0];
    if(listed && listed.deferred){
        glyph=vaultIcons.later;text='На потом';
    }else if(state.upcoming){
        glyph=vaultIcons.date;text=vaultWaitingLabel(state.upcoming);
    }else if(state.release){
        glyph=vaultIcons.fresh;text=vaultReleaseLabel(state.release);
    }else if(news && !has('viewed')){
        glyph=vaultIcons.fresh;text=news.number?vaultReleaseLabel(news):news.label+' · С'+news.season;
    }else if(state.watching || listed && listed.watching || has('viewed') && (state.resume || state.next)){
        glyph=vaultIcons.play;text='Смотрю';
    }else if(has('like') || has('viewed') || listed && vaultInLater(listed)){
        var watched=vaultDate(vaultDates[vaultListKey('history',key)]);
        glyph=has('like')?vaultIcons.heart:has('viewed')?vaultIcons.check:vaultIcons.later;
        text=(has('like')?'Нравится':has('viewed')?'Просмотрено':'На потом')+
            (watched && !has('viewed')?' · Смотрел '+watched:'');
    }else if(!state.resume && !matches(key).length && rows.length)text=rows.some(function(t){return t.torrserverArchive;})?'Раздача сохранена':'Файлы удалены';
    if(!text){line.remove();return;}
    if(!line.length)line=jq('<div class="lv-hint"></div>').insertAfter(bar);
    if(line.text()!==text)line.html(glyph).append(jq('<span></span>').text(text));
    line.toggleClass('lv-fresh',glyph===vaultIcons.fresh);
}
