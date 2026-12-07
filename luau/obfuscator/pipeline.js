// src/luau/obfuscator/pipeline.js
// Tahap 4: Orchestrator Pipeline Proteksi VM & Obfuscation Passes.

import { compile } from '../compiler/index.js';
import { SeededRng } from './prng.js';
import { runStringSplitPass } from './stringsplit.js';
import { runControlFlowPass } from './controlflow.js';
import { runConstantsPass } from './constants.js';
import { runSuperOperatorsPass } from './superoperators.js';
import { runPolymorphismPass } from './polymorph.js';

export const DEFAULT_PROTECTION_OPTIONS = Object.freeze({
    seed: null,                  // null -> seed acak otomatis
    splitStrings: true,          // pecah konstanta string panjang ke potongan + CONCAT
    stringSplitMinLength: 5,
    stringSplitMinParts: 2,
    stringSplitMaxParts: 4,
    splitPayload: true,          // pecah & acak payload Base64 + alfabet di VM emitter
    controlFlow: true,           // CFG basic-block shuffling + entry trampoline
    deadBlocks: true,            // injeksi decoy / dead blocks
    maxDeadBlocks: 4,
    opaquePredicates: true,      // opaque predicates menuju dead blocks
    fakeConstants: 8,            // jumlah maks fake constants per proto
    shuffleConstants: true,      // acak urutan constant pool
    encryptStrings: true,        // rolling XOR stream cipher untuk string constants
    superOperators: true,        // fusi pasangan instruksi menjadi super-opcode
    maxSuperOperators: 12,
    minSuperOpFrequency: 2,
    randomizeOpcodes: true,      // acak nomor virtual opcode (1..254)
    dynamicOpcodes: true,        // PC-dependent rolling opcode encryption per instruksi
    decoyHandlers: true,         // sisipkan handler palsu di dispatch tree VM
    maxDecoyHandlers: 8,
    mutateHandlers: true,        // acak bentuk kode handler VM per build
    lazyStrings: true,           // dekripsi string on-demand (anti constant dumper)
    encodeOperands: true,        // per-opcode operand bias encoding
    stripUnusedOpcodes: true,    // hanya sertakan handler opcode yang terpakai di VM
    antiTamper: true,            // cek integritas magic + checksum payload
    antiHook: true,              // proteksi VM anti-hook untuk pcall / xpcall / debug / builtins
    antiBeautify: true,          // cek garis relative (menolak jika script minified di-beautify)
    // Tier 2 Protections
    flattenDispatch: true,       // Encrypted Dispatch State Machine (Control-Flow Flattening VM loop)
    bindIntegrityKey: true,      // Silent checksum key-binding ke opcode k2 & string keySeed
    mbaExpressions: true,        // Mixed Boolean-Arithmetic / split-constant operand decoding + polymorphic bxor
    antiEnvTamper: true,         // Proteksi anti-proxy/metatable pada library bawaan & native check lanjutan
    wipePayload: true,           // Hapus & nolkan buffer payload/kunci dari memori segera setelah load
    // Tier 3 Protections
    encryptRegisters: true,      // Enkripsi indeks register VM R[r] -> R[r*step+offset] (sparse hash file)
    multiLayerStub: true,        // 2-stage shuffled builtin bootstrapper + Layer 2 transposition envelope
    runtimeIntegrity: true,      // Periodic mid-execution anti-hook & debug.gethook heartbeat di dalam loop VM
    hardenedFsm: true,           // FSM ber-prologue S_BOOT opaque + 2 decoy trap states
    // Tier 4 Protections
    encryptUpvalues: true,       // Enkripsi deskriptor upvalue (XOR + bias acak per posisi) di payload
    decoyProtos: true,           // Sisipkan proto anak palsu berisi junk bytecode (anti static-analysis)
    maxDecoyProtos: 4,           // Jumlah maks decoy proto per proto asli
    bindProtoChecksum: true,     // Checksum per-proto diverifikasi saat load + terikat ke rolling opcode mask
    stackCanaries: true,         // Kanari register file tersembunyi di slot negatif (anti memory-poke / bulk dump)
    antiTiming: true,            // Deteksi single-step debugger / hook berat via timing baseline adaptif
    // Tier 5 Protections
    aztEnvelope: false,          // Envelope payload ala AZT: NibbleRot -> Delta -> Feistel -> LZ77 -> Base85+Dict ber-frame [#AZT^...^AZURE#] (di luar Layer 1/2)
    // Tier 6 Protections
    stringCipher3Pass: false,    // Enkripsi string 3-pass gaya AZT per konstanta: math puzzle (mod 65521) + RC4-drop32(HMAC-SHA256) + stream SHA-2064 258B; menggantikan rolling XOR untuk string
    // Tier 7 Protections
    stringCipherMode: 'rolling', // Mode cipher string: 'rolling' (lama) | 'azt3' (Tier 6) | 'rc4hmac' (RC4-drop64(HMAC-SHA256(masterKey,pid+idx)))
    doubleStringEncryption: false, // Lapisan dalam rolling-XOR di bawah cipher utama (azt3/rc4hmac)
    stringAuthTag: false,        // Tag HMAC-SHA256 terpotong 4B per string, diverifikasi saat dekripsi
    // Tier 8 Protections
    selfModifyPayload: false,    // Self-modifying payload: dekripsi Layer 1 streaming on-demand per byte di readByte + mutasi slot terkonsumsi (plaintext tak pernah utuh di memori)
    // Tier 9 Protections
    protectedIntegrity: false,   // Anti-tamper terproteksi: keyed dual-lane MAC atas body frame + verifikasi tersebar (load, pasca-deserialisasi, heartbeat) + key binding dari MAC terhitung (implisit mengaktifkan antiTamper)
    // Runtime Compatibility
    executorCompat: false,       // Mode kompatibilitas executor Luau (getfenv/getgenv/getrenv, getrawmetatable, nonaktifkan guard yang false-positive pada runtime ber-hook/proxy)
});

