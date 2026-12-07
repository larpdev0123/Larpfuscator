// Differential tests against the official Luau CLI, enabled with LUAU_BIN.
// The fixture is self-contained: it does not execute Roblox or network APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLuau, PRESETS } from '../luau/index.js';

const source = readFileSync(new URL('./fixtures/luau-features.luau', import.meta.url), 'utf8');
const luau = process.env.LUAU_BIN;

test('medium string splitting avoids two-part sequences that break randomized VM dispatch', () => {
    assert.ok(PRESETS.medium.stringSplitMinParts >= 3);
});

test('Luau compiler accepts generic type aliases, annotations, generic functions and casts', () => {
    const result = obfuscateLuau(source, { preset: 'light', seed: 123 });
    assert.ok(result.code.length > 0);
    assert.ok(result.stats.rawBytecodeBytes > 0);
});

for (const preset of ['light', 'medium', 'maximum']) {
    for (const bytecodePreset of ['default', 'emoji', 'hex']) {
        test(`Luau runtime matches source: ${preset}/${bytecodePreset}`, { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
            const dir = mkdtempSync(join(tmpdir(), 'larp-luau-'));
            try {
                const original = join(dir, 'original.luau');
                const output = join(dir, 'output.luau');
                writeFileSync(original, source);
                const run = path => spawnSync(luau, [path], { encoding: 'utf8', timeout: 30000 });
                const expected = run(original);
                assert.equal(expected.status, 0, expected.stderr);
                for (const seed of [1, 123]) {
                    writeFileSync(output, obfuscateLuau(source, { preset, bytecodePreset, seed }).code);
                    const actual = run(output);
                    assert.equal(actual.status, 0, actual.stderr);
                    assert.equal(actual.stdout, expected.stdout);
                }
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }
}

// An external fixture can be supplied without committing a user's script. This
// only compiles/obfuscates it; the supplied code is never executed.
test('external Luau source compiles with all presets', { skip: !process.env.LUAU_SOURCE_FIXTURE && 'set LUAU_SOURCE_FIXTURE to a source file' }, () => {
    const input = readFileSync(process.env.LUAU_SOURCE_FIXTURE, 'utf8');
    const dir = mkdtempSync(join(tmpdir(), 'larp-source-'));
    try {
        for (const preset of ['light', 'medium', 'maximum']) {
            for (const bytecodePreset of ['default', 'emoji', 'hex']) {
                const result = obfuscateLuau(input, { preset, bytecodePreset, seed: 123 });
                assert.ok(result.code.length > 0);
                if (process.env.LUAU_COMPILE_BIN) {
                    const output = join(dir, 'output.luau');
                    writeFileSync(output, result.code);
                    const compile = spawnSync(process.env.LUAU_COMPILE_BIN, [output], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'ignore', 'pipe'] });
                    assert.equal(compile.status, 0, compile.stderr);
                }
            }
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('edited emoji and hex alphabets decode correctly', { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'larp-alphabet-'));
    try {
        const path = join(dir, 'custom-bytecode.mjs');
        const original = readFileSync(new URL('../luau/vm/custom-bytecode.js', import.meta.url), 'utf8');
        const edited = original
            .replace('😀😁😂😃😄😅😆😇😈😉😊😋😌😍😎😏', '🚀🐱🌟🌈🍀🎉🦊🐼🐙🍕🌍🔥💎🎵⚽🦁'.replace('⚽', '🛸'))
            .replace(/export const HEX_ALPHABET = '[^']*'/, "export const HEX_ALPHABET = 'D15Q0000FFFF00080000'");
        writeFileSync(path, edited);
        const { encodeBytecodePayload, emitBytecodePayloadDecoder } = await import(`file://${path}`);
        for (const preset of ['emoji', 'hex']) {
            const payload = encodeBytecodePayload('Az09+/=', preset);
            const decoder = emitBytecodePayloadDecoder(preset, { payload: 'p', char: 'string.char', byte: 'string.byte', concat: 'table.concat' });
            const script = join(dir, `${preset}.luau`);
            writeFileSync(script, `local p="${payload}"\n${decoder.join('\n')}\nprint(p)\n`);
            const result = spawnSync(luau, [script], { encoding: 'utf8', timeout: 30000 });
            assert.equal(result.status, 0, result.stderr);
            assert.equal(result.stdout, 'Az09+/=\n');
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('hex byte transport executes unminified with and without AZT', { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'larp-hex-runtime-'));
    try {
        const original = join(dir, 'source.luau');
        writeFileSync(original, source);
        const expected = spawnSync(luau, [original], { encoding: 'utf8', timeout: 30000 });
        assert.equal(expected.status, 0, expected.stderr);
        for (const preset of ['light', 'maximum']) {
            const output = join(dir, `${preset}.luau`);
            writeFileSync(output, obfuscateLuau(source, { preset, bytecodePreset: 'hex', minify: false, seed: 42 }).code);
            const result = spawnSync(luau, [output], { encoding: 'utf8', timeout: 30000 });
            assert.equal(result.status, 0, result.stderr);
            assert.equal(result.stdout, expected.stdout);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
