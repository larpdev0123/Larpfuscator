# Larpfuscator

Luau obfuscator with Virtualization and anti tampering.

Source code goes through Lexer → Parser → Compiler (custom register-based VM
bytecode) → protection passes → encrypted binary payload → a standalone
polymorphic Luau VM script. Nothing of the original code survives in the output
except an encrypted bytecode blob and a self-contained interpreter whose shape
changes on every build.

## Official Luau WebAssembly validation

The GitHub Pages deployment builds a pinned upstream `luau-lang/luau` revision
with Emscripten and publishes the compiler as the single-file `luau-wasm.js`
module. Before obfuscation, the browser calls a tiny C bridge that compiles and
loads bytecode into a fresh Luau state **without executing the source**. Source
text stays in the browser. The generated WASM file is a deployment artifact and
is intentionally not committed to the repository.

This is an official-compiler syntax/bytecode validation step, not a replacement
for Larpfuscator's parser, custom bytecode compiler, or VM. Code that passes
validation can still be rejected or behave differently in the custom pipeline;
Roblox APIs are not emulated. Full compatibility requires further work to use
Luau bytecode/runtime in the obfuscation backend.

## Usage

```js
import { obfuscateLuau } from './luau/index.js';

const { code, stats } = obfuscateLuau(source, {
    preset: 'medium', // 'light' | 'medium' | 'maximum'
    bytecodePreset: 'default', // 'default' | 'emoji' | 'hex'
    executorCompat: false, // true for modified/hooked Luau script executor runtimes
    seed: 12345,      // optional, for reproducible builds
    minify: true,
    watermark: '-- (c) you',
});
```

The independent `bytecodePreset` selects how the encrypted VM payload appears in
the generated script: `default` keeps the original encoding; `emoji` wraps it in
emoji; `hex` uses a configurable 16-symbol alphabet to encode the encrypted
binary bytes directly, without first encoding those bytes as Base64. When AZT
is enabled, it encodes the compressed AZT binary (before Base85/dictionary)
so the AZT layer remains active. Both decode at runtime,
increase output size, and are visual representations rather than additional
protection layers. The encrypted payload varies between builds (or is reproducible
with a fixed seed). Both work with all protection presets, including the AZT
envelope; emoji requires UTF-8 source handling. For API compatibility,
`serialized.encodedPayload` and `stats.payloadEncoding` still describe the
serializer’s Base64/AZT representation, not necessarily the embedded transport.
For `hex`, `serialized.payloadBytes` contains the binary bytes actually encoded,
and `stats.bytecodeTransport` identifies the emitted representation. Preset
encoding and generated decoders live in `luau/vm/custom-bytecode.js`; the VM
emitter integrates them into the single output script. To customize symbols in
source, edit the constants in that module:

- `EMOJI_ALPHABET`: 16 unique, single Unicode code points encoded as four-byte
  UTF-8 (no variation selectors or multi-code-point emoji). The VM decoder is
  generated from this list, so emoji from different Unicode ranges work too.
- `HEX_ALPHABET`: an uppercase alphanumeric pattern controlling the 16-symbol
  base-16 alphabet; the default is `D150000FFFF008000D`.
  Duplicate characters are removed in first-seen order, and missing symbols are
  filled from `0-9A-Z` until there are 16. At most 16 different characters are
  allowed. This configures the encoding alphabet, not the exact generated payload
  or its prefix. A character outside `0-9A-F` (such as `Q`) makes it custom
  base-16, not standard hex.
- `DEFAULT_BASE64_ALPHABET`: 64 unique printable ASCII characters, excluding
  `=`, `"`, and `\`; this is shuffled per build. This applies to the normal
  Base64 payload; the separate AZT envelope used by `maximum` has its own codec.

Invalid alphabets are rejected. These are source-code settings, not web UI inputs;
changing them requires redeploying the site.

Individual protection flags can be overridden on top of any preset, e.g.
`{ preset: 'light', antiTiming: true, decoyProtos: true }`.

## Web (GitHub Pages)

`index.html` is a 100% client-side workspace that runs the full engine
(`luau/index.js`) in the browser via ES modules — no build step, no server.

- **Local preview:** serve the repo root over HTTP (ES modules do not work
  from `file://`), e.g. `python3 -m http.server 8000`, then open
  `http://localhost:8000`.
- **GitHub Pages:** enable **Settings → Pages → Source: GitHub Actions**,
  then merge/push to `main`. The workflow in `.github/workflows/pages.yml`
  deploys the repo root automatically. No build is required.

## Protection layers

**Tier 1 — core obfuscation**
- String constant splitting & encrypted payload splitting (shuffled Base64, custom alphabet per build)
- Control-flow obfuscation: basic-block shuffling, dead blocks, opaque predicates
- Constant pool: fake constants, shuffled pool, rolling-XOR string encryption, lazy on-demand decryption
- Super-operators (instruction pair fusion), randomized virtual opcodes, PC-dependent rolling opcode cipher
- Decoy handlers in the dispatch tree, handler code mutation, per-opcode operand bias encoding (MBA optional)
- Anti-tamper (magic + checksum), anti-hook (pcall/xpcall/debug/builtin probes), anti-beautify

