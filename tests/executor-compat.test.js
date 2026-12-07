// Tests for executor compatibility mode (`executorCompat`).
// Verifies option precedence, byte-identical defaults, emitted environment
// resolution / locked-metatable handling, Web UI wiring, and (when LUAU_BIN
// is set) execution inside a simulated hooked/proxied Luau executor sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    obfuscateLuau,
    protect,
    parse,
    OpCode,
    PRESETS,
    DEFAULT_PROTECTION_OPTIONS,
    EXECUTOR_UNSAFE_GUARDS,
} from '../luau/index.js';
import { decodeCustomBase64, encodeCustomBase64 } from '../luau/vm/index.js';

const luau = process.env.LUAU_BIN;
const featuresSource = readFileSync(new URL('./fixtures/luau-features.luau', import.meta.url), 'utf8');
const sampleSource = [
    'local g = getgenv()',
    'g.Flag = true',
    'local svc = game:GetService("Players")',
    'for k, v in { a = 1, b = 2 } do print(k, v) end',
    'return svc',
].join('\n');

test('executorCompat defaults to false and preserves byte-identical output', () => {
    assert.equal(DEFAULT_PROTECTION_OPTIONS.executorCompat, false);
    for (const preset of ['light', 'medium', 'maximum']) {
        assert.equal(PRESETS[preset].executorCompat, false);
        for (const minify of [false, true]) {
            const implicit = obfuscateLuau(sampleSource, { preset, seed: 42, minify });
            const explicitFalse = obfuscateLuau(sampleSource, { preset, seed: 42, minify, executorCompat: false });
            assert.equal(implicit.stats.executorCompat, false);
            assert.equal(explicitFalse.stats.executorCompat, false);
            assert.equal(implicit.code, explicitFalse.code, `${preset} minify=${minify}`);
            if (!minify) {
                assert.ok(!implicit.code.includes('local function _gget('), `${preset} should not emit _gget when off`);
                assert.ok(!implicit.code.includes('local function _getrmt('), `${preset} should not emit _getrmt when off`);
            }
        }
    }
});

test('executorCompat disables only executor-unsafe guards and preserves core VM protections', () => {
    const unsafeKeys = Object.keys(EXECUTOR_UNSAFE_GUARDS);
    assert.deepEqual(
        unsafeKeys.sort(),
        ['antiBeautify', 'antiEnvTamper', 'antiHook', 'antiTiming', 'runtimeIntegrity'],
    );

    for (const preset of ['light', 'medium', 'maximum']) {
        const res = obfuscateLuau(sampleSource, { preset, seed: 123, executorCompat: true });
        assert.equal(res.stats.executorCompat, true);
        for (const key of unsafeKeys) {
            assert.equal(res.bundle.options[key], false, `${preset}.${key} should be false`);
        }
        assert.equal(res.bundle.profile.antiHook.enabled, false);
        assert.equal(res.bundle.profile.timing.enabled, false);
        assert.equal(res.bundle.profile.antiTamper.enabled, true, `${preset} keeps antiTamper`);
        assert.equal(res.bundle.options.wipePayload, true, `${preset} keeps wipePayload`);
        assert.equal(res.bundle.options.encryptUpvalues, true, `${preset} keeps encryptUpvalues`);
    }

    const med = obfuscateLuau(sampleSource, { preset: 'medium', seed: 123, executorCompat: true });
    assert.equal(med.bundle.options.flattenDispatch, true);
    assert.equal(med.bundle.options.hardenedFsm, true);
    assert.equal(med.bundle.options.bindIntegrityKey, true);
    assert.equal(med.bundle.profile.registerCipher.enabled, true);
    assert.equal(med.bundle.profile.protoBind.enabled, true);
    assert.equal(med.bundle.profile.canary.enabled, true);

    const max = obfuscateLuau(sampleSource, { preset: 'maximum', seed: 123, executorCompat: true });
    assert.equal(max.stats.aztEnvelopeEnabled, true);
    assert.equal(max.stats.stringCipherMode, 'azt3');
    assert.equal(max.stats.doubleStringEncryption, true);
    assert.equal(max.stats.stringAuthTag, true);
    assert.equal(max.stats.selfModifyPayload, true);
    assert.equal(max.stats.protectedIntegrity, true);

    // Direct protect() call matches the same guard-relaxation rule.
    const direct = protect(sampleSource, { seed: 7, executorCompat: true });
    assert.equal(direct.options.executorCompat, true);
    for (const key of unsafeKeys) {
        assert.equal(direct.options[key], false, `direct protect().${key}`);
    }
});

