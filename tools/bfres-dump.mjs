/* BFRES v10 structure dumper — reads the game's model files per the offsets in
   Longshot's game/crates/content/src/assets/bfres.rs. Analysis only: dumps structure
   and raw regions so the FVTX/mesh GPU-buffer layout can be read off real files.
   Usage: node tools/bfres-dump.mjs <file.bfres> [--raw-out DIR] */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';

const args = process.argv.slice(2);
const file = args[0];

if (!file) {
    console.error('usage: bfres-dump.mjs <file.bfres> [--raw-out DIR]');
    process.exit(2);
}

const rawOut = args.includes('--raw-out') ? args[args.indexOf('--raw-out') + 1] : null;
const b = readFileSync(file);
const len = b.length;

/**
 * Read an unsigned 16-bit field.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @returns {number} Little-endian field value.
 */
const u16 = (at) => b.readUInt16LE(at);
/**
 * Read an unsigned 32-bit field.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @returns {number} Little-endian field value.
 */
const u32 = (at) => b.readUInt32LE(at);
/**
 * Read a 64-bit file pointer.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @returns {number} Offset represented as a JavaScript number.
 */
const u64 = (at) => Number(b.readBigUInt64LE(at));
/**
 * Read a single-precision field.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @returns {number} Little-endian floating-point value.
 */
const f32 = (at) => b.readFloatLE(at);
/**
 * Read a short, length-prefixed pool string.
 *
 * @param {number} p - Offset of the two-byte length.
 * @returns {string|null} UTF-8 text, or null for an invalid length or embedded NUL.
 */
const str = (p) => {
    if (p + 2 > len) {
        return null;
    }

    const n = u16(p);

    if (n > 255 || p + 2 + n + 1 > len) {
        return null;
    }

    const s = b.subarray(p + 2, p + 2 + n);

    if (s.includes(0)) {
        return null;
    }

    return s.toString('utf8');
};

/**
 * Format a bounded byte range as spaced hex pairs.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} n - Maximum number of bytes to inspect.
 * @returns {string} Lowercase hexadecimal dump.
 */
const hex = (at, n) => b.subarray(at, Math.min(at + n, len)).toString('hex').replaceAll(/(..)/g, '$1 ').trim();
/**
 * Replace non-printable bytes with dots.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} n - Maximum number of bytes to inspect.
 * @returns {string} Printable text for a bounded file range.
 */
const ascii = (at, n) => b.subarray(at, Math.min(at + n, len)).toString('latin1').replaceAll(/[^\x20-\x7E]/g, '.');

const out = [];
/**
 * Record a diagnostic in the dump and print it to the terminal.
 *
 * @param {...unknown} a - Values to log.
 */
const say = (...a) => {
    out.push(a.join(' '));
    console.log(...a);
};

// ---- header ----
const magic = ascii(0, 8);

if (magic !== 'FRES    ') {
    throw new Error('not a BFRES');
}

const version = u32(8);

say(`version: 0x${version.toString(16).padStart(8, '0')} (major ${(version >> 16) & 0xFF})`);
say(`0x0C: 0x${u16(0xC).toString(16)}  models@0xDC: ${u16(0xDC)}`);
const size = u32(0x1C);
const rlt = u32(0x18);
const namePtr = u64(0x20);
const fmdl = u64(0x28);
const emptyStr = u64(0xD0);
const poolSize = u32(0xD8);

say(`size@0x1C: ${size} (file ${len})  _RLT@0x18: 0x${rlt.toString(16)}`);
say(`name@0x20 -> 0x${namePtr.toString(16)}: ${JSON.stringify(str(namePtr))}`);
say(`FMDL@0x28 -> 0x${fmdl.toString(16)}  emptyStr@0xD0 -> 0x${emptyStr.toString(16)}  poolSize@0xD8: ${poolSize}`);

// header words 0x30..0xDC that are non-zero (undocumented header fields)
const hdr = [];

for (let at = 0x30; at < 0xE0; at += 4) {
    const v = u32(at);

    if (v !== 0) {
        hdr.push(`  0x${at.toString(16).padStart(2, '0')}: 0x${v.toString(16).padStart(8, '0')} (${v})`);
    }
}

say('header non-zero words 0x30..0xDC:');
say(hdr.join('\n') || '  (none)');

// ---- string pool ----
const strAt = emptyStr - 0x14;

say(`_STR @ 0x${strAt.toString(16)}: magic=${ascii(strAt, 4)} count@+0x10=${u32(strAt + 0x10)} empty@+0x14=${JSON.stringify(str(emptyStr))}`);
say(`pool_end = 0x${(strAt + poolSize).toString(16)}  (rlt at 0x${rlt.toString(16)}, room = ${(rlt - (strAt + poolSize))} bytes)`);

// ---- _RLT sections ----
say(`_RLT @ 0x${rlt.toString(16)}: magic=${ascii(rlt, 4)} self@+4=${u32(rlt + 4)} sections@+8=${u32(rlt + 8)}`);
const ns = u32(rlt + 8);
const sections = [];