/**
 * Guard runtime yang sering memicu false-positive pada script executor Luau
 * (karena builtin dibungkus closure Lua/C, library memakai proxy/metatable,
 * loadstring memodifikasi info baris, atau jitter os.clock() di mobile/game).
 * Dinonaktifkan otomatis saat `executorCompat: true`, namun tetap dapat
 * di-override secara eksplisit per opsi oleh pemanggil.
 */
export const EXECUTOR_UNSAFE_GUARDS = Object.freeze({
    antiHook: false,
    antiEnvTamper: false,
    runtimeIntegrity: false,
    antiBeautify: false,
    antiTiming: false,
});

function cloneProto(proto) {
    return {
        id: proto.id,
        name: proto.name,
        numParams: proto.numParams,
        isVararg: proto.isVararg,
        maxStackSize: proto.maxStackSize,
        code: proto.code.map((ins) => ({ ...ins })),
        constants: proto.constants.map((c) => ({ ...c })),
        protos: proto.protos.map(cloneProto),
        upvalues: proto.upvalues.map((u) => ({ ...u })),
    };
}

function countInstructions(proto) {
    let total = proto.code.length;
    for (const sub of proto.protos) {
        total += countInstructions(sub);
    }
    return total;
}

/**
 * Menjalankan seluruh pass proteksi VM pada Proto (atau source Luau).
 * @param {string | object} input - Kode sumber Luau atau root Proto dari Tahap 3
 * @param {Partial<typeof DEFAULT_PROTECTION_OPTIONS>} [userOptions]
 */