test('explicit user overrides take precedence over executorCompat guard defaults', () => {
    const res = obfuscateLuau(sampleSource, {
        preset: 'medium',
        seed: 55,
        minify: true,
        executorCompat: true,
        antiBeautify: true,
        antiTiming: true,
        antiHook: true,
    });
    assert.equal(res.bundle.options.executorCompat, true);
    assert.equal(res.bundle.options.antiBeautify, true);
    assert.equal(res.bundle.options.antiTiming, true);
    assert.equal(res.bundle.options.antiHook, true);
    assert.equal(res.bundle.options.antiEnvTamper, false);
    assert.equal(res.bundle.options.runtimeIntegrity, false);
    parse(res.code);

    const direct = protect(sampleSource, { seed: 55, executorCompat: true, antiEnvTamper: true });
    assert.equal(direct.options.antiEnvTamper, true);
    assert.equal(direct.options.antiHook, false);

    // Unminified re-enabled antiTiming uses pcall-guarded os.clock.
    const timed = obfuscateLuau(sampleSource, {
        preset: 'light',
        seed: 55,
        minify: false,
        executorCompat: true,
        antiTiming: true,
    });
    assert.ok(timed.code.includes('_pcall(_clk)'), 're-enabled antiTiming should guard os.clock with pcall');
    parse(timed.code);
});

test('emitted executor VM structure includes safe env chain, bit32/unpack fallbacks, and locked metatable handling', () => {
    const res = obfuscateLuau(sampleSource, {
        preset: 'maximum',
        seed: 99,
        minify: false,
        executorCompat: true,
    });
    assert.ok(res.code.includes('_pcall(getfenv,_ep)'), 'uses closure probe with getfenv under pcall');
    assert.ok(res.code.includes('_pcall(getfenv,0)'), 'falls back to getfenv(0) under pcall');
    assert.ok(res.code.includes('getgenv'), 'supports getgenv() lookup');
    assert.ok(res.code.includes('getrenv'), 'supports getrenv() lookup');
    assert.ok(res.code.includes('getrawmetatable'), 'supports getrawmetatable() lookup');
    assert.ok(res.code.includes('local function _gget(_k)'), 'emits _gget helper');
    assert.ok(res.code.includes('local function _getrmt(_o)'), 'emits _getrmt helper');
    assert.ok(res.code.includes('_gget('), 'GETGLOBAL uses _gget');
    assert.ok(res.code.includes('_getrmt(_fv)'), 'FORGPREP uses _getrmt');
    assert.ok(res.code.includes('_b32 and _type(_b32.bxor)=="function"'), 'bxor guards bit32');
    assert.ok(res.code.includes('_b32 and _type(_b32.band)=="function"'), 'band guards bit32');
    assert.ok(!res.code.includes('_dbg.info'), 'antiHook/antiEnv/antiBeautify debug.info check omitted');
    assert.ok(!res.code.includes('_dbg.gethook'), 'runtimeIntegrity/antiHook gethook check omitted');
    assert.ok(!res.code.includes('_getmt(string)~=nil'), 'antiEnvTamper metatable check omitted');
    parse(res.code);
});

test('all preset x bytecodePreset x minify combinations parse cleanly and are deterministic with executorCompat', () => {
    for (const preset of ['light', 'medium', 'maximum']) {
        for (const bytecodePreset of ['default', 'emoji', 'hex']) {
            for (const minify of [false, true]) {
                const opts = { preset, bytecodePreset, minify, executorCompat: true, seed: 314 };
                const a = obfuscateLuau(sampleSource, opts);
                const b = obfuscateLuau(sampleSource, opts);
                assert.equal(a.code, b.code, `${preset}/${bytecodePreset}/minify=${minify}`);
                assert.equal(a.stats.executorCompat, true);
                parse(a.code);
            }
        }
    }
});

