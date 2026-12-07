// Tier 8: self-modifying payload — Layer 1 didekripsi streaming on-demand di
// readByte dan slot terkonsumsi langsung dimutasi, sehingga plaintext bytecode
// tidak pernah utuh di memori. Test ini memverifikasi:
//   1. Propagasi flag per preset (default: hanya maximum).
//   2. Struktur kode ter-emit (streaming readByte menggantikan loop upfront).
//   3. Kesetaraan dekripsi streaming vs upfront lewat simulasi JS rantai runtime
//      (decode -> Layer 2 inverse -> streaming decrypt -> magic/checksum).
//   4. Regresi: flag mati menghasilkan output identik dengan flag eksplisit false.
//   5. Opsional (LUAU_BIN): runtime Luau sungguhan memaksa flag di light/medium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLuau, parse } from '../luau/index.js';
import { decodeCustomBase64 } from '../luau/vm/serializer.js';
import { readFileSync } from 'node:fs';

const SRC = 'local function f(n) return n * 2 end print(f(21))';

// Marker stabil untuk minify:false (NameGen mengembalikan nama logis apa adanya).
// Catatan: baris loop Layer 1 upfront ter-emit terpisah per baris, jadi
// pencariannya pakai \s+ antara `do` dan body-nya.
const STREAMING_RB = 'local function _rb() local _i0=_pos-1';
const PLAIN_RB = 'local function _rb() local _b=_bytes[_pos] _pos=_pos+1 return _b end';
const UPFRONT_LOOP = /for _i=1,_len do\s+local _i0=_i-1/;

test('default flag: off di light/medium, on di maximum', () => {
    for (const [preset, expected] of [['light', false], ['medium', false], ['maximum', true]]) {
        const r = obfuscateLuau(SRC, { preset, seed: 42 });
        assert.equal(r.stats.selfModifyPayload, expected, `preset ${preset}`);
    }
});

test('maximum memakai streaming readByte tanpa loop Layer 1 upfront', () => {
    const r = obfuscateLuau(SRC, { preset: 'maximum', seed: 42, minify: false });
    assert.ok(r.code.includes(STREAMING_RB), 'readByte streaming ada');
    assert.ok(r.code.includes('_mut=1+((_mut*157+'), 'mutasi slot terkonsumsi ada');
    assert.ok(r.code.includes('local _cks=_ks'), 'scan checksum memakai salinan state');
    assert.doesNotMatch(r.code, UPFRONT_LOOP, 'loop upfront tidak ada');
    assert.ok(!r.code.includes(PLAIN_RB), 'readByte lama tidak ada');
});

test('medium (default mati) mempertahankan dekripsi upfront lama', () => {
    const r = obfuscateLuau(SRC, { preset: 'medium', seed: 42, minify: false });
    assert.ok(r.code.includes(PLAIN_RB));
    assert.match(r.code, UPFRONT_LOOP);
    assert.ok(!r.code.includes(STREAMING_RB));
    assert.ok(!r.code.includes('local _cks=_ks'));
});

test('flag bisa dipaksa on (light) dan off (maximum)', () => {
    const on = obfuscateLuau(SRC, { preset: 'light', seed: 42, minify: false, selfModifyPayload: true });
    assert.equal(on.stats.selfModifyPayload, true);
    assert.ok(on.code.includes(STREAMING_RB));
    assert.doesNotMatch(on.code, UPFRONT_LOOP);

    const off = obfuscateLuau(SRC, { preset: 'maximum', seed: 42, minify: false, selfModifyPayload: false });
    assert.equal(off.stats.selfModifyPayload, false);
    assert.ok(off.code.includes(PLAIN_RB));
    assert.match(off.code, UPFRONT_LOOP);
    assert.ok(!off.code.includes(STREAMING_RB));
});

test('menyebut flag sesuai default tidak mengubah output build', () => {
    for (const preset of ['light', 'medium', 'maximum']) {
        const implicit = obfuscateLuau(SRC, { preset, seed: 99 });
        const explicitDefault = obfuscateLuau(SRC, { preset, seed: 99, selfModifyPayload: preset === 'maximum' });
        assert.equal(implicit.code, explicitDefault.code, preset);
        assert.equal(implicit.stats.selfModifyPayload, preset === 'maximum', preset);
    }
    // Memaksa flag berbeda dari default pasti mengubah kode ter-emit.
    const maxOff = obfuscateLuau(SRC, { preset: 'maximum', seed: 99, selfModifyPayload: false });
    const maxOn = obfuscateLuau(SRC, { preset: 'maximum', seed: 99 });
    assert.notEqual(maxOff.code, maxOn.code);
    const lightOn = obfuscateLuau(SRC, { preset: 'light', seed: 99, selfModifyPayload: true });
    const lightOff = obfuscateLuau(SRC, { preset: 'light', seed: 99 });
    assert.notEqual(lightOn.code, lightOff.code);
});

test('kode ter-emit (flag on) valid menurut parser Luau repo', () => {
    for (const minify of [false, true]) {
        const r = obfuscateLuau(SRC, { preset: 'maximum', seed: 7, minify });
        parse(r.code); // melempar LuauParseError bila sintaks rusak
    }
});