for (let k = 0; k < ns; k++) {
    const s = rlt + 0x10 + 0x18 * k;
    const sec = {
        at: u64(s),
        off: u32(s + 8),
        flag: u32(s + 0xC),
        ei: u32(s + 0x10),
        ec: u32(s + 0x14),
    };

    sections.push(sec);
    say(`  section ${k}: at=0x${sec.at.toString(16)} off=0x${sec.off.toString(16)} flag=0x${sec.flag.toString(16)} entries[${sec.ei}..${sec.ei + sec.ec}) raw=${hex(s, 0x18)}`);
}

// ---- FMDL ----
say(`\nFMDL @ 0x${fmdl.toString(16)}: magic=${ascii(fmdl, 4)}`);
say(`  name@+8 -> ${JSON.stringify(str(u64(fmdl + 8)))}`);
const fskl = u64(fmdl + 0x18);
const shapesAt = u64(fmdl + 0x28);
const mats = u64(fmdl + 0x38);
const nShapes = u16(fmdl + 0x6A);
const nMats = u16(fmdl + 0x6C);

say(`  fskl@+0x18 -> 0x${fskl.toString(16)}  shapes@+0x28 -> 0x${shapesAt.toString(16)}  mats@+0x38 -> 0x${mats.toString(16)}`);
say(`  nshapes@+0x6A=${nShapes}  nmats@+0x6C=${nMats}`);
// full FMDL dump (0x78+ bytes) for field discovery
say('  FMDL raw (0x90 bytes):');

for (let r = 0; r < 0x90; r += 16) {
    say(`    +0x${r.toString(16).padStart(2, '0')}: ${hex(fmdl + r, 16)}  |${ascii(fmdl + r, 16)}|`);
}

// ---- FSKL ----
say(`\nFSKL @ 0x${fskl.toString(16)}: magic=${ascii(fskl, 4)}`);
const bonesAt = u64(fskl + 0x10);
const nBones = u16(fskl + 0x38);

say(`  bones@+0x10 -> 0x${bonesAt.toString(16)}  count@+0x38=${nBones}`);
say('  FSKL raw (0x40 bytes):');

for (let r = 0; r < 0x40; r += 16) {
    say(`    +0x${r.toString(16).padStart(2, '0')}: ${hex(fskl + r, 16)}  |${ascii(fskl + r, 16)}|`);
}

const smoothN = u16(fskl + 0x3A);
const rigidN = u16(fskl + 0x3C);

say(`  smooth=${smoothN} rigid=${rigidN} matrix_to_bone@0x${u64(fskl + 0x18).toString(16)} inverse@0x${u64(fskl + 0x20).toString(16)}`);
// GPU buffer pool record (header +0xB0; oot_bfres.h: rec+4 size u32, rec+8 offset u64)
const poolRec = u64(0xB0);
const gpuSize = u32(poolRec + 4);
const gpuOff = u64(poolRec + 8);

say(`  GPU pool rec @ 0x${poolRec.toString(16)}: size=${gpuSize} off=0x${gpuOff.toString(16)} end=0x${(gpuOff + gpuSize).toString(16)}`);
say('  bones:');

for (let i = 0; i < nBones; i++) {
    const p = bonesAt + 0x58 * i;
    const nm = str(u64(p));
    const parent = u16(p + 0x22);
    const flags = u32(p + 0x2C);
    const euler = ((flags >> 12) & 1) === 1;
    const rot = euler
        ? `euler(${f32(p + 0x3C).toFixed(3)},${f32(p + 0x40).toFixed(3)},${f32(p + 0x44).toFixed(3)})`
        : `quat(${f32(p + 0x3C).toFixed(3)},${f32(p + 0x40).toFixed(3)},${f32(p + 0x44).toFixed(3)},${f32(p + 0x48).toFixed(3)})`;
    const sc = [f32(p + 0x30), f32(p + 0x34), f32(p + 0x38)].map((v) => v.toFixed(2)).join(',');
    const tr = [f32(p + 0x4C), f32(p + 0x50), f32(p + 0x54)].map((v) => v.toFixed(2)).join(',');

    say(`    [${i}] ${nm ?? '?'} parent=${parent === 0xFF_FF ? 'root' : parent} flags=0x${flags.toString(16)} sc=${sc} ${rot} tr=${tr}`);
}

// ---- FMAT ----
say(`\nmats @ 0x${mats.toString(16)} (${nMats} x 0xB0):`);

for (let i = 0; i < nMats; i++) {
    const m = mats + 0xB0 * i;
    const nm = str(u64(m + 8));
    const texArr = u64(m + 0x20);
    const nTex = b[m + 0xA2];
    const texs = [];

    for (let t = 0; t < nTex; t++) {
        texs.push(str(u64(texArr + 8 * t)) ?? '?');
    }

    say(`  [${i}] ${nm} texs(${nTex}): ${texs.join(', ')}`);

    if (i === 0) {
        say('    FMAT[0] raw (0xB0 bytes):');

        for (let r = 0; r < 0xB0; r += 16) {
            say(`      +0x${r.toString(16).padStart(2, '0')}: ${hex(m + r, 16)}  |${ascii(m + r, 16)}|`);
        }
    }
}