**Tier 2 — VM hardening**
- Encrypted dispatch state machine (control-flow flattened VM loop)
- Silent checksum key-binding (patching any check breaks decryption)
- MBA / split-constant operand decoding
- Anti-environment tamper (library proxy/metatable detection)
- Payload & key material wiped from memory after load

**Tier 3**
- Affine register-file scrambling (sparse hash registers)
- 2-stage shuffled builtin bootstrapper + Layer 2 transposition envelope
- Runtime integrity heartbeat (mid-execution hook checks inside the VM loop)
- Hardened FSM: opaque S_BOOT prologue + decoy trap states

**Tier 4**
- `encryptUpvalues` — upvalue descriptors XOR-encrypted with per-position/per-proto bias
- `decoyProtos` — unreferenced fake child protos full of plausible junk bytecode, to flood static analyzers
- `bindProtoChecksum` — per-proto content checksum: verified at load **and** mixed into the rolling
  opcode decode mask, so patching a single bytecode byte yields a loud error or garbage decode —
  even if the explicit anti-tamper check is stripped
- `stackCanaries` — hidden canaries in negative register slots (outside compiler reach), verified by
  the heartbeat: catches register-file pokes and bulk memory wipes
- `antiTiming` — self-calibrating timing baseline vs periodic mini-workloads in the heartbeat:
  detects single-step debuggers and heavy hook instrumentation

**Tier 5**
- `aztEnvelope` — AZT-style outer payload envelope applied *outside* Layer 1/Layer 2:
  NibbleRot → Delta → 2-round byte Feistel → LZ77-RLE → Safe Base85 + dictionary
  token substitution, framed as `[#AZT^...^AZURE#]`. Per-build codec parameters
  (rotation, masks, Feistel keys) and dictionary come from the build seed.
  Off by default (`light`/`medium`), on by default in `maximum`; can be forced
  with `{ aztEnvelope: true }`. This is a compatibility port of the AZT codec
  chain (`luau/vm/aztCodec.js`) — the heavyweight AZT crypto (XTEA-16, Dual
  S-Box, RC4/SHA-512, SHA-2064, per-chunk HMAC vault/BootVM) is intentionally
  not included; Layer 1 + Layer 2 + anti-tamper already cover that role.
  Note: since the transforms run before LZ77, encrypted payloads are mostly
  incompressible (LZ is near-literal), but Base85 (5 chars / 4 bytes) still
  beats the shuffled Base64 (4 chars / 3 bytes) on size.

**Tier 6**
- `stringCipher3Pass` — AZT-style 3-pass per-string encryption replacing the
  rolling-XOR string cipher: (1) rolling XOR keyed by a per-string math-puzzle
  secret (`c = a·x + b mod 65521`, only `aInv/b/c` stored), (2) RC4-drop32 keyed
  by `HMAC-SHA256(masterKey, msg2)`, (3) XOR with a 258-byte custom stream
  (`SHA256(seed‖msg2‖counter)` blocks). Includes a pure-Luau SHA-256/HMAC/RC4
  decryptor in the emitted VM (bit32-accelerated when available, arithmetic
  fallback otherwise). Off by default (`light`/`medium`), on in `maximum`;
  force with `{ stringCipher3Pass: true }` (implies string encryption even if
  `encryptStrings: false`). Note: this is obfuscation — the master key is
  embedded in the output like the bytecode key — and lazy decrypt runs the
  hash suite per string access, so prefer it where runtime cost is acceptable.

**Tier 7**
- `stringCipherMode` — selects the primary string cipher: `'rolling'` (default,
  legacy rolling XOR), `'azt3'` (the Tier 6 3-pass chain), or `'rc4hmac'`
  (RC4-drop64 keyed by `HMAC-SHA256(masterKey, [protoId u16LE ‖ constIdx u16LE])`).
  `stringCipher3Pass: true` still maps to `'azt3'` for compatibility.
- `doubleStringEncryption` — adds an inner rolling-XOR layer under the primary
  cipher (`azt3`/`rc4hmac` only; no-op for `rolling`). Decryption unwraps it
  after the primary pass.
- `stringAuthTag` — per-string 4-byte truncated `HMAC-SHA256(masterKey, msg‖cipher)`
  stored after the ciphertext and verified before decryption; mismatch raises a
  VM error, so tampering with key or payload is detected at runtime.
- Off by default (`light`/`medium`); the `maximum` preset enables
  `azt3` + double-layer + auth tag. Enabling any Tier 6/7 mode implies string
  encryption and embeds the pure-Luau SHA-256/HMAC/RC4 helpers. With all Tier 7
  options off, output is byte-identical to the Tier 6 build.

