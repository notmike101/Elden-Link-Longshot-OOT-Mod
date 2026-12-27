/* BFRES v10 donor-surgery: replaces one shape's geometry in a copy of a game model,
   renames the model to a mod's <word>_<id>, and serves it zstd-framed (.bfres.zs).
   Cube mode fits the donor's buffers. --margit replaces the skeleton and GPU
   pool, retaining the donor's material/shader records and relocation slots.

   Usage:
     node tools/bfres-surgery.mjs <in.bfres> <out.bfres.zs> --shape N --word Mxxxxxxxx --id CubeTest
       [--size 0.25] [--nogeom] [--quiet]
     node tools/bfres-surgery.mjs <in.bfres> model-test/romfs/Model/Me0975ea7_Margit.Me0975ea7_Margit.bfres.zs --word Me0975ea7 --id Margit --margit <Margit.glb> [--body] --fixtex Mt_Eye_Enemy_Stalfos_Nrm=Enemy_Eye_Inner_Normal_CmnTex_Chara_Enemy_Eye_F_Nrm */
import { readFileSync, writeFileSync } from 'node:fs';
import { zstdCompressSync } from 'node:zlib';

const args = process.argv.slice(2);
/**
 * Look up the first value following a named option.
 *
 * @param {string} name - Flag without the leading dashes.
 * @param {string} dflt - Fallback for a missing flag.
 * @returns {string|undefined} Argument value, fallback or undefined for a missing value.
 */
const flag = (name, dflt) => {
    const i = args.indexOf(`--${name}`);

    return i !== -1 ? args[i + 1] : dflt;
};

/**
 * Check for a command-line switch.
 *
 * @param {string} name - Option without leading dashes.
 * @returns {boolean} Whether the switch was supplied.
 */
const has = (name) => args.includes(`--${name}`);
const VALUE_FLAGS = new Set(['--shape', '--word', '--id', '--size', '--fixtex', '--margit']);
const positional = [];

for (let i = 0; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i])) {
        i++;
        continue;
    }

    if (args[i].startsWith('--')) {
        continue;
    }

    positional.push(args[i]);
}

const [infile, outfile] = positional;

if (!infile || !outfile) {
    console.error('usage: bfres-surgery.mjs <in.bfres> <out.bfres.zs> (--shape N | --margit <Margit.glb>) --word Mxxxxxxxx --id Name [--size S] [--fixtex from=to] [--nogeom] [--quiet]');
    process.exit(2);
}

const shapeIdx = Number(flag('shape', '-1'));
const word = flag('word', '');
const idName = flag('id', '');
const cubeSize = Number(flag('size', '0.25'));
const margit = flag('margit', '');

if ((!margit && shapeIdx < 0) || !word || !idName) {
    throw new Error('specify --shape or --margit, --word and --id');
}

const quiet = has('quiet');
const noGeom = has('nogeom');
const say = quiet
    ? () => {
        }
    : (...a) => console.log(...a);

const b = readFileSync(infile);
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
 * Write a little-endian unsigned short.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} v - Field value.
 * @returns {number} Offset immediately after the field.
 */
const putU16 = (at, v) => b.writeUInt16LE(v, at);
/**
 * Write a little-endian unsigned word.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} v - Field value.
 * @returns {number} Offset immediately after the field.
 */
const putU32 = (at, v) => b.writeUInt32LE(v, at);
/**
 * Write a little-endian 64-bit pointer.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} v - Target file offset.
 * @returns {number} Offset immediately after the pointer.
 */
const putU64 = (at, v) => b.writeBigUInt64LE(BigInt(v), at);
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

    return s.includes(0) ? null : s.toString('utf8');
};

/**
 * Compute the content name identifier over UTF-8 bytes.
 * Match content/src/fnv.rs: hash32("a") is 0xe40c292c.
 *
 * @param {string} s - Name to identify.
 * @returns {number} Unsigned 32-bit FNV-1a value.
 */
