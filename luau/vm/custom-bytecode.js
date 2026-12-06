// Payload presentation presets. These wrap the already serialized/encrypted
// bytecode; they do not change the VM instruction set or protection level.
// Edit these alphabets to customize the presentation. Emoji entries must each
// be one unique four-byte UTF-8 code point (no variation selectors or ZWJ).
// The hex-style alphabet uses 16 unique uppercase letters or digits. The default alphabet
// is shuffled per build and must contain 64 unique, Lua-string-safe ASCII chars.
export const EMOJI_ALPHABET = Object.freeze(Array.from('😀😁😂😃😄😅😆😇😈😉😊😋😌😍😎😏'));
export const HEX_ALPHABET = 'D15Q0000FFFF00080000';
export const DEFAULT_BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function validateAlphabet(alphabet, name, length, valid) {
    const symbols = Array.from(alphabet);
    if (symbols.length !== length || new Set(symbols).size !== length || !symbols.every(valid)) {
        throw new Error(`Invalid ${name} alphabet`);
    }
    return symbols;
}

export function validateDefaultBase64Alphabet() {
    validateAlphabet(DEFAULT_BASE64_ALPHABET, 'default Base64', 64,
        ch => ch.charCodeAt(0) >= 33 && ch.charCodeAt(0) <= 126 && !['=', '"', "\\"].includes(ch));
}

function getNibbleAlphabet(preset) {
    if (preset === 'emoji') return validateAlphabet(EMOJI_ALPHABET, 'emoji', 16,
        ch => ch.codePointAt(0) >= 0x10000 && ch.codePointAt(0) <= 0x10ffff);
    try {
        return validateAlphabet(HEX_ALPHABET, 'hex', 16, ch => /^[0-9A-Z]$/.test(ch));
    } catch {
        throw new Error('Invalid hex alphabet: use exactly 16 unique uppercase letters or digits (e.g. 0123456789ABCDEQ)');
    }
}

export const BYTECODE_PRESETS = Object.freeze(['default', 'emoji', 'hex']);

export function validateBytecodePreset(preset) {
    if (!BYTECODE_PRESETS.includes(preset)) {
        throw new Error(`Unknown bytecode preset '${preset}'. Valid presets: ${BYTECODE_PRESETS.join(', ')}`);
    }
}

export function encodeBytecodePayload(payload, preset) {
    validateBytecodePreset(preset);
    if (preset === 'emoji' || preset === 'hex') {
        const symbols = getNibbleAlphabet(preset);
        return Array.from(payload, ch => {
            const n = ch.charCodeAt(0);
            return symbols[n >> 4] + symbols[n & 15];
        }).join('');
    }
    return payload;
}

// The generated Luau decoder reverses the presentation before the regular
// Base64/AZT decoder runs. Symbol names are supplied by the VM emitter.
export function emitBytecodePayloadDecoder(preset, v) {
    validateBytecodePreset(preset);
    if (preset === 'default') return [];
    const symbols = getNibbleAlphabet(preset);
    if (preset === 'emoji') {
        // Map each four-byte UTF-8 sequence to its nibble; unlike relying on
        // the last byte alone this also supports editing in other emoji ranges.
        const entries = symbols.map((symbol, i) => {
            const bytes = new TextEncoder().encode(symbol);
            const key = bytes[0] * 16777216 + bytes[1] * 65536 + bytes[2] * 256 + bytes[3];
            return `[${key}]=${i}`;
        }).join(',');
        return [
            `  local _emmap={${entries}} local _em={} for _i=1,#${v.payload},8 do local _a,_b,_c,_d=${v.byte}(${v.payload},_i,_i+3) local _e,_f,_g,_h=${v.byte}(${v.payload},_i+4,_i+7) _em[#_em+1]=${v.char}(_emmap[_a*16777216+_b*65536+_c*256+_d]*16+_emmap[_e*16777216+_f*65536+_g*256+_h]) end`,
            `  ${v.payload}=${v.concat}(_em)`,
        ];
    }
    const entries = symbols.map((symbol, i) => `[${symbol.charCodeAt(0)}]=${i}`).join(',');
    return [
        `  local _hxmap={${entries}} local _hx={} for _i=1,#${v.payload},2 do local _a=${v.byte}(${v.payload},_i) local _b=${v.byte}(${v.payload},_i+1) _hx[#_hx+1]=${v.char}(_hxmap[_a]*16+_hxmap[_b]) end`,
        `  ${v.payload}=${v.concat}(_hx)`,
    ];
}
