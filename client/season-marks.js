// A manual check belongs to an episode, never to a file, Timeline or favourite.
var seasonChecks=Object.create(null), seasonCheckInstance='';
function seasonCheck(key,n){
    return seasonChecks[key+':'+n] || {rev:0,episodes:[]};
}
function episodeChecked(key,n,number){
    var row=seasonChecks[key+':'+n];
    return !!row && !!row.checked[number];
}
function releasedNumbers(plan){
    return plan?plan.entries.filter(function(e){return e.aired;}).map(function(e){return e.number;}):[];
}
function seasonChecked(key,n,plan){
    var row=seasonCheck(key,n);
    if(!row.episodes.length)return false;
    var released=releasedNumbers(plan || seasonPlan(key,n));
    return released.length>0 && released.every(function(number){return row.checked[number];});
}
function receiveSeasonMarks(res,full){
    var instance=!preview && Array.isArray(res.seasonMarks) && res.instance || '', changed=false;
    if(instance!==seasonCheckInstance){
        if(!full){
            if(instance)refresh();
            return false;
        }
        seasonChecks=Object.create(null);
        seasonCheckInstance=instance;
        changed=true;
    }
    if(instance)res.seasonMarks.forEach(function(row){
        // Full and scoped reads can finish after a write, including a clear.
        if(row.rev>seasonCheck(row.key,row.season).rev){
            row.checked=Object.create(null);
            row.episodes.forEach(function(number){row.checked[number]=true;});
            seasonChecks[row.key+':'+row.season]=row;
            changed=true;
        }
    });
    if(changed)refreshSeasonInfo();
    return changed;
}
function refreshSeasonInfo(){
    jq('.lv-season-entry').each(function(){paintSeasonInfo(this);});
}
function paintSeasonInfo(node){
    var mark=node.lvSeasonMark;
    if(!mark)return;
    var checked=mark.number?episodeChecked(mark.key,mark.season,mark.number):
        seasonChecked(mark.key,mark.season,seasonSchedule(mark.data,mark.hint));
    jq(node).toggleClass('lv-season-checked',checked);
}
// Lampa builds the first row before 'full:build' and appends the remaining
// episodes lazily. Decorate both paths without changing its own viewed state.
function bindSeasonInfo(comp,card){
    var key=movieKey(card);
    if(preview || !/^ln-tv-[1-9]\d{0,13}$/.test(key) || card.media_type==='movie' ||
        (card.source && card.source!=='cub' && card.source!=='tmdb') ||
        !comp || typeof comp.use!=='function' || comp.lvMarksBound)return;
    comp.lvMarksBound=true;
    function attach(item,data){
        if(!item || typeof item.render!=='function')return;
        data=data || item.data;
        if(!data || data.comeing)return;
        var list=Array.isArray(data.episodes) && data.episodes;
        var n=episodeNumber(+(list && list[0] && list[0].season_number || data.season_number));
        var number=episodeNumber(+data.episode_number);
        if(!n || n>999 || !number && !list)return;
        var node=item.render(true);
        if(!node || !node.classList)return;
        var mark={key:key,season:n,number:number};
        if(list){
            mark.data=seasonData(data,n);
            mark.hint=seasonInfo(card)[n];
        }
        node.lvSeasonMark=mark;
        node.classList.add('lv-season-entry');
        paintSeasonInfo(node);
    }
    comp.use({onAppend:attach});
    if(Array.isArray(comp.items))comp.items.forEach(function(item){attach(item);});
}