function fnv32(s) {
    let h = 0x81_1C_9D_C5;

    for (const c of Buffer.from(s)) {
        h = Math.imul(h ^ c, 0x01_00_01_93) >>> 0;
    }

    return h >>> 0;
}

if (fnv32('a') !== 0xE4_0C_29_2C) {
    throw new Error('fnv32 self-check failed');
}

// ---- parse (same offsets as bfres.rs / oot_bfres.h) ----
if (ascii(0, 8) !== 'FRES    ') {
    throw new Error('not a BFRES');
}

const size = u32(0x1C);

if (size > len) {
    throw new Error('header size past end');
}

const rlt = u32(0x18);
const fmdl = u64(0x28);
const emptyStr = u64(0xD0);
const strPoolSize = u32(0xD8);
const strAt = emptyStr - 0x14;

if (ascii(strAt, 4) !== '_STR' || ascii(rlt, 4) !== '_RLT') {
    throw new Error('no _STR/_RLT');
}

const shapesAt = u64(fmdl + 0x28);
const nShapes = u16(fmdl + 0x6A);
const nMats = u16(fmdl + 0x6C);
const poolRec = u64(0xB0);
const gpuOff = u64(poolRec + 8);

if (shapeIdx >= nShapes) {
    throw new Error(`shape ${shapeIdx} >= ${nShapes}`);
}

/**
 * Replace non-printable bytes with dots.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {number} n - Maximum number of bytes to inspect.
 * @returns {string} Printable text for a bounded file range.
 */
function ascii(at, n) {
    return b.subarray(at, Math.min(at + n, len)).toString('latin1').replaceAll(/[^\x20-\x7E]/g, '.');
}

/* _RLT sections: the first region after the strpool bounds where new strings may go.
   Entries of ALL sections (sec0 included — it covers header+strpool) mark relocated
   pointer locations; entry block sits after the section table (bfres.rs section0()). */
const ns = u32(rlt + 8);
let nextRegion = rlt;
const relocated = new Set();
const eb = rlt + 0x10 + 0x18 * ns;

for (let k = 0; k < ns; k++) {
    const s = rlt + 0x10 + 0x18 * k;
    const off = u32(s + 8);
    const sz = u32(s + 0xC);

    if (k >= 1 && sz !== 0 && off >= strAt + strPoolSize && off < nextRegion) {
        nextRegion = off;
    }

    if (k !== 0) {
        continue;
    }

    const ei = u32(s + 0x10);
    const ec = u32(s + 0x14);

    for (let e = ei; e < ei + ec; e++) {
        const p = eb + 8 * e;
        const at = u32(p);
        const structs = u16(p + 4);
        const offs = b[p + 6];
        const pad = b[p + 7];

        for (let st = 0; st < structs; st++) {
            for (let j = 0; j < offs; j++) {
                relocated.add(at + 8 * (st * (offs + pad) + j));
            }
        }
    }
}

/**
 * Quantize a signed normal component symmetrically.
 *
 * @param {number} x - Unit-vector component.
 * @returns {number} Rounded value clamped to the range -127 through 127.
 */
const q8 = (x) => Math.max(-127, Math.min(127, Math.round(x * 127)));

/**
 * Quantize the first three components of a normal or tangent.
 *
 * @param {Buffer} row - Destination vertex data.
 * @param {number} offset - Start of the attribute in the row.
 * @param {number[]} src - Direction vector.
 * @param {number} count - Number of components in the attribute.
 * @param {number} bytes - Number of bytes per component.
 */
function writeDirection(row, offset, src, count, bytes) {
    for (let c = 0; c < Math.min(3, count); c++) {
        const value = q8(src[c]);

        if (bytes === 1) {
            row.writeInt8(value, offset + c);
        } else {
            row.writeInt16LE(value * 257, offset + c * 2);
        }
    }
}

if (!margit && !noGeom) {
    replaceCube();
}

