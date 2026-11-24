const Module = require('node:module');
const path = require('node:path');

const entry = path.join(__dirname, '..', 'node_modules', 'flexlayout-react', 'dist', 'index.js');
const resolve = Module._resolveFilename;
if (!resolve.__spaleFlexlayout) {
  const patched = function (request, ...rest) {
    return request === 'flexlayout-react' ? entry : resolve.call(this, request, ...rest);
  };
  patched.__spaleFlexlayout = true;
  Module._resolveFilename = patched;
}
