// Payload presentation presets. These wrap the already serialized/encrypted
// bytecode; they do not change the VM instruction set or protection level.
export const BYTECODE_PRESETS = Object.freeze(['default', 'emoji', 'hex']);

export function validateBytecodePreset(preset) {
    if (!BYTECODE_PRESETS.includes(preset)) {
        throw new Error(`Unknown bytecode preset '${preset}'. Valid presets: ${BYTECODE_PRESETS.join(', ')}`);
    }
}

export function encodeBytecodePayload(payload, preset) {
    validateBytecodePreset(preset);
    if (preset === 'emoji') {
        // The serialized payload is ASCII. Each byte is encoded as two emoji,
        // one for each nibble (U+1F600 through U+1F60F).
        return Array.from(payload, ch => {
            const n = ch.charCodeAt(0);
            return String.fromCodePoint(0x1f600 + (n >> 4), 0x1f600 + (n & 15));
        }).join('');
    }
    if (preset === 'hex') {
        return Array.from(payload, ch => ch.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join('');
    }
    return payload;
}

// The generated Luau decoder reverses the presentation before the regular
// Base64/AZT decoder runs. Symbol names are supplied by the VM emitter.
export function emitBytecodePayloadDecoder(preset, v) {
    validateBytecodePreset(preset);
    if (preset === 'emoji') return [
        `  local _em={} for _i=1,#${v.payload},8 do _em[#_em+1]=${v.char}((${v.byte}(${v.payload},_i+3)-128)*16+${v.byte}(${v.payload},_i+7)-128) end`,
        `  ${v.payload}=${v.concat}(_em)`,
    ];
    if (preset === 'hex') return [
        `  local _hx={} for _i=1,#${v.payload},2 do local _a=${v.byte}(${v.payload},_i) local _b=${v.byte}(${v.payload},_i+1) if _a>=65 then _a=_a-55 else _a=_a-48 end if _b>=65 then _b=_b-55 else _b=_b-48 end _hx[#_hx+1]=${v.char}(_a*16+_b) end`,
        `  ${v.payload}=${v.concat}(_hx)`,
    ];
    return [];
}
