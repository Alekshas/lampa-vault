'use strict';

// Instrument the entry point only in the VM copy. Production has no exported test API.
module.exports = function instrument(source, code, skipBoot = false) {
    const entry = /\bboot\(\);\s*}\)\(\);\s*$/;
    if (!entry.test(source)) throw new Error('Missing client entry point');
    return source.replace(entry, () => (skipBoot ? '' : 'boot();') + code + '\n})();');
};
