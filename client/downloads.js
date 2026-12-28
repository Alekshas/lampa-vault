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
