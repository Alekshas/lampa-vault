// Only the catalogue knows the release calendar. Never turn its entries into
// media files, qBittorrent selections, progress records or player URLs.
var calendars=Object.create(null), seasonHints=Object.create(null), notices=Object.create(null);
var calendarQueue=[], fetching=0, calendarView=null, calendarDay='';
var premiereBatch=[], premiereUntil=0;
function dateKey(stamp){
    var now=stamp?new Date(stamp):new Date();
    return now.getFullYear()+'-'+('0'+(now.getMonth()+1)).slice(-2)+'-'+('0'+now.getDate()).slice(-2);
}
function airDate(value){
    if(typeof value!=='string' || !/^\d{4}-\d\d-\d\d$/.test(value))return '';
    var d=new Date(value+'T00:00:00Z');
    return isFinite(d.getTime()) && d.toISOString().slice(0,10)===value ? value : '';
}
function airLabel(date){
    if(!date)return 'Дата уточняется';
    if(date===dateKey())return 'Сегодня';
    var months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
    return Number(date.slice(8))+' '+months[Number(date.slice(5,7))-1]+
        (date.slice(0,4)===dateKey().slice(0,4)?'':' '+date.slice(0,4));
}
function episodeNumber(n){return typeof n==='number' && n>0 && n<=1000 && n%1===0 ? n : 0;}
function seasonInfo(m){
    var info={}, total=episodeNumber(m.number_of_seasons);
    if(Array.isArray(m.seasons))m.seasons.forEach(function(s){
        if(!s || (s.season_number!==0 && !episodeNumber(s.season_number)) || s.season_number>999)return;
        if(s.season_number===0 && s.episode_count===0)return;
        info[s.season_number]={count:episodeNumber(s.episode_count)};
    });
    if(total && total<=999 && !Object.keys(info).some(function(k){return +k>0;})){
        for(var n=1;n<=total;n++)info[n]={count:0};
    }
    ['last_episode_to_air','next_episode_to_air'].forEach(function(prop,i){
        var e=m[prop];
        if(!e || !episodeNumber(e.season_number) || !episodeNumber(e.episode_number))return;
        var hint=info[e.season_number] || (info[e.season_number]={});
        hint[i?'next':'last']={number:e.episode_number,date:airDate(e.air_date)};
    });
    return info;
}
// A last/next air date alone does not describe the list of available seasons.
function listedSeasons(info){
    return Object.keys(info||{}).map(Number).filter(function(n){
        return n>=0 && n<=999 && n%1===0 && info[n] && typeof info[n].count==='number';
    }).sort(function(a,b){return a-b;});
}
// The full page may split one continuous catalogue season into several.
// Follow Lampa's own numbering, including for upcoming episodes.
function splitSeasonInfo(info,ep){
    var total=episodeNumber(ep.seasons_count), parts, result={};
    if(total<2 || total>999 || listedSeasons(info).some(function(n){return n>1;}))return info;
    if(info && info[0])result[0]=info[0];
    if(Array.isArray(ep.episodes_original) && L.Utils && L.Utils.splitEpisodesIntoSeasons){
        try{parts=L.Utils.splitEpisodesIntoSeasons(ep.episodes_original);}catch(e){}
    }
    for(var n=1;n<=total;n++){
        var group=parts && parts[n];
        var count=Array.isArray(group)?group.length:ep.season_number===n && Array.isArray(ep.episodes)?ep.episodes.length:0;
        result[n]={count:episodeNumber(count)};
    }
    return result;
}
function useHints(key,hints){
    if(!hints || !Object.keys(hints).length || !fileMatches(key).length)return;
    if(JSON.stringify(seasonHints[key])===JSON.stringify(hints))return;
    seasonHints[key]=hints;
    calendarChanged(key);
}
function artwork(path,size){
    if(!/^\/[\w.-]+\.(jpg|webp|png)$/i.test(path||''))return '';
    try{return L.Api.img(path,size)||'';}catch(e){return '';}
}
function seasonData(data,n){
    if(!data || (data.season_number!=null && +data.season_number!==n) || !Array.isArray(data.episodes))return;
    var dates={}, stills={}, split=episodeNumber(data.seasons_count), count=split>1?0:episodeNumber(data.episode_count);
    data.episodes.forEach(function(e){
        if(!e || (e.season_number!=null && +e.season_number!==n))return;
        var i=episodeNumber(e.episode_number);
        if(!i)return;
        dates[i]=airDate(e.air_date);
        if(e.still_path)stills[i]=e.still_path;
        count=Math.max(i,count);
    });
    // A season split by Lampa has different numbering from the original catalogue.
    // The highest number in a partial response is not a season finale.
    if(count)return {dates:dates,stills:stills,count:count,split:split>1?split:0,
        complete:Object.keys(dates).length===count || (split<=1 && data.episode_count===count)};
}
function seasonPlan(key,n){
    var slot=calendars[key+':'+n], data=slot && slot.data;
    var hint=seasonHints[key] && seasonHints[key][n];
    if(!data && !hint)return;
    if(data && data.split)hint=null;
    hint=hint||{};
    var last=hint.last, next=hint.next, today=calendarDay || dateKey(), dates=data?data.dates:{};
    var count=Math.max(data?data.count:0,episodeNumber(hint.count),last?last.number:0,next?next.number:0);
    if(!episodeNumber(count))return;
    var plan={count:count,entries:[],finalKnown:hint.count===count || !!(data && data.complete && data.count===count)};
    for(var i=1;i<=count;i++){
        var date=next && i===next.number && next.date || last && i===last.number && last.date || dates[i] || '';
        var confirmed=last && i<=last.number;
        var aired=date ? date<today || (date===today && !!confirmed) : !!confirmed;
        plan.entries.push({number:i,date:date,aired:aired,still:data && data.stills[i]});
    }
    return plan;
}
function pumpCalendar(){
    if(fetching>=2 || !calendarQueue.length)return;
    var job=calendarQueue.shift(), n=job.n, key=job.key, id=Number(key.slice(6));
    if(calendars[job.slot]!==job)return pumpCalendar();
    fetching++;
    var done=false, fallback=false, timer=setTimeout(retry,11500);
    function finish(data){
        if(done)return;
        done=true;clearTimeout(timer);fetching--;
        if(calendars[job.slot]===job){
            job.until=Date.now()+(data?6*3600000:15*60000);
            // Missing future seasons are common. Explicit opens may retry
            // earlier than background discovery after a failed lookup.
            if(job.premiere)job.backgroundUntil=Date.now()+6*3600000;
            if(data){job.data=data;calendarChanged(key);}
        }
        pumpCalendar();
    }
    function retry(){
        if(done || fallback)return;
        fallback=true;clearTimeout(timer);
        if(!L.Api.list || source()!=='cub')return finish();
        timer=setTimeout(function(){finish();},6000);
        try{
            var route='3/tv/'+id+'/season/'+n+'?api_key='+encodeURIComponent(L.TMDB.key())+'&language='+encodeURIComponent(field('tmdb_lang','ru'));
            L.Api.list({url:route,source:'cub'},function(d){finish(seasonData(d,n));},function(){finish();});
        }catch(e){finish();}
    }
    try{
        L.Api.seasons({id:id,source:source()},[n],function(result){
            if(done || fallback)return;
            var data=seasonData(result && result[n],n);
            if(data)finish(data);else retry();
        });
    }catch(e){retry();}
}
function requestCalendar(key,n,priority,premiere){
    if(!L || !L.Api || !L.Api.seasons || !/^ln-tv-\d+$/.test(key) || !episodeNumber(n))return;
    var slot=key+':'+n, old=calendars[slot], now=Date.now();
    if(old && !old.until){
        var index=priority?calendarQueue.indexOf(old):-1;
        if(index>0)calendarQueue.unshift(calendarQueue.splice(index,1)[0]);
        return;
    }
    if(old && (now<old.until || (premiere && !priority && now<old.backgroundUntil)))return;
    // At most a pair of seasons per completed show. Later batches can
    // check other titles while earlier results are still cached.
    if(premiere && !priority){
        if(now>=premiereUntil){premiereBatch=[];premiereUntil=now+3600000;}
        if(premiereBatch.indexOf(key)<0){
            if(premiereBatch.length>=12)return;
            premiereBatch.push(key);
        }
    }
    var job=calendars[slot]={key:key,n:n,slot:slot,data:old && old.data,premiere:!!premiere};
    if(priority)calendarQueue.unshift(job);else calendarQueue.push(job);
    pumpCalendar();
}
function nextSeasonPoint(rows,season,number,key){
    key=key || (rows[0] && rows[0].key);
    if(preview || !/^ln-tv-\d+$/.test(key) || !episodeNumber(season) || season>=999 || !episodeNumber(number))return;
    var next=season+1, active=L && L.Activity && L.Activity.active && L.Activity.active();
    var priority=!!(active && movieKey(active.movie || active.card)===key);
    function planFor(n,known){
        var plan=seasonPlan(key,n), cached=calendars[key+':'+n];
        if(cached || !plan || !known(plan)){
            requestCalendar(key,n,priority,true);
            plan=seasonPlan(key,n);
        }
        return plan;
    }
    // Some releases use absolute numbers, have no season, or contain
    // uncatalogued files. A boundary must not silently skip over them.
    if(rows.some(function(t){
        if(t.pick || (!t.tracks && !t.files))return true;
        return watchTracks(t).some(function(f){
            var slot=episodeSlot(t,f);
            if(slot.season<0 || (slot.season===season && slot.episode>number))return true;
            if(slot.season>season && started(saved(t,f)))return true;
            return slot.season===season && slot.episode===number && started(saved(t,f)) && identify(t,f).season===undefined;
        });
    }))return;
    var current=planFor(season,function(plan){return plan.finalKnown;});
    if(!current || !current.finalKnown || current.count!==number || current.entries[number-1].date>dateKey())return;
    var following=planFor(next,function(plan){return plan.entries[0].aired || plan.entries[0].date;});
    if(!following || !following.entries[0].aired)return;
    var point=rows.length?findSeasonTarget(rows,next,1):{action:'search'};
    if(!point || point.action==='date')return;
    point.season=next;
    point.number=1;
    point.premiere=true;
    point.airDate=following.entries[0].date;
    return point;
}
function noticeFor(key){
    if(!feedCount(key))return;
    var season=seasonByCard[key], n=season.number, max=season.max;
    if(!n || !max || season.ambiguous)return;
    requestCalendar(key,n);
    var plan=seasonPlan(key,n);
    if(!plan || plan.count<=max)return;
    var fresh=plan.entries.filter(function(e){return e.aired && e.number>max;});
    if(fresh.length)return {season:n,total:plan.count,count:fresh.length,
        label:fresh.length===1?'Вышла '+fresh[0].number+'-я серия':'Новые серии · +'+fresh.length};
}
function calendarChanged(key){
    if(!fileMatches(key).length){
        // A completed online episode can return to Watching even when no
        // torrent has ever been saved for the title.
        jq('.ln-actions').each(function(){if(jq(this).attr('data-ln')===key)updateButton(this);});
        if(typeof vaultGridRefresh==='function')vaultGridRefresh();
        if(calendarView && calendarView.key===key)calendarView.paint();
        return;
    }
    delete resumeByCard[key];
    notices[key]=noticeFor(key);
    jq('.ln-actions').each(function(){if(jq(this).attr('data-ln')===key)updateButton(this);});
    jq('.card').each(function(){if(movieKey(this.card_data)===key)feedMark(this);});
    jq('.ln-badge').each(function(){
        var node=jq(this);
        if(node.attr('data-ln')===key)paint(node,matches(key));
    });
    if(typeof vaultGridRefresh==='function')vaultGridRefresh();
    if(calendarView && calendarView.key===key)calendarView.paint();
}
function updateCalendars(){
    var day=dateKey(), midnight=day!==calendarDay;
    calendarDay=day;
    Object.keys(calendars).forEach(function(slot){
        var job=calendars[slot];
        if(calendarView && calendarView.key===job.key)return;
        if(job.premiere?job.backgroundUntil && Date.now()>=job.backgroundUntil:!fileMatches(job.key).length)delete calendars[slot];
    });
    Object.keys(seasonHints).forEach(function(k){if(!fileMatches(k).length)delete seasonHints[k];});
    var old=notices;
    notices=Object.create(null);
    Object.keys(byGroup).forEach(function(k){
        if(k.indexOf('ln-tv-')!==0)return;
        notices[k]=noticeFor(k);
        if((old[k] && old[k].count)!==(notices[k] && notices[k].count))
            jq('.card').each(function(){if(movieKey(this.card_data)===k)feedMark(this);});
    });
    if(midnight && calendarView)calendarView.paint();
}
function withCalendar(groups,key){
    // Only offer empty seasons with a known episode count. Open on a local file.
    if(groups.some(function(g){return g.number>0;})){
        listedSeasons(seasonHints[key]).forEach(function(n){
            if(!n || !episodeNumber(seasonHints[key][n].count) || groups.some(function(g){return g.number===n;}))return;
            groups.push({number:n,title:'Сезон '+n,items:[],byId:{},ready:0,remote:true});
        });
        groups.sort(function(a,b){return (a.number>0?a.number:1000-a.number)-(b.number>0?b.number:1000-b.number);});
    }
    groups.forEach(function(g){
        if(g.number<1 || g.items.some(function(it){return !it.episode;}))return;
        var plan=seasonPlan(key,g.number), max=g.items.length?g.items[g.items.length-1].episode:0;
        if(!plan || max>plan.count)return;
        g.planned=plan.count;
        plan.entries.forEach(function(e){
            var id='e'+e.number;
            if(g.byId[id]){g.byId[id].still=e.still;return;}
            var it={id:id,label:'Серия '+e.number,episode:e.number,season:g.number,variants:[],
                air:e,still:e.still,fresh:e.aired && !!max && e.number>max};
            g.items.push(it);
        });
        g.items.sort(function(a,b){return a.episode-b.episode;});
    });
    return groups;
}
function findRelease(key,active,leave){
    var m=active && (active.movie || active.card);
    if(movieKey(m)!==key)try{m=L.Storage.get(cardSlot(key),'{}').data;}catch(e){}
    if(movieKey(m)!==key || !(m.title || m.name) || !L.Activity.push)return note('Откройте карточку для поиска');
    var title=m.title || m.name, original=m.original_title || m.original_name || title;
    leave();
    // Keep the full title and original card: listings often contain a complete season.
    L.Activity.push({url:'',title:'Торренты',component:'torrents',page:1,movie:m,search:title,
        search_one:title,search_two:original});
}