/** Fit a calibration cube to the selected shape using the donor’s existing buffers. */
function replaceCube() {
// ---- pick the shape ----
    const p = shapesAt + 0x60 * shapeIdx;

    if (ascii(p, 4) !== 'FSHP') {
        throw new Error('shape record missing');
    }

    const shapeName = str(u64(p + 8));
    const fvtx = u64(p + 0x10);
    const meshes = u64(p + 0x18);

    if (ascii(fvtx, 4) !== 'FVTX') {
        throw new Error('FVTX missing');
    }

    const attrList = u64(fvtx + 8);
    const sizesT = u64(fvtx + 0x30);
    const stridesT = u64(fvtx + 0x38);
    const vstart = u32(fvtx + 0x48);
    const nAttr = b[fvtx + 0x4C];
    const nVerts = u32(fvtx + 0x50);
    const nLOD = b[p + 0x5B];
    const boneIdx = u16(p + 0x54);

    say(`shape[${shapeIdx}] ${shapeName}: verts=${nVerts} attrs=${nAttr} LODs=${nLOD} bone=${boneIdx}`);

    // attribute table
    const attrs = [];

    for (let k = 0; k < nAttr; k++) {
        const a = attrList + 0x10 * k;

        attrs.push({ name: str(u64(a)), fmt: u32(a + 8), off: u16(a + 0xC), buf: u16(a + 0xE), at: a });
    }

    const stride = u32(stridesT);
    const bufSize = u32(sizesT);

    say(`  stride=${stride} bufSize=${bufSize} start=0x${vstart.toString(16)} (file 0x${(gpuOff + vstart).toString(16)})`);

    for (const a of attrs) {
        say(`  attr ${a.name} fmt=0x${a.fmt.toString(16)} off=${a.off}`);
    }

    // old vertex bounds + centroid + first-vertex skin bytes
    const vbase = gpuOff + vstart;
    const CH = { 0x02: [1, 1], 0x09: [2, 1], 0x0A: [1, 2], 0x0B: [4, 1], 0x12: [2, 2], 0x15: [4, 2], 0x18: [3, 4], 0x19: [4, 4], 0x0E: [4, 1], 0x1E: [4, 2] };

    /**
     * Decode a vertex format into component count, width and storage type.
     *
     * @param {object} a - Attribute carrying the packed format code.
     * @returns {object} Component layout with zero sizes for unknown formats.
     */
    function attrInfo(a) {
        const lay = CH[(a.fmt >> 8) & 0xFF];

        return { comps: lay ? lay[0] : 0, bytes: lay ? lay[1] : 0, type: a.fmt & 0xFF };
    }

    const posAttr = attrs.find((a) => a.name === '_p0');

    if (!posAttr) {
        throw new Error('no _p0 attribute');
    }

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let v = 0; v < nVerts; v++) {
        const x = f32(vbase + v * stride + posAttr.off);
        const y = f32(vbase + v * stride + posAttr.off + 4);
        const z = f32(vbase + v * stride + posAttr.off + 8);

        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    say(`  old bounds: x[${minX.toFixed(3)},${maxX.toFixed(3)}] y[${minY.toFixed(3)},${maxY.toFixed(3)}] z[${minZ.toFixed(3)},${maxZ.toFixed(3)}] center=(${cx.toFixed(3)},${cy.toFixed(3)},${cz.toFixed(3)})`);

    // first vertex's skin attribute bytes (rigid reuse: always a valid palette choice)
    const skinAttrs = attrs.filter((a) => a.name === '_i0' || a.name === '_w0');
    const firstSkin = Buffer.alloc(stride);

    b.copy(firstSkin, 0, vbase, vbase + stride);
    say(`  skin attrs: ${skinAttrs.map((a) => a.name).join(',') || '(none: weight 1 on _i0)'}`);

    // ---- build the cube ----
    const s2 = cubeSize / 2;
    // 6 faces x 4 verts, CCW from outside; flat normals
    const faces = [
        { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], c: [0, 0, s2] },
        { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], c: [0, 0, -s2] },
        { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], c: [s2, 0, 0] },
        { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], c: [-s2, 0, 0] },
        { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1], c: [0, s2, 0] },
        { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], c: [0, -s2, 0] },
    ];
    // {pos:[3], nrm:[3], uv:[2]}
    const verts = [];

    for (const f of faces) {
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

        for (const [cu, cv] of corners) {
            verts.push({
                pos: [f.c[0] + (f.u[0] * cu + f.v[0] * cv) * s2 + cx, f.c[1] + (f.u[1] * cu + f.v[1] * cv) * s2 + cy, f.c[2] + (f.u[2] * cu + f.v[2] * cv) * s2 + cz],
                nrm: f.n,
                uv: [(cu + 1) / 2, (cv + 1) / 2],
            });
        }
    }

    const indices = [];

    for (let f = 0; f < 6; f++) {
        const o = f * 4;

        indices.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }

    const newVtxBytes = verts.length * stride;
    // u16 (donor idxFmt must be 1)
    const newIndexBytes = indices.length * 2;

    if (newVtxBytes > bufSize) {
        throw new Error(`cube (${newVtxBytes}B) does not fit the old vertex buffer (${bufSize}B)`);
    }

    const lod0 = meshes;
    const idxStart = u32(lod0 + 0x20);
    const idxFmt = u32(lod0 + 0x28);

    if (idxFmt !== 1) {
        throw new Error(`donor index format ${idxFmt} != u16; tool writes u16`);
    }

    const idxBase = gpuOff + idxStart;
    // index buffer size unknown; assume the LOD0 buffer holds idxCount old indices; new must fit:
    const oldIdxCount = u32(lod0 + 0x2C);

    if (newIndexBytes > oldIdxCount * 2) {
        throw new Error('cube indices do not fit the old index buffer');
    }

    say(`  cube: ${verts.length} verts x ${stride}B = ${newVtxBytes}B (old buf ${bufSize}B); ${indices.length} idx = ${newIndexBytes}B (old ${oldIdxCount * 2}B @ pool 0x${idxStart.toString(16)})`);

    /**
     * Encode a texture coordinate as a binary16 bit pattern for format 0x1205.
     *
     * @param {number} x - Floating-point component.
     * @returns {number} Unsigned half-precision bits.
     */
    function f32ToF16(x) {
        const buf = Buffer.allocUnsafe(4);

        buf.writeFloatLE(x);
        const bits = buf.readUInt32LE(0);
        const sign = (bits >>> 16) & 0x80_00;
        let exp = (bits >>> 23) & 0xFF;
        const mant = bits & 0x7F_FF_FF;

        if (exp === 0xFF) {
            return sign | 0x7C_00 | (mant ? 0x2_00 : 0);
        }

        exp = exp - 127 + 15;

        if (exp >= 0x1F) {
            return sign | 0x7C_00;
        }

        if (exp <= 0) {
            if (exp < -10) {
                return sign;
            }

            const m = mant | 0x80_00_00;
            const shift = 14 - exp;
            const half = m >> shift;

            return sign | (half + ((m & ((1 << shift) - 1)) > (1 << (shift - 1)) ? 1 : 0));
        }

        return sign | (exp << 10) | ((mant >> 13) + ((mant & 0x1F_FF) > 0x10_00 ? 1 : 0));
    }

    // ---- write vertex data in place ----

    for (const [v, vt] of verts.entries()) {
        const row = Buffer.alloc(stride);

        for (const a of attrs) {
            const info = attrInfo(a);

            if (!info.comps) {
                say(`  warn: attr ${a.name} unknown layout, zeroing`);
                continue;
            }

            switch (a.name) {
                case '_p0': {
                    for (let c = 0; c < 3; c++) {
                        row.writeFloatLE(vt.pos[c], a.off + c * 4);
                    }

                    if (info.comps === 4) {
                        row.writeFloatLE(1, a.off + 12);
                    }

                    break;
                }
                case '_n0':
                case '_t0': {
                    const src = a.name === '_n0' ? vt.nrm : [1, 0, 0];

                    writeDirection(row, a.off, src, info.comps, info.bytes);

                    if (info.comps === 4 && info.bytes === 1) {
                        // tangent w / normal pad
                        row.writeInt8(127, a.off + 3);
                    }

                    break;
                }
                case '_u0': {
                    for (let c = 0; c < info.comps; c++) {
                        // Type 5 is binary16; the other supported layout is unsigned normalized 16-bit.
                        const bits = info.type === 5 ? f32ToF16(vt.uv[c]) : Math.round(vt.uv[c] * 65_535);

                        row.writeUInt16LE(bits, a.off + c * 2);
                    }

                    break;
                }
                case '_c0': {
                    for (let c = 0; c < info.comps; c++) {
                        row.writeUInt8(c === 3 ? 255 : 200, a.off + c);
                    }

                    break;
                }
                case '_i0':
                case '_w0': {
                    // Preserve the first vertex's valid skin palette and weights.
                    for (let c = 0; c < info.comps; c++) {
                        const srcOff = a.off + c * info.bytes;
                        const byte = firstSkin[srcOff];

                        row.writeUInt8(byte, a.off + c * info.bytes);
                    }

                    break;
                }

                default: {
                    say(`  warn: attr ${a.name} not handled, zeros`);
                }
            }
        }

        row.copy(b, vbase + v * stride);
    }

    // zero the rest of the old buffer (stale verts could confuse nothing, but be tidy within the buffer)
    b.fill(0, vbase + newVtxBytes, vbase + bufSize);
    putU32(fvtx + 0x50, verts.length);
    putU32(sizesT, newVtxBytes);

    // ---- write indices + point every LOD at the cube ----
    for (const [i, index] of indices.entries()) {
        b.writeUInt16LE(index, idxBase + i * 2);
    }

    for (let j = 0; j < nLOD; j++) {
        const mp = meshes + 0x38 * j;

        putU32(mp + 0x20, idxStart);
        // triangle list
        putU32(mp + 0x24, 3);
        // u16 indices
        putU32(mp + 0x28, 1);
        putU32(mp + 0x2C, indices.length);
        // first vertex
        putU32(mp + 0x30, 0);
    }

    /* no zero-fill past the new indices: the tail may belong to other shapes' data and
       stale bytes beyond idxCount are never read. */
    say(`  wrote ${verts.length} verts, ${indices.length} indices; ${nLOD} LODs -> cube`);
}

