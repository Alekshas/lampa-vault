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
    var movies=Object.create(null), seasons=Object.create(null);
    var viewed=vaultLocal() && L.Storage && L.Storage.get && L.Storage.get('file_view','{}') || {};
    function accept(key,p){
        if((focus && focus!==key) || !p || p.profile>0 || !started(p))return;
        if(key.indexOf('ln-tv-')===0){
            if(p.season==null || !vaultEpisode(p.season,p.episode))return;
            // Rewatching the previous finale must not make an old premiere new.
            seasons[key]=Math.max(seasons[key]||0,p.season);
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
        var card=cardData(d,k);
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
    var kinds=focus?['viewed','thrown']:['like','wath','book','history','look','continued','viewed','scheduled','thrown'];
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
    return {typed:typed,points:points,seasons:seasons};
}
function vaultNewSeason(key,entry,point){
    if(!point || !point.premiere || entry.thrown)return false;
    if(!entry.viewed)return true;
    // Keep an explicit Viewed mark unless the premiere really came later.
    var at=vaultDates[vaultListKey('mark',key)];
    return at>0 && !!point.airDate && point.airDate>dateKey(at);
}
function vaultContinuation(key,rows,suggest,profile){
    var point=continuation(rows,suggest);
    if(preview || !/^ln-tv-\d+$/.test(key) || !L || !vaultLocal() ||
        (point && !point.premiere && !point.action))return point;
    // The grid already built this projection once. For a full card, only
    // resolve its own TV timeline and the two relevant manual marks.
    profile=profile || vaultProfile(key);
    var p=profile.points[key], e=profile.typed[key] || {};
    if(point && point.premiere && (!vaultNewSeason(key,e,point) || profile.seasons[key]>=point.season))point=undefined;
    if(!p || e.thrown)return point;
    if(rows.some(function(t){
        return (t.lastWatched && !(p.updated>t.lastWatched)) ||
            (!t.lastWatched && Object.keys(t.history||{}).length>0);
    }))return point;
    if(!finished(p) || !p.season || profile.seasons[key]>p.season)return point && !point.premiere?point:undefined;
    var next=nextSeasonPoint(rows,p.season,p.episode,key);
    if(!vaultNewSeason(key,e,next))return point;
    if(suggest || !next.action)return next;
}
// Keep imported bookmarks intact. Hiding a queued title from the backlog
// must never write a removal to the shared profile.
function vaultCanWait(e){
    return !(e.rows && e.rows.length || e.watching || e.watched);
}
function vaultEntries(){
    var profile=vaultProfile(), all=profile.typed;
    function include(t){
        var key=groupKey(t);
        if(!all[key])all[key]={updated:0,added:0,lastWatched:0,rank:0};
    }
    cache.forEach(include);
    archiveRows.forEach(include);
    return Object.keys(all).map(function(key){
        var e=all[key], rows=matches(key), archives=byArchive[key]||[], tasks=fileMatches(key);
        e.key=key;e.rows=rows;e.archives=archives;
        if(!e.card && L.Storage && L.Storage.get){
            var memo=L.Storage.get(cardSlot(key),'{}');
            if(memo && memo.data && memo.data.poster_path)e.card=memo.data;
        }
        var latest, lastFile=0, point=vaultContinuation(key,tasks,true,profile), online=profile.points[key];
        // A future air date alone is not a reason to return to Watching.
        if(point && point.action==='date')point=null;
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
        e.later=!!(e.wath || e.scheduled);
        var isTv=key.indexOf('ln-tv-')===0, fromProfile=online && (!latest || online.updated>lastFile);
        var p=fromProfile?online:latest, complete=p && finished(p);
        var onlineResume=online && !finished(online) && (isTv || !complete);
        // An exact download or search is actionable without a local file.
        e.autoWatching=!!((isTv || !complete) && (point || onlineResume));
        e.watching=!!(!e.thrown && (!e.viewed || point && point.premiere) && (e.autoWatching || e.look || e.continued));
        // Finishing one episode is not proof of finishing a series.
        e.autoWatched=!!(!isTv && complete);
        e.watched=!!(e.viewed || e.autoWatched);
        e.stream=!!(point && point.online || (!rows.length && archives.some(function(t){
            return (t.tracks||[]).some(canStream);
        })));
        e.progress=p;
        e.caption='';
        if(point && (!fromProfile || !onlineResume)){
            if(point.premiere)e.caption='Новый сезон · С'+point.season+' Э1';
            else if(point.action==='download')e.caption='С'+point.season+' · Докачать серию '+point.number;
            else e.caption=point.action==='search'?'С'+point.season+' · Найти серию '+point.number:point.label;
            if(e.watching)e.quick=point;
        }
        else if(onlineResume)e.caption=[online.season!=null?'С'+online.season:'',online.episode?'Серия '+online.episode:'',
            online.time?clock(online.time):online.percent+'%'].filter(Boolean).join(' · ');
        else if(e.watching)e.caption=notices[key]?'':'Смотрю';
        else if(!rows.length && archives.length)e.caption=e.stream?'Доступно онлайн':archives.some(function(t){return t.torrserverArchive;})?'Раздача сохранена':'Файлы удалены';
        return e;
    });
}
function vaultStateChange(e){
    if(!e || !vaultLocal())return;
    if(e.target==='favorite' && e.reason==='update' && e.card){
        var type=['like','history','wath','book'].indexOf(e.type)>=0?e.type:'mark';
        vaultDates[vaultListKey(type,movieKey(e.card))]=e.method==='remove'?0:Date.now();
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
    if(news){
        glyph=vaultIcons.fresh;text=news.label+' · Сезон '+news.season;
    }else if(has('like') || has('viewed') || ((has('wath') || has('scheduled')) &&
        !matches(key).length && !state.resume && !has('look') && !has('continued'))){
        var watched=vaultDate(vaultDates[vaultListKey('history',key)]);
        glyph=has('like')?vaultIcons.heart:has('viewed')?vaultIcons.check:vaultIcons.later;
        text=(has('like')?'Нравится':has('viewed')?'Просмотрено':'На потом')+
            (watched && !has('viewed')?' · Смотрел '+watched:'');
    }else if(!state.resume && !matches(key).length && rows.length)text=rows.some(function(t){return t.torrserverArchive;})?'Раздача сохранена':'Файлы удалены';
    if(!text){line.remove();return;}
    if(!line.length)line=jq('<div class="lv-hint"></div>').insertAfter(bar);
    if(line.text()!==text)line.html(glyph).append(jq('<span></span>').text(text));
    line.toggleClass('lv-fresh',!!news && glyph===vaultIcons.fresh);
}