test('string splitting never clears a constant still referenced by a split piece LOADK', () => {
    const src = 'local a = "locked" local b = "The metatable is locked" local c = "Player" local d = "LocalPlayer" return a, b, c, d';
    for (let seed = 1; seed <= 30; seed++) {
        const res = protect(src, {
            seed,
            splitStrings: true,
            stringSplitMinLength: 5,
            stringSplitMinParts: 2,
            stringSplitMaxParts: 4,
            controlFlow: false,
            shuffleConstants: false,
            fakeConstants: 0,
            encryptStrings: false,
            superOperators: false,
            randomizeOpcodes: false,
            encodeOperands: false,
        });
        for (const ins of res.proto.code) {
            if (ins.op === OpCode.LOADK) {
                const c = res.proto.constants[ins.b];
                assert.notEqual(c.type, 'nil', `seed ${seed}: LOADK references cleared nil constant ${ins.b}`);
            }
        }
    }
});

test('index.html exposes and wires Mode Executor toggle to executorCompat', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    assert.ok(html.includes('id="swExecutor"'), 'Mode Executor switch button exists');
    assert.ok(html.includes("toggleSwitch(el('swExecutor'), 'executorCompat')"), 'switch wired to state.executorCompat');
    assert.ok(html.includes('executorCompat: Boolean(options.executorCompat)'), 'passed to obfuscateLuau');
    assert.ok(html.includes('executorCompat: state.executorCompat'), 'included in signature and run options');
});

