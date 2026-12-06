// Differential tests against the official Luau CLI, enabled with LUAU_BIN.
// The fixture is self-contained: it does not execute Roblox or network APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLuau } from '../luau/index.js';

const source = readFileSync(new URL('./fixtures/luau-features.luau', import.meta.url), 'utf8');
const luau = process.env.LUAU_BIN;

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
