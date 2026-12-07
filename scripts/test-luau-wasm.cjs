const path = require('node:path');

let timer;
let settled = false;
function fail(message) {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  console.error(message);
  process.exitCode = 1;
}

global.Module = {
  onRuntimeInitialized() {
    try {
      const syntaxError = global.Module.ccall('validateScript', 'string', ['string'], ['local n = 42\nprint(n)']);
      if (syntaxError) throw new Error(`valid Luau source rejected: ${syntaxError}`);
      const invalidError = global.Module.ccall('validateScript', 'string', ['string'], ['local =']);
      if (!invalidError) throw new Error('invalid Luau source unexpectedly passed validation');
      settled = true;
      clearTimeout(timer);
      console.log('Luau WASM validation smoke test passed');
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  },
  onAbort(reason) {
    fail(`Luau WASM aborted: ${reason || 'unknown reason'}`);
  },
};

timer = setTimeout(() => fail('Luau WASM initialization timed out'), 30000);
require(path.resolve(process.argv[2] || 'luau-wasm.js'));
