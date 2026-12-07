import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLuau, parse } from '../luau/index.js';
import { computeChecksum, computeIntegrityMac, decodeCustomBase64, encodeCustomBase64 } from '../luau/vm/index.js';

const source = 'local n=0 for i=1,100 do n=n+i end print("result",n)';
const luau = process.env.LUAU_BIN;

function crypt(bytes, key) {
    let state = key[0];
    return Array.from(bytes, (b, i) => {
        const out = b ^ key[i % 16] ^ state;
        state = (state * 29 + key[(i + 3) % 16] + 7) % 256;
        return out;
    });
}
function readVar(bytes, pos) {
    let value = 0, mul = 1, b;
    do { b = bytes[pos++]; value += (b % 128) * mul; mul *= 128; } while (b >= 128);
    return [value, pos];
}
function varint(value) {
    const out = [];
    while (value >= 128) { out.push((value % 128) + 128); value = Math.floor(value / 128); }
    return [...out, value];
}

test('protected integrity options, deterministic frame and independent body check', () => {
    for (const preset of ['light', 'medium', 'maximum']) {
        for (const selfModifyPayload of [false, true]) {
            const opts = { preset, protectedIntegrity: true, selfModifyPayload, seed: 123, minify: false, aztEnvelope: false, multiLayerStub: false, antiTamper: false };
            const result = obfuscateLuau(source, opts);
            assert.equal(result.stats.protectedIntegrity, true);
            assert.equal(result.bundle.profile.antiTamper.enabled, true);
            assert.equal(result.code, obfuscateLuau(source, opts).code);
            parse(result.code);
            const { serialized: s, bundle } = result;
            const key = bundle.profile.antiTamper.bytecodeKey;
            const frame = crypt(decodeCustomBase64(s.encodedPayload, s.alphabet), key);
            let pos = 2, checksum, a, b;
            [checksum, pos] = readVar(frame, pos);
            [a, pos] = readVar(frame, pos);
            [b, pos] = readVar(frame, pos);
            const body = frame.slice(pos);
            assert.equal(checksum, computeChecksum(body, bundle.profile.antiTamper.integritySalt));
            assert.deepEqual([a, b], computeIntegrityMac(body, key, bundle.profile.integrityProt));
            const changed = body.slice(); changed[changed.length - 1] ^= 1;
            assert.notDeepEqual(computeIntegrityMac(changed, key, bundle.profile.integrityProt), [a, b]);
            const changedKey = key.slice(); changedKey[0] ^= 1;
            assert.notDeepEqual(computeIntegrityMac(body, changedKey, bundle.profile.integrityProt), [a, b]);
        }
    }
    assert.equal(obfuscateLuau(source, { preset: 'maximum', protectedIntegrity: false, seed: 1 }).stats.protectedIntegrity, false);
    assert.equal(obfuscateLuau(source, { preset: 'maximum', seed: 1 }).stats.protectedIntegrity, true);
});

test('Luau detects altered payload, key, verifier and recomputed legacy checksum', { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'larp-integrity-'));
    try {
        for (const selfModifyPayload of [false, true]) {
            const r = obfuscateLuau(source, { preset: 'light', seed: 123, minify: false, protectedIntegrity: true, selfModifyPayload, wipePayload: true });
            const { serialized: s, bundle } = r;
            const key = bundle.profile.antiTamper.bytecodeKey;
            const run = code => {
                const path = join(dir, 'case.luau'); writeFileSync(path, code);
                return spawnSync(luau, [path], { encoding: 'utf8', timeout: 30000 });
            };
            assert.equal(run(r.code).stdout, 'result\t5050\n');
            const original = s.encodedPayload;
            const frame = crypt(decodeCustomBase64(original, s.alphabet), key);
            let pos = 2, checksum, m1, m2;
            [checksum, pos] = readVar(frame, pos); [m1, pos] = readVar(frame, pos); [m2, pos] = readVar(frame, pos);
            const body = frame.slice(pos); body[body.length - 1] ^= 1;
            const forged = [...frame.slice(0, 2), ...varint(computeChecksum(body, bundle.profile.antiTamper.integritySalt)), ...varint(m1), ...varint(m2), ...body];
            const forgedPayload = encodeCustomBase64(crypt(forged, key), s.alphabet);
            const tampered = [
                r.code.replace(original, forgedPayload),
                r.code.replace(`local _key={${key.join(',')}}`, `local _key={${[key[0] ^ 1, ...key.slice(1)].join(',')}}`),
                r.code.replace(`local _mac1=${bundle.profile.integrityProt.init1}.0`, `local _mac1=${bundle.profile.integrityProt.init1 + 1}.0`),
            ];
            for (const code of tampered) {
                assert.notEqual(code, r.code);
                const result = run(code);
                assert.notEqual(result.status, 0, result.stdout);
            }
        }
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
