import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obfuscateLuau } from '../luau/index.js';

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
            const hex = Buffer.from(result.serialized.encodedPayload, 'ascii').toString('hex').toUpperCase();
            assert.ok(result.code.includes(`"${hex}"`));
            assert.equal(Buffer.from(hex, 'hex').toString('ascii'), result.serialized.encodedPayload);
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
    assert.equal(HEX_ALPHABET, '0123456789ABCDEF');
    assert.equal(new Set(DEFAULT_BASE64_ALPHABET).size, 64);
    validateDefaultBase64Alphabet();
    assert.equal(encodeBytecodePayload('A', 'emoji'), '😄😁');
    assert.equal(encodeBytecodePayload('A', 'hex'), '41');
});
