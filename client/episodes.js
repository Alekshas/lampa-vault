function episodeInfo(name,key,folder,release,manual){
    if(!key || key.indexOf('ln-tv-')!==0)return {};
    var stem=name.replace(/\.[a-z0-9]{2,5}(?![\s\S])/i,'');
    var pair=stem.match(/(?:^|[^a-z0-9])(?:s(?:eason)?|сезон)[ ._-]*(\d{1,3})[ ._-]*(?:e(?:p(?:isode)?)?|серия)[ ._#-]*(\d{1,4})(?!\d)/i)
        || stem.match(/(?:^|[^a-z0-9])(\d{1,2})[xх](\d{1,3})(?![a-z0-9])/i);
    if(pair)return {season:+pair[1],episode:+pair[2]};
    function mark(s){
        var m=s.match(/(?:^|[^a-zа-я0-9])(?:season|сезон|s)[ ._-]*(\d{1,3})(?![a-zа-я0-9]|\s*[-–—,+&]\s*s?\d)/i)
            || s.match(/(?:^|[^0-9–—-])(\d{1,3})[ ._-]*(?:сезон|season)(?![a-zа-я])/i);
        return m ? +m[1] : undefined;
    }
    var season=mark(stem), dirs=(folder||'').split('/');
    while(season===undefined && dirs.length)season=mark(dirs.pop());
    var first=stem.match(/^(\d{1,3})(?:[ ._-]+|(?![\s\S]))/);
    var ep=stem.match(/(?:^|[^a-zа-я0-9])(?:серия|episode|ep?)[ ._#-]*(\d{1,4})(?![a-z0-9])/i)
        || stem.match(/(?:^|[^0-9])(\d{1,3})[ ._-]+серия/i)
        || (first && !/^\d+[ ._-]*(?:сезон|season)/i.test(stem) ? first : null)
        || stem.match(/(?:\s[-–—]\s*|[_-]|\[)(\d{1,3})(?:v\d+)?(?:\s*[\[(\]]|(?:[ ._-]+(?:web|bd|hd|[147]\d{2,3}p))|(?![\s\S]))/i);
    if(season===undefined){
        if(typeof manual==='number')season=manual;
        else{
            season=mark(release||'');
            var suffix=first && stem.match(/[a-zа-яё)]\s+([2-9]|[1-9]\d)\s*[(\[]\s*(?:web|bd|blu|hd|[147]\d{2,3}p)/i);
            if(season===undefined && suffix)season=+suffix[1];
        }
    }
    return {season:season,episode:ep ? +ep[1] : undefined};
}
// A file can be a different encode from the pack title. Do not infer the
// resolution from size, an episode number or conflicting release labels.
function videoQuality(t,f){
    var labels=(f.name||'').split('/').reverse();
    labels.push(t.name||'');
    for(var i=0;i<labels.length;i++){
        var re=/(?:^|[^a-z0-9])(?:(480|576|720|1080|1440|2160|4320)p|(?:720|1280|1920|2560|3840|4096|7680)[x×](480|576|720|1080|1440|2160|4320)|4k|uhd|full[ ._-]?hd|fhd)(?![a-z0-9])/gi;
        var found='', m;
        while((m=re.exec(labels[i]))){
            var value=(m[1]||m[2]||(/(?:4k|uhd)$/i.test(m[0])?'2160':'1080'))+'p';
            if(found && value!==found)return '';
            found=value;
        }
        if(found)return found;
    }
    return '';
}
function episodeSlot(t,f){
    // A catalogue row and its tracks live only for this list snapshot.
    // Live file responses and manual season overrides are parsed afresh.
    if(byHash && byHash[t.hash]===t){
        if(!t.slots)t.slots=Object.create(null);
        return t.slots[f.id] || (t.slots[f.id]=parseSlot(t,f));
    }
    return parseSlot(t,f);
}
function parseSlot(t,f){
    var info=identify(t,f), n=info.season, ep=info.episode;
    if(n===undefined){
        var pack=/(?:сезон[ыа]?|seasons?|s)[ ._-]*\d+\s*[-–—,+&]\s*s?\d/i.test((t.name||'')+'/'+f.name);
        n=ep===undefined || pack ? -1 : 1;
    }
    if(!ep || n<0)return {season:-1,episode:undefined,id:t.hash+'-'+f.id};
    return {season:n,episode:ep,id:'e'+ep};
}
// A restored torrent may contain skipped files with a saved source. Keep
// those visible, but never confuse them with a local download or a new pick.
function savedSource(t,f){return !!(t.archived || f.archived);}
function visibleVideo(f){return f.video && (f.priority || f.archived);}
function seasonGroups(tasks){
    var buckets={}, list=[];
    tasks.forEach(function(t){
        if(t.pick)return;
        t.files.forEach(function(f){
            if(!visibleVideo(f))return;
            var slot=episodeSlot(t,f), n=slot.season, ep=slot.episode;
            var group=buckets[n];
            if(!group){
                group=buckets[n]={number:n,title:n<0?'Другие файлы':n===0?'Спецвыпуски':'Сезон '+n,items:[],byId:{},ready:0};
                list.push(group);
            }
            var id=slot.id, item=group.byId[id];
            if(!item){
                item=group.byId[id]={id:id,episode:ep,season:n,variants:[],label:ep===undefined || n<0?f.name.split('/').pop():'Серия '+ep};
                group.items.push(item);
            }
            item.variants.push({t:t,f:f});
        });
    });
    list.forEach(function(g){
        updateVariants(g);
        g.items.sort(function(a,b){
            if(g.number<0 && a.best.t!==b.best.t)return tasks.indexOf(a.best.t)-tasks.indexOf(b.best.t);
            return (a.episode===undefined?10000:a.episode)-(b.episode===undefined?10000:b.episode) || sortFiles(a.best.f,b.best.f);
        });
    });
    return list.sort(function(a,b){return (a.number>0?a.number:1000-a.number)-(b.number>0?b.number:1000-b.number);});
}
// A release heading starts a new visual grid row, even when the previous
// row had empty slots. Map each file to its row for remote navigation.
function groupRows(group,col){
    var lines=[], line;
    group.items.forEach(function(it,i){
        var task=it.best.t;
        if(!line || line.task!==task || i-line.start===col)line={task:task,start:i};
        line.end=i;
        lines.push(line);
    });
    return lines;
}
// A manual check mark without a time is not a choice of audio track.
function rememberRelease(seasons,n,t,f){
    if(n<=0)return;
    var p=saved(t,f), previous=seasons[n];
    if(previous && previous.manual)return;
    if(t.preferredSeasons){
        var choice=t.preferredSeasons.find(function(c){return c.season===n;});
        if(choice){
            seasons[n]={hash:t.hash,quality:choice.quality,manual:true};
            return;
        }
    }
    if(p.time>0 && (!previous || p.rev>previous.rev))seasons[n]={hash:t.hash,rev:p.rev};
}
function sourceRank(v,preferred){
    var same=preferred.hash===v.t.hash;
    if(!preferred.quality)return same?2:0;
    var quality=videoQuality(v.t,v.f);
    if(quality===preferred.quality)return same?3:2;
    return same?1:0;
}
// Stay on a ready local file. Preserve an episode's own point before applying
// the season preference: encodes can have different cuts or opening credits.
function preferredSource(a,v,preferred){
    if(!a)return v;
    var local=!!(a.f.url || a.f.ready), other=!!(v.f.url || v.f.ready);
    if(local!==other)return other?v:a;
    if(!local && !!a.f.online!==!!v.f.online)return v.f.online?v:a;
    var ap=saved(a.t,a.f), vp=saved(v.t,v.f);
    if(preferred && preferred.manual){
        if((started(ap) || started(vp)) && ap.rev!==vp.rev)return vp.rev>ap.rev?v:a;
        var rank=sourceRank(v,preferred)-sourceRank(a,preferred);
        if(rank)return rank>0?v:a;
    }
    var recent=(v.f.lastUsed||0)-(a.f.lastUsed||0);
    if(recent && a.f.lastUsed && v.f.lastUsed)return recent>0?v:a;
    if(!recent && savedSource(a.t,a.f)!==savedSource(v.t,v.f))return savedSource(v.t,v.f)?a:v;
    if((started(ap) && !finished(ap) || started(vp) && !finished(vp)) && ap.rev!==vp.rev)return vp.rev>ap.rev?v:a;
    if(preferred && a.t.hash!==v.t.hash){
        if(preferred.hash===v.t.hash)return v;
        if(preferred.hash===a.t.hash)return a;
    }
    if(recent)return recent>0?v:a;
    var rev=saved(v.t,v.f).rev-saved(a.t,a.f).rev;
    if(rev)return rev>0?v:a;
    return v.f.progress>a.f.progress?v:a;
}
function updateVariants(g){
    g.ready=0;
    var seasons={};
    g.items.forEach(function(item){
        item.variants.forEach(function(v){rememberRelease(seasons,g.number,v.t,v.f);});
    });
    g.preferred=seasons[g.number];
    g.items.forEach(function(item){
        if(!item.variants.length)return;
        item.best=item.variants.reduce(function(a,v){return preferredSource(a,v,g.preferred);});
        if(item.best.f.url)g.ready++;
    });
}
function seasonQueue(g,choice,title,preference){
    var items=[],files=[],tasks=[],selected;
    var otherSeries=g.number<0 && (choice.t.key||'').indexOf('ln-tv-')===0;
    g.items.some(function(it){
        if(!it.best)return;
        var v=it.variants.indexOf(choice)>=0?choice:it.best;
        if(g.number>0 && selected && !started(saved(v.t,v.f))){
            if(preference){
                // The playlist is built before the new choice reaches the server.
                v=it.variants.reduce(function(a,b){return preferredSource(a,b,preference);});
            }else if(!g.preferred || !g.preferred.manual){
                var same=it.variants.find(function(alt){return alt.t.hash===choice.t.hash && alt.f.url;});
                if(same)v=same;
            }
        }
        if(g.number<0 && v!==choice){
            if(!otherSeries || !selected || v.t!==choice.t || finished(saved(v.t,v.f)))return;
            // Stop at a download. Streaming the next file requires confirmation.
            if(!v.f.url)return true;
        }
        if(!v.f.url)return;
        var entry={title:safe(title+' · '+g.title+' · '+it.label),url:origin+v.f.url};
        if(it.episode!==undefined)entry.episode=it.episode;
        if(it.season>=0)entry.season=it.season;
        if(v===choice)selected=entry;
        items.push(entry);files.push(v.f);tasks.push(v.t);
    });
    return continuousQueue(selected,items,files,tasks);
}
// Preserve both directions within the selected run. Missing or unavailable
// episodes must not silently advance the player into a later block.
function continuousQueue(selected,items,files,tasks){
    // The fallback list exposes alternate encodes of the same episode.
    // Keep the selected variant and queue one file per episode.
    if(!tasks && selected && selected.episode!==undefined){
        var slots=Object.create(null), order=[];
        items.forEach(function(entry,i){
            if(entry.season!==selected.season || entry.episode===undefined)return;
            if(!(entry.episode in slots))order.push(entry.episode);
            if(entry===selected || !(entry.episode in slots))slots[entry.episode]=i;
        });
        order.sort(function(a,b){return a-b;});
        items=order.map(function(n){return items[slots[n]];});
        files=order.map(function(n){return files[slots[n]];});
    }
    function adjacent(i,j){
        return items[i].season===items[j].season && items[i].episode+1===items[j].episode;
    }
    if(selected && selected.episode!==undefined){
        var lo=items.indexOf(selected), hi=lo+1;
        while(lo>0 && adjacent(lo-1,lo))lo--;
        while(hi<items.length && adjacent(hi-1,hi))hi++;
        items=items.slice(lo,hi);files=files.slice(lo,hi);
        if(tasks)tasks=tasks.slice(lo,hi);
    }
    return {selected:selected,items:items,files:files,tasks:tasks};
}
function episodeTitle(name,info){
    if(info.episode===undefined)return name;
    return (info.season===undefined?'':'Сезон '+info.season+' · ')+'Серия '+info.episode;
}
function clock(seconds){
    var n=Math.max(0,Math.floor(seconds||0)), h=Math.floor(n/3600), m=Math.floor(n/60)%60;
    function pad(v){return (v<10?'0':'')+v;}
    return (h?h+':':'')+pad(m)+':'+pad(n%60);
}
function sortFiles(a,b){return a.name.localeCompare(b.name,'ru',{numeric:true,sensitivity:'base'}) || a.id-b.id;}
function saved(t,f){return (t.history||{})[f.id]||{rev:0,time:0,duration:0,percent:0};}
function finished(p){return p.percent>=90;}
function started(p){return p.time>0 || p.percent>0;}
function progressText(p){
    if(finished(p))return '✓ Просмотрено';
    if(!started(p))return '';
    return p.time ? clock(p.time)+(p.duration?' / '+clock(p.duration):'') : p.percent+'%';
}
function identify(t,f){
    var path=f.name.split('/'), name=path.pop();
    var info=episodeInfo(name,t.key,path.join('/'),t.name,t.season);
    // Lampa may default to season one. Never replace an explicit season
    // in the filename or a manual assignment with that guess.
    if((t.key||'').indexOf('ln-tv-')===0 && typeof f.season==='number' && typeof f.episode==='number' &&
        vaultEpisode(f.season,f.episode)){
        if(info.season===undefined)info.season=f.season;
        if(info.episode===undefined)info.episode=f.episode;
    }
    return info;
}
function caption(t,f,compact){
    var info=identify(t,f);
    if(info.episode!==undefined)return (info.season===undefined?'':'С'+info.season+' · ')+'Серия '+info.episode;
    if(compact)return '';
    return t.key && t.key.indexOf('ln-movie-')===0?'':f.name.split('/').pop().slice(0,22);
}
// A poster must never expose an arbitrary release name. File numbers are
// display-only: do not use them to match episodes, order the queue or resume.
function posterPosition(t,f,p){
    var label=caption(t,f,true);
    if(!label && (t.key||'').indexOf('ln-tv-')===0){
        label=fileCaption(f,true);
        // A native TorrServer capture can contain only the files ever played.
        // For a full manifest count every video, even those skipped on download.
        if(!label && !t.torrserverArchive){
            var videos=t.tracks?t.tracks.concat(t.extras||[]):(t.files||[]).filter(function(v){return v.video;});
            if(videos.length>1){
                var ordinal=1;
                videos.forEach(function(v){if(v.id<f.id)ordinal++;});
                label='Файл '+ordinal;
            }
        }
    }
    return {text:[label,p.time?clock(p.time):p.percent?p.percent+'%':''].filter(Boolean).join(' · '),percent:p.percent||0};
}
function watchTracks(t){
    if(t.tracks){
        var savedExtras=(t.extras||[]).filter(function(f){return f.archived;});
        return savedExtras.length?t.tracks.concat(savedExtras):t.tracks;
    }
    return (t.files||[]).filter(visibleVideo)
        .map(function(f){return {id:f.id,name:f.name,ready:!!f.url,online:!!f.online,archived:!!f.archived,
            season:f.season,episode:f.episode,lastUsed:f.lastUsed};});
}
function summary(t,forCard){
    // The files response carries current history even if the card still shows an old episode.
    var tracks=watchTracks(t);
    if(!t.history || !Object.keys(t.history).length)return {count:0,total:tracks.length,rev:0};
    // Series resume is decided across all releases, never per torrent.
    var series=forCard && (t.key||'').indexOf('ln-tv-')===0;
    var files=series?tracks:tracks.slice().sort(sortFiles), latest=0, at=-1, count=0;
    files.forEach(function(f,i){
        var p=saved(t,f);
        if(finished(p))count++;
        if(started(p) && p.rev>latest){at=i;latest=p.rev;}
    });
    var out={count:count,total:files.length,rev:latest};
    if(series || at<0)return out;
    var target=files[at];
    if(finished(saved(t,target))){
        target=null;
        if(t.key && t.key.indexOf('ln-tv-')===0){
            for(var i=at+1;i<files.length;i++){
                if(!finished(saved(t,files[i]))){target=files[i];break;}
            }
        }
    }
    // Keep a partially watched episode accessible even if a later one was marked done.
    function available(f){return f.ready || (savedSource(t,f) && canStream(f));}
    if(!target || !available(target)){
        target=files.filter(function(f){var p=saved(t,f);return available(f) && started(p) && !finished(p);})
            .sort(function(a,b){return saved(t,b).rev-saved(t,a).rev;})[0];
    }
    if(target && available(target)){
        var p=saved(t,target), label=caption(t,target);
        out.resume={hash:t.hash,id:target.id,rev:latest,poster:posterPosition(t,target,p),
            label:[label,p.time?clock(p.time):''].filter(Boolean).join(' · ')};
        if(!target.ready){out.resume.online=true;out.resume.time=p.time;}
    }
    return out;
}
// Suggest only one exact match. An incomplete manifest cannot prove an episode is missing.
function nextSuggestion(rows,season,number,preferred,requireSeason){
    if(preview || season<1)return;
    var choices=[], unknown=false;
    rows.forEach(function(t){
        if(t.pick)return;
        if(!t.tracks && !(t.files && t.files.length))unknown=true;
        var extras=t.extras || (t.files||[]).filter(function(f){return f.video && f.priority===0;});
        extras.forEach(function(f){
            if(savedSource(t,f))return;
            var slot=episodeSlot(t,f);
            if(slot.season===season && slot.episode===number){
                if(problem(t) || t.state==='moving' || requireSeason && identify(t,f).season===undefined)unknown=true;
                choices.push({action:'download',season:season,number:number,hash:t.hash,id:f.id,name:f.name});
            }
        });
    });
    if(unknown)return;
    var plan=seasonPlan(rows[0].key,season), episode=plan && plan.entries[number-1];
    if(episode && !episode.aired && episode.date)return pendingEpisode(season,episode);
    if(choices.length>1 && preferred){
        var exact=choices.filter(function(c){return c.hash===preferred.hash;});
        if(exact.length===1)return exact[0];
    }
    if(choices.length)return choices.length===1?choices[0]:undefined;
    if(episode && episode.aired)return {action:'search',season:season,number:number};
    if(episode && plan.finalKnown)return pendingEpisode(season,episode);
}
// Unknown files have no cross-release identity. Follow the grid order in this torrent only.
function otherPoint(latest,others){
    if(!finished(latest.p))return latest.f.ready || canStream(latest.f)?latest:null;
    var next;
    others.forEach(function(v){
        if(v.t!==latest.t || finished(v.p) || sortFiles(v.f,latest.f)<=0)return;
        if(!next || sortFiles(v.f,next.f)<0)next=v;
    });
    if(next && (next.f.ready || canStream(next.f)))return next;
}
function fileCaption(f,compact){
    var name=f.name.split('/').pop();
    var stem=name.replace(/\.(mp4|mkv|avi|webm|m4v|ts|m2ts|mov|mpg|mpeg|wmv)$/i,'');
    // Display only. A long file number is never an episode or a queue key.
    // Keep dates, resolutions and release strings as names.
    var number=stem.match(/^(?:[a-zа-яё]+[ ._-])?([1-9]\d{3,5})$/i);
    if(!number && compact)number=stem.match(/^(?:Файл )?([1-9]\d{0,5})(?:\s+[-–—]\s+|$)/i);
    if(number && !/^(?:1080|1[89]\d\d|20\d\d|2160|3840|4096|4320|7680)$/.test(number[1]))
        return 'Файл '+number[1];
    if(compact)return '';
    return (stem.replace(/^(\d+)\s+[-–]\s+/,'$1 — ') || name).slice(0,22);
}
// Numbered episodes can continue across releases.
function findSeasonTarget(rows,season,number){
    return seriesPoint(rows,true,{season:season,number:number});
}
function seriesPoint(rows,suggest,requested){
    var episodes=Object.create(null), others=[], latest, partial, preferred={}, blocked=false;
    function consider(v){
        if(!started(v.p))return;
        if(requested && (v.slot.season>requested.season ||
            v.slot.season===requested.season && v.slot.episode>=requested.number))blocked=true;
        if(!latest || v.p.rev>latest.p.rev)latest=v;
        if(!finished(v.p) && (v.f.ready || canStream(v.f)) && (!partial || v.p.rev>partial.p.rev))partial=v;
    }
    rows.forEach(function(t){
        if(requested && (t.pick || (!t.tracks && !t.files)))blocked=true;
        if(t.pick)return;
        watchTracks(t).forEach(function(f){
            var p=saved(t,f), slot=episodeSlot(t,f), v={t:t,f:f,p:p,slot:slot};
            if(slot.season<0){others.push(v);consider(v);return;}
            rememberRelease(preferred,slot.season,t,f);
            var id=slot.season+':'+slot.episode, entry=episodes[id] || (episodes[id]={variants:[]});
            // A rewatch or a reset supersedes older progress on another release.
            if(p.rev && (!entry.point || p.rev>entry.point.p.rev))entry.point=v;
            entry.variants.push(v);
        });
    });
    Object.keys(episodes).forEach(function(id){
        var point=episodes[id].point;
        if(point)consider(point);
    });
    if(requested ? blocked || others.length : !latest)return;
    var target=requested?null:partial, slot=requested || latest.slot;
    if(slot.season<0)target=otherPoint(latest,others);
    else if(requested || finished(latest.p)){
        // Bulk marking may put the newest revision on an earlier episode.
        var n=requested?slot.number:slot.episode+1, next=episodes[slot.season+':'+n];
        while(next && next.point && finished(next.point.p)){
            next=episodes[slot.season+':'+(++n)];
        }
        if(next && next.point && started(next.point.p)){
            // Play the actual file with the latest position, never another cut at an unrelated time.
            if(next.point.f.ready || canStream(next.point.f))target=next.point;
        }else if(next){
            var best=next.point || next.variants.reduce(function(a,v){return preferredSource(a,v,preferred[slot.season]);},null);
            if(best.f.ready || canStream(best.f) && (!partial || next.point || requested))target=best;
        }else if(!target){
            var suggestion=suggest && nextSuggestion(rows,slot.season,n,preferred[slot.season],!!requested);
            if(requested)return suggestion;
            // A bare file number is not enough to follow a release calendar.
            if(others.length || identify(latest.t,latest.f).season===undefined)
                return suggestion && suggestion.action==='download'?suggestion:undefined;
            if(suggestion)return suggestion;
            var following=nextSeasonPoint(rows,slot.season,n-1);
            if(suggest || following && !following.action)return following;
        }
    }
    if(!target || requested && identify(target.t,target.f).season===undefined)return;
    return seriesResume(target,latest?latest.p.rev:0);
}
function seriesResume(target,rev){
    var label=target.slot.season<0?fileCaption(target.f):caption(target.t,target.f);
    var result={hash:target.t.hash,id:target.f.id,rev:rev,poster:posterPosition(target.t,target.f,target.p),
        label:[label,target.p.time?clock(target.p.time):''].filter(Boolean).join(' · ')};
    if(target.slot.season>0 && !started(target.p) && identify(target.t,target.f).season!==undefined){
        result.season=target.slot.season;
        result.number=target.slot.episode;
    }
    if(target.slot.season<0){
        result.file=label.replace(/^(\d+) — .+$/,'$1');
        result.time=target.p.time;
    }
    if(!target.f.ready){
        result.online=true;result.number=target.slot.episode;result.time=target.p.time;
    }
    return result;
}
function continuation(rows,suggest){
    var key=rows.length && rows[0].key;
    if(key && indexed===cache && rows===byGroup[key]){
        if(!(key in resumeByCard))resumeByCard[key]=resumePoint(rows,true);
        var point=resumeByCard[key];
        return point && point.action && !suggest ? undefined : point;
    }
    return resumePoint(rows,suggest);
}
function resumePoint(rows,suggest){
    var key=rows.length && rows[0].key;
    if(key && key.indexOf('ln-tv-')===0 && rows.some(function(t){return !t.pick && t.watch && t.watch.rev>0;}))
        return seriesPoint(rows,suggest);
    var latest;
    rows.forEach(function(t){
        var point=t.watch && t.watch.resume;
        if(point && (!latest || point.rev>latest.rev))latest=point;
    });
    return latest;
}