// ---- FSHP ----
const LAYOUT = { 0x02: [1, 1, 'R8'], 0x09: [2, 1, 'R8G8'], 0x0A: [1, 2, 'R16'], 0x0B: [4, 1, 'R8G8B8A8'], 0x12: [2, 2, 'R16G16'], 0x15: [4, 2, 'R16G16B16A16'] };
const TYPES = { 1: 'UNORM', 3: 'UINT' };

say(`\nshapes @ 0x${shapesAt.toString(16)} (${nShapes} x 0x60):`);

for (let i = 0; i < nShapes; i++) {
    const p = shapesAt + 0x60 * i;
    const nm = str(u64(p + 8));
    const fvtx = u64(p + 0x10);
    const meshes = u64(p + 0x18);
    const skinArr = u64(p + 0x20);
    const mat = u16(p + 0x52);
    const bone = u16(p + 0x54);
    const nSkin = u16(p + 0x58);
    const maxSkin = b[p + 0x5A];
    const nMesh = b[p + 0x5B];
    const nVerts = u32(fvtx + 0x50);

    say(`  [${i}] ${nm} mat=${mat} bone=${bone} nSkinList=${nSkin} maxSkin=${maxSkin} nLOD=${nMesh} verts=${nVerts}`);
    // FVTX decode (oot_bfres.h): attrs@+8, sizesT@+0x30, stridesT@+0x38, start@+0x48, nAttr@+0x4C, nBuf@+0x4D, count@+0x50
    const attrList = u64(fvtx + 8);
    const sizesT = u64(fvtx + 0x30);
    const stridesT = u64(fvtx + 0x38);
    const vstart = u32(fvtx + 0x48);
    const nAttr = b[fvtx + 0x4C];
    const nBuf = b[fvtx + 0x4D];

    say(`      fvtx@0x${fvtx.toString(16)} attrs=${nAttr}@0x${attrList.toString(16)} bufs=${nBuf} sizesT@0x${sizesT.toString(16)} stridesT@0x${stridesT.toString(16)} start=0x${vstart.toString(16)}`);

    for (let k = 0; k < nAttr; k++) {
        const a = attrList + 0x10 * k;
        const anm = str(u64(a));
        const fmt = u32(a + 8);
        const lay = LAYOUT[(fmt >> 8) & 0xFF];

        say(`        attr[${k}] ${anm ?? '?'} fmt=0x${fmt.toString(16)} -> ${lay ? `${lay[2]} x${lay[0]}/${lay[1]}B` : '?'} type=${TYPES[fmt & 0xFF] ?? fmt & 0xFF} off=${u16(a + 0xC)} buf=${u16(a + 0xE)}`);
    }

    let stride = 0;

    for (let k = 0; k < nBuf; k++) {
        const sz = u32(sizesT + 0x10 * k);

        stride = u32(stridesT + 0x10 * k);
        say(`        buf[${k}] size=${sz} (0x${sz.toString(16)}) stride=${stride}`);
    }

    if (nVerts > 0 && stride > 0) {
        const vbase = gpuOff + vstart;

        say(`      vertex data: file 0x${vbase.toString(16)}..0x${(vbase + u32(sizesT)).toString(16)}; first vertices (stride ${stride}):`);

        for (let v = 0; v < Math.min(nVerts, 3); v++) {
            const row = [];

            for (let o = 0; o + 4 <= stride; o += 4) {
                row.push(f32(vbase + v * stride + o).toFixed(3));
            }

            say(`        v[${v}]: ${row.join(' ')}`);
        }
    }

    for (let j = 0; j < nMesh; j++) {
        const mp = meshes + 0x38 * j;

        say(`      mesh[${j}] idxStart=0x${u32(mp + 0x20).toString(16)} prim=${u32(mp + 0x24)} idxFmt=${u32(mp + 0x28)} idxCount=${u32(mp + 0x2C)} firstVtx=${u32(mp + 0x30)}`);
    }

    if (nSkin > 0 && nSkin <= 64) {
        const sk = [];

        for (let k = 0; k < nSkin; k++) {
            sk.push(u16(skinArr + 2 * k));
        }

        say(`      skin bones: ${sk.join(',')}`);
    }
}

// ---- raw region dumps ----
if (rawOut) {
    mkdirSync(rawOut, { recursive: true });
    const tag = basename(file).replace(/\.bfres.*$/, '');

    writeFileSync(join(rawOut, `${tag}.hdr.bin`), b.subarray(0, 0x1_00));
    say(`\nraw regions written to ${rawOut}`);
}

mkdirSync(join(process.cwd(), '.local'), { recursive: true });
writeFileSync(join(process.cwd(), '.local', `bfres-dump-${basename(file).replaceAll(/[^\w.-]/g, '_')}.txt`), out.join('\n'));