// ---- rename: model "<word>_<id>", file "<word>_<id>.<word>_<id>" ----
const modelName = `${word}_${idName}`;
const fileName = `${modelName}.${modelName}`;
const poolEnd = strAt + strPoolSize;
const at0 = (poolEnd + 1) & ~1;
/**
 * Measure a pool entry including its prefix, terminator and two-byte alignment.
 *
 * @param {string} s - Text to encode.
 * @returns {number} Required byte count.
 */
const room = (s) => (2 + Buffer.byteLength(s) + 1 + 1) & ~1;
let q = at0;

/**
 * Append a model name and update string-pool and relocation sizes.
 *
 * @param {string} s - New UTF-8 text.
 * @returns {number} Offset of the new length-prefixed entry.
 */
function appendString(s) {
    const start = q;

    if (q + room(s) > nextRegion || b.subarray(q, q + room(s)).some((c) => c !== 0)) {
        throw new Error(`no zero-filled string pool slack for ${s}`);
    }

    putU16(q, Buffer.byteLength(s));
    b.write(s, q + 2, 'utf8');
    b[q + 2 + Buffer.byteLength(s)] = 0;
    q += room(s);
    putU32(strAt + 0x10, u32(strAt + 0x10) + 1);
    putU32(0xD8, q - strAt);
    putU32(rlt + 0x1C, q);

    return start;
}

