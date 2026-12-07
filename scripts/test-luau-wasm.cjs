const path = require('node:path');

async function main() {
  const createLuauModule = require(path.resolve(process.argv[2] || 'luau-wasm.js'));
  if (typeof createLuauModule !== 'function') {
    throw new Error('generated WASM bundle did not export its module factory');
  }
  const module = await createLuauModule();
  const syntaxError = module.ccall('validateScript', 'string', ['string'], ['local n = 42\nprint(n)']);
  if (syntaxError) throw new Error(`valid Luau source rejected: ${syntaxError}`);

  const invalidError = module.ccall('validateScript', 'string', ['string'], ['local =']);
  if (!invalidError) throw new Error('invalid Luau source unexpectedly passed validation');
  console.log('Luau WASM validation smoke test passed');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
