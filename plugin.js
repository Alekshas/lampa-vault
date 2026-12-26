(function () {
    'use strict';
    // The distributed plugin is configured by its server at request time.
    var config=/*NAS_V2_CONFIG*/null;
    var pluginName='Lampa Vault';
    // Keep saved deep links, row visibility and device timelines across upgrades.
    var libraryId='lampa_vault', legacyLibraryId='lampa_nas', timelinePrefix='lampa-nas-v2/';
    function isLibrary(activity){
        return activity && (activity.component===libraryId || activity.component===legacyLibraryId);
    }
    var page=location.protocol+'//'+location.host;
    if(window.__lampaVault || window.__lampaNAS1 || window.__lampaNAS2)return;
    if(config && config.origins.indexOf(page)<0){
        if(window.Lampa && window.Lampa.Noty)window.Lampa.Noty.show(pluginName+' · адрес Lampa не разрешён на сервере');
        return;
    }
    var origin=config ? config.server : page;
    var pendingSlot='ln2_pending_'+origin, deferred=[], sending=false, liveWrites=0;
    var returnSlot='ln2_return_'+origin;
    var api=origin===page ? '' : origin;
    var preview=!!(config && config.preview);
    var customServer=config && config.torrServerUrl;
    // A cached copy of the old plugin must also skip initialization.
    window.__lampaVault=window.__lampaNAS2=true;
    var L, jq, cache = [], pending = false, triesBoot=0;
    var icon = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';
    var diskIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="13.5" width="19.6" height="6.8" rx="2.3"/><path d="M2.5 15 6 5a2 2 0 0 1 1.9-1.3h8.2A2 2 0 0 1 18 5l3.5 10M6.2 17h.1m3.3 0h.1"/></svg>';
    function safe(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g,'&#39;');
    }
    function note(s) { L.Noty.show(safe(s)); }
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
        var title='Скачанные · '+freeText(res).replace(/^С/,'с'), warning='';
        if(res && typeof res.free==='number'){
            var left=(res.items||[]).reduce(function(n,t){return n+(t.pick?0:Math.max(0,t.left||0));},0);
            warning=deficit(left-res.free);
        }
        return {title:title,warning:warning,text:title+(warning?' · '+warning:'')};
    }
    function libraryTitle(res){return libraryHeading(res).text;}
    function updateHeading(){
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
            if(reading && /^(add|choose|discard|resume|delete|progress|season)$/.test(route))reading.dirty=true;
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
        if(t.recoveryRequired)return 'Проверьте раздачу в qBittorrent';
        if(t.startPending)return 'Запуск не подтверждён';
        if(t.state==='missingFiles')return 'Файлы не найдены';
        if(t.state!=='error')return '';
        return {space:'Не хватило места',full:'Нет места на NAS',quota:'Лимит места',access:'Нет прав записи'}[t.failure] || 'Ошибка загрузки';
    }
    function recovery(t){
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
        if(t.startPending)request.retryStart=true;
        else if(t.selectionStuck)request.retrySelection=true;
        call('resume',request,function(result){
            note(result.state?selectionMessage(result):'Запрос передан в qBittorrent');
            done();
        },fail);
    }
    function statLine(t) {return state(t)+' · '+(downloadedSize([t]) || bytes(t.size));}
    function etaLabel(seconds){
        if(!(seconds>0 && seconds<8640000))return '';
        if(seconds<60)return 'меньше минуты';
        var minutes=Math.ceil(seconds/60), hours=Math.floor(minutes/60);
        return '≈ '+(hours?hours+' ч':'')+(hours && minutes%60?' ':'')+(minutes%60?minutes%60+' мин':'');
    }
    // Keep transfer state independent of the copy for a poster, release or file.
    function transfer(t){
        var error=problem(t);
        if(error)return {kind:'error',label:error};
        if(/^checking/.test(t.state))return {kind:'checking',label:'Проверка файлов'};
        if(t.state==='moving')return {kind:'moving',label:'Перемещение'};
        if(t.state==='allocating')return {kind:'allocating',label:'Выделение места'};
        if(/^(forcedMetaDL|metaDL)$/.test(t.state))return {kind:'metadata',label:'Получаю список файлов'};
        if(t.selectionStuck)return {kind:'stuck',label:'Докачка не началась'};
        if(t.progress===1)return {kind:'ready',label:'На NAS'};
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
                var match=/^ln2_grid_[a-zA-Z0-9_-]+_(ln-(?:tv|movie)-[0-9]+)$/.exec(slot);
                if(!match || byGroup[match[1]])return;
                var memo=L.Storage.get(slot,'{}');
                if(memo && memo.time<cutoff)L.Storage.erase(slot);
            });
        }catch(e){}
    }
    function cardData(m,key){
        var bits=key.split('-'), tv=bits[1]==='tv', title=m.title||m.name||m.original_title||m.original_name;
        if(!title || String(m.id)!==bits[2] || (tv ? !m.name && !m.original_name : !m.title)) return null;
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
    function remember(movie,key,episodes){
        if(!key || !movie) return;
        try{
            var d=cardData(movie,key);
            if(d && d.lnSeasons){
                if(episodes)d.lnSeasons=splitSeasonInfo(d.lnSeasons,episodes);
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
        var route=parts[1]+'/'+parts[2];
        function request(provider,other){
            if(finished)return;
            var ended=false;
            var timer=setTimeout(failed,4500);
            function failed(){
                if(ended || finished)return;
                ended=true;clearTimeout(timer);
                if(other)request(other);else finish();
            }
            function received(m){
                if(ended || finished)return;
                var d;
                try{d=cardData(m,k);}catch(e){}
                if(!d)return failed();
                ended=true;clearTimeout(timer);d.source=provider;
                remember(d,k);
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
    // Only the catalogue knows the release calendar. Never turn its entries into
    // media files, qBittorrent selections, progress records or player URLs.
    var calendars=Object.create(null), seasonHints=Object.create(null), notices=Object.create(null);
    var calendarQueue=[], fetching=0, calendarView=null, calendarDay='';
    function dateKey(){
        var now=new Date();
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
        if(!hints || !Object.keys(hints).length || !matches(key).length)return;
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
        if(count)return {dates:dates,stills:stills,count:count,split:split>1?split:0};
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
        var plan={count:count,entries:[]};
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
    function requestCalendar(key,n,priority){
        if(!L.Api || !L.Api.seasons || !/^ln-tv-\d+$/.test(key) || !episodeNumber(n))return;
        var slot=key+':'+n, old=calendars[slot];
        if(old && (!old.until || Date.now()<old.until))return;
        var job=calendars[slot]={key:key,n:n,slot:slot,data:old && old.data};
        if(priority)calendarQueue.unshift(job);else calendarQueue.push(job);
        pumpCalendar();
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
        if(!matches(key).length){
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
        if(calendarView && calendarView.key===key)calendarView.paint();
    }
    function updateCalendars(){
        var day=dateKey(), midnight=day!==calendarDay;
        calendarDay=day;
        Object.keys(calendars).forEach(function(slot){
            if(!byGroup[calendars[slot].key] && (!calendarView || calendarView.key!==calendars[slot].key))delete calendars[slot];
        });
        Object.keys(seasonHints).forEach(function(k){if(!byGroup[k])delete seasonHints[k];});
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
        if(movieKey(m)!==key || !(m.title || m.name) || !L.Activity.push)return note('Откройте карточку сериала для поиска');
        var title=m.title || m.name, original=m.original_title || m.original_name || title;
        leave();
        // Keep the full title and original card: listings often contain a complete season.
        L.Activity.push({url:'',title:'Торренты',component:'torrents',page:1,movie:m,search:title,
            search_one:title,search_two:original});
    }

    function counted(n,one,few,many){
        var last=n%10, pair=n%100;
        return n+' '+(pair>=11 && pair<=14?many:last===1?one:last>=2 && last<=4?few:many);
    }
    function episodeCount(n){return counted(n,'серия','серии','серий');}
    function feedMark(card){
        var d=card.card_data;
        if(!d || !card.classList || !card.classList.contains('card'))return;
        var mark=card.querySelector('.ln-disk');
        var key=movieKey(d), count=0;
        if(key && d.gender===undefined && (!d.media_type || d.media_type==='tv' || d.media_type==='movie') &&
           !card.classList.contains('card--collection') && !card.querySelector('.ln-badge')){
            count=feedCount(key);
        }
        if(!count){
            if(mark)mark.remove();
            return;
        }
        var text=key.indexOf('ln-tv-')===0 ? episodeCount(count) : '';
        var news=notices[key], extra=news?'+'+news.count:'';
        if(mark && mark.textContent===text+extra)return;
        if(!mark){
            var age=card.querySelector('.card__age');
            // Lampa omits the year element for undated titles. Keep compact and promo cards intact.
            if(!age && (card.classList.contains('card--small') || card.classList.contains('card--wide') ||
                !card.querySelector('.card__title')))return;
            mark=document.createElement('span');
            mark.className=age?'ln-disk':'card__age ln-disk';
            mark.setAttribute('role','img');
            mark.innerHTML=diskIcon+'<span class="ln-disk-count"></span>';
            (age || card).appendChild(mark);
        }
        mark.setAttribute('aria-label',(text?'На NAS · '+text:'На NAS')+(news?' · '+news.label:''));
        var countNode=mark.lastElementChild;
        countNode.textContent=text;
        if(news){
            var flag=document.createElement('span');
            flag.className='ln-new';
            flag.textContent=extra;
            countNode.appendChild(flag);
        }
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
        if(kind!=='catalog' && kind!=='downloads')return;
        var card=node.closest('.card'), age=card.find('.card__age').first();
        var detail=card.find('.ln-air').first(), news=notices[key];
        if(!news){if(detail.length)detail.remove();return;}
        if(!detail.length)detail=jq('<span class="ln-new ln-air"></span>').appendTo(age.length?age:card);
        var text='+'+news.count;
        if(detail.text()!==text)detail.text(text);
        if(detail.attr && detail.attr('aria-label')!==news.label)detail.attr('aria-label',news.label);
    }
    function paint(node,rows){
        var kind=node.attr('data-ln-row'), last=kind==='continue' && continuation(rows);
        if(kind==='continue' && last){
            node.text(displayPosition(last.label).replace(/ · (\d+:\d+(?::\d+)?)$/,'\n$1'))
                .css('background','rgba(12,13,16,.91)').toggle(true);
            return;
        }
        var amount=kind==='downloads' || kind==='catalog' ? downloadedSize(rows).replace(/\./g,',') : '';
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
        if(!tag.length)tag=jq('<div class="ln-badge"></div>').attr('data-ln',key)
            .css({position:'absolute',top:'0.5em',right:'0.5em',maxWidth:'94%',color:'white',padding:'0.34em 0.6em',
                borderRadius:'0.42em',fontSize:'1.03em',fontWeight:600,lineHeight:'1.28',whiteSpace:'pre-line',textAlign:'right',zIndex:3,pointerEvents:'none',
                background:'rgba(12,13,16,.88)',fontVariantNumeric:'tabular-nums'})
            .appendTo(view);
        tag.attr('data-ln-row',kind).attr('data-ln',key);
        if(box.find('.ln-disk').length)box.find('.ln-disk').remove();

        paint(tag,matches(key));
    }
    function homeData(finish,watching){
        var sent=false;
        function send(row){if(!sent){sent=true;clearTimeout(timer);finish(row);}}
        var timer=setTimeout(function(){send();},4200);
        refresh(function(){
            if(sent)return;
            var items=[];
            groups().forEach(function(group){
                if(group.key.indexOf('ln-')!==0)return;
                var point=watching && continuation(group.rows);
                if(!watching || point)items.push({key:group.key,rows:group.rows,rev:point && point.rev});
            });
            if(watching)items.sort(function(a,b){return b.rev-a.rev;});
            if(!items.length)return send();
            loadPage(items,1,function(page){
                var cards=page.results.filter(function(d){return !d.lnLocal;});
                if(!cards.length)return send();
                send({title:watching?'Продолжить просмотр · NAS':'Загрузки на NAS',results:cards,total_pages:1,page:1,lnHome:true,
                    params:{emit:{onAppend:function(item,d){if(item && item.render && d)badge(item.render(true),d.lnGroup,watching?'continue':'downloads');}}}});
            },function(){return sent;});
        },function(){send();});
    }
    var homeRegistered=false;
    function registerHome(){
        if(homeRegistered || !L.ContentRows || !L.ContentRows.add)return;
        homeRegistered=true;
        L.ContentRows.add({name:legacyLibraryId,screen:'main',index:0,title:'Загрузки на NAS',
            call:function(){return function(done){homeData(done,false);};}});
        L.ContentRows.add({name:legacyLibraryId+'_continue',screen:'main',index:0,title:'Продолжить просмотр · NAS',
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
        if(matches(key).some(function(t){return t.recoveryRequired;}))return note('Проверьте раздачу в qBittorrent');
        var origin=L.Activity.active(), owns=beginOpening(), controller='ln_remove_card', done=false, token, request;
        var box=choiceBox('body','Удалить с NAS?',d.title||d.name||matches(key)[0].name,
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
            box.el.find('small').text(total+' · Удаление необратимо');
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
            if(!cache.length || !L.Component || (!L.Maker && !L.InteractionCategory))return library(where);
            L.Activity.push({url:'',component:libraryId,page:1,title:libraryTitle(res),source:source()});
        },function(msg){if(current()){back(where);note(msg);}});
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
            var rows=matches(key);
            if(!rows.length){back(where);note('Загрузка больше не найдена');return;}
            if(fromDisk || key.indexOf('ln-tv-')===0)return openSeasons(key,where);
            if(rows.length===1)return enterTask(rows[0],where,key);
            library(where,key);
        },function(msg){if(current()){back(where);note(msg);}});
    }
    function displayPosition(label){
        return String(label||'').replace(/^С(\d+) · Серия /,'Сезон $1 · Серия ');
    }
    function cardActions(key,rows){
        if(!rows.length)return {};
        var state={disk:'Файлы'}, t=rows[0];
        var resume=continuation(rows,true);
        if(resume && resume.action){
            state.next=resume;
            state.title=resume.action==='date'?'Следующая серия':resume.action==='download'?'Скачать серию '+resume.number:'Найти серию '+resume.number;
            state.hint=resume.date?airLabel(resume.date):'Сезон '+resume.season;
            return state;
        }
        if(!preview && key.indexOf('ln-movie-')===0 && rows.length===1 && t.total===1 &&
            !t.moreVideos && !problem(t) && (t.ready===1 || t.progress<1)){
            state={film:t.hash,waiting:!t.ready};
            if(state.waiting)state.title=shortStatus(rows);
            else state.title=t.watch && t.watch.count?'Смотреть заново':'Смотреть с NAS';
        }
        if(resume && !state.waiting){
            state.title='Продолжить';
            state.resume=resume;
            state.hint=displayPosition(resume.label);
            if(resume.file && resume.time)state.hint=resume.file+' · '+clock(resume.time);
            if(resume.online){
                var source=resume.number?'Серия '+resume.number:resume.file;
                state.hint=(resume.time?clock(resume.time):source)+' · TorrServer';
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
        var bar=jq(node), key=bar.attr('data-ln'), rows=matches(key), state=cardActions(key,rows);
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
            var current=cardActions(key,matches(key)), target=current.resume, where=L.Controller.enabled().name;
            if(current.waiting)return note(current.title);
            if(current.film)return details(current.film,where,key,false,true,undefined,restart);
            if(current.next){
                if(restart)return;
                if(current.next.action==='search')return findRelease(key,L.Activity.active(),function(){});
                return openSeasons(key,where,null,null,false,null,false,current.next);
            }
            if(!target)return openDisk();
            if(key.indexOf('ln-tv-')===0)return openSeasons(key,where,target,null,false,null,restart);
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
            var place=typeof rows[0].zidoo==='boolean'?destination(rows[0]):'';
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
                trash=bind(jq('<div class="full-start__button selector ln-trash" role="button" aria-label="Удалить с NAS">'+
                    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+
                    '<path d="M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7"/></svg><span>Удалить с NAS</span></div>'),function(){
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
        call('list',{},finish,function(msg){finish(null,msg);});
    }
    function updateLibrary(res){
        var previous=idle.ticks && indexed===cache && readyByCard, groups=byGroup;
        cache=downloads(res.items);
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
        refreshFeed(previous,groups);
        jq('.ln-badge').each(function(){
            var node=jq(this);
            paint(node,matches(node.attr('data-ln')));
        });
        jq('.ln-actions').each(function(){updateButton(this);});
        jq('.ln-status').each(function(){
            var node=jq(this), row=byHash[node.attr('data-hash')];
            if(row)node.text(statLine(row));
        });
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
    function seasonGroups(tasks){
        var buckets={}, list=[];
        tasks.forEach(function(t){
            if(t.pick)return;
            t.files.forEach(function(f){
                if(!f.video || !f.priority)return;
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
    function updateVariants(g){
        g.ready=0;
        g.items.forEach(function(item){
            if(!item.variants.length)return;
            item.best=item.variants.reduce(function(a,v){
                if(!a.f.url && v.f.url)return v;
                if(v.f.url && a.f.url && saved(v.t,v.f).rev>saved(a.t,a.f).rev)return v;
                if(!a.f.url && !v.f.url && v.f.progress>a.f.progress)return v;
                return a;
            });
            if(item.best.f.url)g.ready++;
        });
    }
    function seasonQueue(g,choice,title){
        var items=[],files=[],tasks=[],selected;
        var otherSeries=g.number<0 && (choice.t.key||'').indexOf('ln-tv-')===0;
        g.items.some(function(it){
            if(!it.best)return;
            var v=it.variants.indexOf(choice)>=0?choice:it.best;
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
        return episodeInfo(name,t.key,path.join('/'),t.name,t.season);
    }
    function caption(t,f){
        var info=identify(t,f);
        if(info.episode!==undefined)return (info.season===undefined?'':'С'+info.season+' · ')+'Серия '+info.episode;
        return t.key && t.key.indexOf('ln-movie-')===0?'':f.name.split('/').pop().slice(0,22);
    }
    function watchTracks(t){
        return t.tracks || (t.files||[]).filter(function(f){return f.video && f.priority;})
            .map(function(f){return {id:f.id,name:f.name,ready:!!f.url,online:!!f.online};});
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
        if(!target || !target.ready){
            target=files.filter(function(f){var p=saved(t,f);return f.ready && started(p) && !finished(p);})
                .sort(function(a,b){return saved(t,b).rev-saved(t,a).rev;})[0];
        }
        if(target && target.ready){
            var p=saved(t,target), label=caption(t,target);
            out.resume={hash:t.hash,id:target.id,rev:latest,
                label:[label,p.time?clock(p.time):''].filter(Boolean).join(' · ')};
        }
        return out;
    }
    // Suggest only one exact match. An incomplete manifest cannot prove an episode is missing.
    function nextSuggestion(rows,season,number){
        if(preview || season<1)return;
        var choices=[], unknown=false;
        rows.forEach(function(t){
            if(t.pick)return;
            if(!t.tracks && !(t.files && t.files.length))unknown=true;
            var extras=t.extras || (t.files||[]).filter(function(f){return f.video && f.priority===0;});
            extras.forEach(function(f){
                var slot=episodeSlot(t,f);
                if(slot.season===season && slot.episode===number){
                    if(problem(t) || t.state==='moving')unknown=true;
                    choices.push({action:'download',season:season,number:number,hash:t.hash,id:f.id,name:f.name});
                }
            });
        });
        if(unknown || choices.length>1)return;
        if(choices.length)return choices[0];
        var plan=seasonPlan(rows[0].key,season), episode=plan && plan.entries[number-1];
        if(!episode)return;
        if(episode.aired)return {action:'search',season:season,number:number};
        if(episode.date)return {action:'date',season:season,number:number,date:episode.date};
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
    function fileCaption(f){
        var name=f.name.split('/').pop();
        return (name.replace(/\.(mp4|mkv|avi|webm|m4v|ts|m2ts|mov|mpg|mpeg|wmv)$/i,'')
            .replace(/^(\d+)\s+[-–]\s+/,'$1 — ') || name).slice(0,22);
    }
    // Numbered episodes can continue across releases.
    function seriesPoint(rows,suggest){
        var episodes=Object.create(null), others=[], latest, partial;
        rows.forEach(function(t){
            if(t.pick)return;
            watchTracks(t).forEach(function(f){
                var p=saved(t,f), slot=episodeSlot(t,f), v={t:t,f:f,p:p,slot:slot};
                if(started(p) && (!latest || p.rev>latest.p.rev))latest=v;
                if(started(p) && !finished(p) && (f.ready || canStream(f)) && (!partial || p.rev>partial.p.rev))partial=v;
                if(slot.season<0){others.push(v);return;}
                var id=slot.season+':'+slot.episode, entry=episodes[id] || (episodes[id]={});
                if(finished(p))entry.done=true;
                if(f.ready && (!entry.file || p.rev>entry.file.p.rev))entry.file=v;
                if(f.online && (!entry.stream || p.rev>entry.stream.p.rev))entry.stream=v;
            });
        });
        if(!latest)return;
        var target=partial, slot=latest.slot;
        if(slot.season<0)target=otherPoint(latest,others);
        else if(finished(latest.p)){
            // Bulk marking may put the newest revision on an earlier episode.
            var n=slot.episode, next;
            do{next=episodes[slot.season+':'+(++n)];}while(next && next.done);
            if(next)target=next.file || partial || (next.stream && canStream(next.stream.f) && next.stream);
            else if(!target && suggest)return nextSuggestion(rows,slot.season,n);
        }
        if(!target)return;
        var label=target.slot.season<0?fileCaption(target.f):caption(target.t,target.f);
        var result={hash:target.t.hash,id:target.f.id,rev:latest.p.rev,
            label:[label,target.p.time?clock(target.p.time):''].filter(Boolean).join(' · ')};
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
            // The grid and profile have their own visibility handlers.
            idle.lastInput=Date.now();
            idle.ticks=0;
            retryProgress();
            var fromSmb=smbStarted;
            smbStarted=false;
            refresh(fromSmb ? invalidate : null);
        }
        var play=activePlay;
        if(!play)return;
        if(document.hidden){play.hidden=true;return;}
        if(!play.hidden)return;
        play.hidden=false;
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
        play.resume={session:play.id,entries:entries};
        if(play.proof)play.resume.online=play.proof;
        saveReturn(play.resume);
    }
    function recoverAndroid(){
        var savedPlay;
        try{savedPlay=L.Storage.get(returnSlot,'{}');}catch(e){return;}
        if(!savedPlay || !Array.isArray(savedPlay.entries) || !L.Utils || !L.Utils.hash)return;
        savedPlay.entries.forEach(function(entry){
            if(!entry || !entry.point || !/^[a-f0-9]{40}$/.test(entry.hash) ||
                typeof entry.id!=='number' || typeof entry.rev!=='number')return;
            if(deferred.some(function(d){return d.hash===entry.hash && d.id===entry.id;}))return;
            var hash=String(L.Utils.hash(timelinePrefix+entry.hash+'/'+entry.id));
            if(hash!==entry.timeline)return;
            var p=readTimelinePoint(hash,entry.profile);
            if(!p || samePoint(p,entry.point) || (entry.ignored && samePoint(p,entry.ignored)))return;
            var report={session:savedPlay.session,source:'view',episode:entry.episode,retry:true};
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
        if(restart)time=percent=0;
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
        var report={session:r.session,source:r.source,episode:r.episode,retry:true};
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
                job.entry.point=job.point;
                saveReturn(play.resume);
            }
            acknowledge(job.pending);
            play.busy=false;
            if(play.queue.length)flushPlay(play);
            else refresh(function(){invalidate();});
        },function(msg,temporary){
            liveWrites--;
            play.busy=false;
            if(!temporary)acknowledge(job.pending);
            if(temporary && job.durable)note('Нет связи с NAS. Позиция сохранена на устройстве.');
            else {job.retry();note('Прогресс не сохранён на NAS. '+msg);}
            refresh();flushPlay(play);
        },job.report);
    }
    function playbackTimeline(t,f,play,episode,restart){
        var tl;
        try{tl=syncTimeline(t,f,restart);}catch(e){note('Не удалось прочитать таймкод Lampa');}
        if(!tl)return;
        var nativeHandler=tl.handler, hash=String(tl.hash);
        var last=normalized(tl.percent,tl.time,tl.duration);
        var initial=last;
        receive.profile=tl.profile||0;
        receive.entry={hash:t.hash,id:f.id,rev:saved(t,f).rev,profile:receive.profile,
            timeline:hash,point:initial,episode:episode};
        function receive(percent,time,duration,source){
            if(activePlay!==play || applying)return;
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
            var report={session:play.id,source:source,episode:episode};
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
            if(activePlay!==play)return;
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
        if(old)choices.push({action:'import',value:old,title:'Взять из истории Lampa',subtitle:progressText(old)});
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
    // Revalidate the queue immediately before launch, including SMB. A restart
    // invalidates all signed URLs, but never changes which file the user chose.
    function playSelection(item,playlist,where,t,files,owners,restart,current){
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
                if(next===stale.length)return playReady(item,playlist,where,t,files,owners,restart);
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
    function playReady(item,playlist,where,t,files,owners,restart,online){
        openingSeries++;
        var index=playlist.indexOf(item), owner=owners?owners[index]:t;
        forgetPlaylist();
        if(!online && useSmb(owner)){
            back(where);
            if(smbBusy)return;
            smbBusy=true;
            smbStarted=true;
            note('Открываю на Zidoo по SMB…');
            call('zidoo',{url:files[index].url,restart:restart || undefined},function(){
                smbBusy=false;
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
            var tl=playbackTimeline(play.owners[task.hash],{id:files[i].id},play,entry.episode,restart && entry===item);
            if(tl){
                entry.timeline=tl;
                if(webTimelines)webTimelines.set(tl,play);
            }
        });
        if(item.timeline)launch.timeline=item.timeline;
        if(item.episode!==undefined)launch.episode=item.episode;
        if(item.season!==undefined)launch.season=item.season;
        back(where);
        activePlay=play;
        rememberAndroid(play);
        trace(play,'launch');
        L.Player.play(launch);
        if(L.Player.playlist)L.Player.playlist(playlist);
    }
    // qBittorrent and TorrServer use independent file IDs. Only the torrent
    // root may be omitted by one of them. Never guess from the episode number.
    function torrentFile(f,stats){
        function path(name){return String(name||'').replace(/\\/g,'/').replace(/^\/+/, '');}
        var local=path(f.name);
        function withoutRoot(s){return s.slice(s.indexOf('/')+1);}
        var found=stats.filter(function(entry){
            if(!entry || entry.length!==f.size || typeof entry.path!=='string')return false;
            var other=path(entry.path);
            return other===local || withoutRoot(other)===local || withoutRoot(local)===other;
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
            if(!match)return error('Не удалось точно определить серию в TorrServer. Дождитесь загрузки.');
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
    var openingSeries=0, closeSeries=null, showPickerSpace=null;
    // Only the open grid owns this timer. Serialize requests, including across seasons.
    function watchFiles(tasks,alive,paint,key,enabled,rest,budget){
        var timer=null, request=null, generation=0, stopped=false;
        var labels=['speed','eta','noPeers','incomplete','left','progress','size'];
        var status=['state','failure','selectionStuck','recoveryRequired','startPending','zidoo'];
        function differs(a,b,fields){
            return fields.some(function(field){return a[field]!==b[field];});
        }
        // Commit only a complete poll. Non-structural updates retain the file
        // objects already referenced by the season tabs and their variants.
        function merge(old,fresh,changes){
            if(old===fresh)return old;
            if(!old || old.name!==fresh.name || old.season!==fresh.season ||
                old.files.length!==fresh.files.length || old.files.some(function(f,i){
                    var next=fresh.files[i];
                    return f.id!==next.id || f.name!==next.name || f.video!==next.video ||
                        f.priority!==next.priority || f.size!==next.size;
                })){
                changes.structure=true;
                return fresh;
            }
            if(differs(old,fresh,labels))changes.label=true;
            if(differs(old,fresh,status) || old.historyRev!==fresh.historyRev ||
                (fresh.historyRev===undefined && JSON.stringify(old.history)!==JSON.stringify(fresh.history)))changes.tiles=true;
            labels.concat(status).forEach(function(field){old[field]=fresh[field];});
            old.instance=fresh.instance;old.historyRev=fresh.historyRev;old.history=fresh.history;
            old.files.forEach(function(file,i){
                var next=fresh.files[i];
                if(file.progress!==next.progress || !!file.url!==!!next.url || file.online!==next.online)changes.tiles=true;
                file.progress=next.progress;file.url=next.url;file.online=next.online;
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
            var run=generation, updated=[], rows, i=0, instance, changes={}, previous=Object.create(null);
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
                    if(old && old.instance===instance && old.historyRev===row.historyRev &&
                        old.state===row.state && old.progress===row.progress && old.size===row.size &&
                        old.name===row.name && old.failure===row.failure && old.selectionStuck===row.selectionStuck &&
                        old.recoveryRequired===row.recoveryRequired && old.startPending===row.startPending &&
                        (old.state==='error' || old.state==='missingFiles' ||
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
                paint(!!(changes.structure || changes.tiles || changes.label),false,changes.structure,!!changes.tiles);
                if(rest && !stopped && canIdle() && tasks.length && tasks.every(function(t){
                    return t.progress===1 && !changing(t) && t.files.length &&
                        !t.files.some(function(f){return f.video && f.priority && !f.url;});
                })){
                    rest.wakeGrid=wake;
                    return schedule(15000);
                }
                schedule(1000);
            }
            request=call('list',{scope:key},function(res){
                if(!valid())return;
                instance=res.instance;
                if(budget && budget(res) && tasks.some(function(t){return t.failure==='space' || t.failure==='full' || t.selectionStuck;}))changes.label=true;
                rows=res.items.filter(function(r){return (r.key || 'hash-'+r.hash)===key;});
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
    function openSeasons(key,where,resume,remembered,startTasks,picker,restart,suggestion){
        if(closeSeries)closeSeries();
        var rows=matches(key), tasks=[], owns=beginOpening();
        var title=key.indexOf('ln-tv-')===0?'Все серии':'Раздачи NAS', warning='', active=L.Activity.active(), pos=0;
        var movie=active && (active.movie || active.card);
        if(movieKey(movie)===key)title=movie.title||movie.name||title;
        if(movieKey(movie)!==key)try{movie=L.Storage.get(cardSlot(key),'{}').data;}catch(e){}
        if(movie && movie.title)title=movie.title;
        function fail(msg){if(owns()){back(where);note(msg);}}
        function next(){
            if(!owns())return;
            if(pos===rows.length){
                var groups=displayGroups();
                if(warning)note(warning);
                if(!tasks.length){back(where);return;}
                if(!groups.length)startTasks=true;
                tasks.forEach(function(t){t.watch=summary(t,true);});
                var at=0, index=0, selected, target=remembered||(restart?resume:continuation(tasks));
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
                    var actual=seriesPoint(tasks,true);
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
                if(!t.files.length)warning='Для части загрузок ещё нет списка файлов';
                next();
            },function(msg){warning=msg;next();});
        }
        function start(group,v,fresh){
            var q=seasonQueue(group,v,title);
            if(!q.selected)return fail('Серия пока недоступна');
            var valid=fresh && q.tasks.every(function(task){return task.instance===v.t.instance;});
            (valid?playReady:playSelection)(q.selected,q.items,where,v.t,q.files,q.tasks,fresh && restart);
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
            var stopWatch, offline=false, hideStill;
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
                if(busy || !alive())return;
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
                if(page && /^(task|releases|history|variants)$/.test(page.mode) && window.innerWidth<520)col=1;
                grid.css('grid-template-columns','repeat('+col+', minmax(0,1fr))');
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
                    if(matches(key).length)openSeasons(key,where,null,null,true);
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
                var section=picker?0:mode==='history'||mode==='variants'?at:(tv?groups.length:0);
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
                    if(o.hash)cell.on('hover:long',function(){if(alive() && !ask && !busy && o.more)o.more();});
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
                return parts.join(' / ') || torrentLabel(t);
            }
            function optionTask(t,i,knownTitle){
                var files=t.files.filter(function(f){return f.video && f.priority;});
                var ready=files.filter(function(f){return f.url;}).length;
                var other=t.files.filter(function(f){return f.video && !f.priority;}).length;
                var first=files[0], amount=volume(t.size);
                var stateLabel=releaseStatus(t);
                if(stateLabel==='На NAS' && ready<files.length)stateLabel='Файлы недоступны';
                var desc=stateLabel+' · '+amount;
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
            function taskPage(h,keepTop,selectedFile){
                var t=currentTask(h);
                if(!alive())return;
                if(!t)return releases();
                var options=[], files=t.files.filter(function(f){return f.video && f.priority;}).sort(sortFiles);
                var film=!tv && files.length===1;
                var retry=retryLabel(t);
                if(retry)options.push(card(retry,releaseStatus(t)+' · '+pct(t.progress),function(){
                    if(busy || closed)return;
                    busy=true;
                    foot.text('Передаю запрос в qBittorrent…');
                    resumeDownload(t,function(){
                        busy=false;
                        if(!closed)releases();
                    },function(msg){busy=false;if(!closed){describe();note(msg);}});
                },'ln-retry',recovery(t)));
                var additional=t.files.filter(function(f){return f.video && !f.priority;});
                if(tv && !preview && !problem(t) && additional.length){
                    var numbered=additional.every(function(f){return episodeSlot(t,f).episode!==undefined;});
                    options.push(card((numbered?'Докачать серии':'Докачать файлы')+' · '+additional.length,
                        'Выбрать файлы',function(){pickMore(h,true);},'ln-additional','Уже выбранные файлы сохранятся'));
                }
                if(tv && !t.recoveryRequired)options.push(card('Назначить сезон',typeof t.season==='number'?seasonLabel(t.season):'Автоматически',function(){assign(h,0);}));
                if(!tv && !preview && !problem(t) && t.files.some(function(f){return f.video && !f.priority;}))options.push(card('Докачать файлы','Выбрать файлы',function(){pickMore(h);}));
                if(!preview && !t.recoveryRequired)options.push(card('Удалить раздачу','',function(){review(h);},'ln-danger','Вся раздача вместе с файлами'));
                if(!tv)files.forEach(function(f){
                    var v={t:t,f:f}, info=identify(t,f);
                    var o=card(info.episode===undefined?f.name.split('/').pop():'Серия '+info.episode,
                        status(v)+'   ·   '+bytes(f.size),function(){
                            var actual=findFile(h,f.id);
                            if(!actual || !actual.f.url){note('Файл пока недоступен');return;}
                            close();var item={title:safe(title),url:origin+actual.f.url};playSelection(item,[item],where,actual.t,[actual.f]);
                        },'ln-file',f.name);
                    o.file=f.id;o.owner=h;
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
                var caption=taskCaption(t,files.length);
                var selectedIndex=0;
                if(selectedFile!==undefined)options.forEach(function(o,i){if(o.file===selectedFile)selectedIndex=i;});
                panel(caption,options,solo?exit:releases,film?'film':'task',film?1:2,selectedIndex,keepTop);
                page.owner=h;page.retry=retry;page.recovery=t.recoveryRequired;
            }
            function taskCaption(t,count){
                var status=releaseStatus(t);
                if(!tv)return status==='На NAS'?'Файлов: '+count:status;
                return 'Раздача '+(tasks.indexOf(t)+1)+' · '+(status==='На NAS'?releaseTitle(t):status);
            }
            function findFile(h,id){
                var t=currentTask(h), f=t && t.files.filter(function(x){return x.id===id;})[0];
                if(f)return {t:t,f:f};
            }
            function offerOnline(group,it,v,fromStart){
                if(!alive() || ask || busy || picker || !canStream(v.f))return;
                var f=v.f, t=v.t, p=saved(t,f);
                var label=group.title+' · '+it.label;
                var detail=!fromStart && p.time && !finished(p)?'Продолжить с '+clock(p.time):status(v);
                var box=choiceBox(root,'Воспроизвести через TorrServer?',label,detail,'Да',function(yes){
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
                            var ref={hash:t.hash,id:f.id};
                            return openSeasons(key,where,ref,ref,false,null,fromStart);
                        }
                        var entry={title:safe(title+' · '+label),url:url,torrent_hash:t.hash,episode:it.episode};
                        if(it.season>=0)entry.season=it.season;
                        playReady(entry,[entry],where,{hash:t.hash,history:auth.history},[f],null,fromStart,
                            {session:session,proof:auth.proof});
                    },function(msg){
                        if(current()){answer(false);note(msg);}
                    });
                };
                L.Controller.collectionSet(ask.el);askFocus(0);
            }
            function startVariant(h,id){
                if(!alive())return;
                groups.some(function(group){
                    return group.items.some(function(it){
                        return it.variants.some(function(v){
                            if(v.t.hash!==h || v.f.id!==id)return false;
                            if(v.f.url){close();start(group,v);}
                            else if(tv && canStream(v.f))offerOnline(group,it,v,false);
                            else note(problem(v.t)?recovery(v.t):status(v));
                            return true;
                        });
                    });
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
                    call('choose',{hash:h,ids:chosen.map(function(f){return f.id;}),selection:picker?picker.selection:undefined},function(result){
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
                    var mask=spoilerMask(picker?matches(key):tasks,sections[section].number);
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
                    if(alive())reload();else refresh(function(){invalidate();});
                },function(msg){busy=false;if(!closed){describe();note(msg);}});
            }
            function answer(yes){
                if(!ask || !alive() || busy)return;
                if(yes && ask.token && (document.hidden || !ask.el[0].getClientRects().length ||
                    (L.Controller.enabled && L.Controller.enabled().name!=='ln_seasons')))yes=false;
                if(yes && ask.start)return ask.start();
                var box=ask;ask=null;
                box.el.remove();L.Controller.collectionSet(root);focus();
                if(box.stop)box.stop();
                if(yes && box.token)change('delete',{token:box.token,confirm:true});
            }
            function askFocus(i){if(ask)choiceFocus(ask,i);}
            function review(h){
                var stamp=++revision;
                call('review',{key:key,hashes:[h]},function(info){
                    if(!alive() || revision!==stamp || ask || !page || page.owner!==h)return;
                    if(info.hash!==h || info.key!==key || !info.files || !info.files.length || !info.token)return note('Состав недоступен');
                    var total=(tv?torrentLabel(info)+' · ':'')+'Файлов в раздаче: '+info.files.length+' · Загружено ≈ '+volume(info.size)+' · Удаление необратимо';
                    var box=choiceBox(root,'Удалить раздачу с NAS?',info.name,total,'Удалить файлы',function(yes){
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
                var items=[], info=seasonHints[key], numbers=listedSeasons(info);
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
            function editWatch(i){
                if(page || !g.items[i] || !g.items[i].best)return;
                var v=g.items[i].best, t=v.t, f=v.f;
                if(!f.url)return note('Файл пока недоступен');
                function prev(){season(at,false);}
                var opts=[card('Назад',g.items[i].label,prev)];
                historyActions(key,t,f).forEach(function(choice){
                    var title=choice.action==='done'?'Отметить просмотренной':choice.title;
                    opts.push(card(title,choice.action==='import'?choice.subtitle:'Эта серия · на всех устройствах NAS',function(){
                        if(!alive() || busy)return;
                        busy=true;
                        changeHistory(t,f,choice,function(){
                            busy=false;
                            if(alive()){groups=displayGroups();g=groups[at];prev();}
                        },function(msg){busy=false;if(alive())note(msg);});
                    }));
                });
                panel(g.items[i].label,opts,prev,'history',2);
            }
            function select(i){
                if(!alive() || page || busy)return;
                index=i;
                var it=g.items[i];
                if(it.air){
                    if(!it.air.aired)return note(it.label+' · '+airLabel(it.air.date));
                    return findRelease(key,L.Activity.active(),exit);
                }
                if(it.variants.length===1)return startVariant(it.best.t.hash,it.best.f.id);
                panel(it.label,it.variants.map(function(v){
                    var option=card(v.f.name.split('/').pop(),status(v)+' · '+bytes(v.f.size),function(){startVariant(v.t.hash,v.f.id);},'',releaseName(v.t)+' · '+v.f.name);
                    option.meta=releaseName(v.t);
                    return option;
                }),function(){season(at,false);},'variants',2);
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
            function status(v){
                var f=v.f;
                if(f.url)return progressText(saved(v.t,f))||'▶ Смотреть';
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
                var elem=top?tabs.children().eq(tab):grid.children().eq(index);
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
                view.scrollTop+=a.top<edge?a.top-edge:Math.max(0,a.bottom-b.bottom+6);
                describe();
            }
            function describe(){
                foot.toggleClass('ln-other-hint',!!(!page && g && g.number<0));
                if(offline){foot.text('Нет связи с NAS. Повтор через 15 с');return;}
                if(page){
                    if(page.mode==='more'){
                        if(top)return foot.text(tab===0?'ОК — начать загрузку   ·   Назад — отменить':'↓  Перейти к файлам   ·   Назад — отменить');
                        return foot.text('ОК — отметить  ·  Назад — отменить  ·  '+page.items[index].hint);
                    }
                    foot.text(top?'← →  Выбрать вкладку    ·    ↓  Перейти к списку':page.items[index].hint||'Назад — вернуться');
                    return;
                }
                var item=g.items[index], v=item.best;
                if(g.number<0){
                    if(top)return foot.text('← →  Выбрать вкладку    ·    ↓  Перейти к файлам');
                    return foot.text(releaseName(v.t)+'\n'+v.f.name+(problem(v.t)?' · '+problem(v.t):''));
                }
                if(!top && item.air){
                    if(item.air.aired){
                        var title=item.fresh?'Вышла '+item.episode+'-я серия':item.label;
                        var hint=' · На NAS пока нет · ОК — найти раздачу';
                        if(item.fresh && foot.html)return foot.html('<span class="ln-new">'+safe(title)+'</span>'+hint);
                        return foot.text(title+hint);
                    }
                    return foot.text(item.label+' · '+(item.air.date?'Ожидается выход · ':'')+airLabel(item.air.date));
                }
                if(!top && problem(v.t))return foot.text(problem(v.t)+' · '+recovery(v.t));
                if(!top && canStream(v.f) && item.variants.length===1){
                    var progress=saved(v.t,v.f);
                    return foot.text('ОК — смотреть через TorrServer'+(progress.time && !finished(progress)?' с '+clock(progress.time):''));
                }
                if(!top && v.f.url){
                    var point=saved(v.t,v.f);
                    var action=finished(point)?'Смотреть заново':point.time?'Продолжить с '+clock(point.time):'Смотреть';
                    var info=[v.f.size?bytes(v.f.size).replace('.',','):'',point.duration?clock(point.duration):''].filter(Boolean).join(' · ');
                    if(typeof foot.html==='function')return foot.html('<strong>▶  '+action+'</strong>　·　'+safe(item.label)+
                        '　·　Удерживайте ОК для отметки<span>'+safe(info)+'</span>');
                }
                foot.text(top?'← →  Выбрать вкладку    ·    ↓  Перейти к сериям':(index+1)+' / '+g.items.length+'   ·   '+(v.f.url?'Удерживайте ОК для отметки   ·   ':'')+v.f.name.split('/').pop());
            }
            function focus(){
                if(!alive() || ask)return;
                var elem=top?tabs.children().eq(tab):grid.children().eq(index);
                L.Controller.collectionFocus(elem,root);
                highlight();
            }
            var pointerX, pointerY;
            function bind(node,header,i,run){
                // Lampa emits hover:hover on mouseenter, even when a new page
                // appears beneath a stationary pointer. Only real motion may
                // move focus. Sync Navigator as well as the visible highlight.
                node.on('mousemove',function(e){
                    if(!alive() || ask || busy || (pointerX===e.clientX && pointerY===e.clientY))return;
                    pointerX=e.clientX;pointerY=e.clientY;
                    if(top===header && (header?tab:index)===i)return;
                    L.Controller.collectionFocus(node,root);
                }).on('hover:focus',function(){
                    if(!alive() || ask || busy)return;
                    if(header && !top)rememberOrigin();
                    if(!header && (top || i!==index))preferred=ascent=null;
                    top=header;
                    if(top){if(tab!==i){tab=i;changeTab(i);}}else index=i;
                    highlight();
                }).on('hover:enter',function(){if(alive() && !ask && !busy)run();});
            }
            function action(label,fn){
                var i=tabs.children().length;
                var node=jq('<div class="selector" role="button"></div>').text(label).appendTo(tabs);
                bind(node,true,i,fn);
                return node;
            }
            function buildTabs(){
                tabs.empty();
                if(picker)return;
                if(tv)groups.forEach(function(group,i){
                    action(group.title+(group.number<0?' · '+group.items.length:''),function(){season(i,false);});
                });
                action('Раздачи',function(){releases(false);});
            }
            function counts(){
                if(page)return;
                var label=g.planned?'На NAS '+g.ready+' из '+episodeCount(g.planned):'На NAS '+g.ready+' из '+g.items.length;
                var size=0;
                g.items.forEach(function(it){
                    it.variants.forEach(function(v){size+=Math.round((v.f.size||0)*(v.f.progress||0));});
                });
                if(size)label+=' · '+bytes(size).replace('.',',');
                root.find('.ln-header span').addClass('ln-planned').text(label);
            }
            function paintCell(cell,it){
                cell.toggleClass('ln-spoiler',!!(it.still && hideStill && hideStill(it.episode)));
                paintStill(cell,it.still);
                if(it.air){
                    var line=it.air.aired?'Найти раздачу':airLabel(it.air.date);
                    if(cell.data('lnStamp')==='air:'+line+it.fresh)return;
                    cell.data('lnStamp','air:'+line+it.fresh).toggleClass('ln-fresh',it.fresh)
                        .toggleClass('ln-future',!it.air.aired).toggleClass('ln-search',it.air.aired)
                        .removeClass('ln-watched ln-wait ln-error');
                    cell.find('b').text(it.label);
                    cell.find('small').text(line);
                    cell.attr('aria-label',it.label+' · '+line);
                    cell.find('i').css('width','0%');
                    return;
                }
                var v=it.best, p=saved(v.t,v.f), fraction=v.f.url?(finished(p)?100:p.percent):Math.floor(v.f.progress*100);
                var label=it.label+(it.variants.length>1?'  ×'+it.variants.length:''), line=status(v);
                var source=it.season<0?releaseName(v.t):'';
                if(source)line+=' · '+bytes(v.f.size);
                var stamp=[label,line,fraction,!!v.f.url,problem(v.t),source].join('|');
                if(cell.data('lnStamp')===stamp)return;
                if(source){
                    cell.attr('title',source+' · '+v.f.name);
                    cell.find('em').text(source);
                }
                cell.data('lnStamp',stamp).removeClass('ln-search ln-future ln-fresh').toggleClass('ln-error',!!problem(v.t)).toggleClass('ln-wait',!v.f.url).toggleClass('ln-watched',!!v.f.url && finished(p));
                cell.find('b').text(label);
                cell.attr('aria-label',label+' · '+line);
                if(!source && v.f.url){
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
                if(!changed && !structural){if(connectionChanged)describe();return;}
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
                }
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
                        if(structural || page.recovery!==current.recoveryRequired || page.retry!==retryLabel(current)){
                            var selected=page.items[index];
                            return taskPage(page.owner,top,selected && selected.file);
                        }
                        if(page.mode==='task')root.find('.ln-header span').text(taskCaption(current,
                            current.files.filter(function(f){return f.video && f.priority;}).length));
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
                if(newTabs || (moved>=0 && (old.number!==g.number || moved!==oldIndex)) || !old || old.items.length!==g.items.length || old.items.some(function(it,i){return it.id!==g.items[i].id;})){
                    index=moved>=0?moved:old && old.items[oldIndex]?locate(g.items,'id',old.items[oldIndex].id):0;
                    fill();focus();return;
                }
                // Keep the same DOM nodes, scroll offset and remote focus during downloads.
                var cells=grid.children();
                hideStill=spoilerMask(tasks,g.number);
                g.items.forEach(function(it,i){paintCell(cells.eq(i),it);});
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
                hideStill=spoilerMask(tasks,g.number);
                g.items.forEach(function(it,i){
                    var cell=jq('<div class="selector'+(g.number<0?' ln-other':'')+'" role="button">'+
                        (g.number<0?'<em></em>':stillMarkup)+
                        '<b></b><small></small><i></i></div>').appendTo(grid);
                    paintCell(cell,it);
                    bind(cell,false,i,function(){select(i);});
                    cell.on('hover:long',function(){if(alive() && !busy && !ask)editWatch(i);});
                });
                grid.scrollTop(0);
                L.Controller.collectionSet(root);
            }
            function step(x,y){
                if(!alive() || busy)return;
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
            L.Controller.add('ln_seasons',{toggle:function(){
                    if(!alive())return;
                    if(ask){L.Controller.collectionSet(ask.el);askFocus(0);}
                    else if(page){L.Controller.collectionSet(root);focus();}
                    else if(picker)pickMore(picker.task.hash);
                    else if(preselect)pickMore(preselect.hash,false,preselect);
                    else if(startTasks || !tv || !g){startTasks=false;releases(false);}
                    else{fill();focus();}
                },back:goBack,
                left:function(){step(-1,0);},right:function(){step(1,0);},
                up:function(){step(0,-1);},down:function(){step(0,1);}});
            L.Controller.toggle('ln_seasons');
            if(pendingPlay && !closed)offerOnline(g,g.items[index],pendingPlay,!!restart);
            if(!picker && !preselect && tv && !closed && g){
                calendarView={key:key,paint:function(){
                    if(!alive() || busy || ask || (page && page.mode==='more'))return;
                    repaint(true,offline,true);
                }};
                requestCalendar(key,g.number,true);
            }
            if(!picker && !closed)stopWatch=watchFiles(tasks,alive,repaint,key,function(){
                return !busy && !ask && (!page || /^(task|releases|film)$/.test(page.mode));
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
    function waitForFiles(h,selection,where,ready,failed,current){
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
            if(restore && current())back(where);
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
    function details(h,where,key,more,explicit,resumeId,restart,selection) {
        var current=beginOpening();
        function abandon(){back(where);cancelSelection(h,selection);}
        function cancel(){if(more)return details(h,where,key);if(key && matches(key).length===1)back(where);else library(where,key);}
        function fail(msg){if(current()){abandon();note(msg);}else cancelSelection(h,selection);}
        if(selection)return waitForFiles(h,selection,where,present,fail,current);
        call('files',{hash:h},present,fail);
        function present(t){
            if(!current())return cancelSelection(h,selection);
            if(selection && !t.pick){back(where);refresh();return;}
            if(t.pick && !selection){back(where);note('Откройте выбор заново из торрентов');return;}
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
                    resumeDownload(t,function(){if(current())back(where);refresh();},fail);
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
                        call('choose',{hash:h,ids:ids,selection:selection},function(result){note(selectionMessage(result));refresh(function(){invalidate();});},fail);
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
                    var info=f.url ? 'Смотреть с NAS' : problem(t) ? problem(t)+' · '+pct(f.progress) :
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
            if(!t.pick && !more && playlist.length)rows.push({title:'История просмотра на NAS',
                subtitle:'Отметить просмотренное или сбросить прогресс',onSelect:function(){manageHistory(groupKey(t),where);}});
            if(!t.pick && !more) rows.push({title:'Обновить',subtitle:rows.length ? 'Воспроизведение доступно после загрузки файла' : 'Нет доступных видеофайлов',
                onSelect:function(){details(h,where,key);}});
            if(!t.pick && !more)rows.push({title:'Раздачи NAS',onSelect:function(){openSeasons(groupKey(t),where,null,null,true);}});
            show(safe(label)+' · '+state(t),rows,t.pick ? abandon : cancel);
        }
    }
    // Lampa also puts download URLs into MagnetUri. Its "hash" is a title ID.
    function torrentLink(el){
        var values=[el.MagnetUri,el.Magnet,el.magnet,el.magnetUri,el.magnetUrl,el.Link,el.downloadUrl], web='', uri='';
        values.some(function(v){
            if(typeof v!=='string')return;
            v=v.trim();
            if(/^magnet%3a/i.test(v)){try{v=decodeURIComponent(v);}catch(e){return;}}
            if(/^magnet:\?/i.test(v)){
                if(!uri)uri=v;
                if(/[?&]xt=urn(?::|%3a)btih(?::|%3a)/i.test(v)){uri=v;return true;}
            }
            if(!web && /^(?:https?:\/\/|\/|\.\.?\/)/i.test(v))web=v;
        });
        if(!web && !uri)web=[el.MagnetUri,el.Link,el.downloadUrl].filter(function(v){
            return typeof v==='string' && /^[^:\s]+(?:\/|\?)[^\s]+/.test(v);
        })[0] || '';
        var nnm=!uri && /^(?:nnmclub|nnm-club)(?:[.]|(?![\s\S]))/i.test(el.Tracker||'');
        var topic=nnm && /\/nnmclub\/parsemagnet\/?\?(?:[^#]*&)?id=([1-9][0-9]{0,11})(?=&|#|(?![\s\S]))/i.exec(web);
        return {uri:uri,url:web,topic:topic?topic[1]:'',label:uri?'magnet':topic?'Lampac':web?'.torrent':'нет ссылки'};
    }
    function add(el,m,pick,where) {
        back(where);
        if(pending){note('Подождите завершения запроса');return;}
        var link=torrentLink(el), url=link.url, current=beginOpening();
        var data={key:movieKey(m),pick:pick};
        remember(m,data.key);
        pending=true;
        function fail(msg){pending=false;if(current())note(msg);}
        function send(){
            call('add',data,function(t){
                pending=false;
                if(!current()){
                    if(t.pick)cancelSelection(t.hash,t.selection);
                    else refresh();
                    return;
                }
                if(!t.pick && !(pick && t.existing))note(t.existing?'Раздача уже в «Скачанных»':'Добавлено в «Скачанные»');
                if(!t.pick)refresh(function(){invalidate();});
                if(t.pick || t.existing)details(t.hash,where,data.key,pick && t.existing && !t.pick,false,undefined,false,t.selection);
            },fail);
        }
        if(link.uri){data.uri=link.uri;send();return;}
        if(link.topic){data.topic=link.topic;note('Получаю ссылку через Lampac…');send();return;}
        function problem(reason,msg){
            fail(msg);
            diagnostic('parser',{reason:reason,pick:!!pick,nnm:/^nnmclub\.to(?![\s\S])/i.test(el.Tracker||'')});
        }
        if(!url)return problem('missing','В выдаче нет ссылки на файлы. Выберите другую раздачу.');
        var a=document.createElement('a');a.href=url;
        if(a.protocol!=='http:' && a.protocol!=='https:')return problem('missing','Нет ссылки на файлы.');
        var x=new XMLHttpRequest();
        function network(){problem('network','Нет ответа с .torrent. Проверьте связь с парсером или выберите строку с меткой magnet.');}
        function large(){problem('size','Сам файл .torrent больше 8 МБ');}
        function invalid(){problem('format','Источник не вернул список файлов. Выберите строку с меткой magnet.');}
        x.onprogress=function(e){if(e.loaded>8388608){x.abort();large();}};
        x.onerror=network;
        x.ontimeout=function(){problem('timeout','Парсер не ответил за 16 секунд. Повторите позже.');};
        x.onload=function(){
            if(x.status===0)return network();
            if(x.status!==200)return problem('http'+x.status,
                x.status===401 || x.status===403 ? 'Источник отказал в доступе к .torrent. Проверьте авторизацию парсера.' :
                'Источник не отдал .torrent (HTTP '+x.status+'). Выберите другую раздачу.');
            var file=x.response, r=new FileReader();
            if(!file || !file.size)return problem('empty','Источник вернул пустой файл .torrent.');
            if(file.size>8388608)return large();
            r.onerror=invalid;
            r.onload=function(){
                if(r.result.charAt(0)==='d'){
                    r.onload=function(){data.blob=r.result.split(',')[1];send();};
                    r.readAsDataURL(file);
                    return;
                }
                var v=r.result.trim();
                if(v.charAt(0)==='<')return problem('html','Вместо .torrent открылась веб-страница. Проверьте доступ парсера к источнику.');
                if(file.size>65536)return invalid();
                if(/^[{"]/.test(v)){try{v=JSON.parse(v);}catch(e){return invalid();}}
                var uri=torrentLink(typeof v==='string'?{MagnetUri:v}:v||{}).uri;
                if(!uri)return invalid();
                data.uri=uri;send();
            };
            r.readAsText(file.slice(0,65536));
        };
        try{x.open('GET',a.href,true);x.responseType='blob';x.timeout=16000;x.send();}
        catch(e){network();}
    }
    // Keep the installed URL, custom names and disabled entries. Only migrate
    // an unambiguous entry with an empty name or the previous default.
    function nameExtension(){
        if(!config || !L.Plugins || !L.Plugins.get || !L.Plugins.save)return;
        try{
            var matches=L.Plugins.get().filter(function(row){
                return row && (row.url===origin+'/lampa-vault.js' || row.url===origin+'/lampa-nas.js');
            });
            if(matches.length!==1 || !matches[0].status)return;
            if(matches[0].name && matches[0].name!=='Lampa NAS 2.0')return;
            matches[0].name=pluginName;
            L.Plugins.save(matches[0]);
        }catch(e){ /* Older extension managers may expose read-only entries. */ }
    }
    // The local profile uses Lampa's own storage. Never write into a CUB profile,
    // copy player links, or treat an empty device as a request to clear the NAS.
    function homeSync(){
        if(!config || preview || config.syncOrigin!==page || !L.Storage || !L.Favorite ||
           !L.Favorite.full || !L.Favorite.read || !L.Timeline || !L.Timeline.read || !L.Timeline.filename)return;
        var lists=['history','like','book','wath'], marks=['look','viewed','scheduled','continued','thrown'];
        var slot='ln2_home_'+origin, state=L.Storage.get(slot,'{}')||{};
        var busy=false, merging=false, timer, seeds=null, warned=false, cloud=false, redraw=false;
        var out=state.out || {}, cursor=state.cursor || 0, offset=state.offset || 0;
        function local(){
            var enabled=!(L.Account && L.Account.Permit && L.Account.Permit.sync) && L.Timeline.filename()==='file_view';
            if(!enabled && !cloud)note('Синхронизация NAS приостановлена. В Lampa включена синхронизация CUB.');
            cloud=!enabled;
            return enabled;
        }
        function persist(){
            L.Storage.set(slot,{out:out,cursor:cursor,imported:state.imported,offset:offset},true);
        }
        function stamp(){return Math.max(1,Date.now()+offset);}
        function favorite(type,card,remove,at){
            var mark=marks.indexOf(type)>=0;
            if(!card || (!mark && lists.indexOf(type)<0) || !/^[1-9]\d{0,13}$/.test(card.id))return;
            if(card.source && card.source!=='cub' && card.source!=='tmdb')return;
            var key=(mark?'mark':type)+':'+card.id;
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
                if(out[key] && out[key]!==sent[key])return;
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
                groups.forEach(function(group){
                    var ids=fav[group] || (fav[group]=[]);
                    var pos=ids.findIndex(function(n){return String(n)===id;});
                    if(group===target && pos===0 && card)return;
                    if(pos>=0){ids.splice(pos,1);removed[id]=true;changed=true;}
                    if(group===target){
                        if(!card){
                            card=data;
                            delete card.mark;
                            fav.card.push(card);
                        }
                        ids.unshift(card.id);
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
            call('sync',{since:cursor,changes:batch,seed:seed},function(res){
                busy=false;
                if(!local())return;
                if(res.reset){
                    cursor=0;state.imported=false;seeds=null;
                    persist();schedule(50);return;
                }
                offset=res.now-Date.now();
                if(seed){
                    seeds.splice(0,batch.length);
                }else{
                    merging=true;
                    try{merge(res.items,sent);}
                    catch(e){failed();return;}
                    finally{merging=false;}
                    batch.forEach(function(item){if(out[item.key]===item)delete out[item.key];});
                    var dirty=!state.imported || batch.length || cursor!==res.since;
                    cursor=res.since;
                    state.imported=true;
                    if(dirty)persist();
                }
                warned=false;
                if(seed || res.more || Object.keys(out).length)schedule(50);
                else refreshRows();
            },failed);
        }
        L.Listener.follow('state:changed',function(e){
            if(merging || applying || e.reason!=='update' || !local())return;
            var item;
            if(e.target==='timeline' && e.data)item=timeline(e.data.hash,e.data.road,stamp());
            if(e.target==='favorite')item=favorite(e.type,e.card,e.method==='remove',stamp());
            if(!item)return;
            // Rewatching A after B in one batch must leave A first in History.
            delete out[item.key];
            out[item.key]=item;
            persist();
            if(!warned)schedule(350);
        });
        document.addEventListener('visibilitychange',function(){
            if(!document.hidden || Object.keys(out).length)poll();
        });
        poll.needsRetry=function(){return !cloud && (!state.imported || warned || Object.keys(out).length>0);};
        return poll;
    }
    var installed=false;
    function setup(){
        if(installed)return;
        installed=true;
        nameExtension();
        if(L.SettingsApi && L.SettingsApi.addParam)L.SettingsApi.addParam({
            component:'interface',param:{name:spoilerSetting,type:'trigger',default:true},
            field:{name:pluginName+' · Скрывать спойлеры',
                description:'Размывать кадры следующих серий в списке и при выборе файлов на этом устройстве'}
        });
        document.addEventListener('visibilitychange',visibleAgain);
        if(L.Player && L.Player.listener && L.Player.listener.follow){
            // Only the internal player emits start. ViMu may report points after return.
            L.Player.listener.follow('start',function(data){
                idle.playing=true;
                activeAgain();
                if(activePlay && activePlay.resume){
                    activePlay.resume=null;
                    saveReturn(null);
                }
                if(!data || typeof data.url!=='string')return;
                if(activePlay && activePlay.proof && webTimelines && webTimelines.get(data.timeline)===activePlay){
                    activePlay.internal=true;
                    return;
                }
                if(data.url.indexOf(origin+'/_nas/play/')!==0)return;
                // Lampa sends destroy → start even on auto-next. Only a timeline
                // from our current playlist may reactivate its original write queue.
                if(!activePlay && data.continue_play && webTimelines)
                    activePlay=webTimelines.get(data.timeline)||null;
                if(activePlay)activePlay.internal=true;
            });
            L.Player.listener.follow('destroy',function(){
                idle.playing=false;
                activeAgain();
                if(activePlay && activePlay.internal)activePlay=null;
            });
        }
        try{resumeAccent(Number(L.Storage.get('ln2_palette','0')));}catch(e){resumeAccent(0);}
        registerHome();
        if(L.Component){
            L.Component.add(legacyLibraryId,catalog);
            L.Component.add(libraryId,catalog);
        }
        var menu=openGrid;
        if(L.Component)jq('<style>'+
            '.card .ln-disk{display:inline-flex;align-items:center;vertical-align:middle;white-space:nowrap;line-height:1;pointer-events:none;color:#d0e7dc}'+
            '.card .card__age.ln-disk{display:flex}.card__age .ln-disk:before,.ln-disk-count:before{content:"";width:.17em;height:.17em;border-radius:50%;background:currentColor;opacity:.72;margin:0 .52em}'+
            '.ln-disk svg{width:1.22em;height:1.22em;flex:none}.ln-disk-count{display:none;align-items:center}'+
            '.card.focus .ln-disk,.card:focus .ln-disk{color:inherit}'+
            '.card.focus .ln-disk-count:not(:empty),.card:focus .ln-disk-count:not(:empty){display:inline-flex}'+
            '.card .ln-new,.ln-foot .ln-new{display:inline-flex;align-items:center;color:#99f5c5;white-space:nowrap;font-weight:500;line-height:1.15}.card .ln-new{margin-left:.65em}'+
            '.ln-header .ln-planned:before{content:"";display:inline-block;width:1.2em;height:1.2em;vertical-align:-.22em;margin-right:.35em;background:currentColor;--icon:url("data:image/svg+xml,'+encodeURIComponent(diskIcon.replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" '))+'");-webkit-mask:var(--icon) center/contain no-repeat;mask:var(--icon) center/contain no-repeat}'+
            '.ln-new:before,.ln-fresh b:after{content:"";display:inline-block;width:.44em;height:.44em;border-radius:50%;background:#7decb4;vertical-align:middle;margin-right:.36em}'+
            '.card .ln-air{font-size:.94em}.card>.ln-air{font-size:.8em;margin-left:0}.card__age:has(.ln-air){white-space:normal}'+
            '.ln-episodes{position:fixed;z-index:11000;left:0;top:0;width:100%;height:100%;display:flex;flex-direction:column;--ln-accent:#dbc9ff;--ln-line:#a995e4;background:radial-gradient(ellipse at 92% -20%,var(--ln-wash,#382953),transparent 65%),linear-gradient(110deg,#110f18,#161420);color:#fff;box-sizing:border-box;padding:5vh 6vw 3.5vh;font-size:1.55vw;line-height:1.25;text-align:left}'+
            '.ln-episodes .selector,.ln-card-veil .selector{cursor:pointer;box-sizing:border-box;position:relative;background:rgba(255,255,255,.115);border-radius:.65em;overflow:hidden}'+
            '.ln-episodes .selector:after,.ln-episodes .selector:before,.ln-card-veil .selector:after,.ln-card-veil .selector:before{display:none!important}'+
            '.ln-back{display:none;cursor:pointer;background:none;border:0;color:inherit;padding:.45em;margin:-.35em .1em -.35em -.55em;flex:none;font:inherit}.ln-back svg{width:1.35em;height:1.35em;display:block}.ln-back:hover{color:var(--ln-accent)}'+
            'body.platform--browser .ln-back,body.mouse--controll .ln-back{display:block}'+
            '.ln-header,.ln-tabs{display:flex;align-items:center;flex:none}'+
            '.ln-header strong,.ln-tiles b,.ln-foot{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'+
            '.ln-header strong{font-size:1.48em;font-weight:600;flex:1}'+
            '.ln-device{color:var(--ln-accent);margin-left:.8em;font-size:.95em;white-space:nowrap}'+
            '.ln-header span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60%;color:rgba(255,255,255,.8);margin-left:1em;font-size:.95em;font-variant-numeric:tabular-nums}'+
            '.ln-header span.ln-space{white-space:normal;text-align:right;text-wrap:balance}.ln-header .ln-short{color:#ffcca5;font-weight:600}'+
            '@media(max-width:640px){.ln-header span.ln-space{flex-basis:100%;text-align:left}}'+
            '.ln-tabs{padding:.32em;margin:1.8vh -.32em 1.1vh;overflow:auto;scrollbar-width:none}'+
            '.ln-tabs .selector{flex:none;padding:.55em .9em;font-size:.94em;margin-right:.56em;white-space:pre}'+
            '.ln-tiles[data-mode=episodes]{grid-gap:.62em;grid-auto-rows:minmax(4.35em,calc(20% - .5em))}.ln-tiles[data-mode=episodes] .selector{padding:.52em .76em}.ln-tiles[data-mode=episodes] small{font-size:.875em}'+
            '.ln-tabs .ln-current{background:rgba(199,180,255,.13);color:var(--ln-accent);box-shadow:inset 0 0 0 .09em var(--ln-line)}'+
            '.ln-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));align-content:start;grid-gap:.74em;grid-auto-rows: minmax(3.9em,calc(25% - .555em));overflow-y:auto;flex:1;min-height:0;padding:.32em;margin:0 -.32em;scrollbar-width:thin}'+
            '.ln-tiles .selector{padding:.58em 1em;min-height:3.85em;display:flex;flex-direction:column;justify-content:center}'+
            '.ln-tiles b{font-size:1.18em;font-weight:600}'+
            '.ln-tiles small{font-size:.87em;margin-top:.25em;color:rgba(255,255,255,.83);font-variant-numeric:tabular-nums}'+
            '.ln-tiles i{position:absolute;height:.21em;bottom:0;left:0;background:var(--ln-accent)}'+
            '.ln-tiles .ln-future:not(.ln-hot){background:rgba(255,255,255,.046);color:#c6c3d0}.ln-tiles .ln-future:not(.ln-hot) small{color:#bab6c5}'+
            '.ln-tiles .ln-fresh b:after{margin:0 0 .11em .43em;width:.39em;height:.39em}.ln-tiles .ln-fresh.ln-hot b:after{background:#146947}'+
            '.ln-tiles .ln-future small:before,.ln-tiles .ln-search small:before{content:"";display:inline-block;vertical-align:-.13em;margin-right:.38em;width:.98em;height:.98em;background:currentColor;-webkit-mask:center/contain no-repeat;mask:center/contain no-repeat}'+
            '.ln-tiles .ln-future small:before{--ln-ico:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27black%27 stroke-width=%272%27%3E%3Crect x=%273%27 y=%275%27 width=%2718%27 height=%2716%27 rx=%273%27/%3E%3Cpath d=%27M7 2v6m10-6v6M3 10h18%27/%3E%3C/svg%3E");-webkit-mask-image:var(--ln-ico);mask-image:var(--ln-ico)}'+
            '.ln-tiles .ln-search small:before{--ln-ico:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27black%27 stroke-width=%272%27%3E%3Ccircle cx=%2710.5%27 cy=%2710.5%27 r=%277.5%27/%3E%3Cpath d=%27M16 16l5 5%27/%3E%3C/svg%3E");-webkit-mask-image:var(--ln-ico);mask-image:var(--ln-ico)}'+
            '.ln-tiles .ln-wait{background:rgba(255,255,255,.055);color:#c0c1c5}'+
            '.ln-tiles .ln-wait small{color:#b6b9c1}.ln-tiles .ln-wait i{background:var(--ln-line)}'+
            '.ln-episodes .selector.ln-hot,.ln-card-veil .selector.ln-hot{background:var(--ln-accent);color:#1e152d;box-shadow:0 0 0 .08em var(--ln-accent)}'+
            '.ln-tiles .ln-hot small{color:#403154}.ln-tiles .ln-hot i{background:#533c76}'+
            '.ln-tiles .ln-watched small{color:#7ee0b6}.ln-tiles .ln-watched i{background:#59d9a8}.ln-tiles .ln-watched.ln-hot small{color:#084d36}.ln-tiles .ln-watched.ln-hot i{background:#126348}'+
            '.ln-episodes[data-theme="1"]{--ln-wash:#273463}.ln-episodes[data-theme="2"]{--ln-wash:#512543}'+
            '.ln-tiles[data-mode="releases"] .ln-release{padding:1em 1.15em;min-height:5.7em}'+
            '.ln-tiles[data-mode=releases]{grid-auto-rows:minmax(6em,auto)}.ln-release b{font-size:1.32em;margin:.15em 0 .05em}.ln-release small{font-size:.95em}'+
            '.ln-tiles em,.ln-tiles small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}'+
            '.ln-tiles em{font-size:.86em;font-weight:500;opacity:.8;font-style:normal}'+
            '.ln-tiles .ln-error:not(.ln-hot) small{color:#ffb6bc}.ln-tiles .ln-error:not(.ln-hot) i{background:#ffb6bc}'+
            '.ln-tiles .ln-danger:not(.ln-hot) b{color:#ffb6bc}.ln-tiles .ln-danger.ln-hot b{color:#731e36}'+
            '.ln-tiles .ln-file b{font-size:1.04em}'+
            '.ln-sheet{display:flex;flex-direction:column;flex:1;min-height:0}'+
            '.ln-episodes[data-view=film]{background:rgba(6,5,11,.66);align-items:center;justify-content:center;padding:3vh 4vw}'+
            '[data-view=film] .ln-sheet{flex:0 1 auto;width:32em;max-width:100%;box-sizing:border-box;padding:1.35em;background:#24212e;border-radius:1.1em;box-shadow:0 1em 4em #08070b80}'+
            '[data-view=film] .ln-tabs,[data-view=film] .ln-header span,[data-view=film] .ln-tiles small:empty{display:none}'+
            '[data-view=film] .ln-header strong{font-size:1.24em;line-height:1.25;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}'+
            '[data-view=film] .ln-tiles{flex:0 1 auto;margin-top:.7em;grid-auto-rows:auto;grid-gap:.55em}'+
            '[data-view=film] .ln-tiles .selector{padding:.8em 1em;min-height:2.9em}[data-view=film] .ln-tiles b{font-size:1em}'+
            '[data-view=film] .ln-tiles .ln-film{flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.45em}'+
            '[data-view=film] .ln-film small{margin:0;max-width:100%}[data-view=film] .ln-foot{padding-top:.6em;font-size:.81em}'+
            '.ln-veil{position:absolute;inset:0;top:0;bottom:0;left:0;right:0;background:rgba(6,5,11,.77);display:flex;align-items:center;justify-content:center;z-index:3}'+
            '.ln-card-veil{position:fixed;z-index:11000;background:rgba(6,5,11,.6);color:#fff;font-size:1.55vw;line-height:1.25;--ln-accent:var(--ln-resume-accent,#dbc9ff)}'+
            '.ln-card-veil .ln-ask{box-sizing:border-box;max-width:92vw;max-height:96vh;overflow:auto}.ln-card-veil small{display:block;line-height:1.5;text-wrap:balance}'+
            '.ln-card-veil .selector[aria-disabled=true]{opacity:.5}@media(max-width:1038px){.ln-card-veil{font-size:16px}}'+
            '.ln-ask{background:#24212e;border-radius:1.1em;padding:1.8em;width:30em;max-width:80vw;text-align:center;box-shadow:0 1em 4em #08070b80}'+
            '.ln-ask strong{font-size:1.45em}.ln-ask p{margin:1em 0 .45em;overflow-wrap:anywhere;max-height:4.5em;overflow:hidden;line-height:1.45}.ln-ask small{color:#d8d3e2}'+
            '.ln-choices{display:flex;margin-top:1.6em}.ln-choices .selector{flex:1;padding:.8em;font-weight:600}.ln-choices .selector:last-child{margin-left:.8em;color:#ffb6bc}.ln-choices .selector:last-child.ln-hot{background:#ffb6bc;box-shadow:0 0 0 .08em #ffb6bc;color:#57162a}'+
            '.ln-episodes .ln-online .ln-choices .selector{color:#eee}.ln-episodes .ln-online .ln-choices .selector.ln-hot{color:#15232b;background:#fff;box-shadow:0 0 0 .08em #fff}.ln-online [aria-disabled=true]{opacity:.5}'+
            '.ln-metadata .ln-choices .selector:last-child{margin:0;color:#171c22;background:#fff}.ln-metadata p{min-height:2.5em}.ln-metadata small{font-variant-numeric:tabular-nums}'+
            '.ln-foot{font-size:.9em;color:rgba(255,255,255,.7);padding-top:1.8vh;flex:none}'+
            '.ln-foot.ln-other-hint{white-space:pre;display:block;line-height:1.25;min-height:2.5em}'+
            '.ln-tiles[data-mode=episodes] .ln-other{line-height:1.14;padding:.4em .65em}.ln-tiles .ln-other b{font-size:1em;margin:.12em 0;flex:none}.ln-tiles .ln-other small{margin:0}'+
            '.head__title .ln-deficit{color:#ffcd83;font-weight:600}'+
            '@media(max-aspect-ratio:4/3){.ln-episodes{font-size:2vw;padding:4vh 3vw}.ln-tiles .selector{padding:.9em .6em}}'+
            '@media(max-width:1038px){.ln-episodes{font-size:16px;padding:4vh 4vw 3vh}.ln-tiles small,.ln-tiles em,.ln-foot{font-size:14px}.ln-tiles[data-mode="releases"] .ln-release{padding:1em}.ln-release b{font-size:1.32em}}'+
            '@media(max-width:640px){.ln-episodes{padding:3vh 3.5vw 2vh}.ln-header{flex-wrap:wrap;row-gap:.3em}.ln-header strong{flex:1 0 76%;min-width:0;font-size:1.2em}.ln-header span{flex:1 0 60%}.ln-header span,.ln-device{font-size:.875em;margin-left:0}.ln-header span{margin-left:auto;max-width:100%}.ln-tiles{grid-gap:.55em;grid-auto-rows:minmax(4.4em,auto);padding:.25em}.ln-tiles .selector{padding:.68em .58em}.ln-tiles b{font-size:1em}.ln-tiles[data-mode="releases"] .ln-release{padding:.65em}.ln-tiles .ln-release small{white-space:normal}.ln-tiles .ln-film{padding:1em}.ln-tabs{margin:.65em 0}.ln-tabs .selector{font-size:.9em;padding:.6em}.ln-ask{width:93%;padding:1.1em}.ln-choices .selector{padding:.7em .45em}.ln-foot{padding-top:.6em;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}.ln-actions .ln-card,.ln-actions .ln-all{font-size:14px!important}.ln-tiles[data-mode=episodes] .selector{padding:.5em}.ln-tiles[data-mode=episodes]{grid-auto-rows:minmax(4.45em,auto)}}'+
            '.full-start-new__buttons.ln-actions{flex-wrap:wrap;row-gap:.45em}.ln-actions .ln-card{display:inline-flex!important;align-items:center;justify-content:center;flex:0 1 auto;min-width:0;width:auto!important;max-width:11.5em!important;padding:0 .58em!important;box-sizing:border-box}'+
            '.ln-actions .ln-all{order:-99!important;display:inline-flex!important;align-items:center;justify-content:center;flex:0 0 auto!important;width:auto!important;padding:0 .8em!important;white-space:nowrap}'+
            '.ln-actions .ln-all:not(.focus) span{display:none!important}.ln-actions .ln-all.focus span{display:inline!important}.ln-actions .ln-all svg{width:1.5em!important;height:1.5em!important}'+
            '.ln-actions .ln-card.ln-resume{order:-100!important;background:rgba(22,17,35,.83)!important;color:var(--ln-resume-accent,#dbc9ff)!important;box-shadow:inset 0 0 0 .1em currentColor}'+
            '.ln-actions .ln-card.ln-resume.focus{background:var(--ln-resume-accent,#dbc9ff)!important;color:#1e152d!important;box-shadow:0 0 0 .12em var(--ln-resume-accent,#dbc9ff)}'+
            '.ln-actions .ln-card.ln-scheduled:not(.focus){box-shadow:none;background:rgba(255,255,255,.09)!important;color:#dfdfe5!important}'+
            '.ln-actions .ln-resume .ln-copy,.ln-actions .ln-resume .ln-symbol,.ln-actions .ln-resume b,.ln-actions .ln-resume small{color:inherit!important}'+
            '.ln-actions .ln-resume .ln-symbol{display:flex;justify-content:center;flex:none;width:1.9em}'+
            '.ln-card .ln-symbol svg{width:1.28em!important;height:1.28em!important;margin:0!important}'+
            '.ln-card .ln-copy{min-width:0;max-width:8.4em;overflow:hidden;text-align:left;line-height:1.13}'+
            '.ln-card:not(.focus) .ln-copy{display:none}'+
            '.ln-card .ln-copy b,.ln-card .ln-copy small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'+
            '.ln-card .ln-copy b{font-size:.88em;font-weight:600}'+
            '.ln-card .ln-copy small{font-size:.71em;margin-top:.14em;font-variant-numeric:tabular-nums}'+
            '.ln-actions .ln-trash{order:100;white-space:nowrap;padding:0 .82em}'+
            '.ln-actions .ln-trash:not(.focus) span{display:none!important}.ln-actions .ln-trash.focus{background:#ffb6bc!important;color:#4b1225!important}'+
            '.ln-actions .ln-loading .ln-symbol svg{display:none}.ln-loading .ln-symbol:before{content:"↓";font-size:1.35em}'+
            '.ln-episodes[data-view]:not([data-view=film]){background:#10171d;background-image:linear-gradient(100deg,#10171d 0%,rgba(16,23,29,.92) 36%,rgba(16,23,29,.47)),linear-gradient(0deg,#10171d 4%,transparent 90%),var(--ln-backdrop,none);background-size:cover;background-position:center}'+
            '.ln-episodes .ln-tabs .selector{background:transparent;color:#dbdee4;border-radius:0;padding:.48em .08em;margin-right:1.25em;box-shadow:none}'+
            '.ln-episodes .ln-tabs .ln-current{box-shadow:inset 0 -.16em #fff;color:#fff;font-weight:600}'+
            '.ln-episodes .ln-tabs .selector:last-child{border-left:1px solid #ffffff50;padding-left:1.1em}'+
            '.ln-episodes .ln-tabs .selector.ln-hot{background:#fff;color:#121820;border-radius:.4em;padding:.48em .65em;box-shadow:none}'+
            '.ln-episodes:not([data-view=film]) .ln-foot{padding-top:.82em;border-top:1px solid #ffffff22;color:#e0e2e8;margin-top:.7em}'+
            '.ln-foot strong{color:white;font-weight:600}.ln-foot span:not(.ln-new){float:right;font-variant-numeric:tabular-nums}'+
            // Keep the 16:9 rows at their natural height even in a long season.
            // Older WebViews reserve scrollbar space with overflow-y:scroll.
            '[data-stills=yes] .ln-tiles.ln-frames{grid-auto-rows:max-content;grid-gap:.78em;overflow-y:scroll}'+
            '@supports (scrollbar-gutter:stable){[data-stills=yes] .ln-tiles.ln-frames{overflow-y:auto;scrollbar-gutter:stable}}'+
            '[data-stills=yes] .ln-tiles.ln-frames .selector{padding:0;display:block;min-height:5.1em;height:auto;background:#243139;color:#fff;border-radius:.55em;box-shadow:0 .24em .65em #06090d25}'+
            '[data-stills=yes] .ln-tiles.ln-frames .selector:before{content:"";display:block!important;position:static;padding-top:56.25%}'+
            '[data-stills=yes] .ln-tiles.ln-frames .selector.ln-hot{box-shadow:0 0 0 .11em #10171d,0 0 0 .29em #fff}'+
            '.ln-tiles img,.ln-shade{position:absolute;inset:0;top:0;left:0;width:100%;height:100%;object-fit:cover;pointer-events:none}'+
            '.ln-tiles img{opacity:0}.ln-shade{background:linear-gradient(0deg,rgba(6,9,14,.96),rgba(7,11,17,.4) 39%,rgba(7,11,17,.03) 91%)}'+
            '.ln-watched .ln-shade,.ln-search .ln-shade{background:linear-gradient(0deg,#06090ef5,#06090e55 70%)}'+
            '.ln-future .ln-shade{background:rgba(10,14,19,.78)}'+
            '.ln-tiles .ln-shade~b,.ln-tiles.ln-frames .ln-shade~small{position:absolute;left:.69em;bottom:.59em;max-width:90%;font-size:.94em;color:#fff;font-weight:500;line-height:1.18}'+
            '.ln-tiles[data-mode=episodes] .ln-shade~small{left:auto;right:.7em;bottom:.72em;font-size:.81em}'+
            '.ln-tiles .ln-partial b:before{content:"▶";font-size:.74em;margin-right:.47em}'+
            '.ln-tiles[data-mode=episodes] .ln-watched .ln-shade~small{top:.51em;right:.51em;margin:0;bottom:auto;width:1.55em;height:1.55em;text-align:center;line-height:1.55em;border-radius:50%;background:#081313d9;color:#8ff0c3}'+
            '.ln-tiles[data-mode=episodes] .ln-search .ln-shade~small{width:1.2em;white-space:nowrap;overflow:hidden;font-size:1em;bottom:.54em}'+
            '.ln-tiles .ln-fresh .ln-shade:after{content:"Вышла";position:absolute;left:.68em;top:.62em;color:#91efc4;background:#071314d9;font-size:.76em;padding:.2em .46em;border-radius:.3em}'+
            '.ln-tiles .ln-fresh .ln-shade~b:after{display:none}'+
            '.ln-tiles[data-mode=episodes] .ln-wait .ln-shade~small,.ln-tiles[data-mode=episodes] .ln-future .ln-shade~small{top:.5em;bottom:auto;left:.7em;right:auto;color:#dfdee5;text-shadow:0 1px 3px #000}'+
            '.ln-tiles[data-mode=episodes] .ln-future:not(.ln-hot) b{color:#c1c5ce}'+
            '.ln-tiles[data-mode=episodes] .ln-shade~i{background:var(--ln-accent)}'+
            '@media(min-width:1039px){.ln-episodes[data-view]:not([data-view=film]){padding:6vh 4.55vw 3.5vh;font-size:1.46vw}.ln-episodes[data-view]:not([data-view=film]) .ln-header strong{font-size:1.8em}}'+
            '.ln-tiles .ln-search img,.ln-tiles .ln-wait img{filter:grayscale(.94) brightness(.66)}'+
            '.ln-tiles .ln-future img{filter:grayscale(1) brightness(.5)}'+
            '.ln-search .ln-shade,.ln-wait .ln-shade{background:linear-gradient(0deg,#080d12f5,rgba(33,38,43,.26) 72%)}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]):not([data-mode=more]){grid-auto-rows:max-content;gap:.8em}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]) .selector:not(.ln-choice){background:rgba(35,47,57,.94);border-radius:.55em;min-height:4.7em;padding:.95em 1.1em;color:#fff}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]) .selector:not(.ln-choice) b{font-size:1.04em;line-height:1.25}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]) .selector:not(.ln-choice) small{color:#d7e1e9;white-space:normal;overflow-wrap:anywhere}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]) .selector:not(.ln-choice).ln-hot{background:#324353;box-shadow:0 0 0 .11em #10171d,0 0 0 .28em #fff}'+
            '.ln-episodes .ln-tiles:not([data-mode=episodes]) .ln-danger:not(.ln-choice) b{color:#ffb6bc}'+
            '.ln-episodes .ln-tiles[data-mode=releases] .selector.ln-release b{font-size:1.22em;margin:.32em 0 .14em}'+
            '.ln-episodes .ln-tiles[data-mode=releases] .ln-release em{font-size:.84em;color:#e4e6f4}'+
            '.ln-episodes .ln-tiles .selector.ln-hot i{background:var(--ln-accent)}'+
            '.ln-episodes .ln-tiles .selector:focus,.ln-episodes .ln-tabs .selector:focus,.ln-choices .selector:focus{outline:none}'+
            '.ln-episodes .ln-tabs .selector.ln-submit{border-radius:.42em;padding:.55em .85em;background:#26383d;color:#99f5c5;min-height:2.5em}'+
            '.ln-episodes .ln-tabs .ln-submit[aria-disabled=true]{color:#c3ccd2;background:#26323c}'+
            '.ln-episodes .ln-tabs .selector.ln-submit.ln-hot{background:#fff;color:#15232b}'+
            '.ln-episodes[data-view=more] .ln-tabs .selector:last-child{border:0;padding-left:.2em}'+
            '.ln-episodes[data-view=more] .ln-tabs .selector:last-child.ln-hot{padding-left:.65em}'+
            '.ln-episodes[data-view=more] .ln-tiles{grid-auto-rows:max-content;gap:.78em}'+
            '.ln-episodes .ln-tiles .ln-choice{padding-right:2.2em;position:relative;background:#25343f;min-height:4.7em}'+
            '.ln-episodes .ln-tiles .ln-choice.ln-hot{color:white;box-shadow:0 0 0 .11em #10171d,0 0 0 .29em #fff}'+
            '.ln-episodes .ln-tiles .ln-choice small{color:#e0e6ea;font-variant-numeric:tabular-nums}'+
            '.ln-episodes .ln-tiles .ln-choice .ln-shade~small{bottom:auto;top:.63em;left:.74em;right:auto;padding:.22em .4em;border-radius:.32em;background:#10171dd9;color:#fff;font-size:.79em}'+
            '.ln-tiles .ln-choice .ln-check{position:absolute;top:.58em;right:.58em;width:1.3em;height:1.3em;border-radius:50%;box-sizing:border-box;background:#10171dbd;border:.11em solid #ffffffa6}'+
            '.ln-tiles .ln-choice[aria-pressed=true] .ln-check{background:#94efc4;border-color:#94efc4}'+
            '.ln-tiles .ln-choice[aria-pressed=true] .ln-check:after{content:"";position:absolute;left:34%;top:12%;width:28%;height:55%;transform:rotate(45deg);border:solid #0f3326;border-width:0 .12em .12em 0}'+
            '.ln-tiles .ln-choice[aria-pressed=true] b{color:#99f5c5}'+
            '.ln-tiles .ln-choice[aria-pressed=true] .ln-shade{background:linear-gradient(0deg,#06291fff,rgba(21,80,61,.19) 90%)}'+
            '.ln-tiles .ln-choice:not([aria-pressed=true]) img{filter:grayscale(.64) brightness(.8)}'+
            '.ln-tiles .ln-spoiler img{filter:blur(.58em) brightness(.76);transform:scale(1.13)}'+
            '.ln-tiles .ln-spoiler.ln-choice:not([aria-pressed=true]) img,.ln-tiles .ln-spoiler.ln-search img,.ln-tiles .ln-spoiler.ln-wait img,.ln-tiles .ln-spoiler.ln-future img{filter:blur(.58em) grayscale(.94) brightness(.55)}'+
            '.ln-episodes .ln-ask{max-height:92vh;overflow-y:auto;box-sizing:border-box}'+
            '.ln-episodes .ln-tabs .selector{display:flex;align-items:center;min-height:2.5em}'+
            '@media(max-width:850px){.ln-card .ln-copy small{font-size:.88em}.ln-card .ln-copy b{font-size:.96em}.ln-actions .ln-card{max-width:14em!important}.ln-card .ln-copy{max-width:11em}.ln-episodes .ln-tabs .selector{min-height:40px;margin-right:.8em}.ln-episodes .ln-tiles:not([data-mode=episodes]) .selector:not(.ln-choice) b{white-space:normal;overflow-wrap:anywhere}.ln-episodes .ln-tiles[data-mode=releases] .selector.ln-release b{font-size:1.06em}.ln-episodes .ln-tabs{scrollbar-width:thin}}'+
            '@media(max-width:640px){.ln-episodes .ln-tabs .selector{font-size:.88em;margin-right:.65em}.ln-episodes .ln-tabs .selector:last-child{padding-left:.56em;margin-right:.15em}.ln-episodes .ln-tabs .ln-hot.selector{padding:.44em .38em}.ln-episodes .ln-tabs .ln-submit.selector{padding:.44em .52em}.ln-episodes .ln-header span{white-space:normal;overflow-wrap:anywhere;line-height:1.3}.ln-episodes .ln-header strong{font-size:1.22em}.ln-episodes .ln-tiles .ln-choice .ln-shade~small{font-size:.78em}.ln-episodes .ln-tiles .ln-choice .ln-check{width:1.24em;height:1.24em}.ln-episodes .ln-tiles .ln-choice .ln-shade~b{font-size:.9em}.ln-episodes .ln-tiles .ln-choice>b{font-size:.92em}.ln-episodes .ln-tiles .ln-choice{padding-right:2.2em}.ln-episodes .ln-tiles .ln-choice small{font-size:.8em}}'+
            '@media(max-height:440px){.ln-episodes{padding:1.6vh 3vw}.ln-episodes .ln-tabs{margin-top:.1em;margin-bottom:.1em}.ln-episodes .ln-foot{padding-top:.4em;margin-top:.3em;font-size:13px}}'+
            '</style>').appendTo('head');
        if(!preview)document.addEventListener('paste',function(e){
            var grid=isLibrary(L.Activity.active());
            if(!e.clipboardData || (!grid && jq('body').text().indexOf('Скачанные · свободно')<0))return;
            var url=e.clipboardData.getData('text/plain').trim();
            if(!/^magnet:\?xt=urn:btih:/i.test(url) && !/^https?:\/\/[^\s]+\.torrent(?:[?#].*)?(?![\s\S])/i.test(url)) return;
            e.preventDefault();
            function cancel(){if(grid)back('content');else library('menu');}
            show('Добавить раздачу по ссылке?',[
                {title:'Отмена',onSelect:cancel},
                downloadRow({Link:url,pasted:true},null,grid?'content':'menu',
                    url.slice(0,7).toLowerCase()==='magnet:' ? url.split('&')[0].slice(0,75) : url.split('?')[0].slice(0,120)),
                {title:'Выбрать серии',onSelect:function(){add({Link:url},null,true,grid?'content':'menu');}}
            ],cancel);
        });
        if(L.Menu && L.Menu.addButton) L.Menu.addButton(icon,'Скачанные',menu);
        else jq('.menu .menu__list').eq(0).append(jq('<li class="menu__item selector"><div class="menu__ico">'+icon+'</div><div class="menu__text">Скачанные</div></li>').on('hover:enter',menu));
        if(!preview)L.Listener.follow('torrent',function(e){
            if(e.type==='render' && e.element && e.item && e.item.find){
                var badge=e.item.find('.torrent-item__tracker');
                if(badge.length && !badge.hasClass('ln-link'))badge.addClass('ln-link').append(' · '+torrentLink(e.element).label);
                return;
            }
            if(e.type!=='onlong' || !e.menu || !e.element) return;
            var where=L.Controller.enabled().name, m=(L.Activity.active() || {}).movie;
            var topic=torrentLink(e.element).topic;
            if(topic)e.menu.unshift({title:'Проверить ссылку',subtitle:'Через Lampac, без добавления в загрузки',onSelect:function(){
                back(where);
                note('Проверяю ссылку NNM-Club…');
                call('nnm-check',{topic:topic},function(v){note('Lampac получил '+v.kind+'. Загрузка не запускалась.');});
            }});
            e.menu.unshift(downloadRow(e.element,m,where,'Все файлы этой раздачи · '+torrentLink(e.element).label),
                {title:movieKey(m).indexOf('ln-movie-')===0?'Выбрать файлы':'Выбрать серии',subtitle:'Получить список и отметить нужные файлы',onSelect:function(){add(e.element,m,true,where);}});
        });
        L.Listener.follow('full',function(e){
            if(e.type!=='complite' || !e.data || !e.data.movie) return;
            var key=movieKey(e.data.movie), root=e.body ? jq(e.body) : e.object && e.object.activity && typeof e.object.activity.render==='function' ? jq(e.object.activity.render()) : jq('body');
            var bar=root.find('.full-start-new__buttons,.full-start__buttons').first();
            if(!bar.length || !key || bar.hasClass('ln-actions'))return;
            if(matches(key).length)remember(e.data.movie,key,e.data.episodes);
            var start=e.link && e.link.items && e.link.items[0];
            if(start)bar.data('lnStart',start);
            if(window.MutationObserver){
                var observer=new window.MutationObserver(function(){leadResume(bar);});
                observer.observe(bar[0],{childList:true});
            }
            bar.addClass('ln-actions').attr('data-ln',key);
            updateButton(bar);
            refresh();
        });
        // Lampa dispatches a non-bubbling 'visible' event to cards in both rows and grids.
        document.addEventListener('visible',function(e){feedMark(e.target);},true);
        var sync=homeSync();
        function input(){
            if(document.hidden)return;
            var resume=idle.ticks>0 || !!idle.wakeGrid;
            activeAgain();
            if(resume){
                refresh();
                if(sync)sync();
            }
        }
        if(L.Keypad && L.Keypad.listener && L.Keypad.listener.follow)
            L.Keypad.listener.follow('keydown',input);
        ['keydown','mousedown','mousemove','touchstart','wheel'].forEach(function(event){
            document.addEventListener(event,input,true);
        });
        if(L.Storage && L.Storage.get && L.Storage.set){
            var stored;
            try{stored=L.Storage.get(pendingSlot,'[]');}catch(e){}
            if(Array.isArray(stored))deferred=stored;
            recoverAndroid();
            retryProgress();
        }
        refresh(sync,sync);
        setInterval(function(){
            if(document.hidden)return;
            idle.ticks=canIdle() && (!sync || !sync.needsRetry()) ? idle.ticks+1 : 0;
            retryProgress();
            if(idle.ticks%4===0)refresh();
            if(sync && idle.ticks%2===0)sync();
        },15000);
    }
    function boot() {
        L=window.Lampa;jq=window.jQuery || window[String.fromCharCode(36)];
        if(!L || !L.Listener || !jq){if(++triesBoot<300) setTimeout(boot,200);return;}
        registerHome();
        if(window.appready) setup();
        else L.Listener.follow('app',function(e){if(e.type==='ready') setup();});
    }
    boot();
})();