const place = { model: appendString(modelName), file: appendString(fileName) };
/**
 * Warn about a pointer outside the relocation set.
 *
 * @param {number} at - Byte offset from the beginning of the file.
 * @param {string} what - Field name for the diagnostic.
 */
const check = (at, what) => {
    if (!relocated.has(at)) {
        say(`  warn: ${what} @0x${at.toString(16)} is not a relocated slot`);
    }
};

check(fmdl + 8, 'FMDL name');
check(0x20, 'header file name');
/* The game looks up FmdbName in the model dictionary, not just FMDL.
   For one model the only branch distinguishes the key from the empty root
   by its first set bit, numbered from the end of the name, LSB first. */
const dict = u64(0x30);
const entry = dict + 0x18;

if (u16(0xDC) !== 1 || !dict || u32(dict + 4) !== 1
    || !relocated.has(entry + 8) || str(u64(entry + 8)) !== str(u64(fmdl + 8))) {
    throw new Error('expected a single-model dictionary matching FMDL');
}

const lastByte = b[place.model + 1 + u16(place.model)];

putU32(entry, 31 - Math.clz32(lastByte & -lastByte));
putU64(entry + 8, place.model);
putU64(fmdl + 8, place.model);
putU64(0x20, place.file);
putU32(0x10, place.file + 2);
say(`  renamed: model=${modelName} file=${fileName} (pool +${q - at0}B, ${u32(strAt + 0x10)} strings)`);

