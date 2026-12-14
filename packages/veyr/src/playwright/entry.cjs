// What `require('@playwright/test')` resolves to while Veyr is recording: the
// real module, with its `test` extended to report scenarios and steps.
// register.ts puts the real module's path in the global before sending a
// require here.
const real = require(globalThis.__veyrRealPlaywright);
const { wrap } = require('./shim.js');
module.exports = wrap(real);
