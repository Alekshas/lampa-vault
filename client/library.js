function bytes(n) {
    var i=0, suffix=['Б','КБ','МБ','ГБ','ТБ','ПБ'];
    while(n>=1024 && i<5) { n/=1024; i++; }
    return n.toFixed(i ? 1 : 0)+' '+suffix[i];
}
function volume(n){return bytes(n).replace('.',',').replace(' ','\u00a0');}
function freeText(res){
    return res && typeof res.free==='number' ? 'Свободно '+bytes(res.free) : 'Свободное место неизвестно';
}
// Include paused selections, but never reserve space for unconfirmed drafts.
var lastHeading, availableSpace;
function deficit(need){
    if(!(need>0))return '';
    var unit=1;
    while(need/unit>=1024)unit*=1024;
    return 'Освободите '+bytes(Math.ceil(need/unit*10)*unit/10).replace('.0 ',' ').replace('.',',');
}
function readBudget(res){
    var previous=availableSpace;
    availableSpace=typeof res.free==='number'?res.free-(res.pendingBytes||0):undefined;
    return previous!==availableSpace;
}
function libraryHeading(res){
    if(res && res.qbtOffline)return {title:'Скачанные',warning:'qBittorrent недоступен',offline:true,
        text:'Скачанные · qBittorrent недоступен'};
    var title='Скачанные · '+freeText(res).replace(/^С/,'с'), warning='';
    if(res && typeof res.free==='number'){
        var left=(res.items||[]).reduce(function(n,t){return n+(t.pick?0:Math.max(0,t.left||0));},0);
        warning=deficit(left-res.free);
    }
    return {title:title,warning:warning,text:title+(warning?' · '+warning:'')};
}
function libraryTitle(res){return libraryHeading(res).text;}
function updateHeading(){
    if(vaultGridHeading())return;
    var active=L.Activity && L.Activity.active && L.Activity.active(), h=lastHeading;
    if(!h || !isLibrary(active))return;
    active.title=h.text;
    var node=document.querySelector && document.querySelector('.head__title');
    if(!node || (node.textContent===h.text && (!h.warning || node.querySelector('.ln-deficit'))))return;
    node.textContent=h.title;
    if(h.warning){
        var warning=document.createElement('span');
        warning.className='ln-deficit';
        warning.textContent=' · '+h.warning;
        node.appendChild(warning);
    }
}
function spaceLine(res,need){
    var text=freeText(res);
    if(!res || typeof res.free!=='number' || !(need>0))return text;
    var after=res.free-(res.pendingBytes||0)-need;
    return text+' · '+(after<0?'Не хватает ≈ '+bytes(-after):'Останется ≈ '+bytes(after));
}
// One scoped read on opening a choice. Recalculate locally on every mark.
function readSpace(done,hash){
    return call('list',{scope:'',hash:hash},done,function(){done(null);});
}
function downloadRow(el,m,where,subtitle){
    var uri=torrentLink(el).uri;
    var id=/[?&]xt=urn(?::|%3a)btih(?::|%3a)([0-9a-f]{40})(?:&|$)/i.exec(uri);
    var length=/[?&]xl=(\d+)(?:&|$)/i.exec(uri);
    var size=Number(el.Size)||(typeof el.size==='number' && el.size)||Number(length && length[1]);
    if(!isFinite(size) || size<=0)size=0;
    var prefix=size ? bytes(size)+' · ' : '';
    return {title:'Скачать на NAS',subtitle:prefix+safe(subtitle),onDraw:function(item){
        var line=item.find('.selectbox-item__subtitle');
        if(line.css)line.css({whiteSpace:'normal',overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'});
        readSpace(function(res){
            var hint=res && res.existing ? 'Уже в «Скачанных» · '+freeText(res) : spaceLine(res,size);
            line.text(prefix+hint+(el.pasted?' · '+subtitle:''));
        },id ? id[1].toLowerCase() : undefined);
    },onSelect:function(){add(el,m,false,where);}};
}
function fileNeed(t,selected){
    // Adding files to a paused release also restarts its old selection.
    var resume=!t.pick && /^(paused|stopped)/.test(t.state) ? t.left||0 : 0;
    return selected.reduce(function(n,f){
        return n+Math.ceil(f.size*(1-Math.min(1,Math.max(0,f.progress||0))));
    },resume);
}
function downloadedSize(rows){
    var done=0, size=0;
    rows.forEach(function(t){
        if(t.pick || !(t.size>0))return;
        size+=t.size;
        done+=typeof t.left==='number' ? t.size-t.left : Math.round(t.size*t.progress);
    });
    if(!size)return '';
    function amount(n){return bytes(n).replace(' ','\u00a0');}
    return done===size ? amount(size) : amount(done)+' из '+amount(size);
}
function pct(n) { return Math.floor(n*100)+'%'; }
function movieKey(m) {
    if (!m || !m.id) return '';
    return 'ln-' + (m.seasons || m.original_name || m.number_of_seasons || m.first_air_date || m.media_type==='tv' || (m.name && !m.title) ? 'tv-' : 'movie-') + m.id;
}
function call(route, data, ok, fail) {
    var x = new XMLHttpRequest();
    x.open('POST', api+'/_nas/'+route, true);
    x.timeout=35000;
    x.setRequestHeader('Content-Type','application/json');
    x.setRequestHeader('X-Lampa-Vault','1');
    function error(msg) { (fail || note)(msg,!x.status || x.status>=500); }
    x.onload=function(){
        var res;
        try { res=JSON.parse(x.responseText); }
        catch(e) { error('Нет ответа от '+pluginName+'. Проверьте контейнеры.'); return; }
        if(x.status!==200 || res.error) return error(res.error || 'Ошибка NAS');
        if(reading && /^(add|choose|discard|cancel|resume|delete|progress|season|season-marks|prefer|unlink)$/.test(route))reading.dirty=true;
        ok(res);
    };
    x.onerror=x.ontimeout=function(){error('Нет соединения с '+pluginName);};
    x.send(JSON.stringify(data));
    return x;
}
function back(where) { L.Controller.toggle(where || 'content'); }
function show(title, rows, cancel) {
    L.Select.show({title:title,items:rows,fullsize:true,onBack:cancel,
        onSelect:function(a){ if(a.onSelect) a.onSelect(); }});
}
function problem(t){
    if(t.reopenSelection)return 'Выбор не завершён';
    if(t.failure==='binding')return 'Проверьте привязку раздачи';
    if(t.failure==='offline')return 'qBittorrent недоступен';
    if(t.recoveryRequired)return 'Проверьте раздачу в qBittorrent';
    if(t.startPending)return 'Запуск не подтверждён';
    if(t.state==='missingFiles')return 'Файлы не найдены';
    if(t.state!=='error')return '';
    return {space:'Не хватило места',full:'Нет места на NAS',quota:'Лимит места',access:'Нет прав записи'}[t.failure] || 'Ошибка загрузки';
}
function recovery(t){
    if(t.reopenSelection)return 'Откройте список заново или отмените выбор';
    if(t.recoveryRequired)return 'Проверьте метку выбора и загруженные файлы';
    if(t.startPending)return 'Повторите запуск выбранных файлов';
    if(t.selectionStuck)return 'Повторите докачку или проверьте очередь qBittorrent';
    if(t.state==='missingFiles')return 'Проверьте путь к файлам в qBittorrent';
    if(t.failure==='space' || t.failure==='full')return 'Проверьте свободное место и возобновите раздачу';
    if(t.failure==='quota')return 'Проверьте квоту каталога загрузок';
    if(t.failure==='access')return 'Проверьте доступ qBittorrent к папке загрузок';
    return 'Проверьте журнал qBittorrent';
}
function retryLabel(t){
    if(preview || t.recoveryRequired)return '';
    if(t.reopenSelection)return 'Выбрать файлы';
    if(t.startPending)return 'Повторить запуск';
    return t.selectionStuck?'Повторить докачку':t.state==='error'?'Возобновить':'';
}
function selectionMessage(t){
    if(!t || !t.state)return 'Выбор передан в qBittorrent';
    if(t.selectionStuck)return 'Докачка не началась. Откройте «Раздачи» для повтора';
    if(t.speed>0 && !problem(t) && /^(downloading|forcedDL)$/.test(t.state))return 'Идёт загрузка выбранных файлов';
    return releaseStatus(t);
}
function resumeDownload(t,done,fail){
    var request={hash:t.hash};
    if(typeof t.addedOn==='number'){request.addedOn=t.addedOn;request.key=t.key;}
    if(t.reopenSelection)request.retryPicker=true;
    else if(t.startPending)request.retryStart=true;
    else if(t.selectionStuck)request.retrySelection=true;
    call('resume',request,function(result){
        if(result.pick && result.selection)return done(result.selection);
        note(result.state?selectionMessage(result):'Запрос передан в qBittorrent');
        done();
    },fail);
}
function statLine(t) {return awaitingMetadata(t)?state(t):state(t)+' · '+(downloadedSize([t]) || bytes(t.size));}
function etaLabel(seconds){
    if(!(seconds>0 && seconds<8640000))return '';
    if(seconds<60)return 'меньше минуты';
    var minutes=Math.ceil(seconds/60), hours=Math.floor(minutes/60);
    return '≈ '+(hours?hours+' ч':'')+(hours && minutes%60?' ':'')+(minutes%60?minutes%60+' мин':'');
}
function awaitingMetadata(t){return /^(forcedMetaDL|metaDL)$/.test(t.state);}
function metadataStatus(t,compact){
    if(t.noPeers && t.addedOn>0 && Date.now()-t.addedOn*1000>=120000)return 'Нет участников';
    return compact?'Получаю список':'Получаю список файлов';
}
// Keep transfer state independent of the copy for a poster, release or file.
function transfer(t){
    var error=problem(t);
    if(error)return {kind:'error',label:error};
    if(/^checking/.test(t.state))return {kind:'checking',label:'Проверка файлов'};
    if(t.state==='moving')return {kind:'moving',label:'Перемещение'};
    if(t.state==='allocating')return {kind:'allocating',label:'Выделение места'};
    if(awaitingMetadata(t))return {kind:'metadata',label:metadataStatus(t)};
    if(t.selectionStuck)return {kind:'stuck',label:'Докачка не началась'};
    if(t.progress===1)return {kind:'ready',label:'Скачано'};
    if(/^(stopped|paused)/.test(t.state))return {kind:'paused',label:'Пауза'};
    if(t.state==='queuedDL')return {kind:'queued',label:'В очереди'};
    if(t.state==='stalledDL')return {kind:'stalled',label:'Ожидание данных'};
    return {kind:'active',label:'Загрузка'};
}
function releaseStatus(t,compact){
    var info=transfer(t);
    switch(info.kind){
    case 'error':
        if(t.failure==='space' || t.failure==='full')return deficit(t.left-availableSpace) || info.label;
        return info.label;
    case 'stuck':return availableSpace<0?deficit(-availableSpace):info.label;
    case 'paused':return compact?'':info.label+' · '+pct(t.progress);
    case 'active':case 'stalled':case 'queued':break;
    default:return info.label;
    }
    if(t.left>0 && availableSpace<0)return deficit(-availableSpace);
    if(info.kind==='queued')return info.label;
    if(info.kind==='stalled' && t.noPeers)return 'Ожидание участников';
    if(t.incomplete)return 'Раздача доступна не полностью';
    if(!t.speed)return compact?'':'Ожидание данных · '+pct(t.progress);
    return [compact?'':pct(t.progress),volume(t.speed)+'/с',etaLabel(t.eta)].filter(Boolean).join(' · ');
}
function state(t) {
    if(t.pick && !problem(t))return transfer(t).kind==='paused'?'Выбрать серии':'Получаю список файлов';
    return releaseStatus(t);
}
var indexed, indexedGroups, byGroup, byHash, readyByCard, seasonByCard, resumeByCard;
function indexLibrary(){
    indexedGroups=[];
    byGroup=Object.create(null);
    byHash=Object.create(null);
    readyByCard=Object.create(null);
    seasonByCard=Object.create(null);
    resumeByCard=Object.create(null);
    cache.forEach(function(t){
        var key=groupKey(t);
        if(!byGroup[key])indexedGroups.push({key:key,rows:byGroup[key]=[]});
        byGroup[key].push(t);
        byHash[t.hash]=t;
        t.slots=null;
    });
    indexed=cache;
}
function matches(key){
    if(indexed!==cache)indexLibrary();
    return byGroup[key] || [];
}
// Keep the catalogue id from the original Lampa card. Torrent names are not titles.
function groupKey(t){return t.key || 'hash-'+t.hash;}
function groups(){
    if(indexed!==cache)indexLibrary();
    return indexedGroups;
}
function field(k,v){try{return L.Storage.field(k)||v;}catch(e){return v;}}
function source(){return field('source','cub')==='tmdb'?'tmdb':'cub';}
function cardSlot(key){return 'ln2_grid_'+field('tmdb_lang','ru')+'_'+key;}
var posterAge=7*86400000, pruned=false;
function prunePosters(){
    if(pruned || !L.Storage || !L.Storage.keys || !L.Storage.erase)return;
    pruned=true;
    try{
        var cutoff=Date.now()-posterAge;
        L.Storage.keys().forEach(function(slot){
            if(/^lv_calendar_ln-tv-\d+$/.test(slot)){
                var show=L.Storage.get(slot,'{}');
                if(show && show.until<cutoff)L.Storage.erase(slot);
                return;
            }
            var match=/^ln2_grid_[a-zA-Z0-9_-]+_(ln-(?:tv|movie)-[0-9]+)$/.exec(slot);
            if(!match || byGroup[match[1]] || byArchive[match[1]])return;
            var memo=L.Storage.get(slot,'{}');
            if(memo && memo.time<cutoff)L.Storage.erase(slot);
        });
    }catch(e){}
}
function cardData(m,key){
    var bits=key.split('-'), tv=bits[1]==='tv', title=m.title||m.name||m.original_title||m.original_name;
    if(!title || String(m.id)!==bits[2] || (tv ? !m.name && !m.original_name && m.media_type!=='tv' : !m.title)) return null;
    var d={id:Number(m.id),media_type:bits[1],source:m.source==='tmdb'?'tmdb':'cub',
        title:title,original_title:m.original_title||m.original_name||title,
        overview:m.overview||'',poster_path:m.poster_path||'',backdrop_path:m.backdrop_path||'',
        original_language:m.original_language||'',release_date:m.release_date||m.first_air_date||'',
        vote_average:Number(m.vote_average)||0,genre_ids:m.genre_ids||(m.genres||[]).map(function(x){return x.id;})};
    if(tv){
        d.lnSeasons=Array.isArray(m.seasons)?seasonInfo(m):m.lnSeasons || seasonInfo(m);
        d.name=m.name||title;d.original_name=m.original_name||d.original_title;d.first_air_date=m.first_air_date||d.release_date;
    }
    return d;
}
function remember(movie,key,episodes,tracked){
    if(!key || !movie) return;
    try{
        var d=cardData(movie,key);
        if(d && d.lnSeasons){
            if(episodes){
                var original=d.lnSeasons;
                d.lnSeasons=splitSeasonInfo(original,episodes);
                if(d.lnSeasons!==original)d.lnSeasons[1].split=true;
            }
            if(tracked && (movie.last_episode_to_air || movie.next_episode_to_air || d.lnSeasons[1] && d.lnSeasons[1].split))
                storeShow(key,d.lnSeasons);
            useHints(key,d.lnSeasons);
        }
        if(d && d.poster_path) L.Storage.set(cardSlot(key),{time:Date.now(),data:d});
    }catch(e){}
}
var loadingCards=Object.create(null);
function resolveCard(group,done){
    var k=group.key, parts=k.split('-'), memo, finished=false;
    var slot=cardSlot(k), waiters;
    function finish(d){
        if(finished) return;
        finished=true;
        if(!d && memo && memo.data) d=memo.data;
        if(!d) d={id:k,title:safe(group.rows[0].name),original_title:'',release_date:'',lnLocal:true};
        d.lnGroup=k;
        if(d.lnSeasons && memo && d===memo.data && Date.now()-memo.time<86400000)useHints(k,d.lnSeasons);
        if(!waiters)return done(d);
        delete loadingCards[slot];
        waiters.forEach(function(fn){fn(d);});
    }
    if(parts[0]!=='ln')return finish();
    if(loadingCards[slot]){loadingCards[slot].push(done);return;}
    try{memo=L.Storage.get(slot,'{}');}catch(e){}
    if(memo && memo.data && Date.now()-memo.time<posterAge) return finish(memo.data);
    waiters=loadingCards[slot]=[done];
    requestCard(k,function(d){
        if(d)remember(d,k);
        finish(d);
    });
}
// A cached poster can outlive several episodes. Calendar refreshes share the
// provider fallback, but never treat an old poster as a successful response.
function requestCard(k,finish,calendar){
    var parts=k.split('-');
    var route=parts[1]+'/'+parts[2];
    function request(provider,other){
        var ended=false;
        var timer=setTimeout(failed,4500);
        function failed(){
            if(ended)return;
            ended=true;clearTimeout(timer);
            if(other)request(other);else finish();
        }
        function received(m){
            if(ended)return;
            var d;
            try{d=cardData(m,k);}catch(e){}
            if(!d || calendar && !Object.keys(d.lnSeasons||{}).length)return failed();
            ended=true;clearTimeout(timer);d.source=provider;
            finish(d);
        }
        try{
            var url=route;
            if(provider==='cub')url='3/'+route+'?api_key='+encodeURIComponent(L.TMDB.key())+'&language='+encodeURIComponent(field('tmdb_lang','ru'));
            L.Api.list({url:url,source:provider},received,failed);
        }catch(e){failed();}
    }
    var primary=source();
    request(primary,primary==='cub'?'tmdb':'cub');
}
function loadPage(all,page,done,cancelled){
    var todo=all.slice((page-1)*24,page*24), results=[], pos=0, left=todo.length;
    if(!left)return done({results:[],page:page,total_pages:1});
    function next(){
        if(pos>=todo.length || (cancelled && cancelled()))return;
        var i=pos++;
        resolveCard(todo[i],function(d){
            results[i]=d;
            if(--left===0)done({results:results,page:page,total_pages:Math.ceil(all.length/24)});
            else next();
        });
    }
    for(var c=0;c<4;c++)next();
}
function downloads(items){return items.filter(function(t){return !t.pick;});}
function shortStatus(rows){
    if(!rows.length)return '';
    var states=rows.map(transfer), priority=['error','stuck','checking','moving','allocating','metadata'];
    for(var i=0;i<priority.length;i++){
        for(var j=0;j<states.length;j++)if(states[j].kind===priority[i])return states[j].label;
    }
    var left=states.filter(function(info){return info.kind!=='ready';});
    if(left.length){
        var kind=left[0].kind, same=left.every(function(info){return info.kind===kind;});
        if(!same && !left.some(function(info){return info.kind==='active';}))
            return left.some(function(info){return info.kind==='stalled';})?'Ожидание данных':'В очереди';
        if(same && (kind==='queued' || kind==='stalled'))return left[0].label;
        var label=same && kind==='paused'?left[0].label:'Загрузка';
        if(left.length===1)label+=' · '+pct(rows[states.indexOf(left[0])].progress);
        return label;
    }
    if(rows.some(function(t){return t.ready<t.total;}))return 'Файлы недоступны';
    return '';
}
// Count playable slots and find the last selected episode in one pass.
function feedCount(key){
    var rows=matches(key);
    if(!rows.length)return 0;
    if(key in readyByCard)return readyByCard[key];
    var tv=key.indexOf('ln-tv-')===0, seen=Object.create(null), count=0;
    var season={number:0,max:0,ambiguous:false};
    rows.forEach(function(t){
        if(!tv || !t.tracks){
            count+=t.ready||0;
            season.ambiguous=true;
            return;
        }
        t.tracks.forEach(function(f){
            var slot=episodeSlot(t,f), id=slot.season+':'+slot.id;
            if(f.ready && !seen[id]){seen[id]=true;count++;}
            if(slot.season<0 || !slot.episode){season.ambiguous=true;return;}
            if(slot.season>season.number){season.number=slot.season;season.max=0;}
            if(slot.season===season.number)season.max=Math.max(season.max,slot.episode);
        });
    });
    if(tv)seasonByCard[key]=season;
    readyByCard[key]=count;
    return count;
}
function counted(n,one,few,many){
    var last=n%10, pair=n%100;
    return n+' '+(pair>=11 && pair<=14?many:last===1?one:last>=2 && last<=4?few:many);
}
function episodeCount(n){return counted(n,'серия','серии','серий');}
// Use only playable local files. Archived sources and pending downloads have no disk.
function posterDisk(card,key,showNews){
    var mark=card.querySelector('.ln-disk'), count=key && feedCount(key);
    if(!count){
        if(mark)mark.remove();
        return;
    }
    var news=showNews && notices[key], extra=news?'+'+news.count:'';
    var label='Скачано'+(key.indexOf('ln-tv-')===0?' · '+episodeCount(count):'')+(news?' · '+news.label:'');
    if(!mark){
        var view=card.querySelector('.card__view');
        if(!view)return;
        mark=document.createElement('span');
        mark.className='ln-disk';
        mark.setAttribute('role','img');
        mark.innerHTML=diskIcon+'<span class="ln-disk-count"></span>';
        // Reserve the corner for the disk even when all four native icons are present.
        view.insertBefore(mark,view.firstChild);
    }
    if(mark.getAttribute('aria-label')!==label)mark.setAttribute('aria-label',label);
    if(mark.lastElementChild.textContent!==extra)mark.lastElementChild.textContent=extra;
}
function feedMark(card){
    if(card.lvPoster)return;
    var d=card.card_data;
    if(!d || !card.classList || !card.classList.contains('card'))return;
    var eligible=d.gender===undefined && (!d.media_type || d.media_type==='tv' || d.media_type==='movie') &&
        !card.classList.contains('card--collection') && !card.classList.contains('card--small') &&
        !card.classList.contains('card--wide') && (!card.querySelector('.ln-badge') || card.classList.contains('lv-watching'));
    posterDisk(card,eligible && movieKey(d),true);
}
// Visible cards register their count in feedCount. On an idle refresh,
// skip the DOM entirely if none changed and no new title became playable.
function refreshFeed(previous,groups){
    if(!previous)return jq('.card').each(function(){feedMark(this);});
    var changed=Object.create(null), dirty=false;
    Object.keys(previous).forEach(function(key){
        if(previous[key]!==feedCount(key))changed[key]=dirty=true;
    });
    Object.keys(byGroup).forEach(function(key){
        if(!(key in groups) && feedCount(key))changed[key]=dirty=true;
    });
    if(dirty)jq('.card').each(function(){
        if(changed[movieKey(this.card_data)])feedMark(this);
    });
}
function paintNotice(node,key,kind){
    if(kind!=='catalog')return;
    var card=node.closest('.card'), age=card.find('.card__age').first();
    var detail=card.find('.ln-air').first(), news=notices[key];
    if(!news){if(detail.length)detail.remove();return;}
    if(!detail.length)detail=jq('<span class="ln-new ln-air"></span>').appendTo(age.length?age:card);
    var text='+'+news.count;
    if(detail.text()!==text)detail.text(text);
    if(detail.attr && detail.attr('aria-label')!==news.label)detail.attr('aria-label',news.label);
}
function paint(node,rows,profile){
    var kind=node.attr('data-ln-row'), last=kind==='continue' && vaultContinuation(node.attr('data-ln'),rows,false,profile);
    if(kind==='continue')return vaultPosition(node,last && last.poster,last && last.online?'stream':'');
    if(kind==='downloads')rows=rows.filter(homeTransfer);
    var amount=kind==='catalog' ? downloadedSize(rows).replace(/\./g,',') : '';
    if(node.closest)paintNotice(node,node.attr('data-ln'),kind);
    var label=[shortStatus(rows),amount].filter(Boolean).join('\n');
    if(node.text()!==label)node.text(label);
    node.toggle(!!label);
}
function badge(node,key,kind){
    if(!node || !key)return;
    var box=jq(node), view=box.find('.card__view').first();
    if(!view.length)view=box;
    var tag=box.find('.ln-badge').first();
    if(kind==='continue'){
        box.addClass('lv-watching');
        posterDisk(node,key,true);
        if(!tag.length)tag=jq('<div class="ln-badge lv-position"></div>').appendTo(view);
        tag.attr('data-ln-row',kind).attr('data-ln',key);
        return paint(tag,fileMatches(key));
    }
    if(!tag.length)tag=jq('<div class="ln-badge"></div>').attr('data-ln',key)
        .css({position:'absolute',top:'0.5em',right:'0.5em',maxWidth:'94%',color:'white',padding:'0.34em 0.6em',
            borderRadius:'0.42em',fontSize:'1.03em',fontWeight:600,lineHeight:'1.28',whiteSpace:'pre-line',textAlign:'right',zIndex:3,pointerEvents:'none',
            background:'rgba(12,13,16,.88)',fontVariantNumeric:'tabular-nums'})
        .appendTo(view);
    tag.attr('data-ln-row',kind).attr('data-ln',key);
    if(box.find('.ln-disk').length)box.find('.ln-disk').remove();

    paint(tag,matches(key));
}
// A queued or paused download still belongs in the library. Don't surface
// completed torrents on the home screen merely because they are seeding.
function homeTransfer(t){
    if(problem(t) || t.selectionStuck)return true;
    if(t.pick)return false;
    if(t.progress===1)return t.ready<t.total && !/^(checking|moving)/.test(t.state);
    return /^(downloading|forcedDL|metaDL|forcedMetaDL|allocating)$/.test(t.state);
}
function homeTransfers(){
    return groups().filter(function(g){
        return g.key.indexOf('ln-')===0 && g.rows.some(homeTransfer);
    });
}
function homeContinuations(){
    var items=[];
    vaultEntries().forEach(function(e){
        if(e.watching && e.quick && !e.quick.action && e.key.indexOf('ln-')===0)
            items.push({key:e.key,rows:e.rows.concat(e.archives),rev:e.quick.rev});
    });
    return items;
}
var shownDownloads, shownWatching;
function transferKeys(items){
    return items.map(function(item){return item.key;}).sort().join(',');
}
function refreshHome(){
    if((shownDownloads===undefined && shownWatching===undefined) || !L.Activity || !L.Activity.all || !L.Activity.active)return;
    var active=L.Activity.active(), main=L.Activity.all().find(function(a){return a.component==='main';});
    if(!main || !main.activity){shownDownloads=shownWatching=undefined;return;}
    if((shownDownloads===undefined || shownDownloads===transferKeys(homeTransfers())) &&
        (shownWatching===undefined || shownWatching===transferKeys(homeContinuations())))return;
    if(active!==main){
        if(main.activity.refresh)main.activity.refresh();
    }else{
        // Never replace a dialog, overlay or player. Retry on the next list read.
        if(document.hidden || idle.playing || vaultPanel || Date.now()-idle.lastInput<5000 || !L.Activity.replace ||
            L.Controller.enabled().name!=='items_line')return;
        // Only rebuild the home activity for a membership change, not each tick.
        shownDownloads=shownWatching=undefined;
        L.Activity.replace();
        return;
    }
    shownDownloads=shownWatching=undefined;
}
function homeData(finish,watching){
    if(watching)shownWatching=undefined;
    else shownDownloads=undefined;
    var sent=false;
    function send(row){if(!sent){sent=true;clearTimeout(timer);finish(row);}}
    var timer=setTimeout(function(){send();},4200);
    refresh(function(){
        if(sent)return;
        var items=watching?homeContinuations():homeTransfers();
        if(watching){
            shownWatching=transferKeys(items);
            items.sort(function(a,b){return b.rev-a.rev;});
        }else shownDownloads=transferKeys(items);
        if(!items.length)return send();
        loadPage(items,1,function(page){
            var cards=page.results.filter(function(d){
                return !d.lnLocal && (watching || matches(d.lnGroup).some(homeTransfer));
            });
            if(!cards.length)return send();
            send({title:watching?'Продолжить просмотр':'Загрузки',results:cards,total_pages:1,page:1,lnHome:true,
                params:{emit:{onAppend:function(item,d){if(item && item.render && d)badge(item.render(true),d.lnGroup,watching?'continue':'downloads');}}}});
        },function(){return sent;});
    },function(){send();});
}
var homeRegistered=false;
function registerHome(){
    if(homeRegistered || !L.ContentRows || !L.ContentRows.add)return;
    homeRegistered=true;
    L.ContentRows.add({name:legacyLibraryId,screen:'main',index:0,title:'Загрузки',
        call:function(){return function(done){homeData(done,false);};}});
    L.ContentRows.add({name:legacyLibraryId+'_continue',screen:'main',index:0,title:'Продолжить просмотр',
        call:function(){return function(done){homeData(done,true);};}});
}
function invalidate(skip){
    if(!L.Activity.all)return;
    L.Activity.all().forEach(function(o){
        if(o!==skip && (o.component==='main' || isLibrary(o)) && o.activity){
            if(typeof o.activity.refresh==='function')o.activity.refresh();
            else if(o.activity.needRefresh)o.activity.needRefresh();
        }
    });
}
function openCard(d){
    if(d.lnLocal)return openFiles(d.lnGroup,'content');
    L.Activity.push({url:'',component:'full',method:d.media_type,id:d.id,source:d.source,card:d});
}
function domFocus(item){
    var node=item && (item[0]||item);
    if(!node || !node.focus || !node.setAttribute || document.activeElement===node)return;
    node.setAttribute('tabindex','-1');
    try{node.focus({preventScroll:true});}catch(e){}
}
function choiceBox(root,heading,title,summary,positive,respond,acceptFirst){
    var el=jq('<div class="ln-veil"><div class="ln-ask" role="alertdialog" aria-modal="true"><strong></strong><p></p><small></small><div class="ln-choices"></div></div></div>').appendTo(root);
    var choices=el.find('.ln-choices');
    el.find('.ln-ask').attr('aria-label',heading+' '+title);
    el.find('strong').text(heading);
    el.find('p').text(title);
    el.find('small').text(summary);
    (acceptFirst?[positive,'Отмена']:['Отмена',positive]).forEach(function(label,i){
        jq('<div class="selector" role="button"></div>').text(label).appendTo(choices)
            .on('hover:enter',function(){respond(i===(acceptFirst?0:1));});
    });
    var box={el:el,buttons:choices.children(),index:0};
    el.on('keydown',function(e){
        if(e.key!=='Tab')return;
        e.preventDefault();e.stopPropagation();
        if(box.buttons.eq(1).attr('aria-disabled')!=='true')choiceFocus(box,box.index===0?1:0);
    });
    return box;
}
function choiceFocus(box,i){
    box.index=i=box.waiting?1:i;
    box.buttons.removeClass('ln-hot');
    var choice=box.buttons.eq(i).addClass('ln-hot');
    L.Controller.collectionFocus(choice,box.el);
    domFocus(choice);
}
function removeCard(node,d,context){
    var key=d.lnGroup, hashes=matches(key).map(function(t){return t.hash;});
    if(!hashes.length)return note('Карточка уже удалена');
    if(matches(key).some(function(t){return t.reopenSelection;}))return note('Завершите или отмените выбор файлов в раздаче');
    if(matches(key).some(function(t){return t.recoveryRequired;}))return note('Проверьте раздачу в qBittorrent');
    var origin=L.Activity.active(), owns=beginOpening(), controller='ln_remove_card', done=false, token, request;
    var box=choiceBox('body','Удалить файлы?',d.title||d.name||matches(key)[0].name,
        'Проверяю раздачи…',context.film?'Удалить':'Удалить всё',answer);
    box.el.addClass('ln-card-veil');
    box.buttons.eq(1).attr('aria-disabled','true');
    context.reviewing=true;
    context.dismiss=close;
    function current(){return !context.dead && owns();}
    function active(){return !done && current() && L.Controller.enabled().name===controller;}
    function close(restore,submitting){
        if(done)return;
        done=true;
        context.dismiss=null;
        context.reviewing=!!submitting;
        if(request && request.readyState!==4)request.abort();
        box.el.remove();
        L.Controller.add(controller,{});
        if(restore && current()){
            back(context.where);
            if(L.Controller.enabled().name===context.where && node.offsetParent!==null){
                L.Controller.collectionFocus(node,context.root());
                domFocus(node);
            }
        }
    }
    function reload(msg){
        note(msg);
        refresh(function(){
            context.reviewing=false;
            // Activity.refresh() replaces the page 400 ms later, potentially over the next dialog.
            if(!context.film && current() && L.Controller.enabled().name==='content' && L.Activity.replace){
                invalidate(origin);
                L.Activity.replace({page:1});
            }else invalidate();
        },function(err){context.reviewing=false;note(err);});
    }
    function answer(yes){
        if(!active() || (yes && !token))return;
        // A stale Enter must not confirm an invisible or detached dialog.
        if(yes && (document.hidden || !box.el[0].getClientRects().length))return close(true);
        close(true,yes);
        if(yes)call('delete',{token:token,confirm:true},function(){
            reload('Раздачи и файлы удалены');
        },reload);
    }
    function failed(msg){
        if(!active())return;
        close(true);
        note(msg);
        refresh();
    }
    L.Controller.add(controller,{
        toggle:function(){L.Controller.collectionSet(box.el);choiceFocus(box,0);},
        left:function(){if(active())choiceFocus(box,0);},
        right:function(){if(active() && token)choiceFocus(box,1);},
        back:function(){answer(false);},
        gone:function(){close(false);}
    });
    L.Controller.toggle(controller);
    request=call('review',{scope:'card',key:key,hashes:hashes},function(res){
        if(!active())return;
        if(res.scope!=='card' || res.key!==key || !res.token || !Array.isArray(res.tasks) ||
            typeof res.size!=='number' || typeof res.fileCount!=='number' ||
            res.tasks.length!==hashes.length || res.tasks.some(function(t,i){return !t || t.hash!==hashes[i];}))
            return failed('Обновите список загрузок');
        var total=counted(res.tasks.length,'раздача','раздачи','раздач')+
            ' · '+counted(res.fileCount,'файл','файла','файлов')+' · Загружено ≈ '+volume(res.size);
        box.el.find('small').text(total+' · Удаление необратимо'+
            (key.indexOf('ln-')===0?'. История и список файлов сохранятся.':''));
        token=res.token;
        box.buttons.eq(1).attr('aria-disabled','false');
    },failed);
}
function catalog(object){
    var all=groups(), comp, gridNode;
    var removal={where:'content',root:function(){return comp.render(true);}};
    function destroyed(){return removal.dead;}
    function destroy(){
        removal.dead=true;
        if(gridNode)gridNode.removeEventListener('hover:long',holdCard,true);
        gridNode=null;
        if(removal.dismiss)removal.dismiss(false);
    }
    function holdCard(e){
        var node=e.target, card=node.lnCardHold;
        if(!card || removal.dead || !isLibrary(L.Activity.active()))return;
        e.stopImmediatePropagation();
        if(!removal.reviewing && L.Controller.enabled().name==='content')removeCard(node,card,removal);
    }
    function attached(item,d){
        var rendered=item.render(true), node=rendered && (rendered[0]||rendered);
        badge(rendered,d.lnGroup,'catalog');
        if(preview || removal.dead || !node || !node.addEventListener)return;
        node.lnCardHold=d;
        if(gridNode)return;
        // Older WebViews run handlers on the poster in registration order.
        // Capture on the Downloads grid before the event reaches Lampa's menu.
        var root=comp.render(true);
        gridNode=root[0]||root;
        gridNode.addEventListener('hover:long',holdCard,true);
    }
    function start(){
        var self=this;
        function build(){
            if(removal.dead)return;
            updateHeading();
            if(!all.length)return self.empty();
            loadPage(all,1,function(data){if(!removal.dead)self.build(data);},destroyed);
        }
        if(all.length)build();
        else refresh(function(){all=groups();build();},function(err){note(err);if(!removal.dead)self.empty();});
    }
    function next(resolve,reject){
        loadPage(all,object.page||1,function(data){if(!removal.dead)(data.results.length?resolve(data):reject());},destroyed);
    }
    if(L.Maker && L.Maker.make && L.Maker.list && L.Maker.list().indexOf('Category')>=0){
        comp=L.Maker.make('Category',object);
        comp.use({
            onCreate:start,onStart:updateHeading,onNext:next,onDestroy:destroy,
            onInstance:function(item,d){
                item.use({onEnter:function(){if(!removal.reviewing)openCard(d);},onFocus:function(){
                    if(d.backdrop_path && L.Background && L.Utils.cardImgBackground)L.Background.change(L.Utils.cardImgBackground(d));
                }});
            },
            onAppend:attached
        });
    }else{
        comp=new L.InteractionCategory(object);
        var destroyCategory=comp.destroy;
        comp.destroy=function(){
            destroy();
            if(destroyCategory)return destroyCategory.apply(this,arguments);
        };
        comp.create=start;
        comp.nextPageReuest=function(obj,ok,err){next(ok,err);};
        comp.cardRender=function(obj,d,item){
            item.onEnter=function(){if(!removal.reviewing)openCard(d);};
            attached(item,d);
        };
    }
    return comp;
}
// A second card can have the same component and even the same movie.
function beginOpening(){
    var seq=++openingSeries;
    function active(){return L.Activity && L.Activity.active && L.Activity.active();}
    var owner=active();
    return function(){return seq===openingSeries && active()===owner;};
}
function openGrid(){
    var where=L.Controller.enabled().name, current=beginOpening();
    refresh(function(res){
        if(!current())return;
        if(!L.Component || (!L.Maker && !L.InteractionCategory))return library(where);
        L.Activity.push({url:'',component:libraryId,page:1,title:vaultTitle,source:source()});
    },function(msg){
        if(!current())return;
        if(L.Component && L.Maker && vaultEntries().length)
            L.Activity.push({url:'',component:libraryId,page:1,title:vaultTitle,source:source()});
        else back(where);
        note(msg);
    });
}
function torrentLabel(t){
    if(!t.files || !t.key || t.key.indexOf('ln-tv-')!==0)return t.name;
    // qBittorrent removes the entire torrent, including deselected files if present.
    var all={hash:t.hash,key:t.key,name:t.name,season:t.season,files:t.files.map(function(f){
        return {video:f.video,priority:1,name:f.name,id:f.id};
    })};
    return seasonGroups([all]).map(function(g){return g.title;}).join(' · ') || t.name;
}
// Some releases share the tracker name. The top-level directory distinguishes them.
function sourceName(name,path){
    var folder=(path||'').split('/')[0];
    return folder && folder!==name && (!name || /^[\w.-]+\.[a-z]{2,6}$/i.test(name)) ?
        folder+(name?' · '+name:'') : name;
}
function cancelSelection(hash,selection){
    if(!selection)return;
    call('discard',{hash:hash,selection:selection,confirm:true},function(){refresh();},function(msg){
        note('Не удалось отменить выбор. '+msg);
    });
}
function enterTask(t,where,key){
    details(t.hash,where,key,false,true);
}
function directMovie(t,more,explicit){
    if(!explicit || t.pick || more || !t.key || t.key.indexOf('ln-movie-')!==0)return null;
    var videos=t.files.filter(function(f){return f.video && f.priority>0;});
    return videos.length===1 && videos[0].url && videos[0].progress===1 ? videos[0] : null;
}
function openFiles(key,where,fromDisk){
    var current=beginOpening();
    refresh(function(){
        if(!current())return;
        var rows=fileMatches(key);
        if(!rows.length){back(where);note('Загрузка больше не найдена');return;}
        if(fromDisk || rows.some(function(t){return t.archived;}) || key.indexOf('ln-tv-')===0)return openSeasons(key,where);
        if(rows.length===1)return enterTask(rows[0],where,key);
        library(where,key);
    },function(msg){if(current()){back(where);note(msg);}});
}
function displayPosition(label){
    return String(label||'').replace(/^С(\d+) · Серия /,'Сезон $1 · Серия ');
}
function cardActions(key,rows){
    var profile, follow;
    if(!preview && L && vaultLocal() && /^ln-tv-\d+$/.test(key)){
        profile=vaultProfile(key);
        follow=vaultFollow(key,rows,profile);
    }
    var resume=vaultContinuation(key,rows,true,profile,follow);
    if(follow && follow.played && !finished(follow.played.p) && !resume)
        return rows.length?{disk:'Файлы',watching:true}:{watching:true};
    if(!rows.length && !resume)return {};
    var state=rows.length?{disk:'Файлы'}:{}, t=rows[0];
    if(resume && (resume.airDate || resume.premiere)){
        state.release=resume;
        if(resume.action==='news')return state;
    }
    // Unknown dates are informational. A future season may also have no tab in Files.
    if(resume && resume.action==='date' && (!resume.date || !rows.length || resume.number===1 || follow && follow.target)){
        state.upcoming=resume;
        return state;
    }
    if(resume && resume.action){
        state.next=resume;
        state.title=resume.action==='date'?'Следующая серия':resume.action==='download'?'Скачать серию '+resume.number:'Найти серию '+resume.number;
        state.hint=resume.action==='date'?vaultWaitingLabel(resume):'Сезон '+resume.season;
        return state;
    }
    if(!preview && !t.archived && key.indexOf('ln-movie-')===0 && rows.length===1 &&
        !t.moreVideos && !problem(t) && (awaitingMetadata(t) || t.total===1 && (t.ready===1 || t.progress<1))){
        if(!t.ready){
            var label=awaitingMetadata(t)?metadataStatus(t,true):shortStatus(rows);
            if(t.speed>0 && transfer(t).kind==='active')label=pct(t.progress)+' · '+volume(t.speed)+'/с';
            return {waiting:true,title:label};
        }
        state={film:t.hash,title:t.watch && t.watch.count?'Смотреть заново':'Смотреть'};
    }
    if(resume){
        state.title='Продолжить';
        state.resume=resume;
        state.hint=displayPosition(resume.label);
        if(resume.file && resume.time)state.hint=resume.file+' · '+clock(resume.time);
        if(resume.online){
            var source=resume.number?'Серия '+resume.number:resume.file||'Фильм';
            state.hint=t.archived && resume.label?resume.label:(resume.time?clock(resume.time):source)+' · TorrServer';
        }
    }
    return state;
}
var themes=[['#dbc9ff','#a995e4'],['#bfcaff','#94a4f5'],['#f0c5ef','#d693db']];
var paletteIndex=0;
function resumeAccent(n){
    paletteIndex=themes[n]?n:0;
    var style=document.documentElement && document.documentElement.style;
    if(style && style.setProperty)style.setProperty('--ln-resume-accent',themes[paletteIndex][0]);
}
function leadResume(bar){
    var resume=bar.children('.ln-resume')[0], disk=bar.children('.ln-all')[0], el=bar[0];
    // Lampa may prepend a preferred-source clone when returning to the card.
    if(resume && el.firstElementChild!==resume)el.insertBefore(resume,el.firstElementChild);
    var next=resume?resume.nextElementSibling:el.firstElementChild;
    if(disk && next!==disk)el.insertBefore(disk,next);
    var trash=bar.children('.ln-trash')[0];
    if(trash && el.lastElementChild!==trash)el.appendChild(trash);
}
var actionIcons={
    play:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 3L21 12L5 21Z"/></svg>',
    download:icon,
    search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>',
    date:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/></svg>'
};
function updateButton(node){
    var bar=jq(node), key=bar.attr('data-ln'), rows=fileMatches(key), state=cardActions(key,rows);
    if(bar.closest && bar[0] && bar[0].nodeType===1)vaultHint(bar,key,rows,state);
    var start=bar.data('lnStart'), disk=bar.children('.ln-all'), btn=bar.children('.ln-resume');
    var trash=bar.children('.ln-trash'), changed=!!disk.length!==!!state.disk ||
        !!btn.length!==!!state.title || !!trash.length!==!!state.film;
    function bind(button,enter,hold){
        var held=0;
        return button.on('hover:focus',function(){if(start)start.last=this;})
            .on('hover:enter hover:long',function(e){
                if(Date.now()<held || !this.parentNode || this.parentNode!==bar[0])return;
                if(start)start.last=this;
                if(e.type==='hover:long'){
                    held=Date.now()+700;
                    if(hold)hold();
                }else enter();
            });
    }
    function openDisk(){openFiles(key,L.Controller.enabled().name,true);}
    function launch(restart){
        var current=cardActions(key,fileMatches(key)), target=current.resume, where=L.Controller.enabled().name;
        if(current.waiting)return openDisk();
        if(current.film)return details(current.film,where,key,false,true,undefined,restart);
        if(current.next){
            if(restart)return;
            if(current.next.action==='search')return findRelease(key,L.Activity.active(),function(){});
            return openSeasons(key,where,null,null,false,null,false,current.next);
        }
        if(!target)return openDisk();
        if(key.indexOf('ln-tv-')===0 || target.online)return openSeasons(key,where,target,null,false,null,restart);
        details(target.hash,where,key,false,false,target.id,restart);
    }
    if(state.disk){
        if(!disk.length)disk=bind(jq('<div class="full-start__button selector ln-all" role="button">'+diskIcon+'<span></span></div>'),openDisk,function(){
            openSeasons(key,L.Controller.enabled().name,null,null,true);
        }).prependTo(bar);
        if(disk.attr('aria-label')!==state.disk){
            disk.attr('aria-label',state.disk);
            disk.find('span').text(state.disk);
        }
    }else if(disk.length)disk.remove();
    if(state.title){
        if(!btn.length)btn=bind(jq('<div class="full-start__button selector ln-card ln-resume" role="button">'+
            '<div class="ln-symbol"></div>'+
            '<div class="ln-copy"><b></b><small></small></div></div>'),
            function(){launch(false);},function(){launch(true);}).prependTo(bar);
        var hint=state.hint||'', label=state.title+(hint?' · '+hint:'');
        var place=rows.length && typeof rows[0].zidoo==='boolean'?destination(rows[0]):'';
        if(place && !state.waiting && !state.next && !(state.resume && state.resume.online))label+=' · '+place;
        if(btn.attr('aria-label')!==label){
            btn.attr('aria-label',label).toggleClass('ln-loading',!!state.waiting)
                .toggleClass('ln-scheduled',!!(state.next && state.next.action==='date'));
            btn.find('.ln-symbol').html(actionIcons[state.next?state.next.action:'play']);
            btn.find('b').text(state.title);
            btn.find('small').text(hint).toggle(!!hint);
        }
    }else if(btn.length)btn.remove();
    if(state.film){
        if(!trash.length){
            var removal={film:true,root:function(){return start && start.html || bar;}};
            trash=bind(jq('<div class="full-start__button selector ln-trash" role="button" aria-label="Удалить файлы">'+
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+
                '<path d="M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7"/></svg><span>Удалить файлы</span></div>'),function(){
                var rows=matches(key), current=cardActions(key,rows);
                if(removal.reviewing || !current.film || current.film!==trash.data('hash'))return;
                removal.where=L.Controller.enabled().name;
                var active=L.Activity.active(), m=active && (active.movie || active.card);
                removeCard(trash[0],{lnGroup:key,title:movieKey(m)===key && m.title || rows[0].name},removal);
            }).appendTo(bar);
        }
        trash.data('hash',state.film);
    }else if(trash.length)trash.remove();
    if(!changed)return;
    leadResume(bar);
    if(!start || !start.html)return;
    var first=state.title?btn[0]:state.disk?disk[0]:bar.children('.selector')[0];
    if(!start.last || (!state.title && start.last===btn[0]) || (!state.disk && start.last===disk[0]) ||
        (!state.film && start.last===trash[0]))start.last=first;
    var control=L.Controller.enabled();
    if(control.name==='full_start' && control.controller && control.controller.link===start){
        var focused=bar.find('.focus')[0];
        L.Controller.collectionSet(start.html);
        L.Controller.collectionFocus(focused || start.last || false,start.html);
    }
}
// Only slow periodic reads. A user action, player save or retry never waits
// for the next idle tick. Seeding finished torrents is normal on the NAS.
var idle={lastInput:Date.now(),ticks:0,playing:false,online:false,wakeGrid:null};
function changing(t){
    return t.speed>0 || /^(downloading|forcedDL|stalledDL|queuedDL|metaDL|forcedMetaDL|allocating|moving|checking.*)$/.test(t.state);
}
function canIdle(){
    return Date.now()-idle.lastInput>=60000 && idle.online && !idle.playing &&
        !(L.Player && typeof L.Player.opened==='function' && L.Player.opened()) &&
        !pending && !smbBusy && !smbStarted && !deferred.length &&
        !(activePlay && (activePlay.busy || activePlay.queue.length)) && !cache.some(changing);
}
function activeAgain(){
    idle.lastInput=Date.now();
    idle.ticks=0;
    if(idle.wakeGrid)idle.wakeGrid();
}
// Both home rows, the catalogue and the periodic refresh share one in-flight read.
// Never serve that snapshot after a write has completed.
var reading=null;
function refresh(done, fail) {
    if(!reading)reading={waiters:[],dirty:false};
    if(done || fail)reading.waiters.push({ok:done,fail:fail});
    if(reading.pending)return;
    reading.pending=true;
    function finish(res,error){
        if(reading.dirty){
            reading.dirty=reading.pending=false;
            return refresh();
        }
        var waiters=reading.waiters;
        reading=null;
        idle.online=!!res;
        if(res)updateLibrary(res);
        waiters.forEach(function(w){
            var fn=res ? w.ok : w.fail;
            if(fn)fn(res||error);
        });
    }
    call('list',{seasonMarks:!preview},finish,function(msg){finish(null,msg);});
}
function updateLibrary(res){
    var previous=idle.ticks && indexed===cache && readyByCard, groups=byGroup;
    cache=downloads(res.items);
    archiveRows=res.archives||[];
    byArchive=Object.create(null);
    archiveRows.forEach(function(t){
        var key=groupKey(t);
        (byArchive[key] || (byArchive[key]=[])).push(t);
        t.watch=summary(t,true);
    });
    indexLibrary();
    lastHeading=libraryHeading(res);
    readBudget(res);
    updateHeading();
    prunePosters();
    cache.forEach(function(t){
        if(typeof res.zidoo==='boolean')t.zidoo=res.zidoo;
        t.watch=summary(t,true);
    });
    if(showPickerSpace)showPickerSpace(res);
    updateCalendars();
    if(receiveSeasonMarks(res,true) && calendarView)calendarView.paint();
    vaultGridRefresh();
    refreshFeed(previous,groups);
    refreshTorrentHints();
    var homeProfile;
    jq('.ln-badge').each(function(){
        var node=jq(this), watching=node.attr('data-ln-row')==='continue';
        if(watching && !homeProfile)homeProfile=vaultProfile();
        paint(node,watching?fileMatches(node.attr('data-ln')):matches(node.attr('data-ln')),homeProfile);
    });
    jq('.ln-actions').each(function(){updateButton(this);});
    jq('.ln-status').each(function(){
        var node=jq(this), row=byHash[node.attr('data-hash')];
        if(row)node.text(statLine(row));
    });
    refreshHome();
}
function library(where, key) {
    var current=beginOpening();
    refresh(function(res){
        if(!current())return;
        var rows=[], found=matches(key), filter=found.length>0;
        (filter ? found : cache).forEach(function(t){
            rows.push({title:safe(t.name),subtitle:statLine(t),
                onDraw:function(a,item){
                    var node=a && a.jquery ? a : (item && item.jquery ? item : null);
                    if(node) node.find('.selectbox-item__subtitle').addClass('ln-status').attr('data-hash',t.hash);
                },
                onSelect:function(){enterTask(t,where,key || groupKey(t));}});
        });
        if(filter) rows.push({title:'Все загрузки',onSelect:function(){library(where);}});
        if(!rows.length) rows.push({title:'Пока нет загрузок',subtitle:'В разделе «Торренты» удерживайте ОК на раздаче',onSelect:function(){back(where);}});
        rows.push({title:'Обновить',subtitle:'На компьютере можно вставить magnet или ссылку на .torrent (Ctrl+V / ⌘V)',onSelect:function(){library(where,key);}});
        show(libraryTitle(res),rows,function(){back(where);});
    },function(s){if(current()){back(where);note(s);}});
}
