// The distributed plugin is configured by its server at request time.
var config=/*NAS_V2_CONFIG*/null;
var pluginName='Lampa Vault', vaultTitle='Vault';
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
if(config && config.syncOrigin===page)window.__lampaVaultProfile=origin;
var L, jq, cache = [], pending = false, triesBoot=0;
var icon = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';
var diskIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="13.5" width="19.6" height="6.8" rx="2.3"/><path d="M2.5 15 6 5a2 2 0 0 1 1.9-1.3h8.2A2 2 0 0 1 18 5l3.5 10M6.2 17h.1m3.3 0h.1"/></svg>';
function safe(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g,'&#39;');
}
function note(s) { L.Noty.show(safe(s)); }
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
var installed=false;
function setup(){
    if(installed)return;
    installed=true;
    nameExtension();
    infuseNotice();
    if(L.SettingsApi && L.SettingsApi.addParam)L.SettingsApi.addParam({
        component:'interface',param:{name:spoilerSetting,type:'trigger',default:true},
        field:{name:pluginName+' · Скрывать спойлеры',
            description:'Размывать кадры следующих серий в списке и при выборе файлов на этом устройстве'}
    });
    document.addEventListener('visibilitychange',visibleAgain);
    if(L.Player && L.Player.listener && L.Player.listener.follow){
        // Only the internal player emits start. ViMu may report points after return.
        installWatchClock();
        L.Player.listener.follow('external',function(data){
            vaultOnlineStart(data,true);
            startWatchClock(data,true);
        });
        L.Listener.follow('torrent_file',vaultTorrentEntered);
        L.Player.listener.follow('start',function(data){
            vaultOnlineStart(data);
            startWatchClock(data,false);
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
            // Lampa adds the title only on the initial selection. If it was
            // skipped, the next item must earn its own 30 seconds.
            if(watchClock && !watchClock.external && watchClock.torrent && watchClock.card &&
               (!watchClock.ready || watchClock.replay))
                pendingHistory={card:watchClock.card,torrent:watchClock.torrent,at:Date.now()};
            if(watchClock && watchClock.restore)watchClock.restore();
            watchClock=null;
            idle.playing=false;
            activeAgain();
            if(activePlay && activePlay.internal)activePlay=null;
            if(pendingPlaybackRefresh)setTimeout(function(){
                if(pendingPlaybackRefresh && !idle.playing)playbackRefresh();
            },0);
        });
    }
    try{resumeAccent(Number(L.Storage.get('ln2_palette','0')));}catch(e){resumeAccent(0);}
    registerHome();
    if(L.Component){
        L.Component.add(legacyLibraryId,vaultCatalog);
        L.Component.add(libraryId,vaultCatalog);
    }
    var menu=openGrid;
    if(L.Component)jq('<style>'+/*VAULT_CSS*/''.replace('__DISK_ICON__',encodeURIComponent(diskIcon.replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ')))+'</style>').appendTo('head');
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
    if(L.Menu && L.Menu.addButton) L.Menu.addButton(icon,vaultTitle,menu);
    else jq('.menu .menu__list').eq(0).append(jq('<li class="menu__item selector"><div class="menu__ico">'+icon+'</div><div class="menu__text">'+vaultTitle+'</div></li>').on('hover:enter',menu));
    if(!preview)L.Listener.follow('torrent',torrentActions);
    if(!preview)L.Listener.follow('activity',function(e){
        if(e.type==='init' && e.component==='episodes' && e.object && e.object.activity)
            bindSeasonInfo(e.object.activity.component,e.object.card);
        if(e.type==='start' && (e.component==='full' || e.component==='episodes'))refreshSeasonInfo();
    });
    L.Listener.follow('full',function(e){
        if(e.type==='build' && e.name==='episodes' && e.data)bindSeasonInfo(e.item,e.data.movie);
        if(e.type!=='complite' || !e.data || !e.data.movie) return;
        var key=movieKey(e.data.movie), root=e.body ? jq(e.body) : e.object && e.object.activity && typeof e.object.activity.render==='function' ? jq(e.object.activity.render()) : jq('body');
        var bar=root.find('.full-start-new__buttons,.full-start__buttons').first();
        if(!bar.length || !key || bar.hasClass('ln-actions'))return;
        var tracked=false;
        if(!preview && key.indexOf('ln-tv-')===0 && vaultLocal()){
            var entry=vaultProfile(key).typed[key];
            tracked=!!(entry && (entry.viewed || entry.continued));
        }
        if(tracked || fileMatches(key).length)remember(e.data.movie,key,e.data.episodes,tracked);
        var start=e.link && e.link.items && e.link.items[0];
        if(start)bar.data('lnStart',start);
        if(window.MutationObserver){
            var observer=new window.MutationObserver(function(){leadResume(bar);});
            observer.observe(bar[0],{childList:true});
        }
        bar.addClass('ln-actions').attr('data-ln',key);
        if(!preview)bar[0].addEventListener('hover:enter',vaultFavoriteEnter,true);
        updateButton(bar);
        refresh();
    });
    // Lampa dispatches a non-bubbling 'visible' event to cards in both rows and grids.
    document.addEventListener('visible',function(e){
        if(e.target.lvSeasonMark)paintSeasonInfo(e.target);
        feedMark(e.target);
    },true);
    if(!preview)document.addEventListener('hover:long',vaultHold,true);
    L.Listener.follow('state:changed',vaultStateChange);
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
    watchAndroidReturn();
    registerHome();
    if(window.appready) setup();
    else L.Listener.follow('app',function(e){if(e.type==='ready') setup();});
}