for (const preset of ['light', 'medium', 'maximum']) {
    for (const bytecodePreset of ['default', 'emoji', 'hex']) {
        test(`Luau runtime matches luau-features fixture with executorCompat: ${preset}/${bytecodePreset}`, { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
            const dir = mkdtempSync(join(tmpdir(), 'larp-exec-feat-'));
            try {
                const origPath = join(dir, 'orig.luau');
                const outPath = join(dir, 'out.luau');
                writeFileSync(origPath, featuresSource);
                const expected = spawnSync(luau, [origPath], { encoding: 'utf8', timeout: 30000 });
                assert.equal(expected.status, 0, expected.stderr);

                const result = obfuscateLuau(featuresSource, {
                    preset,
                    bytecodePreset,
                    executorCompat: true,
                    seed: 123,
                });
                writeFileSync(outPath, result.code);
                const actual = spawnSync(luau, [outPath], { encoding: 'utf8', timeout: 30000 });
                assert.equal(actual.status, 0, actual.stderr);
                assert.equal(actual.stdout, expected.stdout);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }
}

const executorScript = `
local a1, a2, a3 = ...
print("args", select("#", ...), a1, a2, a3)
print("exec", identifyexecutor())
print("script", script.Name)
print("svc", game:GetService("Players").Name)
print("shadow_false", SharedFlag)
print("genv_false", GenvFalse)
LocalChunkGlobal = "chunk_only"
print("chunk_global", LocalChunkGlobal)
getgenv().DynAdded = "from_genv"
print("dyn", DynAdded)

-- Locked metatable with __iter (string sentinel)
local items = { x = 10, y = 20 }
local lockedIter = setmetatable({}, {
    __metatable = "The metatable is locked",
    __iter = function() return next, items end,
})
local sum = 0
for _, v in lockedIter do sum += v end
print("locked_iter", sum)

-- Locked metatable with boolean false sentinel + __iter
local lockedFalseIter = setmetatable({}, {
    __metatable = false,
    __iter = function() return next, { p = 3, q = 4 } end,
})
local sum2 = 0
for _, v in lockedFalseIter do sum2 += v end
print("locked_false_iter", sum2)

-- Locked metatable with boolean true sentinel + plain table iteration
local lockedPlain = setmetatable({ 5, 6 }, { __metatable = true })
local sum3 = 0
for _, v in lockedPlain do sum3 += v end
print("locked_plain", sum3)

-- Locked metatable with __call iterator
local count = 0
local callableIter = setmetatable({}, {
    __metatable = "locked",
    __call = function()
        count += 1
        if count <= 3 then return count, count * 10 end
        return nil
    end,
})
local sum4 = 0
for _, v in callableIter do sum4 += v end
print("locked_call", sum4)

-- Userdata with __iter and locked metatable
local ud = makeLockedUserdataIter({ m = 7, n = 8 })
local sum5 = 0
for _, v in ud do sum5 += v end
print("ud_iter", sum5)

return { ok = true, sum = sum + sum2 + sum3 + sum4 + sum5 }
`;

function buildExecutorHarness(chunkSource, opts = {}) {
    const {
        provideGetRawMt = true,
        provideBit32 = true,
        throwGetfenv = false,
        throwEnvHelpers = false,
        throwDebugAndClock = false,
    } = opts;
    // Safely embed chunk inside a long bracket string with a unique level.
    let eq = '====';
    while (chunkSource.includes(`]${eq}]`)) eq += '=';
    return `
local real_pcall = pcall
local real_xpcall = xpcall
local real_error = error
local real_getfenv = getfenv
local real_setfenv = setfenv
local real_getmt = getmetatable
local real_setmt = setmetatable
local real_rawget = rawget
local real_rawset = rawset
local real_string = string
local real_table = table
local real_math = math
local real_bit32 = bit32
local real_next = next
local real_type = type
local real_select = select
local real_tostring = tostring
local real_tonumber = tonumber
local real_print = print
local real_loadstring = loadstring
local real_newproxy = newproxy

-- Track raw metatables for simulated getrawmetatable()
local rawMtStore = {}
local function trackedSetMt(t, mt)
    rawMtStore[t] = mt
    return real_setmt(t, mt)
end
local function simGetRawMt(o)
    return rawMtStore[o] or real_getmt(o)
end

local function makeLockedProxy(target)
    return real_setmt({}, {
        __index = target,
        __metatable = "The metatable is locked",
    })
end

-- Wrap builtins in Lua closures so debug.info(fn, "s") ~= "[C]"
local function wrapFn(fn)
    return function(...) return fn(...) end
end

local wrappedDebug = {
    info = function(f, what)
        if ${throwDebugAndClock ? 'true' : 'false'} then real_error("debug.info disabled") end
        if what == "s" then return "[string \\"executor_wrapper\\"]" end
        if what == "l" then return 1 end
        return nil
    end,
    gethook = function()
        return function() end
    end,
}

local wrappedOs = {
    clock = function()
        if ${throwDebugAndClock ? 'true' : 'false'} then real_error("os.clock disabled") end
        return 0
    end,
}

-- Separated renv, genv, and chunk env (NO __index chain between them!)
local renv = {
    game = {
        GetService = function(_, name) return { Name = name .. "Service" } end,
    },
    SharedFlag = true,
    print = real_print,
    select = real_select,
    next = real_next,
    setmetatable = trackedSetMt,
    bit32 = ${provideBit32 ? 'makeLockedProxy(real_bit32)' : 'nil'},
    os = wrappedOs,
    table = { unpack = real_table.unpack },
    makeLockedUserdataIter = function(tbl)
        local p = real_newproxy(true)
        local mt = real_getmt(p)
        mt.__iter = function() return real_next, tbl end
        rawMtStore[p] = { __iter = mt.__iter }
        mt.__metatable = "The metatable is locked"
        return p
    end,
}

local genv = {
    identifyexecutor = function() return "SimExec", "1.0" end,
    SharedFlag = true,
    GenvFalse = false,
    getrawmetatable = ${provideGetRawMt ? (throwEnvHelpers ? 'function() real_error("blocked") end' : 'simGetRawMt') : 'nil'},
    getrenv = ${throwEnvHelpers ? 'function() real_error("blocked") end' : 'function() return renv end'},
}

local chunkEnv
chunkEnv = {
    -- Mandatory stage0 builtins (proxied & wrapped like real executors)
    math = makeLockedProxy({ floor = wrapFn(real_math.floor) }),
    string = makeLockedProxy({
        byte = wrapFn(real_string.byte),
        char = wrapFn(real_string.char),
        find = wrapFn(real_string.find),
    }),
    table = makeLockedProxy({
        concat = wrapFn(real_table.concat),
        -- Deliberately omit unpack here so executor fallback finds renv.table.unpack
    }),
    select = wrapFn(real_select),
    type = wrapFn(real_type),
    getmetatable = wrapFn(real_getmt),
    next = wrapFn(real_next),
    tostring = wrapFn(real_tostring),
    tonumber = wrapFn(real_tonumber),
    error = wrapFn(real_error),
    rawget = wrapFn(real_rawget),
    pcall = wrapFn(real_pcall),
    xpcall = wrapFn(real_xpcall),
    debug = wrappedDebug,
    os = wrappedOs,
    -- Empty bit32 stub to verify fallback to renv.bit32 or pure-Lua arithmetic
    bit32 = {},
    -- Intentionally broken level-based getfenv (only returns exact env when passed a function!)
    getfenv = ${throwGetfenv
        ? 'function() real_error("getfenv disabled") end'
        : 'function(target) if real_type(target) == "function" then return real_getfenv(target) end return {} end'},
    getgenv = ${throwEnvHelpers ? 'function() real_error("blocked") end' : 'function() return genv end'},
    script = { Name = "ExecutorScript" },
    SharedFlag = false, -- shadows true in genv/renv!
}
chunkEnv._G = chunkEnv

local src = [${eq}[${chunkSource}]${eq}]
local fn, err = real_loadstring(src)
assert(fn, err)
real_setfenv(fn, chunkEnv)
local mod = fn("hello", nil, 42)
assert(chunkEnv.LocalChunkGlobal == "chunk_only", "SETGLOBAL must write to chunkEnv")
assert(genv.LocalChunkGlobal == nil, "SETGLOBAL must not leak to genv")
assert(genv.DynAdded == "from_genv", "getgenv mutation must persist")
if real_type(mod) == "table" then
    real_print("ret", mod.ok, mod.sum)
end
`;
}

test('simulated hooked/proxied executor sandbox: standard medium/maximum fail while executorCompat succeeds across all presets', { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'larp-exec-sim-'));
    try {
        const runHarness = (name, code, harnessOpts) => {
            const path = join(dir, `${name}.luau`);
            writeFileSync(path, buildExecutorHarness(code, harnessOpts));
            return spawnSync(luau, [path], { encoding: 'utf8', timeout: 30000 });
        };

        // 1. Standard medium & maximum (executorCompat: false) fail on wrapped executor runtime.
        for (const preset of ['medium', 'maximum']) {
            const std = obfuscateLuau('print("hi")', { preset, seed: 7 });
            const res = runHarness(`std-${preset}`, std.code);
            assert.notEqual(res.status, 0, `standard ${preset} should reject wrapped executor env`);
        }

        const expectedLines = [
            'args\t3\thello\tnil\t42',
            'exec\tSimExec\t1.0',
            'script\tExecutorScript',
            'svc\tPlayersService',
            'shadow_false\tfalse',
            'genv_false\tfalse',
            'chunk_global\tchunk_only',
            'dyn\tfrom_genv',
            'locked_iter\t30',
            'locked_false_iter\t7',
            'locked_plain\t11',
            'locked_call\t60',
            'ud_iter\t15',
            'ret\ttrue\t123',
            '',
        ].join('\n');

        // 2. All preset x bytecodePreset combinations pass with executorCompat: true.
        for (const preset of ['light', 'medium', 'maximum']) {
            for (const bytecodePreset of ['default', 'emoji', 'hex']) {
                const obf = obfuscateLuau(executorScript, {
                    preset,
                    bytecodePreset,
                    executorCompat: true,
                    seed: 77,
                });
                // Also inject extra newlines like a beautifier / mobile clipboard wrap.
                const wrappedCode = `\n-- loader header\n${obf.code.replace('local ', 'local\n')}\n`;
                const res = runHarness(`ok-${preset}-${bytecodePreset}`, wrappedCode);
                assert.equal(res.status, 0, `${preset}/${bytecodePreset}: ${res.stderr}`);
                assert.equal(res.stdout, expectedLines, `${preset}/${bytecodePreset} stdout`);
            }
        }

        // 3. Pure-Lua fallback when bit32 is completely absent from all envs (incl. Tier 6/7 SHA-256).
        for (const preset of ['light', 'maximum']) {
            const obf = obfuscateLuau(executorScript, { preset, executorCompat: true, seed: 88 });
            const res = runHarness(`nobit32-${preset}`, obf.code, { provideBit32: false });
            assert.equal(res.status, 0, `nobit32 ${preset}: ${res.stderr}`);
            assert.equal(res.stdout, expectedLines);
        }

        // 4. Low-UNC executor without getrawmetatable: locked plain table still iterates without crashing.
        const lowUncSrc = `
            local t = setmetatable({ 10, 20, 30 }, { __metatable = true })
            local s = 0
            for _, v in t do s += v end
            local t2 = setmetatable({ 1, 2 }, { __metatable = "The metatable is locked" })
            for _, v in t2 do s += v end
            LocalChunkGlobal = "chunk_only"
            getgenv().DynAdded = "from_genv"
            print("lowunc", s)
        `;
        const lowUncObf = obfuscateLuau(lowUncSrc, { preset: 'medium', executorCompat: true, seed: 11 });
        const lowUncRes = runHarness('lowunc', lowUncObf.code, { provideGetRawMt: false });
        assert.equal(lowUncRes.status, 0, lowUncRes.stderr);
        assert.equal(lowUncRes.stdout, 'lowunc\t63\n');

        // 5. Re-enabled antiBeautify + antiTiming survive throwing debug.info & os.clock stubs.
        const guardedObf = obfuscateLuau(executorScript, {
            preset: 'medium',
            executorCompat: true,
            antiBeautify: true,
            antiTiming: true,
            minify: true,
            seed: 19,
        });
        const guardedRes = runHarness('guarded', guardedObf.code, { throwDebugAndClock: true });
        assert.equal(guardedRes.status, 0, guardedRes.stderr);
        assert.equal(guardedRes.stdout, expectedLines);

        // 6. Throwing getfenv / getgenv / getrenv degrade safely via _G fallback.
        const minimalSrc = 'LocalChunkGlobal = "chunk_only" return { ok = true, sum = 9 }';
        const minimalObf = obfuscateLuau(minimalSrc, { preset: 'medium', executorCompat: true, seed: 23 });
        const path = join(dir, 'throw-env.luau');
        writeFileSync(path, `
            local real_loadstring = loadstring
            local real_setfenv = setfenv
            local env = {
                math = math, string = string, table = table,
                select = select, type = type, getmetatable = getmetatable,
                next = next, tostring = tostring, tonumber = tonumber,
                error = error, rawget = rawget, pcall = pcall, xpcall = xpcall,
                getfenv = function() error("no getfenv") end,
                getgenv = function() error("no getgenv") end,
                getrenv = function() error("no getrenv") end,
                getrawmetatable = function() error("no getrawmt") end,
            }
            env._G = env
            local fn = assert(real_loadstring([====[${minimalObf.code}]====]))
            real_setfenv(fn, env)
            local r = fn()
            assert(r.ok == true and r.sum == 9 and env.LocalChunkGlobal == "chunk_only")
            print("fallback_ok")
        `);
        const fbRes = spawnSync(luau, [path], { encoding: 'utf8', timeout: 30000 });
        assert.equal(fbRes.status, 0, fbRes.stderr);
        assert.equal(fbRes.stdout, 'fallback_ok\n');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('executorCompat still rejects tampered payload bytecode (antiTamper + protectedIntegrity)', { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'larp-exec-tamper-'));
    try {
        for (const preset of ['medium', 'maximum']) {
            const r = obfuscateLuau('print("ok")', {
                preset,
                executorCompat: true,
                minify: false,
                aztEnvelope: false,
                splitPayload: false,
                seed: 42,
            });
            const orig = r.serialized.encodedPayload;
            const raw = Array.from(decodeCustomBase64(orig, r.serialized.alphabet));
            raw[raw.length - 1] ^= 0xff;
            const corrupted = encodeCustomBase64(raw, r.serialized.alphabet);
            const tampered = r.code.replace(orig, corrupted);
            assert.notEqual(tampered, r.code);

            const path = join(dir, `tamper-${preset}.luau`);
            writeFileSync(path, tampered);
            const res = spawnSync(luau, [path], { encoding: 'utf8', timeout: 30000 });
            assert.notEqual(res.status, 0, `${preset} tampered payload must fail`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
