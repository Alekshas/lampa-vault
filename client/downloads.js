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
// Match the single BTIH accepted by the server, including hybrid and Base32
// magnets. A title, tracker URL or Lampa's own element.hash is not a BTIH.
function torrentHash(uri){
    if(!uri || uri.length>32768 || !/^magnet:\?/i.test(uri))return '';
    var fields=uri.slice(8).split('#',1)[0].split('&'), id;
    if(fields.length>256)return '';
    try{
        for(var i=0;i<fields.length;i++){
            var pair=fields[i], eq=pair.indexOf('=');
            if(eq<0 || decodeURIComponent(pair.slice(0,eq))!=='xt')continue;
            var xt=decodeURIComponent(pair.slice(eq+1));
            if(!/^urn:btih:/i.test(xt))continue;
            if(id!==undefined)return '';
            id=xt.slice(9).toLowerCase();
        }
    }catch(e){return '';}
    if(/^[0-9a-f]{40}$/.test(id))return id;
    if(!/^[a-z2-7]{32}$/.test(id))return '';
    var hex='', bits=0, buf=0;
    for(var j=0;j<id.length;j++){
        buf=(buf<<5) | 'abcdefghijklmnopqrstuvwxyz234567'.indexOf(id[j]);
        bits+=5;
        while(bits>=4){bits-=4;hex+=((buf>>bits)&15).toString(16);}
    }
    return hex;
}
function torrentMatch(key,hash){
    if(!key || !hash)return;
    return fileMatches(key).find(function(t){
        return t.hash===hash && t.key===key && !t.pick && t.failure!=='binding' && t.failure!=='offline';
    });
}
function torrentHint(t){
    if(!t)return '';
    if(!t.archived && t.ready>0){
        // The abbreviated movie snapshot can omit the unselected file count.
        if(t.moreVideos && !(t.extras && t.extras.length))return 'Скачано '+t.ready;
        var total=t.total+(t.extras||[]).length;
        return total>1?'Скачано '+t.ready+' из '+total:'Скачано';
    }
    // Saving a source on launch does not prove that the player reported a position.
    if(t.watch && t.watch.rev>0)return 'Вы смотрели';
    return t.archived?'Раздача сохранена':'В Vault';
}
function paintTorrentHint(){
    var text=torrentHint(torrentMatch(this.lvKey,this.lvHash));
    if(text)text=' · '+text;
    if(this.textContent!==text)this.textContent=text;
}
function refreshTorrentHints(){
    // Keep only card/release identities on the current rows, never a global
    // list of DOM nodes, magnets or per-result requests.
    if(!preview)jq('.ln-torrent-hint').each(paintTorrentHint);
}
function torrentActions(e){
    if(!e.element || (e.type!=='render' && e.type!=='onlong'))return;
    var active=L.Activity && L.Activity.active && L.Activity.active() || {}, m=active.movie, link=torrentLink(e.element);
    var key=active.component==='torrents' && vaultKnown(m)?movieKey(m):'';
    if(key && m.media_type && key!=='ln-'+m.media_type+'-'+m.id)key='';
    var hash=key && torrentHash(link.uri);
    if(e.type==='render'){
        if(!e.item || !e.item.find)return;
        var badge=e.item.find('.torrent-item__tracker');
        if(!badge.length)return;
        if(!badge.hasClass('ln-link'))badge.addClass('ln-link').append(' · '+link.label);
        if(!badge.find)return;
        var hint=badge.find('.ln-torrent-hint');
        if(!hash){if(hint.length)hint.remove();return;}
        if(!hint.length)hint=jq('<span class="ln-torrent-hint"></span>').appendTo(badge);
        hint[0].lvKey=key;hint[0].lvHash=hash;
        paintTorrentHint.call(hint[0]);
        return;
    }
    if(!e.menu)return;
    var where=L.Controller.enabled().name, topic=link.topic, task=torrentMatch(key,hash);
    var film=movieKey(m).indexOf('ln-movie-')===0;
    if(topic)e.menu.unshift({title:'Проверить ссылку',subtitle:'Через Lampac, без добавления в загрузки',onSelect:function(){
        back(where);
        note('Проверяю ссылку NNM-Club…');
        call('nnm-check',{topic:topic},function(v){note('Lampac получил '+v.kind+'. Загрузка не запускалась.');});
    }});
    if(!task || task.archived){
        e.menu.unshift(downloadRow(e.element,m,where,'Все файлы этой раздачи · '+link.label),
            {title:film?'Выбрать файлы':'Выбрать серии',subtitle:'Получить список и отметить нужные файлы',onSelect:function(){add(e.element,m,true,where);}});
    }else if(!problem(task) && (task.moreVideos || task.extras && task.extras.length)){
        e.menu.unshift({title:film?'Докачать файлы':'Докачать серии',subtitle:'Уже выбранные файлы сохранятся',onSelect:function(){
            if(active!==L.Activity.active() || key!==movieKey(active.movie))return;
            back(where);details(hash,where,key,true);
        }});
    }
    if(task)e.menu.unshift({title:'Файлы',subtitle:torrentHint(task),onSelect:function(){
        if(active!==L.Activity.active() || key!==movieKey(active.movie))return;
        back(where);openFiles(key,where,true);
    }});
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
            if(t.notice)note(t.notice);
            if(!t.pick && !(pick && t.existing))note(t.startPending?selectionMessage(t):t.existing?'Раздача уже в «Скачанных»':'Добавлено в «Скачанные»');
            if(!t.pick)refresh(function(){invalidate();});
            if(t.pick || t.existing)details(t.hash,where,data.key,pick && t.existing && !t.pick,false,undefined,false,t.selection,t.allFiles);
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