// Simulasi JS dari rantai runtime yang diterbitkan emitter:
// decode Base64 -> reverse Layer 2 -> readByte streaming (dekripsi + mutasi)
// vs referensi dekripsi upfront, lalu verifikasi header magic + checksum.
function buildRuntimeChain(result) {
    const s = result.serialized;
    const key = result.bundle.profile.antiTamper.bytecodeKey;
    const l2 = result.bundle.profile.layer2Cipher;
    let bytes = Array.from(decodeCustomBase64(s.encodedPayload, s.alphabet));
    if (l2.enabled) {
        for (let i = 0; i < bytes.length; i++) {
            const t = bytes[i] ^ l2.xorSalt;
            bytes[i] = (t + 256 - ((i * l2.mul + l2.add) % 256)) % 256;
        }
        const bs = l2.blockSize;
        for (let b = 0; b + bs <= bytes.length; b += bs) {
            let l = b;
            let r = b + bs - 1;
            while (l < r) {
                const tmp = bytes[l];
                bytes[l] = bytes[r];
                bytes[r] = tmp;
                l++;
                r--;
            }
        }
    }
    return { s, key, bytes };
}

test('dekripsi streaming identik dengan upfront; slot terkonsumsi selalu ≠ plaintext', () => {
    const result = obfuscateLuau(SRC, { preset: 'maximum', seed: 7, minify: false, aztEnvelope: false });
    const { s, key, bytes } = buildRuntimeChain(result);

    // Referensi: loop Layer 1 upfront (perilaku lama).
    const ref = bytes.slice();
    let ks = key[0];
    for (let i = 0; i < ref.length; i++) {
        const kv = key[i % 16] ^ ks;
        ref[i] ^= kv;
        ks = (ks * 29 + key[(i + 3) % 16] + 7) & 0xff;
    }

    // Streaming: mirror persis readByte ter-emit (flag on).
    const stream = bytes.slice();
    let ks2 = key[0];
    let pos = 0;
    let mut = 1 + (key[2] % 254);
    const plain = [];
    while (pos < stream.length) {
        const i0 = pos;
        const kv = key[i0 % 16] ^ ks2;
        const b = stream[pos] ^ kv;
        ks2 = (ks2 * 29 + key[(i0 + 3) % 16] + 7) & 0xff;
        mut = 1 + ((mut * 157 + i0 + key[i0 % 16]) % 255);
        stream[pos] = b ^ mut;
        assert.notEqual(stream[pos], b, `slot ${i0} harus termutasi (≠ plaintext)`);
        pos++;
        plain.push(b);
    }
    assert.deepEqual(plain, ref, 'plaintext streaming harus identik dengan upfront');

    // Header frame: magic[2] + varint(checksum) + scan checksum (salinan state _cks).
    assert.equal(plain[0], s.magic[0]);
    assert.equal(plain[1], s.magic[1]);
    let ec = 0;
    let mul = 1;
    let idx = 2;
    while (true) {
        const b = plain[idx];
        ec += (b % 128) * mul;
        idx++;
        if (b < 128) break;
        mul *= 128;
    }
    // Tier 9 adds two varints between checksum and body.
    for (let n = 0; n < (s.integrityMac ? 2 : 0); n++) {
        while (plain[idx++] >= 128) {}
    }
    const salt = result.bundle.profile.antiTamper.integritySalt;
    let chk = salt % 1048573;
    for (; idx < plain.length; idx++) chk = (chk * 33 + plain[idx] + 17) % 1048573;
    assert.equal(ec, s.checksum, 'varint checksum terbaca benar lewat readByte streaming');
    assert.equal(chk, s.checksum, 'scan checksum (dekripsi on-demand) cocok');

    // Invariant memori: di titik mana pun, tidak ada slot yang memegang plaintext
    // pada wilayah yang sudah terkonsumsi (kursor pos = panjang plain setelah konsumsi penuh).
    // Cek titik-tengah: konsumsi separuh, pastikan prefix ≠ plaintext.
    const half = Math.floor(stream.length / 2);
    const partial = bytes.slice();
    let ksp = key[0];
    let mutp = 1 + (key[2] % 254);
    for (let i = 0; i < half; i++) {
        const kv = key[i % 16] ^ ksp;
        const b = partial[i] ^ kv;
        ksp = (ksp * 29 + key[(i + 3) % 16] + 7) & 0xff;
        mutp = 1 + ((mutp * 157 + i + key[i % 16]) % 255);
        partial[i] = b ^ mutp;
    }
    for (let i = 0; i < half; i++) {
        assert.notEqual(partial[i], ref[i], `prefix terkonsumsi [${i}] tidak boleh plaintext`);
    }
});

test('setiap bytecode preset tetap memuat jalur streaming pada maximum', () => {
    for (const bytecodePreset of ['default', 'emoji', 'hex']) {
        const r = obfuscateLuau(SRC, { preset: 'maximum', seed: 3, minify: false, bytecodePreset });
        assert.ok(r.code.includes('_mut=1+((_mut*157+'), bytecodePreset);
        parse(r.code);
    }
});

// Runtime Luau sungguhan dengan flag dipaksa di light & medium (default mati).
const luau = process.env.LUAU_BIN;
const fixture = readFileSync(new URL('./fixtures/luau-features.luau', import.meta.url), 'utf8');
for (const preset of ['light', 'medium']) {
    test(`Luau runtime dengan selfModifyPayload dipaksa: ${preset}`, { skip: !luau && 'set LUAU_BIN to the Luau CLI' }, () => {
        const dir = mkdtempSync(join(tmpdir(), 'larp-smp-'));
        try {
            const original = join(dir, 'original.luau');
            const output = join(dir, 'output.luau');
            writeFileSync(original, fixture);
            const run = p => spawnSync(luau, [p], { encoding: 'utf8', timeout: 30000 });
            const expected = run(original);
            assert.equal(expected.status, 0, expected.stderr);
            const emitted = obfuscateLuau(fixture, { preset, seed: 123, selfModifyPayload: true });
            assert.equal(emitted.stats.selfModifyPayload, true);
            writeFileSync(output, emitted.code);
            const actual = run(output);
            assert.equal(actual.status, 0, actual.stderr);
            assert.equal(actual.stdout, expected.stdout);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
}
