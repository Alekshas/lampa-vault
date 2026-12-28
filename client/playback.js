function normalized(percent,time,duration){
    function int(n){return isFinite(n)?Math.max(0,Math.round(Number(n))):0;}
    var s=int(time), d=int(duration), p=Math.min(100,int(percent));
    if(d && s>d)s=d;
    if(!s && d && p && p<90)s=Math.round(d*p/100);
    if(d && s && p!==100)p=Math.max(1,Math.round(s/d*100));
    return {time:s,duration:d,percent:p};
}
function writeProgress(t,f,action,p,done,fail,originInfo){
    call('progress',{hash:t.hash,id:f.id,rev:saved(t,f).rev,action:action,report:originInfo,
        time:p.time,duration:p.duration,percent:p.percent},function(result){
        t.history=t.history||{};
        t.history[f.id]=result;
        done(result);
    },fail);
}
var activePlay=null, webTimelines=null, subscribed=null, applying=0;
var watchClock=null, watchMinimum=30000, pendingHistory=null;
function wallElapsed(start,end){
    return !!start && (end || Date.now())-start>=watchMinimum;
}
// PlayerVideo gives continuous positions. The Timeline alone can jump
// straight from 00:05 to 40:00 when someone compares audio tracks.
function installWatchClock(){
    var events=L.PlayerVideo && L.PlayerVideo.listener;
    if(!events || !events.follow)return;
    function interrupt(){if(watchClock)watchClock.sample=null;}
    ['pause','play','rewind','ended'].forEach(function(event){events.follow(event,interrupt);});
    events.follow('timeupdate',function(e){
        var clock=watchClock;
        if(!clock || clock.external || clock.ready || !e || !isFinite(e.current) || e.current<0 ||
           !isFinite(e.duration) || e.duration<=0 || e.current>e.duration)return;
        if(clock.timeline.stop_recording || clock.timeline.waiting_for_user){interrupt();return;}
        var now=window.performance && window.performance.now?window.performance.now():Date.now();
        var prev=clock.sample;
        clock.sample={at:now,position:e.current};
        if(!prev)return;
        var elapsed=now-prev.at, advance=(e.current-prev.position)*1000;
        if(elapsed>0 && elapsed<=3500 && advance>0 && advance<=elapsed*2+250)
            clock.watched+=Math.min(elapsed,advance);
        if(clock.watched>=watchMinimum){
            clock.ready=true;
            if(!clock.replay && vaultLocal()){
                confirmHistory(clock.card);
                // Native Lampa's next periodic save may still be 90 s away.
                if(clock.timeline.handler)
                    clock.timeline.handler(Math.round(e.current/e.duration*100),e.current,e.duration);
            }
        }
    });
}
function confirmHistory(card){
    if(!card || !vaultLocal() || !L.Favorite || !L.Favorite.add)return;
    L.Favorite.add('history',card,0);
}
function takeHistory(data){
    var held=pendingHistory;
    pendingHistory=null;
    if(!held || !data || Date.now()-held.at>120000 ||
       held.torrent && (!data.continue_play || held.torrent!==data.torrent_hash))return;
    var active=L.Activity && L.Activity.active && L.Activity.active();
    var src=renderedTorrents && renderedTorrents.get(data);
    var movie=data.card || src && src.movie || active && (active.movie || active.card);
    if(movie && movieKey(movie)===movieKey(held.card))return held.card;
}
function startWatchClock(data,external){
    if(watchClock && watchClock.restore)watchClock.restore();
    watchClock=null;
    if(!data || !vaultLocal())return;
    var tl=data.timeline, hash=tl && String(tl.hash);
    var play=hash && activePlay && activePlay.byHash[hash] && activePlay ||
        (!external && data.continue_play && webTimelines && webTimelines.get(tl));
    var video=L.PlayerVideo && L.PlayerVideo.listener;
    if(external && play){
        play.externalAt=Date.now();
        if(play.resume){play.resume.externalAt=play.externalAt;saveReturn(play.resume);}
    }
    if(!tl || tl.profile>0 || !external && !(video && video.follow))return;
    var old=L.Storage && L.Storage.get && (L.Storage.get('file_view','{}')||{})[hash];
    var clock=watchClock={hash:hash,timeline:tl,torrent:data.torrent_hash,external:external,
        at:Date.now(),watched:0,card:takeHistory(data),
        replay:finished(tl) || !!(old && finished(old)),before:old && Object.assign({},old)};
    if(!external && !play && typeof tl.handler==='function'){
        // Native Lampa saves synchronously before its destroy event. Keep a
        // preview out of local storage as well as the shared Vault profile.
        var handler=tl.handler;
        tl.handler=function(){
            if(watchClock===clock && (!clock.ready || clock.replay))return;
            return handler.apply(this,arguments);
        };
        clock.restore=function(){tl.handler=handler;};
    }
}
function allowPoint(play,hash){
    if(play.externalAt)return wallElapsed(play.externalAt,play.returnedAt);
    return !watchClock || watchClock.hash!==hash || watchClock.external || watchClock.ready;
}
function forgetPlaylist(){
    if(activePlay && activePlay.resume)saveReturn(null);
    activePlay=null;
    webTimelines=null;
}
function diagnostic(route,data){
    function ignore(){}
    call(route,data,ignore,ignore);
}
function trace(play,event){
    if(!play)return;
    diagnostic('playback',{session:play.id,event:event,file:play.file,episode:play.episode,
        count:play.count,listener:play.listener,tracked:play.tracked,updates:play.updates});
}
function onTimelineUpdate(e){
    if(!activePlay || applying)return;
    var data=e && (e.data||e), road=data && (data.road||data);
    if(!road || data.hash===undefined)return;
    var receive=activePlay.byHash[String(data.hash)];
    if(receive && (data.received || road.received)){
        receive.ignored=normalized(road.percent,road.time,road.duration);
        if(activePlay.resume){
            receive.entry.ignored=receive.ignored;
            saveReturn(activePlay.resume);
        }
        return;
    }
    if(receive)receive(road.percent,road.time,road.duration,'timeline');
}
function subscribeTimeline(){
    var listener=L.Timeline && L.Timeline.listener;
    if(!listener || !listener.follow)return false;
    if(listener!==subscribed){
        listener.follow('update',onTimelineUpdate);
        subscribed=listener;
    }
    return true;
}
function visibleAgain(){
    if(!document.hidden){
        if(watchClock && watchClock.external && watchClock.hidden && !watchClock.returnedAt)
            watchClock.returnedAt=Date.now();
        // The grid and profile have their own visibility handlers.
        idle.lastInput=Date.now();
        idle.ticks=0;
        retryProgress();
        var fromSmb=smbStarted;
        smbStarted=false;
        refresh(fromSmb ? invalidate : null);
    }else if(watchClock && watchClock.external)watchClock.hidden=true;
    var play=activePlay;
    if(!play)return;
    if(document.hidden){play.hidden=true;return;}
    if(!play.hidden)return;
    play.hidden=false;
    if(play.externalAt && !play.returnedAt){
        play.returnedAt=Date.now();
        if(play.resume){play.resume.returnedAt=play.returnedAt;saveReturn(play.resume);}
    }
    trace(play,'visible');
    // A registered Android listener does not guarantee a callback after standby.
    // Give a normal result priority and compare each entry in playlist order.
    setTimeout(function(){
        if(activePlay!==play || play.internal || document.hidden)return;
        play.order.forEach(function(hash){
            var receive=play.byHash[hash];
            if(!receive)return;
            var p=readTimelinePoint(hash,receive.profile);
            if(p && !(receive.ignored && samePoint(p,receive.ignored)))
                receive(p.percent,p.time,p.duration,'view');
        });
    },1200);
}
function readTimelinePoint(hash,profile){
    try{
        var road=L.Timeline.view(hash);
        if(!road || road.received || (road.profile||0)!==profile)return;
        var p=normalized(road.percent,road.time,road.duration);
        if(started(p))return p;
    }catch(e){}
}
// Retain only the mapping needed to recognise a silent Android return.
// Never persist the player object, file names, playlist URLs or magnet links.
function saveReturn(value){
    try{L.Storage.set(returnSlot,value,true);}catch(e){}
}
function rememberAndroid(play){
    if(!L.Storage || !L.Storage.set || (!window.AndroidJS &&
        !/android/i.test((window.navigator||{}).userAgent||'')))return;
    var entries=[];
    play.order.forEach(function(hash){
        var receive=play.byHash[hash];
        if(receive)entries.push(receive.entry);
    });
    if(!entries.length)return;
    play.resume={session:play.id,entries:entries,started:play.started};
    if(play.proof)play.resume.online=play.proof;
    saveReturn(play.resume);
}
function recoverAndroid(){
    var savedPlay;
    try{savedPlay=L.Storage.get(returnSlot,'{}');}catch(e){return;}
    if(!savedPlay || !Array.isArray(savedPlay.entries) || !L.Utils || !L.Utils.hash)return;
    savedPlay.entries.forEach(function(entry){
        if(!entry || !entry.point || entry.replay || finished(entry.point) ||
            (savedPlay.externalAt && !wallElapsed(savedPlay.externalAt,savedPlay.returnedAt)) ||
            !/^[a-f0-9]{40}$/.test(entry.hash) ||
            typeof entry.id!=='number' || typeof entry.rev!=='number')return;
        if(deferred.some(function(d){return d.hash===entry.hash && d.id===entry.id;}))return;
        var hash=String(L.Utils.hash(timelinePrefix+entry.hash+'/'+entry.id));
        if(hash!==entry.timeline)return;
        var p=readTimelinePoint(hash,entry.profile);
        if(!p || samePoint(p,entry.point) || (entry.ignored && samePoint(p,entry.ignored)))return;
        var report={session:savedPlay.session,source:'view',episode:entry.episode,retry:true};
        if(savedPlay.started){report.started=savedPlay.started;report.seq=(entry.seq||0)+1;}
        if(savedPlay.online)report.online=savedPlay.online;
        deferred.push({hash:entry.hash,id:entry.id,rev:entry.rev,action:'save',report:report,
            time:p.time,duration:p.duration,percent:p.percent});
    });
    if(!deferred.length || persistProgress())saveReturn(null);
}
function syncTimeline(t,f,restart){
    if(!L.Timeline || !L.Timeline.view || !L.Utils || !L.Utils.hash)return;
    var hash=L.Utils.hash(timelinePrefix+t.hash+'/'+f.id), tl=L.Timeline.view(hash), p=saved(t,f);
    var time=finished(p)?0:p.time, percent=finished(p)?100:p.percent;
    if(restart && !finished(p))time=percent=0;
    // The Android bridge re-reads Timeline.view(hash) immediately before opening ViMu.
    if(tl.time!==time || tl.percent!==percent || tl.duration!==p.duration){
        applying++;
        try{
            if(L.Timeline.update)L.Timeline.update({hash:hash,percent:percent,time:time,duration:p.duration,
                profile:tl.profile||0,updated:Date.now(),received:true});
            else if(tl.handler)tl.handler(percent,time,p.duration);
        }finally{applying--;}
    }
    tl.time=time;tl.percent=percent;tl.duration=p.duration;
    return tl;
}
function samePoint(a,b){
    return a.time===b.time && a.percent===b.percent && a.duration===b.duration;
}
// Keep only the latest point per file. A process can die before XHR reports an error.
function persistProgress(){
    if(!L.Storage || !L.Storage.set)return false;
    try{L.Storage.set(pendingSlot,deferred,true);return true;}catch(e){return false;}
}
function stageProgress(job){
    var t=job.task,f=job.file,p=job.point,r=job.report;
    var report={session:r.session,source:r.source,episode:r.episode,retry:true,started:r.started,seq:r.seq};
    if(r.online)report.online=r.online;
    var d={hash:t.hash,id:f.id,rev:saved(t,f).rev,action:'save',report:report,
        time:p.time,duration:p.duration,percent:p.percent};
    deferred=deferred.filter(function(old){return old.hash!==d.hash || old.id!==d.id;});
    deferred.push(d);
    job.pending=d;
    job.durable=persistProgress();
}
function acknowledge(d){
    // A late response must never delete a later seek or another episode.
    var i=deferred.indexOf(d);
    if(i<0)return;
    deferred.splice(i,1);
    persistProgress();
}
function retryProgress(){
    if(sending || liveWrites || !deferred.length)return;
    var d=deferred[0];
    sending=true;
    function finish(){
        sending=false;
        acknowledge(d);
        if(deferred.length)retryProgress();
        else refresh(invalidate);
    }
    call('progress',d,finish,function(msg,temporary){
        if(temporary)sending=false;
        else finish();
    });
}
// Refreshing the active Lampa row can close its player. Delay redraw until
// the last destroy in a playlist, including a save at the 30-second mark.
var pendingPlaybackRefresh=false;
function playbackRefresh(){
    pendingPlaybackRefresh=idle.playing;
    if(!pendingPlaybackRefresh)refresh(function(){
        if(idle.playing)pendingPlaybackRefresh=true;
        else invalidate();
    });
}
// Serialize writes so Android's auto-completed episodes precede the current episode.
function flushPlay(play){
    if(play.busy || !play.queue.length)return;
    var job=play.queue.shift();
    play.busy=true;
    liveWrites++;
    // A queued seek may follow an acknowledged checkpoint of the same file.
    var rev=saved(job.task,job.file).rev;
    if(job.pending.rev!==rev && deferred.indexOf(job.pending)>=0){
        job.pending.rev=rev;
        job.durable=persistProgress();
    }
    writeProgress(job.task,job.file,'save',job.point,function(result){
        liveWrites--;
        if(activePlay===play && play.resume && job.entry){
            job.entry.rev=result.rev;
            job.entry.seq=job.report.seq;
            job.entry.point=job.point;
            saveReturn(play.resume);
        }
        acknowledge(job.pending);
        play.busy=false;
        if(play.queue.length)flushPlay(play);
        else playbackRefresh();
    },function(msg,temporary){
        liveWrites--;
        play.busy=false;
        if(!temporary)acknowledge(job.pending);
        if(temporary && job.durable)note('Нет связи с NAS. Позиция сохранена на устройстве.');
        else {job.retry();note('Прогресс не сохранён на NAS. '+msg);}
        refresh();flushPlay(play);
    },job.report);
}
function playbackTimeline(t,f,play,episode,restart,replay){
    if(!play.started)play.started=Date.now();
    var tl;
    try{tl=syncTimeline(t,f,restart);}catch(e){note('Не удалось прочитать таймкод Lampa');}
    if(!tl)return;
    var nativeHandler=tl.handler, hash=String(tl.hash);
    var last=normalized(tl.percent,tl.time,tl.duration);
    var initial=last;
    receive.profile=tl.profile||0;
    receive.entry={hash:t.hash,id:f.id,rev:saved(t,f).rev,profile:receive.profile,replay:replay,
        timeline:hash,point:initial,episode:episode};
    function receive(percent,time,duration,source){
        if(activePlay!==play || applying || replay || !allowPoint(play,hash))return;
        var next=normalized(percent,time,duration);
        if(!started(next)){
            if(source!=='view' && !play.empty){play.empty=true;trace(play,'empty');}
            return;
        }
        if(samePoint(next,last) || (source==='view' && samePoint(next,initial)))return;
        last=next;
        play.updates++;
        // Supersede only a waiting checkpoint of the same file. Keep episode boundaries.
        var tail=play.queue[play.queue.length-1];
        if(tail && tail.task.hash===t.hash && tail.file.id===f.id)play.queue.pop();
        var report={session:play.id,source:source,episode:episode,started:play.started,seq:play.updates};
        // A recovered point has no reliable exit time. Require its original revision.
        if(source==='view')report.retry=true;
        if(play.proof)report.online=play.proof;
        var job={task:t,file:f,point:next,report:report,entry:receive.entry,
            retry:function(){if(last===next)last=saved(t,f);}};
        stageProgress(job);
        play.queue.push(job);
        flushPlay(play);
    }
    // A direct Android Timeline.update never calls the per-item handler.
    // Match only the current playlist, and ignore ambiguous identifiers.
    if(hash && hash!=='0' && hash!=='undefined'){
        play.order.push(hash);
        play.byHash[hash]=play.byHash[hash]===undefined ? receive : null;
        play.tracked++;
    }
    tl.handler=function(percent,time,duration){
        if(activePlay!==play || replay || !allowPoint(play,hash))return;
        var next=normalized(percent,time,duration);
        if(started(next) && nativeHandler){
            applying++;
            try{nativeHandler(next.percent,next.time,next.duration);}catch(e){}
            finally{applying--;}
        }
        receive(percent,time,duration,'handler');
    };
    return tl;
}
function oldProgress(t,f,card){
    if(!card || !L.Timeline || saved(t,f).rev)return;
    var ep=identify(t,f), old;
    try{
        if(ep.episode!==undefined && ep.season!==undefined && L.Timeline.watchedEpisode)
            old=L.Timeline.watchedEpisode(card,ep.season,ep.episode,true);
        else if(t.key.indexOf('ln-movie-')===0 && L.Timeline.watched)old=L.Timeline.watched(card,true);
    }catch(e){}
    if(old && started(old))return normalized(old.percent,old.time,old.duration);
}
function historyActions(key,t,f){
    var card, choices=[], p=saved(t,f);
    try{card=L.Storage.get(cardSlot(key),'{}').data;}catch(e){}
    var old=oldProgress(t,f,card);
    if(old && !savedSource(t,f))choices.push({action:'import',value:old,title:'Взять из истории Lampa',subtitle:progressText(old)});
    if(!finished(p))choices.push({action:'done',value:normalized(100,p.duration,p.duration),title:'Отметить просмотренным'});
    if(started(p))choices.push({action:'reset',value:normalized(0,0,0),title:'Сбросить прогресс',subtitle:'Только этот файл · на всех устройствах NAS'});
    return choices;
}
function changeHistory(t,f,choice,done,fail){
    writeProgress(t,f,choice.action,choice.value,function(){
        if(!activePlay || activePlay.owners[t.hash])forgetPlaylist();
        try{syncTimeline(t,f);}catch(e){}
        refresh(function(){invalidate();});
        done();
    },fail);
}
function manageHistory(key,where){
    var current=beginOpening();
    function leave(){if(current())back(where);}
    function fail(msg){if(current()){leave();note(msg);}}
    function chooseTask(t){
        call('files',{hash:t.hash},function(task){
            if(!current())return;
            var files=task.files.filter(function(f){return f.video && f.url;}).sort(sortFiles);
            if(!files.length)return fail('Нет готовых видео');
            function list(){
                if(!current())return;
                show('История просмотра на NAS',files.map(function(f){
                    var name=f.name.split('/').pop(), label=episodeTitle(name,identify(task,f));
                    return {title:safe(label),subtitle:(progressText(saved(task,f))||'Без отметки')+' · '+safe(name),
                        onSelect:function(){actions(f,label);}};
                }),leave);
            }
            function actions(f,label){
                var menu=[{title:'Назад',onSelect:list}];
                historyActions(key,task,f).forEach(function(choice){
                    menu.push({title:choice.title,subtitle:choice.subtitle,onSelect:function(){
                        if(!current())return;
                        changeHistory(task,f,choice,function(){
                            if(!current())return;
                            note(choice.action==='reset'?'Прогресс сброшен':'Сохранено на NAS');
                            list();
                        },fail);
                    }});
                });
                show(safe(label),menu,list);
            }
            list();
        },fail);
    }
    var tasks=matches(key);
    if(tasks.length===1)return chooseTask(tasks[0]);
    show('Выберите раздачу',tasks.map(function(t){return {title:safe(t.name),subtitle:statLine(t)+' · '+t.hash.slice(0,8),onSelect:function(){chooseTask(t);}};}),leave);
}
// Keep the player choice out of Lampa account sync on other TVs.
var smbBusy=false, smbStarted=false, playerKey='ln2_device_zidoo_smb';
function useSmb(t){
    if(typeof t.zidoo!=='boolean')return false;
    try{
        var value=window.localStorage.getItem(playerKey);
        if(value==='1'||value==='0')return value==='1';
    }catch(e){}
    return t.zidoo || /\b(?:zidoo|z9x[ _-]?8k)\b/i.test((window.navigator||{}).userAgent||'');
}
function destination(t){
    return useSmb(t)?'На Zidoo':'Здесь';
}
// Only an explicit alternate-source launch sets a preference. History remains file-specific.
function saveSourceChoice(choice){
    if(!choice)return;
    call('prefer',{hash:choice.hash,key:choice.key,season:choice.season,quality:choice.quality,
        id:choice.id,name:choice.name,size:choice.size},function(){refresh();},function(){
        note('Не удалось запомнить источник сезона');
    });
}
// Revalidate the queue immediately before launch, including SMB. A restart
// invalidates all signed URLs, but never changes which file the user chose.
function playSelection(item,playlist,where,t,files,owners,restart,current,preference){
    current=current || beginOpening();
    var changed='Список изменился. Откройте его заново.';
    function fail(msg){if(current()){back(where);note(msg);}}
    call('list',{},function(res){
        if(!current())return;
        var rows=Object.create(null), stale=[], next=0;
        res.items.forEach(function(row){if(!row.pick)rows[row.hash]=row;});
        var tasks=owners || [t];
        if(tasks.some(function(task){
            var row=rows[task.hash];
            if(!row || row.key!==task.key)return true;
            task.history=row.history||{};
            if(task.instance!==res.instance && stale.indexOf(task)<0)stale.push(task);
        }))return fail(changed);
        function launch(){
            if(!current())return;
            if(next===stale.length)return playReady(item,playlist,where,t,files,owners,restart,null,preference);
            var task=stale[next++];
            call('files',{hash:task.hash},function(fresh){
                if(!current())return;
                if(fresh.hash!==task.hash || fresh.key!==task.key || fresh.pick || fresh.instance!==res.instance)return fail(changed);
                var byId=Object.create(null);
                fresh.files.forEach(function(f){if(f.video && f.priority && f.url)byId[f.id]=f;});
                for(var i=0;i<files.length;i++){
                    if(owners && owners[i]!==task)continue;
                    var file=byId[files[i].id];
                    if(!file || file.name!==files[i].name)return fail(changed);
                    files[i]=file;
                    playlist[i].url=origin+file.url;
                }
                task.history=fresh.history||{};
                task.zidoo=fresh.zidoo;
                launch();
            },fail);
        }
        launch();
    },fail);
}
// A replay of another cut must not displace a later episode. Never match
// unnamed videos across releases. A newer explicit zero unlocks the episode.
function replayFlags(t,files,owners){
    var points=Object.create(null), series=t.key && t.key.indexOf('ln-tv-')===0;
    var rows=series?fileMatches(t.key).slice():[];
    var fresh=Object.create(null);
    (owners || [t]).forEach(function(task){fresh[task.hash]=task;});
    Object.keys(fresh).forEach(function(hash){rows.push(fresh[hash]);});
    function identity(task,file){
        if(!series)return;
        var slot=episodeSlot(task,file);
        if(slot.episode && slot.season>=0)return slot.season+':'+slot.episode;
    }
    if(series)rows.forEach(function(task){
        var current=fresh[task.hash] || task;
        watchTracks(task).forEach(function(file){
            var p=saved(current,file);
            if(!p.rev)return;
            var id=identity(task,file);
            if(id && (!points[id] || points[id].rev<p.rev))points[id]=p;
        });
    });
    return files.map(function(f,i){
        var task=owners?owners[i]:t, own=saved(task,f);
        return finished(own) || finished(points[identity(task,f)] || {});
    });
}
function infuseNotice(){
    if(!config || config.syncOrigin!==page || preview)return;
    var status=/^\?vault_infuse=(saved|unchanged|expired|error|changed|failed)$/.exec(location.search);
    if(!status)return;
    var messages={
        saved:'Позиция из Infuse сохранена в Vault',
        expired:'Сеанс Infuse истёк. Позиция не изменена.',
        changed:'В Vault уже есть более свежая позиция.',
        error:'Infuse не смог открыть видео.',
        failed:'Не удалось сохранить позицию из Infuse.'
    };
    try{window.history.replaceState(window.history.state,'',location.pathname+location.hash);}catch(e){}
    if(messages[status[1]])note(messages[status[1]]);
}
function useInfuse(online){
    return !preview && config && config.syncOrigin===page && L.Platform && L.Platform.is &&
        L.Platform.is('apple') && L.Storage && L.Storage.field &&
        L.Storage.field(online?'player_torrent':'player')==='infuse';
}
function infuseStream(url,hash){
    // Keep credentials and arbitrary player query parameters off the NAS.
    return typeof url==='string' && /^https?:\/\/[^/@?]+\/[^?#]*\?link=[a-f0-9]{40}&index=\d+&(play|preload)$/i.test(url) &&
        url.toLowerCase().indexOf('?link='+hash.toLowerCase()+'&')>=0;
}
function openInfuse(item,owner,file,restart,replay,online,fallback){
    // Infuse returns only the last URL on exit. Send exactly the selected
    // file, just like Lampa's own Apple player. Never infer it from position.
    var p=saved(owner,file);
    var request={hash:owner.hash,id:file.id,rev:p.rev,url:item.url,restart:!!restart,replay:!!replay};
    if(online){
        request.online=online;
        if(!p.rev && p.time)request.hint=p.time;
    }
    launchInfuse(request,fallback);
}
function launchInfuse(request,fallback){
    var current=beginOpening();
    function failed(){
        if(!current() || document.hidden)return;
        note('Открываю без синхронизации с Infuse');
        fallback();
    }
    call('infuse',request,function(result){
        if(!current() || document.hidden)return;
        if(!result.ok || typeof result.callback!=='string' || result.callback.indexOf(origin+'/_nas/infuse/')!==0 ||
           typeof result.position!=='number' || result.position<0 || result.position%1!==0)return failed();
        var target=encodeURIComponent(result.callback);
        try{
            window.location.assign('infuse://x-callback-url/play?url='+encodeURIComponent(request.url)+
                '&position='+result.position+'&x-success='+target+'&x-error='+target);
        }catch(e){failed();}
    },failed);
}
function playReady(item,playlist,where,t,files,owners,restart,online,preference){
    openingSeries++;
    var index=playlist.indexOf(item), owner=owners?owners[index]:t;
    var replays=replayFlags(t,files,owners);
    forgetPlaylist();
    if(!online && useSmb(owner)){
        back(where);
        if(smbBusy)return;
        smbBusy=true;
        smbStarted=true;
        note('Открываю на Zidoo по SMB…');
        call('zidoo',{url:files[index].url,restart:restart || undefined,replay:replays[index] || undefined},function(){
            smbBusy=false;
            saveSourceChoice(preference);
        },function(msg){
            smbBusy=smbStarted=false;
            note(msg);
        });
        return;
    }
    // Android serializes the launch immediately. Keep the parent outside its own list.
    var launch={title:item.title,url:item.url,playlist:playlist};
    if(online)launch.torrent_hash=item.torrent_hash;
    var play={id:online?online.session:Math.floor(Math.random()*1000000000),proof:online && online.proof,file:files[index].id,
        episode:item.episode,count:files.length,listener:subscribeTimeline(),tracked:0,updates:0,
        owners:Object.create(null),queue:[],byHash:Object.create(null),order:[]};
    // A playlist survives the internal player's per-episode destroy event.
    // Weak keys let Lampa release the entries without a cleanup timer.
    if(typeof WeakMap==='function')webTimelines=new WeakMap();
    playlist.forEach(function(entry,i){
        entry.selected=entry===item;
        // Timeline callbacks can outlive the grid. Do not retain file lists or signed URLs.
        var task=owners?owners[i]:t;
        if(!play.owners[task.hash])play.owners[task.hash]={hash:task.hash,history:task.history||{}};
        var tl=playbackTimeline(play.owners[task.hash],{id:files[i].id},play,entry.episode,
            (restart && entry===item) || replays[i],replays[i]);
        if(tl){
            entry.timeline=tl;
            if(webTimelines)webTimelines.set(tl,play);
        }
    });
    if(item.timeline)launch.timeline=item.timeline;
    if(item.episode!==undefined)launch.episode=item.episode;
    if(item.season!==undefined)launch.season=item.season;
    back(where);
    saveSourceChoice(preference);
    function standard(){
        activePlay=play;
        rememberAndroid(play);
        trace(play,'launch');
        L.Player.play(launch);
        if(L.Player.playlist)L.Player.playlist(playlist);
    }
    if(useInfuse(online) && (!online || infuseStream(item.url,owner.hash)))
        return openInfuse(item,owner,files[index],restart,replays[index],online,standard);
    standard();
}
// qBittorrent and TorrServer use independent file IDs. Only the torrent
// root may be omitted by one of them. Never guess from the episode number.
function sameTorrentPath(name,otherName){
    function path(name){return String(name||'').replace(/\\/g,'/').replace(/^\/+/, '');}
    var local=path(name), other=path(otherName);
    function withoutRoot(s){return s.slice(s.indexOf('/')+1);}
    return other===local || withoutRoot(other)===local || withoutRoot(local)===other;
}
function torrentFile(f,stats){
    var found=stats.filter(function(entry){
        return entry && entry.length===f.size && typeof entry.path==='string' && sameTorrentPath(f.name,entry.path);
    });
    if(found.length!==1)return;
    var id=found[0].id;
    if(typeof id==='number' && id>=0 && id%1===0 && stats.filter(function(e){return e && e.id===id;}).length===1)return found[0];
}
// Never change global Lampa settings or forward Lampa's credentials to a
// different server. Nothing contacts this endpoint before confirmation.
function canStream(f){
    if(!f.online || preview)return false;
    if(customServer)return true;
    var ts=L.Torserver;
    try{return !!(ts && ts.hash && ts.files && ts.stream && ts.url && ts.url());}
    catch(e){return false;}
}
function directTorrServer(base){
    var pending;
    function cancel(){
        var x=pending;
        pending=null;
        if(x)x.abort();
    }
    function send(data,ok,fail){
        cancel();
        var x=pending=new XMLHttpRequest();
        function error(){
            if(pending!==x)return;
            pending=null;
            fail();
        }
        x.onload=function(){
            if(pending!==x)return;
            if(x.status!==200)return error();
            var res;
            try{res=JSON.parse(x.responseText);}catch(e){return error();}
            pending=null;
            ok(res);
        };
        x.onerror=x.ontimeout=error;
        try{
            x.open('POST',base+'/torrents',true);
            x.timeout=data.action==='add'?12000:2000;
            x.setRequestHeader('Content-Type','text/plain;charset=UTF-8');
            x.send(JSON.stringify(data));
        }catch(e){error();}
    }
    return {
        url:function(){return base;},cancel:cancel,
        hash:function(item,ok,fail){
            send({action:'add',link:item.link,save_to_db:false},ok,fail);
        },
        files:function(hash,ok,fail){send({action:'get',hash:hash},ok,fail);},
        stream:function(path,hash,id){
            return base+'/stream/'+encodeURIComponent(path.split('\\').pop().split('/').pop())+
                '?link='+hash+'&index='+id+'&play';
        }
    };
}
// The native files() callback is silent while the magnet has no metadata.
function prepareOnline(t,f,box,done,fail){
    var ts=customServer?directTorrServer(customServer):L.Torserver;
    var session=Math.floor(Math.random()*1000000000), request, timer, deadline, stopped=false;
    function stop(){
        stopped=true;
        clearTimeout(timer);clearTimeout(deadline);
        if(request && request.readyState!==4)request.abort();
        if(customServer)ts.cancel();
    }
    box.stop=stop;
    function error(msg){if(!stopped)fail(msg);}
    var unavailable='Не удалось подключиться к TorrServer. '+(customServer?
        'Проверьте TORRSERVER_URL в Portainer.':'Проверьте его в настройках Lampa.');
    var server=ts && ts.url && ts.url();
    function valid(){return !stopped && ts.url()===server;}
    var authorization, startedAt;
    var query={hash:t.hash,key:t.key,id:f.id,name:f.name,size:f.size,session:session};
    function receive(result){
        if(!valid())return error(unavailable);
        if(!result)return;
        if(result.hash && String(result.hash).toLowerCase()!==t.hash)return error('TorrServer вернул другую раздачу');
        if(!Array.isArray(result.file_stats) || !result.file_stats.length)return;
        clearTimeout(timer);
        clearTimeout(deadline);
        var match=torrentFile(f,result.file_stats);
        if(!match)return error('Не удалось точно определить файл в TorrServer.');
        function launch(latest){
            if(!valid())return error(unavailable);
            if(latest.ready)return done();
            if(!latest.proof || latest.link!==authorization.link)return error('Проверьте выбранную раздачу');
            var url=ts.stream(match.path,t.hash,match.id).replace('&preload','&play');
            done(url,session,latest);
        }
        // Metadata can take up to 90 s. Another device may have moved
        // the checkpoint, or the whole file may already be on disk.
        if(Date.now()-startedAt>2000)request=call('online',query,launch,error);
        else launch(authorization);
    }
    function poll(){
        if(!valid())return error(unavailable);
        timer=setTimeout(poll,2300);
        ts.files(t.hash,receive,function(){});
    }
    request=call('online',query,function(res){
        if(stopped)return;
        if(res.ready)return done();
        if(!server || !ts.hash || !ts.files || !ts.stream || !valid())return error(unavailable);
        if(!res.proof || res.link!=='magnet:?xt=urn:btih:'+t.hash)return error('Проверьте выбранную раздачу');
        authorization=res;
        startedAt=Date.now();
        deadline=setTimeout(function(){error('TorrServer не получил список файлов. Повторите позже.');},90000);
        ts.hash({link:res.link,title:t.name},function(result){
            if(!valid())return error(unavailable);
            if(!result || String(result.hash).toLowerCase()!==t.hash)return error('TorrServer не подтвердил раздачу');
            if(result.file_stats && result.file_stats.length)receive(result);
            else poll();
        },function(){error(unavailable);});
    },error);
}
