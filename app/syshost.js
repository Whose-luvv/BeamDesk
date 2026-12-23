'use strict';
// BeamDesk before anyone signs in: the system service of this platform
// (Windows: app/winhost.js, Linux: app/linuxhost.js), or null.
module.exports = process.platform === 'win32' ? require('./winhost') : process.platform === 'linux' ? require('./linuxhost') : null;