/* ---- texture-reference fix: repoint FMAT tex slots from one pool string to another ----
   (both names must already be in the pool: no growth, no RLT change; the slots must be
   relocated pointers, as the game's own rename_textures requires) */
const texFix = flag('fixtex', '');

if (texFix) {
    const eq = texFix.indexOf('=');

    if (eq < 1) {
        throw new Error('--fixtex wants from=to');
    }

    const fromTex = texFix.slice(0, eq);
    const toTex = texFix.slice(eq + 1);
    let toAt = -1;

    {
        let p = strAt + 0x14;
        const cnt = u32(strAt + 0x10);

        for (let i = 0; i < cnt; i++) {
            const n = u16(p);

            if (p + 2 + n <= len && b.subarray(p + 2, p + 2 + n).toString('utf8') === toTex) {
                toAt = p;
                break;
            }

            p += 2 + n + 1;
            p = (p + 1) & ~1;
        }
    }

    if (toAt < 0) {
        throw new Error(`fixtex: no string "${toTex}" in the pool`);
    }

    const mats = u64(fmdl + 0x38);
    let fixed = 0;

    for (let i = 0; i < nMats; i++) {
        const m = mats + 0xB0 * i;
        const arr = u64(m + 0x20);
        const count = b[m + 0xA2];

        for (let k = 0; k < count; k++) {
            const slot = arr + 8 * k;
            const p = u64(slot);
            const n = u16(p);

            if (p + 2 + n > len || b.subarray(p + 2, p + 2 + n).toString('utf8') !== fromTex) {
                continue;
            }

            if (!relocated.has(slot)) {
                say(`  warn: fixtex slot 0x${slot.toString(16)} is not a relocated pointer`);
            }

            putU64(slot, toAt);
            fixed++;
        }
    }

    if (!fixed) {
        throw new Error(`fixtex: no material names "${fromTex}"`);
    }

    say(`  fixtex: ${fixed} slot(s) "${fromTex}" -> "${toTex}" @0x${toAt.toString(16)}`);
}

// ---- output ----
const result = margit
    ? (await import('./margit-bfres.mjs')).convert(b, margit, outfile, modelName, appendString, relocated, has('body'))
    : b;
const outName = outfile.endsWith('.zs') ? zstdCompressSync(result) : result;

writeFileSync(outfile, outName);
say(`wrote ${outfile} (${outName.length} bytes${outfile.endsWith('.zs') ? ', zstd frame' : ''})`);
