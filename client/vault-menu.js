function vaultLine(d){
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>';
}
var vaultIcons={
    disk:diskIcon, play:actionIcons.play, download:icon, search:actionIcons.search, date:actionIcons.date,
    stream:vaultLine('M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M9 6.7 17.3 12 9 17.3Z'),
    check:vaultLine('M4 12.5 9.5 18 20 6.5'),
    restart:vaultLine('M4 10V4M4 10H10M4 10a8.6 8.6 0 1 1 1.4 7'),
    filter:vaultLine('M2 7H6M10 7H22M2 17H14M18 17H22M10 7A2 2 0 1 1 6 7 2 2 0 1 1 10 7M18 17A2 2 0 1 1 14 17 2 2 0 1 1 18 17'),
    later:vaultLine('M6 4Q6 2.7 7.3 2.7H16.7Q18 2.7 18 4V21L12 16.8 6 21Z'),
    heart:vaultLine('M12 21L3.8 13Q-1 7 4.5 3.8 8 1.7 12 6 16 1.7 19.5 3.8 25 7 20.2 13Z'),
    eye:vaultLine('M2 12Q12 -3 22 12Q12 27 2 12ZM15 12A3 3 0 1 1 9 12 3 3 0 1 1 15 12'),
    more:vaultLine('M4 12h1m6.5 0h1m6.5 0h1'),fresh:'<i class="lv-dot"></i>',
    trash:vaultLine('M3 6H21M9 6V3H15V6M5 6L6 21H18L19 6M10 10V17M14 10V17')
};
var vaultPanel=null;
function vaultDrawer(o){
    if(vaultPanel || !o.rows.length)return;
    var where=L.Controller.enabled().name, owner=L.Activity.active(), name='lv_drawer';
    var el=jq('<div class="lv-shade"><div class="lv-drawer" role="dialog" aria-modal="true"><div class="lv-options"></div></div></div>').appendTo('body');
    var panel=el.find('.lv-options'), at=0, items, rows, previous, dead=false;
    vaultPanel=el;
    function valid(){return !dead && owner===L.Activity.active() && L.Controller.enabled().name===name;}
    function close(restore,run){
        if(dead)return;
        dead=true;
        el.remove();
        vaultPanel=null;
        L.Controller.add(name,{});
        if(o.closed)o.closed();
        if(!restore || owner!==L.Activity.active())return;
        back(where);
        if(owner===L.Activity.active() && run)run();
    }
    function cancel(){
        if(!valid())return;
        if(previous)previous(render);
        else close(true,o.cancel);
    }
    function focus(i){
        if(!valid())return;
        at=Math.min(rows.length-1,Math.max(0,i));
        var target=items.eq(at), node=target[0];
        items.removeClass('lv-active');
        target.addClass('lv-active');
        L.Controller.collectionFocus(target,el);
        domFocus(target);
        var area=panel[0], b=node.getBoundingClientRect(), v=area.getBoundingClientRect();
        if(b.top<v.top)area.scrollTop+=b.top-v.top;
        if(b.bottom>v.bottom)area.scrollTop+=b.bottom-v.bottom;
    }
    function render(options,selected,onBack){
        if(!valid())return;
        rows=options;
        previous=onBack;
        panel.empty();
        panel[0].scrollTop=0;
        jq('<div class="lv-drawer-title"></div>').text(o.title).appendTo(panel);
        if(o.subtitle)jq('<div class="lv-sub"></div>').text(o.subtitle).appendTo(panel);
        panel.toggleClass('lv-dense',rows.length>8);
        rows.forEach(function(r,i){
            if(r.heading)jq('<div class="lv-section"></div>').text(r.heading).appendTo(panel);
            var item=jq('<div class="lv-option selector" role="button"></div>').appendTo(panel)
                .toggleClass('lv-danger',!!r.danger).toggleClass('lv-rule',!!r.divider);
            if(r.icon)jq('<span class="lv-ico"></span>').html(r.icon).appendTo(item);
            jq('<span class="lv-name"></span>').text(r.title).appendTo(item);
            if(r.subtitle)jq('<span class="lv-note"></span>').text(r.subtitle).appendTo(item);
            if(r.checked)jq('<span class="lv-tick"></span>').html(vaultIcons.check).appendTo(item);
            item.on('hover:hover',function(){if(at!==i)focus(i);})
                .on('hover:enter',function(){
                    if(!valid() || rows!==options || !el[0].contains(this))return;
                    if(r.stay)r.run(render,i);
                    else close(true,r.run);
                });
        });
        if(o.footer)jq('<div class="lv-sub"></div>').text(o.footer).appendTo(panel);
        items=panel.find('.lv-option');
        L.Controller.collectionSet(el);
        focus(selected||0);
    }
    el.on('click',function(e){if(e.target===this)cancel();});
    el.on('keydown',function(e){
        if(e.key==='Tab'){e.preventDefault();e.stopPropagation();focus(at+(e.shiftKey?-1:1));}
    });
    L.Controller.add(name,{toggle:function(){
            if(!items)return render(o.rows,o.focus);
            L.Controller.collectionSet(el);
            focus(at);
        },
        up:function(){focus(at-1);},down:function(){focus(at+1);},left:cancel,right:function(){},
        back:cancel,gone:function(next){if(next!==name)close(false);}});
    L.Controller.toggle(name);
    return close;
}
function vaultLong(node,d,context){
    if(vaultPanel || context.reviewing || context.dead)return;
    var key=d.lnGroup||movieKey(d), tasks=fileMatches(key), local=matches(key);
    function current(){return vaultEntries(key)[0]||{};}
    var entry=current();
    var point=entry.quick || (!context.watching && !entry.waiting && vaultContinuation(key,tasks,false));
    var rows=[], title=d.title||d.name||(tasks[0]||{}).name;
    function restore(){
        if(!context.dead && document.body.contains(node)){
            L.Controller.collectionFocus(node,context.root());
            domFocus(node);
        }
    }
    function change(kind){
        if(!vaultLocal())return note('Для локальных отметок выключите синхронизацию CUB');
        var prev=(vaultFavorites().card||[]).find(function(c){return String(c.id)===String(d.id);});
        var twin=vaultTwins[key] || prev && movieKey(prev)!==key;
        var actions=twin?vaultTwinActions:L.Favorite;
        if(!actions || prev && !vaultKnown(prev))return note('В Lampa этот номер уже занят другой карточкой');
        var card=cardData(d,key);
        if(!card)return note('Сначала откройте карточку');
        if(prev && !twin)card.id=prev.id;
        // A sync while the drawer was open may have already applied this action.
        var now=current();
        if(!!now[kind]!==!!entry[kind] || kind==='watched' && (now.viewed!==entry.viewed || now.fresh!==entry.fresh) ||
            kind==='defer' && (!now.watching || now.watched) ||
            kind==='later' && (now.book!==entry.book ||
            now.wath!==entry.wath || now.scheduled!==entry.scheduled || now.deferred!==entry.deferred))return restore();
        if(kind==='liked')actions.toggle('like',card);
        else if(kind==='defer'){
            // A previous deferral may have expired after a new playback.
            if(now.scheduled)actions.remove('scheduled',card);
            actions.toggle('scheduled',card);
        }else if(kind==='later'){
            if(!now.later)actions.toggle('wath',card);
            else ['book','wath','scheduled'].forEach(function(type){
                if(now[type])actions.remove(type,card);
            });
        }else if(kind==='waiting' && now.waiting && !now.autoWaiting){
            actions.remove('continued',card);
        }else if(kind==='watching' && now.thrown && now.autoWatching && !now.autoWaiting &&
                (now.history || now.like || now.wath || now.book || fileMatches(key).length)){
            // Unhide without pinning a manual mark if another list or file keeps the card.
            actions.remove('thrown',card);
        }else if(kind==='watching' && now.watching && !now.autoWatching && (now.look || now.continued)){
            actions.remove(now.continued?'continued':'look',card);
        }else{
            if(kind==='watched' && now.autoWatched)return restore();
            // Preserve a planned title, but don't create a second bookmark
            // when returning from a deferral with a saved position.
            if(now.scheduled && !now.progress && !now.wath)actions.toggle('wath',card);
            var mark=kind==='watched'?'viewed':now[kind]?'thrown':kind==='waiting'?'continued':'look';
            // A newer release or watch may have superseded a manual mark.
            // Reapplying it must give it a fresh date instead of toggling it off.
            if(now[mark] && (mark==='continued' || mark==='look' ||
                mark==='viewed' && (now.fresh || now.watching)))actions.remove(mark,card);
            actions.toggle(mark,card);
        }
        vaultGridRefresh();
        restore();
    }
    function status(kind,label,icon){
        var checked=!!entry[kind];
        if(kind==='later' && entry.autoLater && vaultCanWait(entry))return {
            title:checked?'Снять закладку':'Сохранить закладку',icon:icon,checked:checked,
            subtitle:'Уже в «На потом»',run:function(){change(kind);}};
        if(kind==='watched' && entry.autoWatched)return {title:label,icon:icon,checked:true,subtitle:'По истории',
            stay:true,run:function(){note('Фильм досмотрен. Этот статус определяется по истории просмотра.');}};
        if(kind==='watched' && entry.viewed && entry.waiting && !entry.fresh)checked=true;
        if(kind==='watched' && entry.fresh)return {title:label,icon:icon,subtitle:'Всё, что уже вышло',
            run:function(){change(kind);}};
        if(checked)label=(kind==='liked' || kind==='watched'?'Снять «':'Убрать из «')+label+'»';
        return {title:label,icon:icon,checked:checked,run:function(){change(kind);}};
    }
    if(point && point.action==='search')rows.push({title:'Найти серию',icon:vaultIcons.search,
        subtitle:'С'+point.season+' · Серия '+point.number,run:function(){findRelease(key,{movie:d},restore);}});
    else if(point && point.action==='download')rows.push({title:'Докачать серию',icon:vaultIcons.download,
        subtitle:'С'+point.season+' · Серия '+point.number,run:function(){
            // The picker rechecks both the episode and the file identity.
            openSeasons(key,context.where,null,null,false,null,false,point);
        }});
    else if(point)rows.push({title:'Продолжить',icon:point.online?vaultIcons.stream:vaultIcons.play,subtitle:point.label,
        run:function(){
            var resume=entry.quick===point?{hash:point.hash,id:point.id,quick:true,current:context.selected}:point;
            openSeasons(key,context.where,resume);
        }});
    if(tasks.length)rows.push({title:'Файлы',icon:diskIcon,
        run:function(){openFiles(key,context.where,true);}});
    if(!d.lnLocal && vaultKnown(d) && vaultLocal() && L.Favorite && L.Favorite.toggle){
        var first=rows.length;
        if(entry.watching && !entry.watched)rows.push({title:'Отложить на потом',icon:vaultIcons.later,
            run:function(){change('defer');}});
        else if(!entry.deferred && vaultCanWait(entry))rows.push(status('later','На потом',vaultIcons.later));
        else if(!entry.deferred && (entry.book || entry.wath))rows.push({title:'Снять закладку',icon:vaultIcons.later,
            checked:true,run:function(){change('later');}});
        rows.push(status('watching','Смотрю',vaultIcons.play));
        if(key.indexOf('ln-tv-')===0)rows.push(status('waiting','Продолжение следует',vaultIcons.date));
        rows.push(status('watched','Просмотрено',vaultIcons.eye),status('liked','Нравится',vaultIcons.heart));
        rows[first].divider=first>0;
    }
    if(context.native && !d.lnLocal)rows.push({title:'Ещё',icon:vaultIcons.more,divider:!!rows.length,run:function(){
        restore();
        context.native();
    }});
    if(context.downloads===true && local.length && !preview && !local.some(awaitingMetadata))rows.push({title:'Удалить файлы',danger:true,icon:vaultIcons.trash,
        subtitle:downloadedSize(local).replace(/\./g,',')||'Размер неизвестен',
        run:function(){if(!context.dead)removeCard(node,{lnGroup:key,title:title},context);}});
    if(!rows.length)return;
    context.reviewing=true;
    context.dismiss=vaultDrawer({title:title,subtitle:d.lnLocal?'':[(key.indexOf('ln-tv-')===0?'Сериал':'Фильм'),vaultYear(d)||''].filter(Boolean).join(' · '),
        rows:rows,cancel:restore,closed:function(){context.reviewing=false;context.dismiss=null;}});
    if(context.dismiss && !context.favoriteButton && typeof vaultHoldSeen==='function')vaultHoldSeen();
}
// Lampa may dispatch the non-bubbling hold on the artwork or a badge.
// A nested control or a different card owns its own long press.
function vaultPosterNode(node){
    while(node && node.classList){
        if(node.classList.contains('card--collection'))return;
        if(node.classList.contains('card'))return node;
        if(node.classList.contains('selector') || /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName) ||
            node.getAttribute && node.getAttribute('role')==='button')return;
        node=node.parentNode;
    }
}
function vaultHold(e){
    var node=vaultPosterNode(e.target);
    if(!node || node.lvPoster || node.lnCardHold)return;
    vaultCardMenu(e,node,node.card_data);
}
function vaultFavoriteEnter(e){
    var button=jq(e.target).closest('.button--book')[0];
    if(!button || !this.contains(button))return;
    var active=L.Activity && L.Activity.active && L.Activity.active(), card=active && (active.movie||active.card);
    if(movieKey(card)!==this.getAttribute('data-ln'))return;
    vaultCardMenu(e,button,card);
}
function vaultCardMenu(e,node,card){
    if(node.lvNativeMenu || vaultPanel || !vaultKnown(card) || card.lnLocal || !L.Controller ||
        !L.Favorite || !L.Favorite.toggle || !L.Utils || !L.Utils.trigger || !vaultLocal())return;
    card=vaultProfileCard(card,movieKey(card));
    if(!card)return;
    e.stopImmediatePropagation();
    var type=e.type, root=jq(node).closest('.activity,.search,.full-start-new,.full-start');
    vaultLong(node,card,{where:L.Controller.enabled().name,favoriteButton:type==='hover:enter',
        root:function(){return root.length?root:jq(node).parent();},
        native:function(){
            node.lvNativeMenu=true;
            try{L.Utils.trigger(node,type);}finally{node.lvNativeMenu=false;}
        }});
}
