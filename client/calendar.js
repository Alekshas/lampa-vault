// Only the catalogue knows the release calendar. Never turn its entries into
// media files, qBittorrent selections, progress records or player URLs.
var calendars=Object.create(null), seasonHints=Object.create(null), notices=Object.create(null);
var calendarQueue=[], fetching=0, calendarView=null, calendarDay='';
var premiereBatch=[], premiereUntil=0, lastShow;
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
        if(airDate(s.air_date))info[s.season_number].date=s.air_date;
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
function calendarHints(key){
    var show=calendars[key+':show'], local=seasonHints[key];
    if(local && local[1] && local[1].split && !(show && show.data && show.data[2]))return local;
    return show && show.data || local || {};
}
function storeShow(key,info){
    var slot=key+':show', until=Date.now()+6*3600000;
    calendars[slot]={key:key,n:'show',slot:slot,data:info,until:until,backgroundUntil:until,premiere:true};
    try{L.Storage.set('lv_calendar_'+key,{until:until,data:info},true);}catch(ignore){}
}
function seasonPlan(key,n){
    var slot=calendars[key+':'+n];
    return seasonSchedule(slot && slot.data,calendarHints(key)[n]);
}
function seasonSchedule(data,hint){
    if(!data && !hint)return;
    if(data && data.split)hint=null;
    hint=hint||{};
    var last=hint.last, next=hint.next, today=calendarDay || dateKey(), dates=data?data.dates:{};
    var count=Math.max(data?data.count:0,episodeNumber(hint.count),last?last.number:0,next?next.number:0,hint.date?1:0);
    if(!episodeNumber(count))return;
    var plan={count:count,entries:[],finalKnown:hint.count===count || !!(data && data.complete && data.count===count)};
    for(var i=1;i<=count;i++){
        var date=next && i===next.number && next.date || last && i===last.number && last.date || dates[i] || i===1 && hint.date || '';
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
    var done=false, fallback=false, timer;
    function finish(data){
        if(done)return;
        done=true;clearTimeout(timer);fetching--;
        if(calendars[job.slot]===job){
            job.until=Date.now()+(data?6*3600000:15*60000);
            // Missing future seasons are common. Explicit opens may retry
            // earlier than background discovery after a failed lookup.
            if(job.premiere)job.backgroundUntil=Date.now()+6*3600000;
            if(data){
                if(n==='show')storeShow(key,data);
                else job.data=data;
                calendarChanged(key);
            }
        }
        if(job.onLoaded){
            var ready=job.onLoaded;
            delete job.onLoaded;
            ready();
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
    if(n==='show')return requestCard(key,function(card){finish(card && card.lnSeasons);},true);
    timer=setTimeout(retry,11500);
    try{
        L.Api.seasons({id:id,source:source()},[n],function(result){
            if(done || fallback)return;
            var data=seasonData(result && result[n],n);
            if(data)finish(data);else retry();
        });
    }catch(e){retry();}
}
function requestCalendar(key,n,priority,premiere){
    if(!L || !L.Api || !/^ln-tv-\d+$/.test(key))return;
    if(n==='show' ? !L.Api.list : !L.Api.seasons || !episodeNumber(n))return;
    var slot=key+':'+n, old=calendars[slot], now=Date.now();
    if(!old && n==='show'){
        // Keep only catalogue data, never a viewing status or a file position.
        // On restart already refreshed shows do not take up the next batch.
        var memo;
        try{memo=L.Storage.get('lv_calendar_'+key,'{}');}catch(ignore){}
        if(memo && memo.data && memo.until>0)
            old=calendars[slot]={key:key,n:n,slot:slot,data:memo.data,until:memo.until,backgroundUntil:memo.until,premiere:true};
    }
    if(old && !old.until){
        var index=priority?calendarQueue.indexOf(old):-1;
        if(index>0)calendarQueue.unshift(calendarQueue.splice(index,1)[0]);
        return;
    }
    if(old && (now<old.until || (premiere && !priority && now<old.backgroundUntil)))return;
    // Show summaries and season details share the same per-title budget.
    if(premiere && !priority){
        if(now>=premiereUntil){premiereBatch=[];premiereUntil=now+3600000;}
        if(premiereBatch.indexOf(key)<0){
            if(premiereBatch.length>=12)return;
            premiereBatch.push(key);
        }
        if(n==='show'){
            lastShow=key;
            try{L.Storage.set('lv_calendar_cursor',key,true);}catch(ignore){}
        }
    }
    var job=calendars[slot]={key:key,n:n,slot:slot,data:old && old.data,premiere:!!premiere};
    if(priority)calendarQueue.unshift(job);else calendarQueue.push(job);
    pumpCalendar();
}
// Continue where the last background batch stopped, even after restarting
// Lampa. Otherwise the first 72 titles could exhaust every six-hour cycle.
function calendarOrder(keys){
    if(lastShow===undefined){
        lastShow='';
        try{lastShow=L.Storage.get('lv_calendar_cursor','');}catch(ignore){}
    }
    var start=keys.indexOf(lastShow)+1;
    return start?keys.slice(start).concat(keys.slice(0,start)):keys;
}
// Timeline-only titles share the bounded background queue with season premieres.
function continuationPlan(key,n,number){
    if(!calendars[key+':'+n]){
        var plan=seasonPlan(key,n), episode=plan && plan.entries[number-1];
        if(plan && (episode ? episode.aired || episode.date : plan.finalKnown))return plan;
    }
    var active=L && L.Activity && L.Activity.active && L.Activity.active();
    requestCalendar(key,n,!!(active && movieKey(active.movie || active.card)===key),true);
    return seasonPlan(key,n);
}
function pendingEpisode(season,episode){
    return {action:'date',season:season,number:episode.number,date:episode.date};
}
// A series mark covers everything that had aired on that local calendar day.
// The show's "last" can be many episodes ahead. Look up the season spanning
// the mark before offering a later episode from the same batch.
function episodeAfterMark(key,at){
    var active=L.Activity && L.Activity.active && L.Activity.active();
    var priority=!!(active && movieKey(active.movie || active.card)===key);
    requestCalendar(key,'show',priority,true);
    var info=calendarHints(key), cutoff=dateKey(at), last=0, start=0, next=0;
    var seasons=Object.keys(info).map(Number).filter(episodeNumber).sort(function(a,b){return a-b;});
    seasons.forEach(function(n){
        var hint=info[n];
        if(hint.last)last=n;
        if(hint.date && hint.date<=cutoff || hint.last && hint.last.date && hint.last.date<=cutoff)start=n;
        if(!next && (hint.date>cutoff || hint.last && hint.last.date>cutoff || hint.next))next=n;
    });
    if(!seasons.length)return;
    var first=start || next || last || seasons[seasons.length-1];
    for(var i=seasons.indexOf(first);i<seasons.length;i++){
        var n=seasons[i], h=info[n];
        if(n!==first && n!==next && n!==last+1)continue;
        // A declared later season without an air date is an announcement only.
        var announced=last && n===last+1 && !h.date && !h.last;
        var past=h.last && h.last.date && h.last.date<=cutoff;
        var remainder=past && !h.next && h.count>h.last.number;
        if(past && !h.next && !remainder)continue;
        var spanning=!past && !(h.date>cutoff) && !announced && (n===first || n===next);
        if(remainder || spanning)requestCalendar(key,n,priority,true);
        var plan=seasonPlan(key,n);
        if(plan)for(var j=past?h.last.number:0;j<plan.entries.length;j++){
            var ep=plan.entries[j];
            if(ep.date<=cutoff)continue;
            // A sparse summary only proves that something came out. Until
            // the preceding episode is dated, don't skip straight to "last".
            return {season:n,number:ep.number,date:ep.date,aired:ep.aired,
                uncertain:ep.aired && j>0 && !plan.entries[j-1].date};
        }
        if(h.next && !h.next.date)return {season:n,number:h.next.number,date:''};
        if(remainder)return {season:n,number:h.last.number+1,date:''};
        // A dated premiere already covered by the mark is not an undated announcement.
        if(announced && !h.next && !(plan && plan.entries[0].date))return {season:n,number:1,date:''};
    }
}
function nextSeasonPoint(rows,season,number,key){
    key=key || (rows[0] && rows[0].key);
    if(preview || !/^ln-tv-\d+$/.test(key) || !episodeNumber(season) || season>=999 || !episodeNumber(number))return;
    var next=season+1, later=Object.create(null);
    // Some releases use absolute numbers, have no season, or contain
    // uncatalogued files. A boundary must not silently skip over them.
    if(rows.some(function(t){
        if(t.pick || (!t.tracks && !t.files))return true;
        return watchTracks(t).some(function(f){
            var slot=episodeSlot(t,f);
            if(slot.season<0 || (slot.season===season && slot.episode>number))return true;
            if(slot.season>season){
                // Match seriesPoint: a newer reset supersedes an older
                // position on a different copy of the same episode.
                var id=slot.season+':'+slot.episode, p=saved(t,f);
                if(!later[id] || p.rev>later[id].rev)later[id]=p;
            }
            return slot.season===season && slot.episode===number && started(saved(t,f)) && identify(t,f).season===undefined;
        });
    }))return;
    if(Object.keys(later).some(function(id){return started(later[id]);}))return;
    var current=continuationPlan(key,season,number+1);
    if(!current || !current.finalKnown || current.count!==number || current.entries[number-1].date>dateKey())return;
    var following=continuationPlan(key,next,1);
    if(!following)return;
    var first=following.entries[0];
    if(!first.aired){
        if(first.date || following.finalKnown)return pendingEpisode(next,first);
        return;
    }
    var point=rows.length?findSeasonTarget(rows,next,1):{action:'search'};
    if(!point || point.action==='date')return;
    point.season=next;
    point.number=1;
    point.premiere=true;
    point.airDate=first.date;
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
        number:fresh.length===1?fresh[0].number:undefined,
        label:fresh.length===1?'Вышла '+fresh[0].number+'-я серия':'Новые серии · +'+fresh.length};
}
function calendarChanged(key){
    if(!fileMatches(key).length){
        // A series mark or Timeline can exist without any saved torrent.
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
        if(job.n==='show')return;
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
    if(midnight && seasonCheckInstance)refreshSeasonInfo();
}
function withCalendar(groups,key){
    // Only offer empty seasons with a known episode count. Open on a local file.
    if(groups.some(function(g){return g.number>0;})){
        var hints=calendarHints(key);
        listedSeasons(hints).forEach(function(n){
            if(!n || !episodeNumber(hints[n].count) || groups.some(function(g){return g.number===n;}))return;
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
