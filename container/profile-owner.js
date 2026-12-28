// Lampac loads these scripts in parallel with the other Lampa extensions.
// Wait for the extension list to finish loading before choosing a single writer.
(function (L, script) {
    'use strict';
    function choose(){
        var server='http://'+location.hostname+':9121';
        var cloud=L.Account && L.Account.Permit && L.Account.Permit.sync;
        if(!cloud && L.Timeline && L.Timeline.filename && L.Timeline.filename()==='file_view'){
            if(window.__lampaVaultProfile===server)return;
            // Lampa may announce ready on a timeout while Vault is still loading.
            if(L.Plugins && L.Plugins.get && L.Plugins.get().some(function(p){
                return p && p.status && (p.url===server+'/lampa-vault.js' || p.url===server+'/lampa-nas.js');
            }))return;
        }
        // Disabled or absent Vault. Load Lampac's original script once.
        L.Utils.putScriptAsync([script.src+(script.src.indexOf('?')<0?'?':'&')+'lampac_native=1']);
    }
    if(window.appready)choose();
    else L.Listener.follow('app',function(e){if(e.type==='ready')choose();});
})(window.Lampa, document.currentScript);