export function protect(input, userOptions = {}) {
    const rawProto = typeof input === 'string' ? compile(input) : input;
    const executorCompat = Boolean(userOptions.executorCompat);
    const options = {
        ...DEFAULT_PROTECTION_OPTIONS,
        ...(executorCompat ? EXECUTOR_UNSAFE_GUARDS : null),
        ...userOptions,
        executorCompat,
    };
    const seed = options.seed !== null && options.seed !== undefined
        ? (options.seed >>> 0)
        : ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);

    const rng = new SeededRng(seed);
    const proto = cloneProto(rawProto);

    const stats = {
        originalInstructions: countInstructions(proto),
        protectedInstructions: 0,
        stringsSplit: 0,
        blocksShuffled: 0,
        fakeConstantsAdded: 0,
        encryptedStrings: 0,
        superOpCount: 0,
        activeVirtualOpCount: 0,
        decoyHandlerCount: 0,
    };

    // Pass 0: String Constant Splitting (pecah string panjang sebelum CFG & enkripsi)
    if (options.splitStrings) {
        runStringSplitPass(proto, rng, options, stats);
    }

    // Pass 1: Control-Flow Obfuscation (Basic blocks, dead blocks, opaque predicates, shuffle)
    if (options.controlFlow) {
        runControlFlowPass(proto, rng, options, stats);
    }

    // Pass 2: Constant Pool Obfuscation (Fake constants, shuffle, rolling string encryption)
    const constantCipher = runConstantsPass(proto, rng, options, stats);

    // Pass 3: Super-Operators (Instruction pair fusion)
    const superOperators = options.superOperators
        ? runSuperOperatorsPass(proto, rng, options, stats)
        : [];

    // Pass 4: Opcode Polymorphism (Virtual opcode randomization + per-opcode operand biases)
    const poly = runPolymorphismPass(proto, superOperators, rng, options);

    stats.protectedInstructions = countInstructions(proto);
    stats.activeVirtualOpCount = poly.activeVirtualOps.length;
    stats.decoyHandlerCount = poly.decoyHandlerCount;

    // Metadata anti-tamper & checksum kunci untuk Tahap 5 (VM Emitter).
    // Tier 9 (protectedIntegrity) secara implisit mengaktifkan antiTamper,
    // karena MAC disimpan di dalam frame yang sama (magic + checksum + MAC).
    const antiTamper = (options.antiTamper || options.protectedIntegrity)
        ? {
            enabled: true,
            integritySalt: rng.int(1000, 999999),
            bytecodeKey: rng.bytes(16),
        }
        : {
            enabled: false,
            integritySalt: 0,
            bytecodeKey: rng.bytes(16),
        };

    // Metadata anti-hook untuk Tahap 5 (token probe unik per build)
    const antiHook = {
        enabled: Boolean(options.antiHook),
        probeA: rng.int(10000, 99999),
        probeB: rng.int(10000, 99999),
        errToken: `H${rng.int(100000, 999999)}`,
    };

    // PC-dependent rolling opcode cipher (setiap instruksi di-XOR dengan kunci tergantung PC & protoId)
    const opcodeCipher = {
        enabled: Boolean(options.dynamicOpcodes),
        k1: (rng.int(1, 63) * 2 + 1) & 0xff, // ganjil agar variasi per-PC maksimal
        k2: rng.int(1, 255),
        k3: (rng.int(1, 31) * 2 + 1) & 0xff,
    };

    // Tier 3: Affine Register Scrambling (mengubah register file R[] menjadi sparse hash table)
    const registerCipher = {
        enabled: Boolean(options.encryptRegisters),
        step: rng.int(1, 9) * 2 + 1, // ganjil 3..19
        offset: rng.int(117, 2999),
    };

    // Tier 3: Layer 2 Payload Transposition & Modular Substitution Envelope
    const layer2Cipher = {
        enabled: Boolean(options.multiLayerStub),
        blockSize: rng.int(5, 13),
        xorSalt: rng.int(17, 241),
        mul: (rng.int(1, 31) * 2 + 1) & 0xff,
        add: rng.int(3, 127),
    };

    // Tier 4: Encrypted Upvalue Descriptors (XOR mask + additive bias per posisi & proto)
    const upvalueCipher = {
        enabled: Boolean(options.encryptUpvalues),
        mul: rng.int(1, 255),
        add: rng.int(1, 255),
        biasMul: rng.int(1, 255),
        biasAdd: rng.int(1, 977),
    };

    // Tier 4: Per-Proto Checksum Binding (checksum per-proto diverifikasi saat load
    // + dicampur ke rolling opcode mask: patch bytecode -> error atau decode garbage)
    const protoBind = {
        enabled: Boolean(options.bindProtoChecksum) && Boolean(options.dynamicOpcodes),
        salt: rng.int(1, 1048573),
    };

    // Tier 4: Hidden Register-File Canaries (slot negatif -1..-N, tak bisa dijangkau compiler)
    const canaryCount = 3;
    const canaryTokens = [];
    for (let i = 0; i < canaryCount; i++) {
        canaryTokens.push(rng.int(100000, 999999) + i * 7919);
    }
    const canary = {
        enabled: Boolean(options.stackCanaries),
        tokens: canaryTokens,
    };

    // Tier 4: Anti-Timing (kalibrasi loop di startup vs loop mini periodik di heartbeat)
    const timingCalib = rng.int(120000, 180000);
    const timingMini = Math.floor(timingCalib / 50);
    const timing = {
        enabled: Boolean(options.antiTiming),
        calib: timingCalib,
        mini: timingMini,
        slowFactor: rng.int(40, 60),
    };

    // Tier 5: Parameter codec envelope AZT (dibangkitkan terakhir agar urutan
    // konsumsi RNG profile lain tidak berubah saat opsi ini mati)
    const aztEnvelope = {
        enabled: Boolean(options.aztEnvelope),
        rotShift: rng.int(1, 7),
        rotMask: rng.int(17, 239),
        deltaSeed: rng.int(13, 241),
        feistelK1: rng.int(19, 233),
        feistelK2: rng.int(29, 227),
    };

    // Tier 9: Parameter keyed MAC anti-tamper terproteksi (polimorfik per
    // build). Modulus prima 2^31-1 + pengali ganjil <= 65535 menjaga seluruh
    // aritmetika tetap eksak di double JS maupun Luau (h*mul < 2^47).
    // Dibangkitkan terakhir agar urutan konsumsi RNG di atas tidak berubah.
    const integrityProt = {
        enabled: Boolean(options.protectedIntegrity),
        mul1: (rng.int(128, 32767) * 2 + 1) & 0xffff,
        mul2: (rng.int(128, 32767) * 2 + 1) & 0xffff,
        init1: rng.int(0, 2147483646),
        init2: rng.int(0, 2147483646),
        finalMul1: (rng.int(128, 32767) * 2 + 1) & 0xffff,
        finalMul2: (rng.int(128, 32767) * 2 + 1) & 0xffff,
        mix1: rng.int(0, 2147483646),
        mix2: rng.int(0, 2147483646),
    };

    return {
        seed,
        options,
        proto,
        profile: {
            opcodeMap: poly.opcodeMap,
            reverseOpcodeMap: poly.reverseOpcodeMap,
            operandBiases: poly.operandBiases,
            activeVirtualOps: poly.activeVirtualOps,
            constantCipher,
            opcodeCipher,
            registerCipher,
            layer2Cipher,
            superOperators,
            antiTamper,
            antiHook,
            upvalueCipher,
            protoBind,
            canary,
            timing,
            aztEnvelope,
            integrityProt,
        },
        stats,
    };
}
