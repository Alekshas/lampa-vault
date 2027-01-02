// The catalogue owns its filter state. A nested card or an old network callback
// must never redraw a different activity or steal the controller from a dialog.
var vaultGridOwner=null;
var vaultTabs=['Смотрю','Скачанные','На потом','Продолжение следует','Просмотрено','Все'];
var vaultWatching=0, vaultDownloads=1, vaultLater=2, vaultWaiting=3, vaultWatched=4, vaultAll=5;
var vaultDefaultOrders=[0,7,1,0,2,0];
var vaultTypes=['Все','Фильмы','Сериалы'];
var vaultOrders=['По активности','Недавно добавленные','Недавно смотрел','Давно смотрел',
    'По названию','По году выхода','По рейтингу TMDB','По размеру'];
var vaultHoldSlot='lv_poster_hold', vaultHeld=false;
function vaultHoldSeen(){
    if(vaultHeld)return;
    vaultHeld=true;
    try{L.Storage.set(vaultHoldSlot,1);}catch(e){}
    vaultGridHeading();
}
function vaultGridHeading(){
    return vaultGridOwner && vaultGridOwner.heading();
}
function vaultGridRefresh(){
    if(vaultGridOwner)vaultGridOwner.queue();
}
function vaultAmount(rows){
    return rows.reduce(function(bytes,t){
        var done=typeof t.left==='number'?t.size-t.left:t.size*t.progress;
        return bytes+Math.max(0,done||0);
    },0);
}
// Only running transfers contribute to the bar. Disk usage includes every copy.
function activePercent(rows){
    var done=0, total=0;
    rows.forEach(function(t){
        if(t.pick || !(t.size>0) || transfer(t).kind!=='active')return;
        done+=t.size*t.progress;
        total+=t.size;
    });
    if(total)return Math.min(99,Math.floor(100*done/total));
}
function vaultYear(d){
    return parseInt(String(d.release_date||d.first_air_date||'').slice(0,4),10)||0;
}
function vaultList(entries,tab,type,order,liked){
    function title(e){
        var d=e.card||{};
        return d.title||d.name||(e.rows[0]||e.archives[0]||{}).name||e.key;
    }
    function rank(e){
        var card=e.card||{};
        switch(order){
        case 1:return e.added;
        case 2:return e.orderWatched || e.lastWatched;
        case 3:return -(e.orderWatched || e.lastWatched || Infinity);
        case 5:return vaultYear(card);
        case 6:return Number(card.vote_average);
        case 7:return vaultAmount(e.rows);
        default:return e.updated;
        }
    }
    return entries.filter(function(e){
        if(type && e.key.indexOf(type===1?'ln-movie-':'ln-tv-')!==0)return false;
        if(liked && !e.liked)return false;
        if(tab===vaultWatching)return e.watching;
        if(tab===vaultDownloads)return e.rows.length;
        if(tab===vaultLater)return vaultInLater(e);
        if(tab===vaultWaiting)return e.waiting;
        if(tab===vaultWatched)return e.watched;
        return tab===vaultAll;
    }).sort(function(a,b){
        if(tab===vaultWaiting && !order){
            // Releases first, nearest announcements next, undated waits last.
            if(!!a.fresh!==!!b.fresh)return a.fresh?-1:1;
            if(!!a.airDate!==!!b.airDate)return a.airDate?-1:1;
            if(a.airDate && a.airDate!==b.airDate)return (a.airDate<b.airDate?-1:1)*(a.fresh?-1:1);
        }
        return (order!==4 && ((rank(b)||0)-(rank(a)||0))) ||
            title(a).localeCompare(title(b),'ru',{numeric:true,sensitivity:'base'}) ||
            a.key.localeCompare(b.key);
    });
}
function vaultDate(stamp){
    if(!stamp)return '';
    var d=new Date(stamp);
    if(!isFinite(+d))return '';
    var months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
    return d.getDate()+' '+months[d.getMonth()]+' '+d.getFullYear();
}
function vaultLabel(e,tab,poster){
    var rows=e.rows, news=notices[e.key], status=shortStatus(rows);
    var mark='', text='', tone='', pctDone, position;
    var year=vaultYear(e.card||poster||{})||'';
    if(tab===vaultWatching || tab===vaultAll || tab===vaultWaiting)
        mark=e.quick && (e.quick.action==='search' || e.quick.action==='download')?e.quick.action:e.stream?'stream':'';
    if(tab===vaultDownloads){
        if(status.indexOf('Загрузка')===0)pctDone=activePercent(rows);
        if(pctDone!==undefined){
            mark='download';
            text=pctDone+'%';
        }else text=status;
        if((!status || mark) && rows.some(function(t){return t.size>0;}))
            text=[text,volume(vaultAmount(rows))].filter(Boolean).join(' · ');
    }else if(tab===vaultLater){
        text=year;
    }else if(tab===vaultWatched){
        text=vaultDate(e.lastWatched);
    }else if(e.waiting){
        if(e.fresh)tone='fresh';
        else mark='date';
        text=e.caption;
    }else if(e.watching && e.caption){
        text=tab===vaultWatching && e.caption==='Смотрю'?'':e.caption;
        if(e.quick && e.quick.premiere)position={text:text,percent:0};
        else if(e.quick && e.quick.poster)position=e.quick.poster;
        else if(!e.quick && e.progress && e.caption!=='Смотрю')position={text:text,percent:e.progress.percent};
    }else if(news){
        text=news.number?vaultReleaseLabel(news):news.label;tone='fresh';
    }else if(vaultInLater(e)){
        text='На потом';tone='later';
    }else if(e.watched || e.liked){
        text=vaultDate(e.lastWatched)||(e.liked?'Нравится':'Просмотрено');
        tone=e.liked?'heart':'check';
    }else{
        text=status || e.caption || year;
    }
    return {text:String(position?position.text:text),mark:mark,tone:tone,pct:pctDone,position:position};
}
function vaultPosition(tag,position,mark){
    if(!tag.length)return;
    var text=position && position.text, percent=position && position.percent;
    var tone=position && position.tone, loading=position && position.loading;
    var token=JSON.stringify([text,percent,mark,tone,loading]);
    if(tag[0].lvStamp===token)return;
    tag[0].lvStamp=token;
    tag.empty().css('display',text?'':'none');
    if(!text)return;
    var line=jq('<span class="lv-position-text"></span>').appendTo(tag);
    var icon=tone || mark, length=text.length+(icon?3:0);
    line.attr('aria-label',text).toggleClass('lv-tight',length>22).toggleClass('lv-news',tone==='fresh');
    if(icon)jq('<span class="lv-mark lv-'+icon+'"></span>').html(icon==='fresh'?'':vaultIcons[icon]).appendTo(line);
    vaultText(line,text);
    if((loading || percent>0) && percent<100)
        jq('<span class="lv-position-track"><span></span></span>').toggleClass('lv-loading',!!loading)
            .appendTo(tag).children().css('width',percent+'%');
}
// Keep the clock visible even on narrow cards with a long episode number.
function vaultText(line,text){
    var stamp=/ · \d+:\d+(?::\d+)?$/.exec(text);
    jq('<span class="lv-text"></span>').text(stamp?text.slice(0,stamp.index):text).appendTo(line);
    if(stamp)jq('<span class="lv-clock"></span>').text(stamp[0]).appendTo(line);
}
function vaultPaint(node,e,tab){
    var info=vaultLabel(e,tab,node.lvPoster);
    var vote=Number((e.card && e.card.vote_average) || node.lvPoster.vote_average);
    var score=vote>0 && vote<=10?vote.toFixed(1):'';
    var position=info.position || {
        text:tab===vaultLater?'':info.text,
        tone:info.tone,percent:info.pct,loading:typeof info.pct==='number'
    };
    var token=JSON.stringify([position,info.mark,score]);
    if(tab!==vaultDownloads)posterDisk(node,e.key,info.tone!=='fresh');
    if(node.lvLabel===token)return;
    node.lvLabel=token;
    var box=jq(node), tag=box.find('.lv-position').first(), title=box.find('.card__title').first();
    box.toggleClass('lv-rated',!!(score && title.length)).toggleClass('lv-watching',!!position.text);
    if(score)title.attr('data-lv-score',score);
    else title.removeAttr('data-lv-score');
    if(!position.text)return tag.remove();
    if(!tag.length)tag=jq('<div class="lv-position"></div>').appendTo(box.find('.card__view').first());
    vaultPosition(tag,position,info.mark);
}
function vaultCatalog(object){
    if(!document.createDocumentFragment || !L.Maker || !L.Maker.make || !L.Maker.list ||
        L.Maker.list().indexOf('Category')<0)return catalog(object);
    function choice(value,count,fallback){
        var n=Number(value);
        return n>=0 && n<count && n%1===0?n:fallback;
    }
    var tab=choice(object.lvTab,vaultTabs.length,vaultWatching), type=choice(object.lvType,vaultTypes.length,0);
    var liked=object.lvLiked===true;
    var order=choice(object.lvOrder,tab===vaultDownloads?vaultOrders.length:vaultOrders.length-1,vaultDefaultOrders[tab]);
    var toolbar=jq('<div class="lv-tabs" role="tablist"></div>');
    var section=-1, root, reset, list=[], map=Object.create(null), ready=false, timer, owner={heading:heading,queue:queue};
    var generation=0, enterWhenReady=false;
    var comp=L.Maker.make('Category',object);
    var context={where:'content',downloads:tab===vaultDownloads,root:function(){return root;}};
    if(!vaultHeld && !preview)try{vaultHeld=Number(L.Storage.get(vaultHoldSlot,'0'))===1;}catch(e){}
    object.page=1;
    function current(){return !context.dead && vaultGridOwner===owner && L.Activity.active()===object;}
    function content(){return current() && !context.reviewing && L.Controller.enabled().name==='content';}
    // Back from Settings leaves the header in control. A pointer can reach
    // the grid without the Down key that normally transfers navigation.
    function resumeGrid(e){
        if(!current() || context.reviewing || vaultPanel || L.Controller.enabled().name!=='head')return;
        var poster=e && vaultPosterNode(e.target);
        if(poster && poster.lvPoster){
            section=-1;
            comp.last=poster;
        }
        back('content');
    }
    function heading(){
        if(!current())return false;
        var title=vaultTitle, space='', warning='';
        if(lastHeading && lastHeading.offline){
            warning=' '+lastHeading.warning;
        }else if(tab===vaultDownloads && lastHeading){
            space=' '+lastHeading.title.replace(/^Скачанные · с/,'С').replace(/\./g,',');
            warning=lastHeading.warning?' '+lastHeading.warning:'';
        }
        object.title=title;
        var hint=!preview && !vaultHeld && list.length && !space && !warning?' Удерживайте ОК на постере для меню':'';
        var head=jq('.head__title').first();
        if(head.text()!==title+space+warning+hint){
            head.text(title);
            if(space)jq('<span class="lv-space"></span>').text(space).appendTo(head);
            if(warning)jq('<span class="lv-space ln-deficit"></span>').text(warning).appendTo(head);
            if(hint)jq('<span class="lv-space lv-hold"></span>').text(hint).appendTo(head);
        }
        return true;
    }
    function select(nextType,nextOrder,restore,nextLiked){
        if(!content())return;
        L.Activity.replace({page:1,lvTab:tab,lvType:nextType,lvOrder:nextOrder,lvFocus:restore||'',
            lvLiked:nextLiked===undefined?liked:nextLiked,title:vaultTitle});
    }
    function filters(){
        if(!content())return;
        var common=tab===vaultDownloads?[0,4,1,7]:[0,4,1], more=[2,3,5,6], selected=more.indexOf(order);
        function sorting(ids,heading){
            return ids.map(function(id,i){
                return {title:tab===vaultWaiting && !id?'Сначала вышедшие':vaultOrders[id],heading:i===0?heading:'',checked:id===order,run:function(){
                    if(id!==order)select(type,id);
                }};
            });
        }
        var rows=vaultTypes.map(function(label,i){
            return {title:label,heading:i===0?'Тип':'',checked:i===type,run:function(){
                if(i!==type)select(i,order);
            }};
        }).concat({title:'Нравится',icon:vaultIcons.heart,checked:liked,run:function(){
            select(type,order,'',!liked);
        }},sorting(common,'Сортировка'));
        rows.push({title:'Другие варианты',subtitle:selected>=0?vaultOrders[order]:'',stay:true,run:function(render,i){
            render(sorting(more,'Другие варианты сортировки'),Math.max(0,selected),function(){render(rows,i);});
        }});
        context.dismiss=vaultDrawer({title:'Фильтры',rows:rows,focus:type,closed:function(){context.dismiss=null;}});
    }
    function hold(e){
        var node=vaultPosterNode(e.target);
        if(!node || !node.lvPoster || node.lvNativeMenu || preview)return;
        e.stopImmediatePropagation();
        resumeGrid(e);
        if(!content())return;
        section=-1;
        comp.last=node;
        var selectedTab=tab;
        context.watching=tab===vaultWatching || tab===vaultWaiting;
        context.selected=function(){return content() && tab===selectedTab && section<0 && comp.last===node;};
        context.native=function(){
            node.lvNativeMenu=true;
            try{L.Utils.trigger(node,'hover:long');}finally{node.lvNativeMenu=false;}
        };
        vaultLong(node,node.lvPoster,context);
    }
    function collect(){
        list=vaultList(vaultEntries(),tab,type,order,liked);
        map=Object.create(null);
        list.forEach(function(e){map[e.key]=e;});
    }
    function queue(){
        if(!current() || !ready || timer)return;
        timer=setTimeout(function(){
            timer=null;
            if(!content())return;
            var fresh=vaultList(vaultEntries(),tab,type,order,liked);
            var reorder=tab===vaultWaiting && !order && section>=0;
            if(fresh.length!==list.length || fresh.some(function(e,i){return !map[e.key] || reorder && list[i].key!==e.key;})){
                var wanted=comp.last && comp.last.lvPoster, key=wanted && wanted.lnGroup;
                if(key && fresh.length && !fresh.some(function(e){return e.key===key;}))
                    key=fresh[Math.min(comp.active||0,fresh.length-1)].key;
                if(section>=0)return rebuild(tab,section);
                return select(type,order,key);
            }
            // Refresh status in place. Never reorder items under a moving focus.
            fresh.forEach(function(e){map[e.key]=e;});
            comp.items.forEach(function(item){
                var node=item.render(true), e=map[node.lvPoster.lnGroup];
                if(e)vaultPaint(node,e,tab);
            });
        },0);
    }
    function page(number,done){
        var entries=list.slice((number-1)*24,number*24), missing=[], byKey=Object.create(null), version=generation;
        function stale(){return context.dead || version!==generation;}
        entries.forEach(function(e){
            if(e.card)byKey[e.key]=e.card;
            else missing.push({key:e.key,rows:e.rows.length?e.rows:e.archives.length?e.archives:[{name:'Карточка '+e.key.split('-').pop()}]});
        });
        function finish(data){
            if(stale())return;
            if(data)data.results.forEach(function(d){byKey[d.lnGroup]=d;});
            done({page:number,total_pages:Math.ceil(list.length/24),results:entries.map(function(e){
                var d=byKey[e.key], item={lnGroup:e.key};
                // Lampa annotates its cards with params and event handlers.
                Object.keys(d).forEach(function(k){if(k!=='params' && k!=='lnGroup')item[k]=d[k];});
                return item;
            })});
        }
        if(missing.length)loadPage(missing,1,finish,stale);
        else finish();
    }
    // Keep the native Category and its controller alive, replacing just the
    // cards. An outstanding metadata lookup may belong to a previous tab.
    function rebuild(i,focus){
        generation++;
        ready=false;reset=null;enterWhenReady=false;
        clearTimeout(timer);timer=null;
        section=focus;
        if(tab!==i)order=object.lvOrder=vaultDefaultOrders[i];
        tab=object.lvTab=i;
        object.lvFocus='';
        context.downloads=tab===vaultDownloads;
        toolbar.find('.lv-tab').attr('aria-selected','false').eq(tab).attr('aria-selected','true');
        L.Arrays.destroy(comp.items);
        comp.body.textContent='';
        comp.items=[];comp.pages={};comp.loaded=[];comp.last=null;
        comp.active=comp.added=0;
        comp.total_pages=object.page=1;
        comp.next_wait=false;
        // Lampa calculates visibility during build. An animated reset would
        // measure the new cards at the previous tab's scroll position.
        if(comp.scroll.immediate)comp.scroll.immediate(comp.body);
        else comp.scroll.reset();
        focusTab(focus);
        populate(false);
    }
    function navigate(i){
        enterWhenReady=false;
        if(i>=0 && i<vaultTabs.length && i!==tab)return rebuild(i,i);
        focusTab(i);
    }
    function focusTab(i){
        i=Math.max(0,Math.min(vaultTabs.length,i));
        section=i;
        L.Controller.collectionSet(toolbar);
        var button=toolbar.children().eq(i);
        L.Controller.collectionFocus(button,toolbar);
        var nav=toolbar[0];
        if(nav.scrollWidth<=nav.clientWidth)return;
        // Keep the same gutter at either end when the row scrolls on a narrow screen.
        var inset=nav.firstElementChild.offsetLeft, pos=button[0].offsetLeft, right=pos+button[0].offsetWidth;
        if(pos-inset<nav.scrollLeft)nav.scrollLeft=pos-inset;
        else if(right+inset>nav.scrollLeft+nav.clientWidth)nav.scrollLeft=right+inset-nav.clientWidth;
    }
    function cards(){
        if(!ready){enterWhenReady=true;return;}
        if(reset){
            section=-1;
            L.Controller.collectionSet(reset.parent());
            L.Controller.collectionFocus(reset,reset.parent());
            return;
        }
        if(!comp.items.length)return;
        section=-1;
        L.Controller.collectionSet(root);
        L.Controller.collectionFocus(comp.last||comp.items[0].render(true),root);
    }
    function controller(control){
        var up=control.up, down=control.down, left=control.left, right=control.right, toggle=control.toggle;
        control.up=function(){
            if(section>=0)back('head');
            else if(reset || comp.last && comp.items.length && comp.last.offsetTop===comp.items[0].render(true).offsetTop)focusTab(tab);
            else up();
        };
        control.down=function(){if(section>=0)cards();else if(!reset)down();};
        control.left=function(){
            if(section<0 && !reset)left();
            else if(section>0)navigate(section-1);
            else back('menu');
        };
        control.right=function(){
            if(section>=0)navigate(section+1);
            else if(reset)focusTab(vaultTabs.length);
            else right();
        };
        control.toggle=function(){
            if(section>=0)focusTab(section);
            else if(reset)cards();
            else if(!comp.items.length)focusTab(tab);
            else toggle();
            queue();
        };
    }
    function create(){
        root=comp.render(true);
        jq(root).addClass('lv-grid').prepend(toolbar);
        root.addEventListener('hover:enter',resumeGrid,true);
        root.addEventListener('hover:long',hold,true);
        comp.scroll.minus(toolbar);
        // Category sends wheel steps straight to Navigator, bypassing control.down.
        // Leave the tab-only collection before letting Lampa move by one row.
        var wheel=comp.scroll.onWheel;
        if(typeof wheel==='function')comp.scroll.onWheel=function(step){
            resumeGrid();
            if(!content() || reset)return;
            if(section>=0 && step>0)cards();
            if(section<0)wheel.call(this,step);
        };
        vaultTabs.forEach(function(label,i){
            jq('<div class="lv-tab selector" role="tab"></div>').text(label).attr('aria-selected',i===tab?'true':'false')
                .on('hover:enter',function(){
                    if(!content())return;
                    if(i===tab)cards();else navigate(i);
                }).appendTo(toolbar);
        });
        var caption='Фильтры'+(type?' · '+vaultTypes[type]:'')+(liked?' · Нравится':'');
        jq('<div class="lv-filter selector" role="button">'+vaultIcons.filter+'<span></span></div>')
            .on('hover:enter',filters).appendTo(toolbar).find('span').text(caption);
        populate(true);
    }
    function populate(initialBuild){
        collect();
        heading();
        if(!list.length){
            var message=liked?'Нет подходящих карточек':type?'В этой вкладке нет '+(type===1?'фильмов':'сериалов'):'Здесь пока пусто';
            var empty=jq('<div class="lv-empty"></div>').text(message).appendTo(comp.body);
            if(type || liked)reset=jq('<div class="lv-reset selector" role="button">Сбросить фильтры</div>')
                .on('hover:enter',function(){select(0,order,'',false);}).appendTo(empty);
            ready=true;
            if(initialBuild)comp.activity.loader(false);
            return;
        }
        // Restore only the pages that were visible before a membership change.
        // A tab or filter change always starts at the beginning.
        var target=1, initial=[];
        if(object.lvFocus)list.some(function(e,index){
            if(e.key!==object.lvFocus)return false;
            target=Math.floor(index/24)+1;
            return true;
        });
        function append(data){
            initial=initial.concat(data.results);
            if(data.page<target)return page(data.page+1,append);
            object.page=data.page;
            data.results=initial;
            ready=true;
            if(initialBuild)comp.build(data);
            else{
                comp.emit('build',data);
                if(content() && enterWhenReady)cards();
            }
            // Category ignores the end event for a second after build. A short
            // local page can reach its last row sooner, with no second event.
            if(typeof comp.builded_time==='number')comp.builded_time=0;
        }
        page(1,append);
    }
    comp.use({
        onCreate:create,
        onNext:function(resolve,reject){
            page(object.page,function(data){if(data.results.length)resolve(data);else reject();});
        },
        onInstance:function(item,d){
            item.use({onEnter:function(){
                if(content())openCard(d);
            },onFocus:function(){
                section=-1;
                if(d.backdrop_path && L.Background && L.Utils.cardImgBackground)L.Background.change(L.Utils.cardImgBackground(d));
            }});
        },
        onAppend:function(item,d){
            var node=item.render(true);
            node.lvPoster=d;
            if(d.lnGroup===object.lvFocus)comp.last=node;
            vaultPaint(node,map[d.lnGroup],tab);
        },
        // Category sets the navigation collection to cards at the end of
        // each scroll animation. Retain the toolbar while browsing tabs.
        onScroll:function(){
            if(section>=0 && content() && L.Controller.own(comp))focusTab(section);
        },
        onController:controller,onRight:filters,
        onStart:function(){vaultGridOwner=owner;heading();},
        onPause:function(){if(vaultGridOwner===owner)vaultGridOwner=null;},
        onDestroy:function(){
            context.dead=true;
            if(vaultGridOwner===owner)vaultGridOwner=null;
            clearTimeout(timer);
            if(root)root.removeEventListener('hover:enter',resumeGrid,true);
            if(root)root.removeEventListener('hover:long',hold,true);
            if(context.dismiss)context.dismiss(false);
        }
    });
    return comp;
}
