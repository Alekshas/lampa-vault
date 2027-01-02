var openingSeries=0, closeSeries=null, showPickerSpace=null;
// Only the open grid owns this timer. Serialize requests, including across seasons.
function watchFiles(tasks,alive,paint,key,enabled,rest,budget){
    var timer=null, request=null, generation=0, stopped=false;
    var labels=['speed','eta','noPeers','incomplete','left','progress','size'];
    var status=['state','failure','selectionStuck','recoveryRequired','startPending','reopenSelection','zidoo'];
    function differs(a,b,fields){
        return fields.some(function(field){return a[field]!==b[field];});
    }
    function samePreference(a,b){
        return a.preferredSeasons===b.preferredSeasons ||
            JSON.stringify(a.preferredSeasons||[])===JSON.stringify(b.preferredSeasons||[]);
    }
    // Commit only a complete poll. Non-structural updates retain the file
    // objects already referenced by the season tabs and their variants.
    function merge(old,fresh,changes){
        if(old===fresh)return old;
        if(!old || old.name!==fresh.name || old.season!==fresh.season || old.addedOn!==fresh.addedOn ||
            old.archived!==fresh.archived || old.restorable!==fresh.restorable || old.qbtOffline!==fresh.qbtOffline ||
            old.files.length!==fresh.files.length || old.files.some(function(f,i){
                var next=fresh.files[i];
                return f.id!==next.id || f.name!==next.name || f.video!==next.video ||
                    f.season!==next.season || f.episode!==next.episode ||
                    f.priority!==next.priority || f.size!==next.size || f.archived!==next.archived;
            })){
            changes.structure=true;
            return fresh;
        }
        if(differs(old,fresh,labels))changes.label=true;
        if(differs(old,fresh,status) || !samePreference(old,fresh) || old.historyRev!==fresh.historyRev ||
            (fresh.historyRev===undefined && JSON.stringify(old.history)!==JSON.stringify(fresh.history)))changes.tiles=true;
        labels.concat(status).forEach(function(field){old[field]=fresh[field];});
        old.choice=fresh.choice;old.opened=fresh.opened;
        old.instance=fresh.instance;old.historyRev=fresh.historyRev;old.history=fresh.history;
        old.playedAt=fresh.playedAt;old.lastWatched=fresh.lastWatched;
        old.sourceRev=fresh.sourceRev;
        old.preferredSeasons=fresh.preferredSeasons;
        old.files.forEach(function(file,i){
            var next=fresh.files[i];
            if(file.progress!==next.progress || !!file.url!==!!next.url || file.online!==next.online || file.lastUsed!==next.lastUsed)changes.tiles=true;
            file.progress=next.progress;file.url=next.url;file.online=next.online;file.lastUsed=next.lastUsed;
        });
        return old;
    }
    function wake(){
        rest.wakeGrid=null;
        clearTimeout(timer);
        if(!stopped && !document.hidden)tick();
    }
    function pause(){
        if(rest && rest.wakeGrid===wake)rest.wakeGrid=null;
        generation++;
        clearTimeout(timer);
        if(request)request.abort();
        request=null;
    }
    function stop(){
        if(stopped)return;
        stopped=true;
        pause();
        document.removeEventListener('visibilitychange',visibility);
    }
    function visibility(){
        pause();
        if(!document.hidden && !stopped)tick();
    }
    function schedule(ms){
        if(!stopped && !document.hidden)timer=setTimeout(tick,ms);
    }
    function tick(){
        if(rest && rest.wakeGrid===wake)rest.wakeGrid=null;
        if(!alive())return stop();
        if(!enabled())return schedule(1000);
        var run=generation, updated=[], rows, i=0, instance, catalog, changes={}, previous=Object.create(null);
        tasks.forEach(function(t){previous[t.hash]=t;});
        function valid(){
            if(stopped || run!==generation || document.hidden)return false;
            if(!alive()){stop();return false;}
            if(!enabled()){schedule(1000);return false;}
            return true;
        }
        function fail(){
            if(!valid())return;
            request=null;
            paint(false,true);
            schedule(15000);
        }
        function next(){
            if(!valid())return;
            request=null;
            while(i<rows.length){
                var row=rows[i++];
                if(row.pick)continue;
                var old=previous[row.hash];
                // Do not poll file lists of finished or unchanged failed releases.
                if(old && old.instance===instance && old.historyRev===row.historyRev && samePreference(old,row) &&
                    old.sourceRev===row.sourceRev && old.qbtOffline===row.qbtOffline && old.addedOn===row.addedOn &&
                    old.state===row.state && old.progress===row.progress && old.size===row.size &&
                    old.name===row.name && old.failure===row.failure && old.selectionStuck===row.selectionStuck &&
                    old.recoveryRequired===row.recoveryRequired && old.startPending===row.startPending &&
                    old.archived===row.archived && old.restorable===row.restorable &&
                    (old.archived || old.state==='error' || old.state==='missingFiles' ||
                     (old.files.length && !old.files.some(function(f){return f.video && f.priority && !f.url;})))){
                    if(old.speed!==row.speed){
                        changes.label=true;
                        updated.push({same:old,speed:row.speed});
                    }else updated.push(old);
                    continue;
                }
                request=call('files',{hash:row.hash,live:true},function(fresh){
                    if(!valid())return;
                    if(fresh.hash!==row.hash || fresh.key!==row.key || fresh.pick || fresh.instance!==instance)return fail();
                    updated.push(fresh);
                    next();
                },fail);
                return;
            }
            changes.structure=updated.length!==tasks.length;
            updated.forEach(function(fresh,i){
                var row=fresh.same || fresh;
                if(!tasks[i] || tasks[i].hash!==row.hash)changes.structure=true;
                if(fresh.same)row.speed=fresh.speed;
                tasks[i]=merge(previous[row.hash],row,changes);
            });
            tasks.length=updated.length;
            if(receiveSeasonMarks(catalog,false))changes.tiles=true;
            paint(!!(changes.structure || changes.tiles || changes.label),false,changes.structure,!!changes.tiles);
            if(rest && !stopped && canIdle() && tasks.length && tasks.every(function(t){
                return t.archived || t.progress===1 && !changing(t) && t.files.length &&
                    !t.files.some(function(f){return f.video && f.priority && !f.url;});
            })){
                rest.wakeGrid=wake;
                return schedule(15000);
            }
            schedule(1000);
        }
        request=call('list',{scope:key,seasonMarks:!preview},function(res){
            if(!valid())return;
            instance=res.instance;
            catalog=res;
            if(budget && budget(res) && tasks.some(function(t){return t.failure==='space' || t.failure==='full' || t.selectionStuck;}))changes.label=true;
            rows=res.items.concat(res.archives||[]).filter(function(r){return (r.key || 'hash-'+r.hash)===key;});
            next();
        },fail);
    }
    document.addEventListener('visibilitychange',visibility);
    schedule(1000);
    return stop;
}
// Per-device preference. Read false explicitly, since field() treats it as missing.
var spoilerSetting='ln2_hide_spoilers';
function spoilerMask(rows,season){
    if(season<0)return;
    try{
        if(String(L.Storage.get(spoilerSetting,'true'))==='false')return;
    }catch(e){}
    var seen=Object.create(null), done=Object.create(null), current=1, latest;
    rows.forEach(function(t){
        if(t.pick || !t.history)return;
        watchTracks(t).forEach(function(f){
            var p=saved(t,f);
            if(!started(p))return;
            var slot=episodeSlot(t,f);
            if(slot.season<0 || (slot.season===0)!==(season===0))return;
            if(slot.season===season){
                seen[slot.episode]=true;
                if(finished(p))done[slot.episode]=true;
            }
            if(!latest || p.rev>latest.rev)latest={rev:p.rev,season:slot.season,number:slot.episode};
        });
    });
    if(latest){
        if(season<latest.season)return;
        current=season===latest.season?latest.number:0;
        while(done[current])current++;
    }
    return function(n){return n>current && !seen[n];};
}
// Recreate one exact file. The temporary metadata selection never requests
// the whole torrent, even if the tracker metadata is no longer available.
function restoreFile(t,f,where){
    if(t.qbtOffline)return note('qBittorrent временно недоступен');
    if(preview || !savedSource(t,f) || t.archived && !t.restorable)return note('Найдите другую раздачу');
    if(pending)return note('Дождитесь завершения запроса');
    var h=t.hash, current=beginOpening(), selection, target={id:f.id,name:f.name,size:f.size};
    function fail(msg){
        pending=false;
        if(selection)cancelSelection(h,selection);
        if(current()){back(where);note(msg);}
    }
    function choose(row){
        if(!current()){if(selection)cancelSelection(h,selection);return;}
        // A TorrServer-only archive has no confirmed qBittorrent index yet.
        // Keep the original identity as proof and reject ambiguous paths.
        var matches=row.files.filter(function(file){
            return file.video && file.size===target.size && (t.torrserverArchive?
                sameTorrentPath(file.name,target.name):file.id===target.id && file.name===target.name);
        });
        if(row.hash!==h || row.key!==t.key || !!row.pick!==!!selection || matches.length!==1)
            return fail('Файл в раздаче изменился. Выберите его заново.');
        pending=true;
        submitChoice(row,{hash:h,ids:[matches[0].id],selection:selection,restore:target},function(result){
            pending=false;
            if(current()){back(where);note(selectionMessage(result));}
            refresh(function(){invalidate();});
        },fail);
    }
    if(!t.archived)return choose(t);
    pending=true;
    call('add',{archive:h,key:t.key,pick:true,restore:target},function(row){
        pending=false;
        if(row.hash!==h || !row.pick || !row.selection)return fail('Раздача изменилась. Откройте список заново.');
        selection=row.selection;
        waitForFiles(h,selection,where,choose,fail,current);
    },fail);
}
// The saved list may contain just one previously played file. Get the full
// manifest from a stopped, ticketed task before offering a size or a picker.
function prepareArchive(t,current,ready,failed){
    if(preview || t.qbtOffline || !t.archived || !t.restorable || !t.sourceRev)
        return failed('Раздача недоступна для скачивания');
    if(pending)return failed('Дождитесь завершения запроса');
    var h=t.hash, selection;
    function fail(msg){
        pending=false;
        if(selection)cancelSelection(h,selection);
        if(current())failed(msg);
    }
    pending=true;
    call('add',{archive:h,key:t.key,pick:true,sourceRev:t.sourceRev},function(ticket){
        pending=false;
        if(ticket.hash!==h || ticket.existing || !ticket.pick || !ticket.selection)
            return fail('Раздача изменилась. Откройте список заново.');
        selection=ticket.selection;
        if(!current())return cancelSelection(h,selection);
        waitForFiles(h,selection,'ln_seasons',function(row){
            if(!row.pick || row.hash!==h || row.key!==t.key || !(row.fullSize>0) || !(row.fileCount>0))
                return fail('Список файлов изменился. Откройте раздачу заново.');
            ready(row,selection);
        },fail,current,function(restore){if(current())failed(null,!restore);});
    },fail);
}
// Imported TorrServer films can have an earlier Lampa position but no
// Vault checkpoint. Use it only as a launch hint, never over a reset.
function archivedMoviePoint(t,f,history){
    if(!t.archived || !t.torrserverArchive || (t.key||'').indexOf('ln-movie-')!==0 ||
        history && f.id in history || t.files.filter(visibleVideo).length!==1 || !vaultLocal())return;
    var p=vaultProfile().points[t.key];
    if(!p || !(p.time>0 && p.duration>=p.time) || !isFinite(p.duration) || finished(p))return;
    var hint=normalized(p.percent,p.time,p.duration);
    if(hint.time && !finished(hint)){hint.rev=0;return hint;}
}
function openSeasons(key,where,resume,remembered,startTasks,picker,restart,suggestion){
    if(closeSeries)closeSeries();
    var rows=fileMatches(key), tasks=[], owns=beginOpening();
    var title=key.indexOf('ln-tv-')===0?'Все серии':'Раздачи', warning='', active=L.Activity.active(), pos=0;
    var movie=active && (active.movie || active.card);
    if(movieKey(movie)===key)title=movie.title||movie.name||title;
    if(movieKey(movie)!==key)try{movie=L.Storage.get(cardSlot(key),'{}').data;}catch(e){}
    if(movie && movie.title)title=movie.title;
    function fail(msg){if(owns()){back(where);note(msg);}}
    function next(){
        if(!owns() || (resume && resume.current && !resume.current()))return;
        if(pos===rows.length){
            var groups=displayGroups();
            if(warning)note(warning);
            if(!tasks.length){back(where);return;}
            if(!groups.length)startTasks=true;
            tasks.forEach(function(t){t.watch=summary(t,true);});
            var at=0, index=0, selected, target=remembered||(restart?resume:vaultContinuation(key,tasks,false));
            if(resume && resume.quick && target && (target.hash!==resume.hash || target.id!==resume.id))target=null;
            while(at<groups.length && groups[at].remote)at++;
            if(target)groups.forEach(function(g,s){
                g.items.forEach(function(it,i){it.variants.forEach(function(v){
                    if(v.t.hash===target.hash && v.f.id===target.id){at=s;index=i;selected=v;}
                });});
            });
            if(!selected && groups[at]){
                // A missing early episode may precede the only playable file.
                var local=groups[at].items;
                for(var k=0;k<local.length;k++)if(local[k].best && local[k].best.f.url){index=k;break;}
            }
            if(resume && selected && selected.f.url && tasks.length===rows.length)return start(groups[at],selected,true);
            var pending=resume && selected && canStream(selected.f) && tasks.length===rows.length;
            if(resume && !pending)note('История изменилась. Выберите серию.');
            var preselect;
            if(suggestion && !warning && tasks.length===rows.length){
                // Recheck the history, release and file identity after fetching the live manifests.
                var actual=vaultContinuation(key,tasks,true);
                if(actual && actual.action===suggestion.action && actual.number===suggestion.number &&
                    actual.season===suggestion.season && actual.hash===suggestion.hash &&
                    actual.id===suggestion.id && actual.name===suggestion.name){
                    if(actual.action==='download')preselect=actual;
                    if(actual.action==='date')groups.forEach(function(group,s){
                        if(group.number===actual.season)group.items.forEach(function(it,i){
                            if(it.episode===actual.number){at=s;index=i;}
                        });
                    });
                }else note('Список изменился. Выберите серию.');
            }
            render(at,index,pending?selected:null,preselect,groups);
            return;
        }
        var row=rows[pos++];
        call('files',{hash:row.hash},function(t){
            if(groupKey(t)===key && !t.pick)tasks.push(t);
            if(!t.files.length && !t.reopenSelection && !awaitingMetadata(t) && !t.torrserverArchive)warning='Для части загрузок ещё нет списка файлов';
            next();
        },function(msg){warning=msg;next();});
    }
    function start(group,v,fresh,fromStart,preference){
        var q=seasonQueue(group,v,title,preference);
        if(!q.selected)return fail('Серия пока недоступна');
        var valid=fresh && q.tasks.every(function(task){return task.instance===v.t.instance;});
        (valid?playReady:playSelection)(q.selected,q.items,where,v.t,q.files,q.tasks,fromStart || fresh && restart,null,preference);
    }
    function displayGroups(){
        var groups=seasonGroups(tasks);
        if(!picker && !warning && key.indexOf('ln-tv-')===0)return withCalendar(groups,key);
        return groups;
    }
    function render(at,index,pendingPlay,preselect,groups){
        var g=groups[at], col=4, top=false, tab=at, closed=false;
        var root=jq('<div class="ln-episodes" role="dialog" aria-modal="true" aria-labelledby="ln-heading"><div class="ln-sheet"><div class="ln-header"><button type="button" class="ln-back" aria-label="Назад" tabindex="-1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4l-8 8 8 8"/></svg></button><strong id="ln-heading"></strong><small class="ln-device"></small><span></span></div><div class="ln-tabs"></div><div class="ln-tiles"></div><div class="ln-foot"></div></div></div>').appendTo('body');
        var tabs=root.find('.ln-tabs'), grid=root.find('.ln-tiles'), foot=root.find('.ln-foot');
        var sourceInfo=jq('<div class="ln-link-note"><b></b><small></small></div>');
        if(sourceInfo.insertBefore)sourceInfo.insertBefore(foot);
        var stopWatch, offline=false, hideStill, drawerOpen=false, dismissDrawer, cells=[], fileRows=[];
        var stillMarkup='<img alt="" loading="lazy" decoding="async"><div class="ln-shade"></div>';
        function paintStill(cell,path){
            var previous=cell.data('lnStill');
            if(previous===path || (!previous && !path))return;
            var img=cell.find('img'), url=artwork(path,'w300');
            if(previous===undefined)img.on('load',function(){
                if(this.complete && this.naturalWidth)this.style.opacity=1;
            });
            cell.data('lnStill',path||'');
            img[0].style.opacity=0;
            if(url)img.attr('src',url);
            else img.removeAttr('src');
        }
        root.find('strong').text(title);
        var backdrop=artwork(movie && movie.backdrop_path,'w1280');
        if(backdrop)root[0].style.setProperty('--ln-backdrop','url("'+backdrop.replace(/["\\\n\r]/g,'')+'")');
        root.find('.ln-device').text('На Zidoo · SMB').toggle(!picker && useSmb(tasks[0]));
        function alive(){
            if(!closed && (!owns() || !document.body.contains(root[0])))close();
            return !closed;
        }
        function goBack(){
            if(busy || drawerOpen || !alive())return;
            if(ask)answer(false);else if(page)page.back();else exit();
        }
        // Mouse/touch users have no remote. Keep Back outside the TV focus order.
        root.find('.ln-back').on('click',goBack);
        function episodeColumns(){
            var width=window.innerWidth || 1280;
            return width<=540?2:width<700?3:width<800?4:5;
        }
        function layout(){
            col=page?Math.min(page.columns,episodeColumns()):episodeColumns();
            if(page && /^(task|releases|history|archive)$/.test(page.mode) && window.innerWidth<520)col=1;
            grid.css('grid-template-columns','repeat('+col+', minmax(0,1fr))');
            fileRows=!page && g && g.number<0?groupRows(g,col):[];
        }
        function resize(){
            if(closed)return;
            preferred=null;
            layout();
            if(!ask)highlight();
        }
        if(window.addEventListener)window.addEventListener('resize',resize);
        closeSeries=close;
        var spaceRequest=null;
        function leavePicker(){
            if(!showPickerSpace)return;
            if(page && page.restore)page.restore();
            showPickerSpace=null;
            if(spaceRequest)spaceRequest.abort();
            spaceRequest=null;
            root.find('.ln-header span').removeClass('ln-space ln-short');
        }
        function close(){
            if(closed)return;
            if(window.removeEventListener)window.removeEventListener('resize',resize);
            if(window.removeEventListener)window.removeEventListener('keydown',restoreControl,true);
            closed=true;
            if(dismissDrawer)dismissDrawer(false);
            if(ask && ask.stop)ask.stop();
            if(stopWatch)stopWatch();
            leavePicker();
            closeSeries=null;
            if(calendarView && calendarView.key===key)calendarView=null;
            root.remove();
            L.Controller.add('ln_seasons',{});
        }
        function exit(){
            close();
            if(picker)picker.back();else back(where);
        }
        var tv=key.indexOf('ln-tv-')===0, page=null, lastIndex={}, taskIndex=0, revision=0, busy=false;
        var ask=null, preferred=null, ascent=null, originTile=null;
        // Keep the starting tile while Up crosses the rows on the way to the tabs.
        function locationOfTile(){
            return g && g.items[index] && {number:g.number,id:g.items[index].id,index:index};
        }
        function rememberOrigin(){
            if(page || top || !g)return;
            originTile=ascent || locationOfTile();
            if(originTile)lastIndex[g.number]=originTile.index;
            ascent=null;
        }
        function returnToEpisodes(){
            var dest=at;
            if(originTile)groups.forEach(function(group,i){
                if(group.number!==originTile.number)return;
                dest=i;
                group.items.forEach(function(item,j){
                    if(item.id===originTile.id)lastIndex[group.number]=j;
                });
            });
            season(dest,false);
        }
        var solo=!tv && tasks.length===1;
        if(!tv && !solo){
            var preferred=movieSources().reduce(preferredSource,null);
            if(preferred)taskIndex=tasks.indexOf(preferred.t);
        }
        root.attr('data-theme',String(paletteIndex));
        root[0].style.setProperty('--ln-accent',themes[paletteIndex][0]);
        root[0].style.setProperty('--ln-line',themes[paletteIndex][1]);
        function reload(){
            if(busy)return;
            busy=true;
            foot.text('Обновляю список…');
            refresh(function(){
                busy=false;
                if(!alive())return;
                close();invalidate();
                if(fileMatches(key).length)openSeasons(key,where,null,null,true);
                else back(where);
            },function(msg){busy=false;if(!closed){describe();note(msg);}});
        }
        function currentTask(h){
            return tasks.filter(function(t){return t.hash===h;})[0];
        }
        function updateTab(){
            tabs.children().removeClass('ln-current').attr('aria-current','false').eq(page?page.tab:at).addClass('ln-current').attr('aria-current','true');
        }
        function card(name,desc,run,kind,hint){
            return {name:name,desc:desc,run:run,kind:kind||'',hint:hint||desc};
        }
        function paintOption(cell,o){
            cell.find('b').text(o.name);
            cell.find('small').text(o.desc||'');
            cell.find('em').text(o.meta||'').toggle(!!o.meta);
            cell.find('i').css('width',o.bar||'0%');
        }
        function panel(label,options,prev,mode,columns,selected,keepTop){
            if(!alive() || !options.length)return;
            leavePicker();
            if(!page && g && !top)lastIndex[g.number]=index;
            preferred=ascent=null;
            revision++;
            var section=picker?0:mode==='history'?at:(tv?groups.length:0);
            page={title:label,items:options,back:prev,mode:mode,tab:section};
            root.attr('data-view',mode);grid.removeClass('ln-frames');
            page.columns=columns||2;layout();
            index=Math.min(selected||0,options.length-1);
            if(!keepTop || mode==='film'){top=false;tab=section;}
            updateTab();
            root.find('.ln-header span').removeClass('ln-planned').text(label);
            grid.empty().attr('data-mode',mode);
            options.forEach(function(o,i){
                var cell=jq('<div class="selector" role="button"><em></em><b></b><small></small><i></i></div>').appendTo(grid);
                if(o.kind)cell.addClass(o.kind);
                paintOption(cell,o);
                bind(cell,false,i,function(){if(!busy && page && page.items[i]===o)o.run();});
                if(o.hash || o.more)cell.on('hover:long',function(){if(alive() && !ask && !busy && !drawerOpen && o.more)o.more();});
            });
            grid.scrollTop(0);
            L.Controller.collectionSet(root);
            focus();
        }
        function releaseName(t){
            return 'Раздача '+(tasks.indexOf(t)+1)+' · '+sourceName(t.name,t.files[0] && t.files[0].name);
        }
        function releaseTitle(t){
            if(!tv)return t.name;
            var parts=seasonGroups([t]).map(function(part){
                if(part.number<0)return part.title;
                var ranges=[], start, end;
                function save(){ranges.push(start===end?String(start):start+'–'+end);}
                part.items.forEach(function(item){
                    if(end!==undefined && item.episode!==end+1)save();
                    if(end===undefined || item.episode!==end+1)start=item.episode;
                    end=item.episode;
                });
                save();
                return part.title+(part.items.length===1?' · Серия ':' · Серии ')+ranges.join(', ');
            });
            return parts.length===1 && parts[0]==='Другие файлы'?sourceName(t.name,t.files[0] && t.files[0].name):parts.join(' / ') || torrentLabel(t);
        }
        function optionTask(t,i,knownTitle){
            if(t.archived){
                var saved=card(knownTitle || releaseTitle(t),t.name,function(){
                    taskIndex=i;taskPage(t.hash);
                },'ln-release','ОК — действия с раздачей');
                saved.meta=t.qbtOffline?'qBittorrent недоступен':'Сохранённая раздача';
                saved.hash=t.hash;
                return saved;
            }
            var files=t.files.filter(function(f){return f.video && f.priority;});
            var ready=files.filter(function(f){return f.url;}).length;
            var other=t.files.filter(function(f){return f.video && !f.priority;}).length;
            var first=files[0], amount=volume(t.size);
            var stateLabel=releaseStatus(t);
            if(stateLabel==='Скачано' && ready<files.length)stateLabel='Файлы недоступны';
            var desc=awaitingMetadata(t)?stateLabel:stateLabel+' · '+amount;
            if(other)desc+=' · Ещё '+counted(other,'файл','файла','файлов');
            var o=card(knownTitle || releaseTitle(t),desc,function(){
                taskIndex=i;taskPage(t.hash);
            },'ln-release',first?first.name:t.name);
            o.meta=tv?releaseName(t):'Раздача '+(i+1);
            o.hash=t.hash;
            if(tv && !preview && !problem(t) && other){
                o.more=function(){taskIndex=i;pickMore(t.hash);};
                o.hint='Удерживайте ОК, чтобы докачать серии   ·   '+t.name;
            }
            if(t.selectionStuck)o.hint=recovery(t);
            if(problem(t))o.hint=problem(t)+' · '+recovery(t);
            if(t.progress<1)o.bar=pct(t.progress);
            if(!tv && files.length===1){
                o.meta=first.url?status({t:t,f:first}):stateLabel;o.desc=amount;
                o.bar=first.url?'':pct(first.progress);
            }
            return o;
        }
        function releases(keepTop){
            if(solo)return taskPage(tasks[0].hash,keepTop===true);
            var list=tasks.map(function(t,i){return optionTask(t,i);});
            panel('Раздачи · '+tasks.length,list,tv && g?returnToEpisodes:exit,'releases',2,taskIndex,keepTop===true);
        }
        function filmStatus(o,v){
            var f=v.f, p=saved(v.t,f);
            o.name=f.url?(started(p)&&!finished(p)?'▶ Продолжить':'▶ Смотреть'):status(v);
            o.desc=[f.url?progressText(p):releaseStatus(v.t,true),bytes(f.size)].filter(Boolean).join('  ·  ');
            o.bar=f.url?'':pct(f.progress);
            o.hint=problem(v.t)?recovery(v.t):f.name.split('/').pop();
        }
        function transferMenu(t,files){
            if(preview || problem(t) || t.archived)return '';
            if(awaitingMetadata(t) && !t.files.length){
                return t.addedOn>0 && t.size===0 && t.progress===0 && t.key===key?'empty':'metadata';
            }
            if(!tv && files.length===1 && !savedSource(t,files[0]) && files[0].progress<1 && !files[0].url)
                return canStream(files[0])?'stream':'waiting';
            return '';
        }
        function downloadArchive(t,full){
            if(!alive() || busy || ask)return;
            var view=page;
            function current(){return alive() && page===view;}
            function restore(msg,quiet){
                busy=false;
                if(!current() || quiet)return;
                L.Controller.toggle('ln_seasons');
                if(msg)note(msg);
            }
            busy=true;
            foot.text('Получаю список файлов…');
            prepareArchive(t,current,function(row,ticket){
                function discard(){cancelSelection(t.hash,ticket);}
                function choose(){
                    close();
                    openSeasons(key,where,null,null,false,{task:row,title:title,selection:ticket,
                        back:function(){back(where);discard();}});
                }
                if(!full)return choose();
                restore();
                if(!current())return discard();
                var amount=counted(row.fileCount,'файл','файла','файлов')+' · '+volume(row.fullSize);
                var box=choiceBox(root,'Скачать всю раздачу?',t.name,amount,'Скачать',function(yes){
                    if(ask===box)answer(yes);
                });
                box.el.addClass('ln-online');
                box.stop=discard;
                box.download=function(){
                    busy=true;
                    foot.text('Передаю запрос в qBittorrent…');
                    submitChoice(row,{hash:t.hash,selection:ticket,allFiles:true},function(result){
                        busy=false;
                        if(result.pick){
                            if(!current())return discard();
                            note(result.notice);
                            return choose();
                        }
                        if(current()){note(selectionMessage(result));reload();}
                        else refresh(function(){invalidate();});
                    },function(msg){discard();restore(msg);});
                };
                ask=box;
                L.Controller.collectionSet(box.el);askFocus(0);
                readSpace(function(space){
                    if(ask===box && current())box.el.find('small').text(amount+' · '+spaceLine(space,row.fullSize).replace(/(\d)\.(\d)/g,'$1,$2'));
                });
            },restore);
        }
        function unlinkArchive(t){
            var parts=tv?seasonGroups([t]):[], choices=[];
            function confirm(label,ids){
                if(!alive() || busy || ask)return;
                var heading=ids?'Отвязать от раздела «'+label+'»?':'Отвязать раздачу от карточки?';
                var box=choiceBox(root,heading,t.name,'История, таймкоды и файлы сохранятся. В TorrServer ничего не изменится.',
                    'Отвязать',function(yes){if(ask===box)answer(yes);});
                box.unlink={hash:t.hash,key:key,sourceRev:t.sourceRev,confirm:true,ids:ids};
                ask=box;
                L.Controller.collectionSet(box.el);askFocus(0);
            }
            if(parts.length<2)return confirm('',null);
            parts.forEach(function(part){
                var ids=[];
                part.items.forEach(function(item){
                    item.variants.forEach(function(v){ids.push(v.f.id);});
                });
                choices.push(card(part.title,counted(ids.length,'файл','файла','файлов'),function(){
                    confirm(part.title,ids);
                },'','Остальные разделы сохранят связь с этой раздачей'));
            });
            choices.push(card('Вся раздача','',function(){confirm('',null);},'ln-danger','Убрать связь со всей карточкой'));
            panel('Что отвязать?',choices,function(){taskPage(t.hash);},'archive');
        }
        function taskPage(h,keepTop,selectedFile){
            var t=currentTask(h);
            if(!alive())return;
            if(!t)return releases();
            var options=[], files=t.files.filter(visibleVideo).sort(sortFiles);
            if(t.archived){
                if(t.torrserverArchive && !files.length)options.push(card('Мои торренты','Список файлов пока недоступен',function(){
                    exit();L.Activity.push({component:'mytorrents',title:'Мои торренты',page:1});
                }));
                if(!preview && !t.qbtOffline && t.restorable && t.sourceRev){
                    options.push(card('Скачать раздачу','Все файлы',function(){downloadArchive(t,true);},
                        '','Перед скачиванием покажем полный размер'));
                    options.push(card(tv?'Выбрать серии':'Выбрать файлы','',function(){downloadArchive(t,false);},
                        '','Скачать только отмеченные файлы'));
                }
                // Movies have no season grid. Keep playback and history reachable.
                function movieAction(f){
                    var item=card(files.length===1?'Открыть фильм':f.name.split('/').pop(),
                        status({t:t,f:f}),function(){fileMenu(h,f.id);},'ln-file',f.name);
                    item.more=function(){fastSaved(h,f.id);};
                    return item;
                }
                if(!tv && files.length===1)options.unshift(movieAction(files[0]));
                if(!tv && files.length>1)options.unshift(card('Файлы фильма','',function(){
                    panel(t.name,files.map(movieAction),function(){taskPage(h);},'archive');
                }));
                options.push(card('Найти другую раздачу',t.restorable?'':'Эту ссылку нельзя использовать повторно',searchFiles));
                if(!preview && !t.qbtOffline && t.sourceRev)options.push(card('Отвязать раздачу','',function(){
                    unlinkArchive(t);
                },'ln-danger','Убрать связь в Vault, сохранив историю и файлы'));
                panel('Сохранённая раздача · '+t.name,options,solo?exit:releases,'archive',2,0,keepTop);
                return;
            }
            var menu=transferMenu(t,files);
            var film=!tv && (files.length===1 || !!menu);
            var retry=retryLabel(t);
            if(retry)options.push(card(retry,releaseStatus(t)+' · '+pct(t.progress),function(){
                if(busy || closed)return;
                busy=true;
                foot.text('Передаю запрос в qBittorrent…');
                resumeDownload(t,function(token){
                    busy=false;
                    if(token){
                        if(!alive())return cancelSelection(h,token);
                        close();return details(h,where,key,false,false,undefined,false,token);
                    }
                    if(!closed)releases();
                },function(msg){busy=false;if(!closed){describe();note(msg);}});
            },'ln-retry',recovery(t)));
            var additional=t.files.filter(function(f){return f.video && !f.priority;});
            if(tv && !preview && !problem(t) && additional.length){
                var numbered=additional.every(function(f){return episodeSlot(t,f).episode!==undefined;});
                options.push(card((numbered?'Докачать серии':'Докачать файлы')+' · '+additional.length,
                    'Выбрать файлы',function(){pickMore(h,true);},'ln-additional','Уже выбранные файлы сохранятся'));
            }
            if(tv && !t.recoveryRequired && !t.reopenSelection && !menu)options.push(card('Назначить сезон',typeof t.season==='number'?seasonLabel(t.season):'Автоматически',function(){assign(h,0);}));
            if(!tv && !preview && !problem(t) && t.files.some(function(f){return f.video && !f.priority;}))options.push(card('Докачать файлы','Выбрать файлы',function(){pickMore(h);}));
            if(menu==='stream')options.unshift(card('Смотреть через TorrServer','',function(){
                startVariant(h,files[0].id);
            },'ln-film',files[0].name));
            if(menu)options.push(card('Найти другую раздачу','',searchFiles,'',t.name));
            if(menu==='empty')options.push(card('Отменить загрузку','',function(){
                cancelEmpty(t);
            },'ln-danger','Убрать задачу из qBittorrent без удаления файлов'));
            if(!preview && !t.recoveryRequired && t.files.length)options.push(card('Удалить раздачу','',function(){review(h);},'ln-danger','Вся раздача вместе с файлами'));
            if(!tv && !menu)files.forEach(function(f){
                var v={t:t,f:f}, info=identify(t,f);
                var o=card(info.episode===undefined?f.name.split('/').pop():'Серия '+info.episode,
                    status(v)+'   ·   '+bytes(f.size),function(){
                        var actual=findFile(h,f.id);
                        if(actual && savedSource(actual.t,actual.f))return fileMenu(h,f.id);
                        if(!actual || !actual.f.url){note('Файл пока недоступен');return;}
                        close();var item={title:safe(title),url:origin+actual.f.url};playSelection(item,[item],where,actual.t,[actual.f]);
                    },'ln-file',f.name);
                o.file=f.id;o.owner=h;
                if(savedSource(t,f))o.more=function(){fastSaved(h,f.id);};
                if(info.season!==undefined)o.name='С'+info.season+' · '+o.name;
                if(film){
                    o.kind='ln-film';
                    filmStatus(o,v);options.unshift(o);
                }else options.push(o);
            });
            if(!options.length){
                options.push(card('Назад',problem(t)||'Список видео пока недоступен',solo?exit:releases,'',t.recoveryRequired?recovery(t):'Список обновится автоматически'));
                keepTop=false;
            }
            var selectedIndex=0;
            if(selectedFile!==undefined)options.forEach(function(o,i){if(o.file===selectedFile)selectedIndex=i;});
            panel(taskCaption(t,files.length),options,solo?exit:releases,film?'film':'task',film?1:2,selectedIndex,keepTop);
            root.attr('data-transfer',menu?'yes':'no');
            page.owner=h;page.retry=retry;page.recovery=t.recoveryRequired;page.transfer=menu;
        }
        function taskCaption(t,count){
            var status=releaseStatus(t);
            if(!tv)return status==='Скачано'?'Файлов: '+count:status;
            return 'Раздача '+(tasks.indexOf(t)+1)+' · '+(status==='Скачано'?releaseTitle(t):status);
        }
        function findFile(h,id){
            var t=currentTask(h), f=t && t.files.filter(function(x){return x.id===id;})[0];
            if(f)return {t:t,f:f};
        }
        function searchFiles(){findRelease(key,L.Activity.active(),exit);}
        // A movie pack can include extras or several cuts. Never treat a
        // random file in that pack as an alternative to the selected film.
        function movieSources(){
            var choices=[];
            tasks.forEach(function(t){
                var files=t.files.filter(visibleVideo);
                if(files.length===1)choices.push({t:t,f:files[0]});
            });
            return choices;
        }
        function alternatives(it,v){
            var choices=tv?it.variants:movieSources();
            if(!tv && !choices.some(function(o){return o.f===v.f;}))return [];
            return choices.filter(function(o){return o.f!==v.f && (o.f.url || canStream(o.f));});
        }
        function offerSearch(msg,label){
            var box=choiceBox(root,'Найти другую раздачу?',label,msg,'Найти',function(yes){
                if(ask===box)answer(yes);
            },true);
            box.el.addClass('ln-online');
            box.start=function(){answer(false);searchFiles();};
            ask=box;
            L.Controller.collectionSet(ask.el);askFocus(0);
        }
        function offerOnline(group,it,v,fromStart,quick,preference){
            if(!alive() || ask || busy || picker || !canStream(v.f))return;
            var f=v.f, t=v.t, p=archivedMoviePoint(t,f,t.history) || saved(t,f);
            var label=tv?group.title+' · '+it.label:it.label;
            var detail=!fromStart && p.time && !finished(p)?'Продолжить с '+clock(p.time):status(v);
            detail='Через TorrServer'+(detail && detail!=='Онлайн'?' · '+detail:'');
            var box=choiceBox(root,quick?'Подключение к TorrServer':'Смотреть без скачивания?',title+' · '+label,detail,'Да',function(yes){
                if(ask===box)answer(yes);
            },true);
            box.el.addClass('ln-online');
            ask=box;
            box.start=function(){
                if(box.waiting || document.hidden)return;
                box.waiting=true;
                box.buttons.eq(0).attr('aria-disabled','true');
                box.el.find('small').text('Получаю список файлов TorrServer…');
                askFocus(1);
                function current(){return alive() && ask===box;}
                prepareOnline(t,f,box,function(url,session,auth){
                    if(!current())return;
                    if(document.hidden || !document.body.contains(root[0]))return answer(false);
                    close();
                    if(!url){
                        saveSourceChoice(preference);
                        var ref={hash:t.hash,id:f.id};
                        return openSeasons(key,where,ref,ref,false,null,fromStart);
                    }
                    var entry={title:safe(title+' · '+label),url:url,torrent_hash:t.hash,episode:it.episode};
                    if(it.season>=0)entry.season=it.season;
                    var hint=!fromStart && archivedMoviePoint(t,f,auth.history), history=auth.history;
                    if(hint){history={};history[f.id]=hint;}
                    playReady(entry,[entry],where,{hash:t.hash,history:history},[f],null,fromStart,
                        {session:session,proof:auth.proof},preference);
                },function(msg){
                    if(!current())return;
                    answer(false);
                    if(alternatives(it,v).length)fileMenu(t.hash,f.id,msg);
                    else if(savedSource(t,f))offerSearch(msg,label);
                    else note(msg);
                });
            };
            L.Controller.collectionSet(ask.el);askFocus(0);
            if(quick)box.start();
        }
        function withVariant(h,id,found){
            if(!alive() || busy || drawerOpen || ask)return;
            groups.some(function(group){
                return group.items.some(function(it){
                    return it.variants.some(function(v){
                        if(v.t.hash!==h || v.f.id!==id)return false;
                        found(group,it,v);
                        return true;
                    });
                });
            });
        }
        function startVariant(h,id,fromStart,quick,manual){
            withVariant(h,id,function(group,it,v){
                var preference=manual && !preview && tv && group.number>0 ?
                    {manual:true,hash:h,key:v.t.key,season:group.number,quality:videoQuality(v.t,v.f),
                        id:id,name:v.f.name,size:v.f.size}:null;
                if(v.f.url){close();start(group,v,false,fromStart,preference);}
                else if(canStream(v.f))offerOnline(group,it,v,fromStart,quick,preference);
                else if(savedSource(v.t,v.f))searchFiles();
                else note(problem(v.t)?recovery(v.t):status(v));
            });
        }
        function fastSaved(h,id){
            withVariant(h,id,function(group,it,v){
                if(canStream(v.f))return offerOnline(group,it,v,false,true);
                if(!alternatives(it,v).length)return searchFiles();
                fileMenu(h,id);
            });
        }
        function fileMenu(h,id,failed){
            withVariant(h,id,function(group,it,v){
                var f=v.f, t=v.t, p=archivedMoviePoint(t,f,t.history) || saved(t,f), archived=savedSource(t,f);
                var resume=p.time && !finished(p), opts=[], extra=group.number<0, others=alternatives(it,v);
                function row(icon,label,fn,hint){
                    opts.push({icon:icon,title:label,subtitle:hint,run:function(){
                        drawerOpen=false;
                        if(alive()){focus();fn();}
                    }});
                }
                if(f.url || canStream(f)){
                    row(f.url?vaultIcons.play:vaultIcons.stream,resume?'Продолжить':finished(p)?'Смотреть заново':'Смотреть',
                        function(){startVariant(h,id,false,archived);},resume?clock(p.time):f.url?'':'TorrServer');
                    if(resume)row(vaultIcons.restart,'Начать сначала',function(){startVariant(h,id,true,archived);});
                }
                var focusRow=0;
                if(others.length){
                    if(failed)focusRow=opts.length;
                    opts.push({icon:vaultIcons.more,title:'Другой источник',stay:true,run:function(render,backTo){
                        render(others.map(function(o){
                            return {icon:o.f.url?vaultIcons.disk:vaultIcons.stream,
                                title:sourceName(o.t.name,o.f.name),
                                subtitle:[videoQuality(o.t,o.f),volume(o.f.size)].filter(Boolean).join(' · '),run:function(){
                                    if(alive())startVariant(o.t.hash,o.f.id,false,true,true);
                                }};
                        }),0,function(render){render(opts,backTo);});
                    }});
                }
                var needsSearch=archived && !canStream(f) && !others.length;
                if(needsSearch)row(vaultIcons.search,'Найти другую раздачу',searchFiles);
                if(!preview && !t.qbtOffline && archived && (t.restorable || f.archived && !t.archived)){
                    row(vaultIcons.download,'Скачать',function(){
                        if(pending)return note('Дождитесь завершения запроса');
                        exit();restoreFile(t,f,where);
                    },volume(f.size));
                }
                if(!preview && !t.qbtOffline && (f.url || archived))historyActions(key,t,f).forEach(function(choice){
                    var label=choice.action==='done' && !extra?'Отметить просмотренной':choice.title;
                    row(choice.action==='done'?vaultIcons.check:vaultIcons.restart,label,function(){
                        busy=true;
                        changeHistory(t,f,choice,function(){
                            busy=false;
                            if(!alive())return;
                            if(page)taskPage(h,false,id);
                            else repaint(true,offline,false,true);
                        },function(msg){busy=false;if(alive())note(msg);});
                    },choice.action==='import'?choice.subtitle:'');
                });
                if(!page)row(vaultIcons.disk,'К раздаче',function(){
                    rememberOrigin();
                    taskIndex=tasks.indexOf(t);
                    taskPage(h,false,id);
                });
                if(!needsSearch)row(vaultIcons.search,'Найти другую раздачу',searchFiles);
                if(vaultPanel)return;
                drawerOpen=true;
                dismissDrawer=vaultDrawer({title:extra && tv?it.label:title,
                    subtitle:failed || (extra?sourceName(t.name,f.name):group.title+' · '+it.label),
                    rows:opts,focus:focusRow,cancel:function(){drawerOpen=false;if(alive())focus();},
                    closed:function(){drawerOpen=false;dismissDrawer=null;}});
            });
        }
        function pickMore(h,fromTask,proposed){
            var t=currentTask(h), files=t.files.filter(function(f){return t.pick || !f.priority;}).sort(sortFiles);
            if(!files.length)return note('Нет файлов для выбора');
            var checks=Object.create(null), sections=[], lookup=Object.create(null);
            files.forEach(function(f){
                var slot=tv && f.video?episodeSlot(t,f):{season:-1};
                var n=slot.season, part=lookup[n];
                if(!part){
                    part=lookup[n]={number:n,list:[],last:0};
                    sections.push(part);
                }
                part.list.push({file:f,episode:slot.episode,hint:f.name});
            });
            sections.sort(function(a,b){return (a.number>0?a.number:1000-a.number)-(b.number>0?b.number:1000-b.number);});
            sections.forEach(function(part){
                if(part.number<0)return;
                part.list.sort(function(a,b){return a.episode-b.episode || sortFiles(a.file,b.file);});
            });
            var initial=0;
            if(proposed)sections.forEach(function(part,i){
                part.list.forEach(function(item,j){
                    if(item.file.id===proposed.id && item.file.name===proposed.name){
                        checks[item.file.id]=true;initial=i;part.last=j;
                    }
                });
            });
            var capacity, header=root.find('.ln-header span'), section=-1, submitButton;
            var prevCalendar=calendarView;
            function prev(){
                if(picker || proposed)return exit();
                leavePicker();
                buildTabs();
                if(tv && !fromTask)releases();else taskPage(h);
            }
            function selected(){return files.filter(function(f){return checks[f.id];});}
            function submit(){
                if(closed || busy || page!==view)return;
                var chosen=selected();
                if(!chosen.some(function(f){return f.video;}))return note('Отметьте хотя бы одно видео');
                busy=true;
                foot.text('Передаю выбор на NAS…');
                submitChoice(t,{hash:h,ids:chosen.map(function(f){return f.id;}),selection:picker?picker.selection:undefined},function(result){
                    busy=false;
                    if(!alive())return refresh(function(){invalidate();});
                    note(selectionMessage(result));
                    if(!picker && !proposed)return reload();
                    close();back(where);refresh(function(){invalidate();});
                },function(msg){
                    busy=false;
                    if(!closed){describe();note(msg);}
                });
            }
            function total(){
                var chosen=selected(), size=chosen.reduce(function(n,f){return n+f.size;},0);
                var hint=chosen.length?' · '+chosen.length+' · '+volume(size):'';
                submitButton.text('Скачать'+hint).attr('aria-disabled',chosen.some(function(f){return f.video;})?'false':'true');
                if(capacity!==undefined){
                    var need=chosen.length ? fileNeed(t,chosen) : 0;
                    var short=capacity && typeof capacity.free==='number' && need>0 &&
                        capacity.free-(capacity.pendingBytes||0)<need;
                    header.text(spaceLine(capacity,need)).toggleClass('ln-short',!!short);
                }
            }
            function paintStills(){
                if(!alive() || page!==view || section<0)return;
                var slot=calendars[key+':'+sections[section].number], data=slot && slot.data;
                var stills=data && data.stills || {};
                var mask=spoilerMask(picker?fileMatches(key):tasks,sections[section].number);
                view.items.forEach(function(o,i){
                    if(!o.episode)return;
                    var cell=grid.children().eq(i);
                    cell.toggleClass('ln-spoiler',!!(mask && mask(o.episode)));
                    paintStill(cell,stills[o.episode]);
                });
            }
            function switchSection(i,stay){
                if(i>=sections.length || closed || page!==view)return;
                if(section!==i){
                    if(section>=0)sections[section].last=index;
                    section=i;
                    var part=sections[i];
                    view.items=part.list;
                    view.tab=i+1;
                    index=part.last;
                    preferred=ascent=null;
                    root.attr('data-stills',part.number>=0?'yes':'no');
                    grid.empty();
                    part.list.forEach(function(o,j){
                        var file=o.file, ep=o.episode, label=ep?'Серия '+ep:file.name.split('/').pop();
                        var cell=jq('<div class="selector ln-choice" role="button">'+(ep?stillMarkup:'')+
                            '<b></b><small></small><span class="ln-check"></span></div>').appendTo(grid);
                        cell.find('b').text(label);
                        cell.find('small').text(volume(file.size));
                        cell.attr('aria-label',label+' · '+volume(file.size)+' · '+file.name).attr('title',file.name);
                        function mark(){cell.attr('aria-pressed',checks[file.id]?'true':'false');}
                        mark();
                        bind(cell,false,j,function(){
                            if(page!==view || section!==i)return;
                            checks[file.id]=!checks[file.id];
                            mark();total();describe();
                        });
                    });
                    grid.scrollTop(0);
                    updateTab();L.Controller.collectionSet(root);
                    paintStills();
                    if(part.number>0)requestCalendar(key,part.number,true);
                }
                if(!stay){top=false;tab=view.tab;focus();}
            }
            var view={mode:'more',back:prev,columns:5,switchSection:switchSection,restore:function(){calendarView=prevCalendar;}};
            page=view;revision++;
            root.attr('data-view','more');
            header.removeClass('ln-planned').addClass('ln-space').text(t.pick?'Выберите файлы':'Докачать файлы');
            tabs.empty();
            submitButton=action('Скачать',submit).addClass('ln-submit');
            sections.forEach(function(part,i){
                action(part.number>=0?seasonLabel(part.number):tv?'Другие файлы':'Файлы',function(){switchSection(i,false);});
            });
            grid.addClass('ln-frames').attr('data-mode','more');
            layout();
            calendarView={key:key,paint:paintStills};
            showPickerSpace=function(res){
                if(!alive() || page!==view)return;
                capacity=res && {free:res.free,pendingBytes:res.pendingBytes};
                total();
            };
            total();switchSection(initial,!!proposed);
            if(proposed){top=true;tab=0;focus();}
            spaceRequest=readSpace(showPickerSpace);
        }
        function change(route,payload){
            if(busy || closed)return;
            busy=true;
            foot.text('Сохраняю изменения…');
            call(route,payload,function(){
                busy=false;
                if(route==='delete')note('Раздача удалена через qBittorrent');
                if(route==='cancel')note('Загрузка отменена');
                if(route==='unlink')note(payload.ids?'Связь с разделом убрана':'Раздача отвязана от карточки');
                if(alive())reload();else refresh(function(){invalidate();});
            },function(msg){busy=false;if(!closed){describe();note(msg);}});
        }
        function answer(yes){
            if(!ask || !alive() || busy)return;
            if(yes && (ask.token || ask.cancelTask || ask.download || ask.unlink) && (document.hidden || !ask.el[0].getClientRects().length ||
                (L.Controller.enabled && L.Controller.enabled().name!=='ln_seasons')))yes=false;
            if(yes && ask.start)return ask.start();
            var box=ask;ask=null;
            box.el.remove();L.Controller.collectionSet(root);focus();
            if(yes && box.download)return box.download();
            if(box.stop)box.stop();
            if(yes && box.token)change('delete',{token:box.token,confirm:true});
            if(yes && box.cancelTask)change('cancel',box.cancelTask);
            if(yes && box.unlink)change('unlink',box.unlink);
        }
        function askFocus(i){if(ask)choiceFocus(ask,i);}
        function cancelEmpty(t){
            if(!alive() || busy || ask || !page || page.owner!==t.hash || transferMenu(t,t.files)!=='empty')return;
            var box=choiceBox(root,'Отменить загрузку?',t.name,'Из qBittorrent будет убрана только пустая задача. Файлы останутся на диске.',
                'Убрать задачу',function(yes){if(ask===box)answer(yes);});
            box.cancelTask={hash:t.hash,key:t.key,addedOn:t.addedOn,confirm:true};
            ask=box;
            L.Controller.collectionSet(ask.el);askFocus(0);
        }
        function review(h){
            var stamp=++revision;
            call('review',{key:key,hashes:[h]},function(info){
                if(!alive() || revision!==stamp || ask || !page || page.owner!==h)return;
                if(info.hash!==h || info.key!==key || !info.files || !info.files.length || !info.token)return note('Состав недоступен');
                var total=(tv?torrentLabel(info)+' · ':'')+'Файлов в раздаче: '+info.files.length+' · Загружено ≈ '+volume(info.size)+' · Удаление необратимо';
                var box=choiceBox(root,'Удалить раздачу и файлы?',info.name,total,'Удалить файлы',function(yes){
                    if(ask===box)answer(yes);
                });
                ask=box;
                ask.token=info.token;
                L.Controller.collectionSet(ask.el);askFocus(0);
            },function(msg){if(!closed && stamp===revision)note(msg);});
        }
        function seasonLabel(n){return n===0?'Спецвыпуски':'Сезон '+n;}
        function assign(h,offset){
            var selectedTask=currentTask(h);
            if(!selectedTask)return releases();
            var items=[], info=calendarHints(key), numbers=listedSeasons(info);
            if(!numbers.length){
                try{info=L.Storage.get(cardSlot(key),'{}').data.lnSeasons;}catch(e){}
                numbers=listedSeasons(info);
            }
            // Older saved cards can lack the full page's episode list.
            groups.some(function(g){
                var slot=calendars[key+':'+g.number], data=slot && slot.data;
                if(!data || !data.split || g.number>data.split)return false;
                info=splitSeasonInfo(info,{seasons_count:data.split});
                numbers=listedSeasons(info);
                return true;
            });
            function prev(){taskPage(h);}
            function opt(n){
                var count=info && info[n] && episodeNumber(info[n].count);
                var slot=calendars[key+':'+n];
                if(slot && slot.data && slot.data.split)count=slot.data.count;
                items.push(card(n<0?'Автоматически':seasonLabel(n),count?episodeCount(count):'',function(){
                    change('season',{hash:h,season:n});
                },'','Только для файлов без явного номера сезона'));
            }
            opt(-1);
            if(numbers.length){
                numbers.forEach(opt);
                return panel('Раздача '+(tasks.indexOf(selectedTask)+1)+' · '+releaseTitle(selectedTask),items,prev,'assign',4);
            }
            if(offset)items.push(card('Ранее','',function(){assign(h,offset-20);}));
            for(var i=offset;i<offset+20;i++)opt(i);
            if(offset<980)items.push(card('Далее','',function(){assign(h,offset+20);}));
            panel('Раздача '+(tasks.indexOf(selectedTask)+1)+' · '+releaseTitle(selectedTask),items,prev,'assign',4);
        }
        function select(i){
            if(!alive() || page || busy)return;
            index=i;
            var it=g.items[i];
            if(it.air){
                if(!it.air.aired)return note(it.label+' · '+airLabel(it.air.date));
                return searchFiles();
            }
            var v=it.best;
            if(savedSource(v.t,v.f))return fileMenu(v.t.hash,v.f.id);
            startVariant(v.t.hash,v.f.id);
        }
        function season(i,stay){
            leavePicker();
            if(!page && g && !top)lastIndex[g.number]=index;
            preferred=ascent=null;
            if(page && tv && !picker)groups=displayGroups();
            revision++;page=null;at=i;tab=i;g=groups[i];top=stay;
            index=Math.min(lastIndex[g.number]||0,g.items.length-1);
            fill();
            if(!stay)focus();
            if(tv && !picker)requestCalendar(key,g.number,true);
        }
        function changeTab(i){
            if(page && page.mode==='more'){
                if(i>0)page.switchSection(i-1,true);
                return;
            }
            if(picker)return;
            if(!page && g && !top)lastIndex[g.number]=index;
            if(i<groups.length && tv){
                if(page || at!==i)season(i,true);
            }else if(i===(tv?groups.length:0) && (!page || page.mode!=='releases'))releases(true);
        }
        function searchLabel(v){
            if(!tv)return 'Найти фильм';
            return episodeSlot(v.t,v.f).season>=0?'Найти серию':'Найти раздачу';
        }
        function status(v){
            var f=v.f;
            if(f.url)return progressText(saved(v.t,f))||'▶ Смотреть';
            if(savedSource(v.t,f))return canStream(f)?progressText(saved(v.t,f))||'Онлайн':searchLabel(v);
            var info=transfer(v.t);
            if(info.kind==='error')return (f.progress===1?'Недоступно': 'Ошибка')+' · '+pct(f.progress);
            if(info.kind==='checking')return 'Проверка файла';
            if(f.progress===1)return 'Файл недоступен';
            if(info.kind==='stuck' || info.kind==='queued')return info.label;
            var text=info.kind==='stalled' || info.kind==='paused'?info.label:f.progress?'Загрузка':'Ожидание';
            return text+' · '+pct(f.progress);
        }
        function highlight(){
            if(!alive())return;
            var elem=top?tabs.children().eq(tab):page?grid.children().eq(index):cells[index];
            root.find('.ln-hot').removeClass('ln-hot');
            elem.addClass('ln-hot');
            domFocus(elem);
            var view=top?tabs[0]:grid[0], a=elem[0].getBoundingClientRect(), b=view.getBoundingClientRect();
            var activeTab=tabs.children().eq(top?tab:page?page.tab:at)[0];
            if(activeTab){
                var rect=activeTab.getBoundingClientRect(), bounds=tabs[0].getBoundingClientRect();
                tabs[0].scrollLeft+=rect.left<bounds.left+6?rect.left-bounds.left-6:Math.max(0,rect.right-bounds.right+6);
            }
            if(top)return describe();
            var edge=b.top+6;
            if(!page && g.number<0 && (!index || g.items[index-1].best.t!==g.items[index].best.t))
                edge+=elem[0].offsetHeight*.43 || 0;
            view.scrollTop+=a.top<edge?a.top-edge:Math.max(0,a.bottom-b.bottom+6);
            describe();
        }
        function describe(){
            foot.toggleClass('ln-other-hint',!!(!page && g && g.number<0));
            sourceInfo.toggle(false);
            if(offline){foot.text('Нет связи с NAS. Повтор через 15 с');return;}
            if(page){
                if(page.mode==='more'){
                    if(top)return foot.text(tab===0?'ОК — начать загрузку   ·   Назад — отменить':'↓  Перейти к файлам   ·   Назад — отменить');
                    return foot.text('ОК — отметить  ·  Назад — отменить  ·  '+page.items[index].hint);
                }
                foot.text(top?'← →  Выбрать вкладку    ·    ↓  Перейти к списку':page.items[index].hint||'Назад — вернуться');
                return;
            }
            if(top && seasonCheckInstance && canMarkSeason(g))
                return footerAction('Открыть сезон',g.title,'Отметки сезона');
            var item=g.items[index], v=item.best;
            if(!top && item.air && item.air.aired && !item.fresh){
                sourceInfo.find('b').text(item.label);
                sourceInfo.find('small').text('Для этой серии нет сохранённой раздачи.');
                sourceInfo.toggle(true);
            }
            if(!top && v && savedSource(v.t,v.f)){
                var p=saved(v.t,v.f), can=canStream(v.f), pointText=p.time && !finished(p)?clock(p.time):'';
                var actionLabel=can?(pointText?'Продолжить с '+pointText:'Смотреть')+' через TorrServer':searchLabel(v);
                if(g.number>=0){
                    sourceInfo.find('b').text(item.label+(pointText?' · '+pointText+(p.duration?' из '+clock(p.duration):''):''));
                    sourceInfo.find('small').text(can?'Раздача сохранена. Можно смотреть без скачивания.':v.f.online?'Настройте TorrServer или найдите другую раздачу.':'У этой серии нет доступного источника.');
                    sourceInfo.toggle(true);
                }
                return footerAction('Действия',g.number<0?v.f.name:sourceName(v.t.name,v.f.name),actionLabel);
            }
            if(g.number<0){
                if(top)return foot.text('← →  Выбрать вкладку    ·    ↓  Перейти к файлам');
                if(v.f.url){
                    var playback=saved(v.t,v.f);
                    return footerAction(finished(playback)?'Смотреть заново':playback.time?'Продолжить с '+clock(playback.time):'Смотреть',v.f.name);
                }
                return foot.text(releaseName(v.t)+'\n'+v.f.name+(problem(v.t)?' · '+problem(v.t):''));
            }
            if(!top && item.air){
                if(item.air.aired){
                    var title=item.fresh?'Вышла '+item.episode+'-я серия':item.label;
                    var hint=' · ОК — найти раздачу';
                    if(item.fresh && foot.html)return foot.html('<span class="ln-new">'+safe(title)+'</span>'+hint);
                    return foot.text(title+hint);
                }
                return foot.text(item.label+' · '+(item.air.date?'Ожидается выход · ':'')+airLabel(item.air.date));
            }
            if(!top && problem(v.t))return foot.text(problem(v.t)+' · '+recovery(v.t));
            if(!top && canStream(v.f)){
                var progress=saved(v.t,v.f);
                return foot.text('ОК — смотреть через TorrServer'+(progress.time && !finished(progress)?' с '+clock(progress.time):''));
            }
            if(!top && v.f.url){
                var point=saved(v.t,v.f);
                var action=finished(point)?'Смотреть заново':point.time?'Продолжить с '+clock(point.time):'Смотреть';
                var info=[v.f.size?bytes(v.f.size).replace('.',','):'',point.duration?clock(point.duration):''].filter(Boolean).join(' · ');
                return footerAction(action,item.label+' · '+info);
            }
            foot.text(top?'← →  Выбрать вкладку    ·    ↓  Перейти к сериям':(index+1)+' / '+g.items.length+'   ·   '+v.f.name.split('/').pop());
        }
        function footerAction(label,note,hold){
            if(typeof foot.html!=='function')return foot.text(label+' · '+note);
            foot.html('<div class="ln-keys"><strong><kbd>ОК</kbd>'+safe(label)+'</strong><em>'+safe(note)+'</em><span><kbd>Долгое ОК</kbd>'+safe(hold||'Действия')+'</span></div>');
        }
        function focus(){
            if(!alive() || ask || drawerOpen)return;
            var elem=top?tabs.children().eq(tab):page?grid.children().eq(index):cells[index];
            L.Controller.collectionFocus(elem,root);
            highlight();
        }
        var pointerX, pointerY;
        function bind(node,header,i,run){
            // Lampa emits hover:hover on mouseenter, even when a new page
            // appears beneath a stationary pointer. Only real motion may
            // move focus. Sync Navigator as well as the visible highlight.
            node.on('mousemove',function(e){
                if(!alive() || ask || drawerOpen || busy || (pointerX===e.clientX && pointerY===e.clientY))return;
                pointerX=e.clientX;pointerY=e.clientY;
                if(top===header && (header?tab:index)===i)return;
                L.Controller.collectionFocus(node,root);
            }).on('hover:focus',function(){
                if(!alive() || ask || drawerOpen || busy)return;
                if(header && !top)rememberOrigin();
                if(!header && (top || i!==index))preferred=ascent=null;
                top=header;
                if(top){if(tab!==i){tab=i;changeTab(i);}}else index=i;
                highlight();
            }).on('hover:enter',function(){if(alive() && !ask && !busy && !drawerOpen)run();});
        }
        function action(label,fn){
            var i=tabs.children().length;
            var node=jq('<div class="selector" role="button"></div>').text(label).appendTo(tabs);
            bind(node,true,i,fn);
            return node;
        }
        function canMarkSeason(group){
            return !picker && !preview && /^ln-tv-[1-9]\d{0,13}$/.test(key) &&
                group && group.number>0 && group.number<=999;
        }
        function seasonMenu(n){
            if(!alive() || !top || page || !g || g.number!==n || busy || drawerOpen || ask || vaultPanel ||
                !seasonCheckInstance || L.Controller.enabled().name!=='ln_seasons')return;
            var state=seasonCheck(key,n), instance=seasonCheckInstance, options=[];
            var slot=calendars[key+':'+n], hint=calendarHints(key)[n];
            // A season premiere alone doesn't tell us how many episodes aired.
            if(slot && !slot.until){
                foot.text('Загружаю список серий…');
                var viewRevision=revision;
                slot.onLoaded=function(){if(revision===viewRevision)seasonMenu(n);};
                return;
            }
            var known=slot && slot.data || hint && (hint.last || hint.count===1);
            var released=known?releasedNumbers(seasonPlan(key,n)):[];
            function restore(){
                if(!alive() || L.Controller.enabled().name!=='ln_seasons')return;
                repaint(true,offline,true);
                focus();
            }
            function save(action){
                if(!alive() || busy)return;
                busy=true;
                foot.text('Сохраняю отметки…');
                call('season-marks',{key:key,season:n,instance:instance,rev:state.rev,
                    action:action,episodes:action==='mark'?released:[]},function(res){
                    busy=false;
                    receiveSeasonMarks(res,false);
                    restore();
                },function(msg){
                    busy=false;
                    note(msg);
                    restore();
                    refresh();
                });
            }
            if(released.some(function(number){return !episodeChecked(key,n,number);}))
                options.push({icon:vaultIcons.check,title:'Отметить просмотренным',run:function(){save('mark');}});
            if(state.episodes.length)
                options.push({icon:vaultIcons.restart,title:'Снять отметки сезона',run:function(){save('clear');}});
            if(!options.length){
                describe();
                return note(known?'Нет серий с подтверждённым выходом':'Не удалось получить даты выхода серий');
            }
            drawerOpen=true;
            var details=[title];
            if(released.length)details.push('Вышло '+episodeCount(released.length));
            if(state.episodes.length)details.push('Отмечено вручную '+state.episodes.length);
            dismissDrawer=vaultDrawer({title:g.title,subtitle:details.join(' · '),rows:options,
                footer:'Таймкоды и статус сериала сохранятся.',cancel:restore,
                closed:function(){drawerOpen=false;dismissDrawer=null;}});
        }
        function holdSeason(node,i){
            if(!alive() || drawerOpen || ask || busy || vaultPanel || !canMarkSeason(groups[i]) ||
                (page && page.mode==='more') || tabs.children()[i]!==node[0])return;
            if(!top)rememberOrigin();
            top=true;tab=i;
            changeTab(i);
            focus();
            if(!seasonCheckInstance)return note('Для отметок сезона нужно обновить сервер Vault');
            var n=g.number;
            requestCalendar(key,n,true);
            seasonMenu(n);
        }
        function paintSeasonTabs(){
            if(!tv || picker || (page && page.mode==='more'))return;
            var items=tabs.children();
            groups.forEach(function(group,i){
                if(canMarkSeason(group))items.eq(i).text(group.title+(seasonChecked(key,group.number)?' ✓':''));
            });
        }
        function buildTabs(){
            tabs.empty();
            if(picker)return;
            if(tv)groups.forEach(function(group,i){
                var button=action(group.title+(group.number<0?' · '+group.items.length:''),function(){season(i,false);});
                if(canMarkSeason(group))button.on('hover:long',function(){holdSeason(button,i);});
            });
            action('Раздачи',function(){releases(false);});
            paintSeasonTabs();
        }
        function counts(){
            if(page)return;
            var label='Скачано '+g.ready+' из '+(g.planned?episodeCount(g.planned):g.items.length);
            var size=0, linked=[], hasActive=false;
            g.items.forEach(function(it){
                if(it.best && savedSource(it.best.t,it.best.f) && canStream(it.best.f))linked.push(it.episode);
                it.variants.forEach(function(v){
                    if(savedSource(v.t,v.f))return;
                    hasActive=true;
                    size+=Math.round((v.f.size||0)*(v.f.progress||0));
                });
            });
            if(!hasActive){
                var first=linked[0], last=linked[linked.length-1];
                label=linked.length && g.number>=0?
                    (linked.length===1?'Серия '+first:last-first+1===linked.length?'Серии '+first+'–'+last:episodeCount(linked.length))+' через TorrServer':'Нет скачанных файлов';
            }else if(g.number<0)label=counted(g.items.length,'файл','файла','файлов');
            if(size)label+=' · '+bytes(size).replace('.',',');
            root.find('.ln-header span').toggleClass('ln-planned',hasActive).text(label);
        }
        function paintCell(cell,it){
            var checked=episodeChecked(key,it.season,it.episode);
            cell.toggleClass('ln-season-mark',checked);
            cell.toggleClass('ln-spoiler',!!(it.still && hideStill && hideStill(it.episode)));
            paintStill(cell,it.still);
            if(it.air){
                var line=it.air.aired?'Найти серию':airLabel(it.air.date);
                var airStamp='air:'+line+it.fresh+checked;
                if(cell.data('lnStamp')===airStamp)return;
                cell.data('lnStamp',airStamp).toggleClass('ln-fresh',it.fresh && !checked)
                    .toggleClass('ln-future',!it.air.aired).toggleClass('ln-search',it.air.aired)
                    .removeClass('ln-watched ln-wait ln-error');
                cell.find('b').text(it.label);
                cell.find('.ln-quality').text('');
                cell.find('u').text('');
                cell.find('small').text(line);
                cell.attr('aria-label',it.label+(checked?' · Просмотрено':'')+' · '+line);
                cell.find('i').css('width','0%');
                return;
            }
            var v=it.best, p=saved(v.t,v.f), archive=savedSource(v.t,v.f), stream=archive && canStream(v.f);
            var fraction=v.f.url || archive?(finished(p)?0:p.percent):Math.floor(v.f.progress*100);
            var label=it.label+(it.variants.length>1?'  ×'+it.variants.length:''), line=status(v);
            var source=it.season<0?releaseName(v.t):'';
            var quality=it.season>=0?videoQuality(v.t,v.f):'';
            var stamp=[label,line,fraction,!!v.f.url,problem(v.t),source,archive,stream,p.duration,quality,checked].join('|');
            if(cell.data('lnStamp')===stamp)return;
            if(source){
                cell.attr('title',source+' · '+v.f.name);
                cell.find('em').text(source);
            }
            cell.data('lnStamp',stamp).removeClass('ln-search ln-future ln-fresh')
                .toggleClass('ln-error',!archive && !!problem(v.t)).toggleClass('ln-wait',!archive && !v.f.url)
                .toggleClass('ln-saved-file',!!archive).toggleClass('ln-watched',!!(v.f.url || archive) && finished(p));
            if(!source && typeof cell.find('u').html==='function')
                cell.find('u').html(archive?(stream?vaultIcons.play:vaultIcons.search):'');
            cell.find('b').text(label);
            cell.find('.ln-quality').text(quality);
            cell.attr('aria-label',[label,quality,checked?'Просмотрено':'',line].filter(Boolean).join(' · '));
            if(source && (v.f.url || archive)){
                var duration=p.duration?clock(p.duration):'';
                line=finished(p)?'✓ '+(duration || 'Просмотрено'):p.time?clock(p.time)+(duration?' из '+duration:''):
                    archive?(stream?'Онлайн':searchLabel(v)):duration || volume(v.f.size);
            }else if(!source && (v.f.url || archive)){
                cell.toggleClass('ln-partial',started(p) && !finished(p));
                line=finished(p)?'✓':p.time?clock(p.time):'';
                if(finished(p))fraction=0;
            }
            cell.find('small').text(line);
            cell.find('i').css('width',fraction+'%');
        }
        function repaint(changed,failed,structural,tiles){
            var connectionChanged=offline!==failed;
            offline=failed;
            // The two-minute threshold can pass without a change in qBittorrent.
            if(!changed && !structural && !(page && !failed && tasks.some(awaitingMetadata))){
                if(connectionChanged)describe();
                return;
            }
            if(!tasks.length){
                close();back(where);refresh(function(){invalidate();});
                note('Раздача больше не найдена');return;
            }
            root.find('.ln-device').toggle(!picker && useSmb(tasks[0]));
            solo=!tv && tasks.length===1;
            if(!structural && !tiles && !page){if(connectionChanged)describe();return;}
            if(tiles && !structural)groups.forEach(updateVariants);
            var fresh=structural?displayGroups():groups, old=g, prev=groups, oldTab=tab, oldIndex=index;

            function locate(list,prop,value){
                for(var j=0;j<list.length;j++)if(list[j][prop]===value)return j;
                return 0;
            }
            groups=fresh;
            at=old?locate(groups,'number',old.number):0;
            var focused=structural && !page && !top && old && old.items[oldIndex] && old.items[oldIndex].best;
            var moved=-1;
            if(focused)groups.some(function(group,n){
                return group.items.some(function(it,j){
                    if(!it.variants || !it.variants.some(function(v){
                        return v.t.hash===focused.t.hash && v.f.id===focused.f.id;
                    }))return false;
                    at=n;moved=j;return true;
                });
            });
            g=groups[at];
            var newTabs=prev.length!==groups.length || prev.some(function(o,i){
                return o.number!==groups[i].number || (o.number<0 && o.items.length!==groups[i].items.length);
            });
            if(newTabs && tv){
                tab=oldTab<prev.length?locate(groups,'number',prev[oldTab].number):groups.length+oldTab-prev.length;
                buildTabs();
            }else paintSeasonTabs();
            if(moved>=0)tab=at;
            if(!page && !g)return releases();
            if(page){
                if(newTabs)page.tab=tv?groups.length:0;
                if(page.mode==='releases' && structural){
                    taskIndex=locate(tasks,'hash',page.items[index].hash);
                    return releases(top);
                }
                if(page.owner){
                    var current=currentTask(page.owner);
                    if(!current)return releases();
                    taskIndex=locate(tasks,'hash',page.owner);
                    // If retry disappears after an external start, never move focus to Delete.
                    var visible=current.files.filter(visibleVideo);
                    if(structural || page.recovery!==current.recoveryRequired || page.retry!==retryLabel(current) ||
                        (page.mode!=='archive' && page.transfer!==transferMenu(current,visible))){
                        var selected=page.items[index];
                        return taskPage(page.owner,top,selected && selected.file);
                    }
                    if(page.mode==='task' || page.transfer)root.find('.ln-header span').text(taskCaption(current,visible.length));
                }
                if(newTabs){
                    updateTab();if(!ask){L.Controller.collectionSet(root);focus();}
                }
                var entries=grid.children();
                page.items.forEach(function(o,i){
                    if(page.mode==='releases' && i<tasks.length){
                        var update=optionTask(tasks[i],i,o.name);
                        o.name=update.name;o.meta=update.meta;o.desc=update.desc;o.bar=update.bar;o.hint=update.hint;o.more=update.more;
                        paintOption(entries.eq(i),o);
                    }else if(o.kind==='ln-retry'){
                        o.desc=releaseStatus(current)+' · '+pct(current.progress);
                        paintOption(entries.eq(i),o);
                    }else if(o.owner){
                        var file=findFile(o.owner,o.file);
                        if(file){
                            if(o.kind==='ln-film')filmStatus(o,file);
                            else o.desc=status(file)+'   ·   '+bytes(file.f.size);
                            paintOption(entries.eq(i),o);
                        }
                    }
                });
                if(!ask)describe();
                return;
            }
            if(tv && !picker)requestCalendar(key,g.number,true);
            if(newTabs || (moved>=0 && (old.number!==g.number || moved!==oldIndex)) || !old ||
                (structural && g.number<0) || old.items.length!==g.items.length || old.items.some(function(it,i){return it.id!==g.items[i].id;})){
                index=moved>=0?moved:old && old.items[oldIndex]?locate(g.items,'id',old.items[oldIndex].id):0;
                fill();focus();return;
            }
            // Keep the same DOM nodes, scroll offset and remote focus during downloads.
            hideStill=spoilerMask(tasks,g.number);
            g.items.forEach(function(it,i){paintCell(cells[i],it);});
            counts();describe();
        }
        buildTabs();
        function fill(){
            root.attr('data-view','episodes');
            root.attr('data-stills',g.number>=0?'yes':'no');
            layout();grid.addClass('ln-frames').attr('data-mode','episodes');
            updateTab();
            counts();
            grid.empty();
            cells=[];
            hideStill=spoilerMask(tasks,g.number);
            g.items.forEach(function(it,i){
                if(g.number<0 && (!i || g.items[i-1].best.t!==it.best.t)){
                    var t=it.best.t, pack=jq('<div class="ln-pack"><b></b><small></small></div>').appendTo(grid);
                    pack.find('b').text(sourceName(t.name,it.best.f.name));
                    pack.find('small').text(t.archived?(canStream(it.best.f)?'TorrServer':'Сохранённая раздача'):t.size?volume(t.size):'');
                }
                var cell=jq('<div class="selector'+(g.number<0?' ln-other':'')+'" role="button">'+
                    (g.number<0?'<em></em>':stillMarkup+'<u aria-hidden="true"></u><span class="ln-quality"></span>')+
                    '<b></b><small></small><i></i></div>').appendTo(grid);
                cells.push(cell);
                paintCell(cell,it);
                bind(cell,false,i,function(){select(i);});
                cell.on('hover:long',function(){
                    var v=g.items[i] && g.items[i].best;
                    if(!page && v && savedSource(v.t,v.f))fastSaved(v.t.hash,v.f.id);
                    else if(!page && v)fileMenu(v.t.hash,v.f.id);
                    else if(!page && it.air && it.air.aired && !drawerOpen && !ask && !busy && alive())searchFiles();
                });
            });
            grid.scrollTop(0);
            L.Controller.collectionSet(root);
        }
        function step(x,y){
            if(!alive() || busy || drawerOpen)return;
            if(ask){if(x)askFocus(x>0?1:0);return;}
            var count=page?page.items.length:g.items.length;
            if(top){
                tab=Math.max(0,Math.min(tabs.children().length-1,tab+x));
                if(x)changeTab(tab);
                if(y>0){top=false;if(page && page.mode==='more')tab=page.tab;}
            }else if(page && page.mode==='more' && ((y>0 && (Math.floor(index/col)+1)*col>=count) || (y<0 && index<col))){
                top=true;tab=0;preferred=null;
            }else if(page && page.mode==='film'){
                index=Math.max(0,Math.min(count-1,index+x+y));
            }else if(fileRows.length && !page){
                var line=fileRows[index], start=line.start, adjacent=fileRows[index+x];
                if(x){
                    preferred=ascent=null;
                    if(adjacent && (adjacent===line || adjacent.task!==line.task))index+=x;
                }else if(y<0 && !start){
                    rememberOrigin();
                    preferred=null;
                    top=true;tab=at;
                }else{
                    if(y<0 && !ascent)ascent=locationOfTile();
                    if(y>0)ascent=null;
                    if(preferred===null)preferred=index-start;
                    var next=fileRows[y<0?start-1:line.end+1];
                    if(next)index=Math.min(next.start+preferred,next.end);
                }
            }else if(y<0 && index<col){
                rememberOrigin();
                preferred=null;
                top=true;tab=page?page.tab:at;
            }else{
                if(!page && y<0 && !ascent)ascent=locationOfTile();
                if(x || y>0)ascent=null;
                var row=Math.floor(index/col), to=index+x;
                if(x)preferred=null;
                if(y){
                    if(preferred===null)preferred=index%col;
                    if((row+y)*col<count)to=Math.min((row+y)*col+preferred,count-1);
                }
                if(to>=0 && to<count && (!x || row===Math.floor(to/col)))index=to;
            }
            focus();
        }
        // A late full-card refresh can reactivate the page behind the
        // dialog. Restore ownership before Lampa handles the next key.
        function restoreControl(e){
            if(!alive() || closeSeries!==close || !L.Controller.enabled || !root[0].getClientRects ||
                !/^(8|13|27|37|38|39|40|461|10009)$/.test(e.keyCode) ||
                !root[0].getClientRects().length || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target && e.target.tagName))return;
            var name=L.Controller.enabled().name;
            if(name!=='ln_seasons' && (name===where || /^(content|full_start|full_descr|full_actor|head|menu)$/.test(name))){
                L.Controller.toggle('ln_seasons');
            }
        }
        if(window.addEventListener)window.addEventListener('keydown',restoreControl,true);
        root.on('keydown',function(e){
            if(e.key!=='Tab' || !alive() || ask || busy)return;
            e.preventDefault();e.stopPropagation();
            var delta=e.shiftKey?-1:1, length=page?page.items.length:g.items.length;
            if(page && page.mode==='film'){
                top=false;index=(index+delta+length)%length;focus();
            }else if(top){
                if(tab+delta>=0 && tab+delta<tabs.children().length)step(delta,0);
                else{top=false;index=delta>0?0:length-1;focus();}
            }else if(index+delta>=0 && index+delta<length){
                index+=delta;focus();
            }else{
                top=true;tab=page?page.tab:at;focus();
            }
        });
        var targetItem=pendingPlay && g.items[index];
        L.Controller.add('ln_seasons',{toggle:function(){
                if(!alive())return;
                if(drawerOpen){L.Controller.collectionSet(root);}
                else if(ask){L.Controller.collectionSet(ask.el);askFocus(0);}
                else if(page || cells.length){L.Controller.collectionSet(root);focus();}
                else if(picker)pickMore(picker.task.hash);
                else if(preselect)pickMore(preselect.hash,false,preselect);
                else if(startTasks || !tv || !g){startTasks=false;releases(false);}
                else{fill();focus();}
            },back:goBack,
            left:function(){step(-1,0);},right:function(){step(1,0);},
            up:function(){step(0,-1);},down:function(){step(0,1);}});
        L.Controller.toggle('ln_seasons');
        if(pendingPlay && !closed)offerOnline(g,targetItem,pendingPlay,!!restart,resume && resume.quick);
        if(!picker && !preselect && tv && !closed && g){
            calendarView={key:key,paint:function(){
                if(!alive() || busy || ask || drawerOpen || (page && page.mode==='more'))return;
                repaint(true,offline,true);
            }};
            requestCalendar(key,g.number,true);
        }
        if(!picker && !closed)stopWatch=watchFiles(tasks,alive,repaint,key,function(){
            return !busy && !ask && !drawerOpen && (!page || /^(task|releases|film)$/.test(page.mode));
        },idle,readBudget);
    }
    if(picker){
        tasks=[picker.task];title=picker.title;
        return render(0,0,null,null,[]);
    }
    if(!rows.length)return fail('Загрузка больше не найдена');
    next();
}
// Metadata can arrive well after the initial magnet request. Keep the
// same selection alive, with at most one outstanding read per dialog.
function waitForFiles(h,selection,where,ready,failed,current,cancelled){
    var started=Date.now(), request, timer, overlay, closed=false, controller='ln_metadata';
    pending=true;
    var reason='За 2 минуты список файлов не получен. Проверьте связь с NAS.';
    var deadline=setTimeout(expire,120000);
    function expire(){
        if(closed)return;
        close();failed(reason);
    }
    function waiting(){
        if(closed)return false;
        if(!current())cancel(false);
        else if(Date.now()-started>=120000)expire();
        return !closed;
    }
    function close(){
        closed=true;pending=false;
        clearTimeout(deadline);
        if(timer)clearTimeout(timer);
        if(request && request.abort)request.abort();
        if(overlay){
            overlay.remove();
            L.Controller.add(controller,{});
        }
    }
    function cancel(restore){
        if(closed)return;
        close();
        if(cancelled)cancelled(restore);
        else if(restore && current())back(where);
        cancelSelection(h,selection);
    }
    function status(message,timeout){
        var elapsed=Math.floor((Date.now()-started)/1000);
        reason=timeout;
        if(!overlay && L.Controller.add && L.Controller.collectionFocus && L.Component){
            overlay=jq('<div class="ln-veil ln-card-veil ln-metadata"><div class="ln-ask" role="dialog" aria-modal="true" aria-label="Выбор файлов"><strong>Получаю список файлов</strong><p aria-live="polite"></p><small></small><div class="ln-choices"><div class="selector ln-hot" role="button">Отмена</div></div></div></div>').appendTo('body');
            var button=overlay.find('.selector');
            button.on('hover:enter',function(){cancel(true);});
            L.Controller.add(controller,{
                toggle:function(){L.Controller.collectionSet(overlay);L.Controller.collectionFocus(button,overlay);domFocus(button);},
                back:function(){cancel(true);},
                gone:function(next){if(next!==controller)cancel(false);}
            });
            L.Controller.toggle(controller);
        }
        if(closed)return;
        if(overlay){
            overlay.find('p').text(message);
            overlay.find('small').text(elapsed+' с из 120 · Видео пока не скачивается');
        }else if(!timer)note(message);
        timer=setTimeout(read,elapsed<10?1000:elapsed<30?2000:3000);
    }
    function read(){
        if(!waiting())return;
        request=call('files',{hash:h,selection:selection},function(t){
            if(!waiting())return;
            request=null;
            if(!t.pick){close();ready(t);return;}
            if(problem(t)){close();failed(problem(t)+'. '+recovery(t));return;}
            if(/^(stopped|paused)DL$/.test(t.state)){
                if(t.files.some(function(f){return f.video;})){close();ready(t);return;}
                if(t.fileCount){close();failed('В раздаче нет поддерживаемых видеофайлов.');return;}
            }
            if(t.state==='queuedDL')return status('qBittorrent ждёт свободного слота загрузки…',
                'За 2 минуты очередь qBittorrent не освободилась. Повторите после завершения другой загрузки.');
            if(/^checking|^allocating/.test(t.state))return status('qBittorrent проверяет файлы…',
                'Проверка файлов в qBittorrent заняла больше 2 минут.');
            status('Жду список файлов от участников раздачи…',
                'За 2 минуты список файлов не получен. Попробуйте раздачу с активными участниками.');
        },function(msg,transient){
            if(!waiting())return;
            request=null;
            if(transient)return status('Нет связи с NAS. Повторяю запрос…',msg);
            close();failed(msg);
        });
    }
    read();
}
function submitChoice(row,request,ok,fail){
    if(row.choice){request.choice=row.choice;request.opened=row.opened;}
    call('choose',request,ok,fail);
}
function details(h,where,key,more,explicit,resumeId,restart,selection,allFiles) {
    var current=beginOpening();
    function abandon(){back(where);cancelSelection(h,selection);}
    function cancel(){if(more)return details(h,where,key);if(key && matches(key).length===1)back(where);else library(where,key);}
    function fail(msg){if(current()){abandon();note(msg);}else cancelSelection(h,selection);}
    if(selection)return waitForFiles(h,selection,where,present,fail,current);
    call('files',{hash:h},present,fail);
    function present(t){
        if(!current())return cancelSelection(h,selection);
        if(more && key && (groupKey(t)!==key || t.hash!==h || t.archived || t.qbtOffline || problem(t)))
            return fail('Раздача изменилась. Откройте список заново.');
        if(selection && !t.pick){back(where);refresh();return;}
        if(t.pick && !selection){back(where);note('Откройте выбор заново из торрентов');return;}
        if(selection && allFiles){
            allFiles=false;
            pending=true;
            return submitChoice(t,{hash:h,selection:selection,allFiles:true},function(result){
                pending=false;
                if(result.pick){if(current())note(result.notice);return present(t);}
                if(current()){back(where);note(selectionMessage(result));}
                refresh(function(){invalidate();});
            },function(msg){
                pending=false;
                if(current()){back(where);note(msg);}
                refresh();
            });
        }
        var label=t.name;
        try{
            var meta=L.Storage.get(cardSlot(t.key),'{}');
            if(meta && meta.data && meta.data.title)label=meta.data.title;
        }catch(e){}
        var single=directMovie(t,more,explicit);
        if(single){
            var film={title:safe(label),url:origin+single.url};
            playReady(film,[film],where,t,[single],null,restart);
            return;
        }
        var rows=[], options=[], playlist=[], playableFiles=[], resumeItem;
        if(more && !t.files.some(function(f){return f.video && !f.priority;})){
            back(where);note(t.files.length?'В этой раздаче уже выбраны все видео':'Список этой раздачи ещё не получен');
            return;
        }
        if((t.pick || more) && L.Controller.add && L.Controller.collectionFocus && L.Component && t.files.some(function(f){return t.pick || !f.priority;})){
            return openSeasons(groupKey(t),where,null,null,false,{task:t,title:label,
                selection:selection,back:t.pick?abandon:cancel});
        }
        if(!t.pick && !more && retryLabel(t)){
            rows.push({title:retryLabel(t),subtitle:statLine(t),onSelect:function(){
                resumeDownload(t,function(token){
                    if(token){
                        if(!current())return cancelSelection(h,token);
                        return details(h,where,key,false,false,undefined,false,token);
                    }
                    if(current())back(where);refresh();
                },fail);
            }});
        }
        if(!preview && !t.pick && !more && !problem(t) && t.files.some(function(f){return f.video && f.priority===0;})){
            rows.push({title:'Докачать серии',subtitle:'Уже выбранные файлы сохранятся',
                onSelect:function(){details(h,where,key,true);}});
        }
        if(t.pick || more) {
            var spaceNode, available;
            var updateSelection=function(){
                if(!spaceNode || available===undefined)return;
                var picked=options.filter(function(o){return o.checked;}).map(function(o){return o.file;});
                spaceNode.text(spaceLine(available,picked.length ? fileNeed(t,picked) : 0));
            };
            rows.push({title:'Скачать отмеченные файлы',subtitle:'Отметьте нужные файлы ниже',
                onDraw:function(item){
                    spaceNode=item.find('.selectbox-item__subtitle');
                    readSpace(function(res){available=res;updateSelection();});
                },
                onSelect:function(){
                    var ids=options.filter(function(a){return a.checked;}).map(function(a){return a.id;});
                    if(!ids.length)return abandon();
                    back(where);
                    submitChoice(t,{hash:h,ids:ids,selection:selection},function(result){note(selectionMessage(result));refresh(function(){invalidate();});},fail);
                }});
        }
        t.files.sort(sortFiles);
        t.files.forEach(function(f){
            var title=f.name.split('/').pop(), folder=f.name.split('/').slice(0,-1).join(' / ');
            var episode=f.video ? identify(t,f) : {};
            var display=episodeTitle(title,episode);
            if(t.pick || more){
                if(more && f.priority>0) return;
                var option={id:f.id,file:f,title:safe(display),subtitle:safe(f.name)+' · '+bytes(f.size),
                    checkbox:true,checked:false,onCheck:updateSelection};
                rows.push(option);options.push(option);
            } else if(f.video && f.priority>0) {
                var item=episode;
                item.title=safe(display===title ? title : label+' · '+display);
                item.url=origin+f.url;
                if(f.url){
                    playlist.push(item);playableFiles.push(f);
                    if(resumeId===f.id)resumeItem=item;
                }
                var info=f.url ? 'Смотреть' : problem(t) ? problem(t)+' · '+pct(f.progress) :
                    /^checking/.test(t.state) ? 'Проверка файла' : f.progress===1 ? 'Файл недоступен' :
                    t.selectionStuck || t.state==='queuedDL' ? releaseStatus(t) : pct(f.progress);
                var status=saved(t,f);
                if(f.url && started(status))info=progressText(status);
                if(display!==title)info+=' · '+safe(title);
                else if(folder.indexOf('/')>=0)info+=' · '+safe(folder.split('/').slice(1).join(' / '));
                rows.push({title:safe(display),onDraw:function(node){
                        if(status.percent && node && node.append){
                            var line=jq('<div></div>').css({height:'.22em',background:'rgba(255,255,255,.25)',marginTop:'.35em'});
                            jq('<div></div>').css({height:'100%',background:finished(status)?'#59d9a8':'currentColor',width:(finished(status)?100:status.percent)+'%'}).appendTo(line);
                            node.append(line);
                        }
                    },subtitle:info+' · '+bytes(f.size),
                    onSelect:function(){
                        if(!f.url){details(h,where,key);return;}
                        if(!current())return;
                        var q=continuousQueue(item,playlist,playableFiles);
                        current=beginOpening();
                        playSelection(item,q.items,where,t,q.files,null,false,current);
                    }});
            }
        });
        if(resumeId!==undefined){
            if(resumeItem){
                var q=continuousQueue(resumeItem,playlist,playableFiles);
                return playReady(resumeItem,q.items,where,t,q.files,null,restart);
            }
            note('Файл недоступен. Выберите другую серию.');
        }
        if(!t.pick && !more && playlist.length)rows.push({title:'История просмотра',
            subtitle:'Отметить просмотренное или сбросить прогресс',onSelect:function(){manageHistory(groupKey(t),where);}});
        if(!t.pick && !more) rows.push({title:'Обновить',subtitle:rows.length ? 'Воспроизведение доступно после загрузки файла' : 'Нет доступных видеофайлов',
            onSelect:function(){details(h,where,key);}});
        if(!t.pick && !more)rows.push({title:'Раздачи',onSelect:function(){openSeasons(groupKey(t),where,null,null,true);}});
        show(safe(label)+' · '+state(t),rows,t.pick ? abandon : cancel);
    }
}
