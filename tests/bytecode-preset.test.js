import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obfuscateLuau } from '../luau/index.js';
import { encodeBytecodePayload } from '../luau/vm/custom-bytecode.js';

for (const preset of ['light', 'medium', 'maximum']) {
    for (const minify of [false, true]) {
        test(`emoji payload roundtrip: ${preset}, minify=${minify}`, () => {
            const options = { preset, seed: 12345, minify };
            const original = obfuscateLuau('print("Hello")', options);
            const emoji = obfuscateLuau('print("Hello")', { ...options, bytecodePreset: 'emoji' });
            assert.equal(emoji.bytecodePreset, 'emoji');
            assert.equal(emoji.serialized.encodedPayload, original.serialized.encodedPayload);
            const match = emoji.code.match(/[\u{1f600}-\u{1f60f}]+/u);
            assert.ok(match, 'emoji payload present in generated code');
            const bytes = Buffer.from(match[0], 'utf8');
            assert.equal(bytes.length % 8, 0);
            let decoded = '';
            for (let i = 0; i < bytes.length; i += 8) {
                decoded += String.fromCharCode((bytes[i + 3] - 128) * 16 + bytes[i + 7] - 128);
            }
            assert.equal(decoded, original.serialized.encodedPayload);
            assert.equal(original.bytecodePreset, 'default');
            assert.doesNotMatch(original.code, /[\u{1f600}-\u{1f60f}]/u);
        });
    }
}

test('invalid bytecode preset is rejected', () => {
    assert.throws(() => obfuscateLuau('return 1', { bytecodePreset: 'invalid' }), /Unknown bytecode preset/);
});

for (const preset of ['light', 'medium', 'maximum']) {
    for (const minify of [false, true]) {
        test(`hex payload roundtrip: ${preset}, minify=${minify}`, () => {
            const options = { preset, seed: 12345, minify, bytecodePreset: 'hex' };
            const result = obfuscateLuau('print("Hello")', options);
            const hex = encodeBytecodePayload(result.serialized.encodedPayload, 'hex');
            assert.ok(result.code.includes(`"${hex}"`));
            assert.equal(result.bytecodePreset, 'hex');
            assert.equal(obfuscateLuau('print("Hello")', options).code, result.code);
            const other = obfuscateLuau('print("Hello")', { ...options, seed: 54321 });
            assert.notEqual(other.serialized.encodedPayload, result.serialized.encodedPayload);
        });
    }
}

test('bytecode alphabet constants are explicit and valid', async () => {
    const { EMOJI_ALPHABET, HEX_ALPHABET, DEFAULT_BASE64_ALPHABET, encodeBytecodePayload, validateDefaultBase64Alphabet } = await import('../luau/vm/custom-bytecode.js');
    assert.equal(EMOJI_ALPHABET.join(''), '😀😁😂😃😄😅😆😇😈😉😊😋😌😍😎😏');
    assert.match(HEX_ALPHABET, /^[0-9A-Z]+$/);
    assert.equal(new Set(DEFAULT_BASE64_ALPHABET).size, 64);
    validateDefaultBase64Alphabet();
    assert.equal(encodeBytecodePayload('A', 'emoji'), '😄😁');
    assert.equal(encodeBytecodePayload('A', 'hex').length, 2);
});

test('custom hex pattern accepts repetitions but rejects unsafe or too many distinct symbols', async () => {
    const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { pathToFileURL } = await import('node:url');
    const dir = mkdtempSync(join(tmpdir(), 'larp-hex-'));
    try {
        const src = readFileSync(new URL('../luau/vm/custom-bytecode.js', import.meta.url), 'utf8');
        for (const [index, alphabet, valid] of [
            [0, '0123456789ABCDEQ', true],
            [1, 'D15Q0000FFFF00080000', true],
            [2, '0123456789ABCDEa', false],
            [3, '0123456789ABCDEFG', false],
        ]) {
            const path = join(dir, `${index}.mjs`);
            writeFileSync(path, src.replace(/export const HEX_ALPHABET = '[^']*'/, `export const HEX_ALPHABET = '${alphabet}'`));
            const { encodeBytecodePayload } = await import(pathToFileURL(path).href);
            if (valid) assert.equal(encodeBytecodePayload('\x0f', 'hex'), index === 0 ? '0Q' : 'DC');
            else assert.throws(() => encodeBytecodePayload('test', 'hex'), /Invalid hex pattern/);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