**Tier 8**
- `selfModifyPayload` — self-modifying payload: the Layer 1 rolling stream cipher
  is no longer applied to the whole frame up front. The VM's `readByte` decrypts
  each byte on demand exactly as the deserializer consumes it, and immediately
  re-mutates the consumed slot (the replacement is guaranteed ≠ plaintext), so
  the decrypted bytecode never exists as a whole anywhere in memory — at any
  instant during load a memory dump finds only Layer 1 ciphertext ahead of the
  read cursor and mutated garbage behind it. The anti-tamper checksum scan
  decrypts on the fly with a *copy* of the rolling state, so verification still
  covers the whole frame without materializing plaintext. Compatible with every
  bytecode preset and with `wipePayload` on or off (wipe still zeroes the
  buffer after load). Off by default (`light`/`medium`), on by default in
  `maximum`; force with `{ selfModifyPayload: true }`. With the flag off,
  output is byte-identical to the Tier 7 build.

**Tier 9**
- `protectedIntegrity` — adds a two-lane keyed integrity check over the
  plaintext bytecode frame, checked during loading and again after
  deserialization. Opcode/string key bytes are derived from the computed
  check, and a lightweight heartbeat checks their consistency during execution.
  It works with streaming self-modification and all bytecode encodings, and
  implicitly enables `antiTamper`. Enabled by default for `maximum`; enable
  or disable explicitly with `{ protectedIntegrity: true }` or `false`.
  `result.stats.protectedIntegrity` reports the effective setting.
- This is a tamper-resistance measure, **not cryptographic authentication**:
  its key and verification code are present in the client output. A determined
  attacker can alter or bypass the verifier, and key binding is only effective
  when the relevant opcode or string encryption is in use. Do not use it to
  establish trust in client-side code or protect secrets from the client.

**Executor compatibility (`executorCompat`)**
- Off by default across all presets (when `false`, output is byte-identical to standard builds); enable with `{ executorCompat: true }` or via the **Mode Executor** toggle in `index.html`.
- Works alongside any protection preset (`light`, `medium`, `maximum`) and any `bytecodePreset` (`default`, `emoji`, `hex`). `result.stats.executorCompat` reports the effective setting.
- Automatically disables the five runtime guards exported in `EXECUTOR_UNSAFE_GUARDS` that frequently false-positive inside hooked/proxied script executor environments: `antiHook`, `antiEnvTamper`, `runtimeIntegrity`, `antiBeautify`, and `antiTiming`. Any individual guard can still be re-enabled explicitly via overrides (e.g. `{ preset: 'medium', executorCompat: true, antiBeautify: true }`); when re-enabled in executor mode, `antiBeautify` and `antiTiming` wrap `debug.info`/`debug.getinfo` and `os.clock` probes with `pcall`.
- Keeps VM virtualization, opcode randomization, dynamic opcodes, control-flow flattening, hardened FSM, register/upvalue encryption, string ciphers (Tier 6/7 + auth tag), AZT envelope, `selfModifyPayload`, `wipePayload`, `stackCanaries`, `bindProtoChecksum`, `antiTamper`, and `protectedIntegrity` MAC checks fully active.
- Emits safe environment initialization: resolves `getfenv` via a local closure probe under `pcall` (avoiding stack-level drift under Lua-wrapped `pcall`/`getfenv`), falls back to `getfenv(0)` / `_ENV` / `_G`, resolves global reads across `_env` → `getgenv()` → `getrenv()` (preserving `false` values while keeping global writes in `_env`), falls back for `unpack` and `bit32` (`bxor`/`band`) from `getgenv()`/`getrenv()`, and safely handles locked metatables (`__metatable`) and `userdata` `__iter` in generalized iteration (`FORGPREP`) using `getrawmetatable` via `pcall` when available.

## Notes

- The runtime targets Luau (Roblox). The generated script also runs on Lua 5.1/LuaJIT
  (used for testing), where some guards degrade gracefully.
- `bindProtoChecksum` requires `dynamicOpcodes` (it piggybacks on the rolling opcode cipher)
  and is auto-disabled otherwise.
- Anti-timing assumes an interpreted VM (Roblox Luau); the 40–60× slack + two-consecutive-trip
  rule avoids false positives from GC pauses and normal JIT variance.

## Compatibility tests

Run `node --test tests/*.test.js` for the JavaScript tests. Set `LUAU_BIN` to
an official Luau CLI executable to also compare self-contained language feature
fixtures against the generated VM across all protection and bytecode presets:

```sh
LUAU_BIN=/path/to/luau node --test tests/luau-runtime.test.js
```

To check a larger private script without committing or executing it, set
`LUAU_SOURCE_FIXTURE=/path/to/script.luau`; the test obfuscates it with all
preset combinations. Set `LUAU_COMPILE_BIN=/path/to/luau-compile` to also
check that the generated scripts compile with the official compiler. These tests cannot verify Roblox services, executor APIs,
remote code, or actual in-game behavior; those require the target environment.
