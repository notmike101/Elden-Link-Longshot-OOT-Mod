// A two-bone, textured calibration wand with a hinged upper section.
import { writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

/**
 * Encode a four-byte unsigned length or checksum.
 *
 * @param {number} n - Integer to write.
 * @param {boolean} be - Use PNG byte order instead of GLB byte order.
 * @returns {Buffer} Encoded word.
 */
const int = (n, be = false) => {
    const b = Buffer.alloc(4);

    if (be) {
        b.writeUInt32BE(n);
    } else {
        b.writeUInt32LE(n);
    }

    return b;
};

/**
 * Wrap a PNG payload with its length, tag and checksum.
 *
 * @param {string} name - Four-character PNG tag.
 * @param {Buffer} data - Unframed chunk bytes.
 * @returns {Buffer} Complete PNG chunk.
 */
function chunk(name, data) {
    const contents = Buffer.concat([Buffer.from(name), data]);

    return Buffer.concat([int(data.length, true), contents, int(crc32(contents), true)]);
}

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([int(2, true), int(2, true), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 146, 30, 255, 230, 83, 0, 18, 116, 159, 15, 223, 201]))),
    chunk('IEND', Buffer.alloc(0))]);
const bin = [];
const bufferViews = [];
const accessors = [];
let offset = 0;

/**
 * Append a four-byte-aligned GLB buffer view.
 *
 * @param {Buffer} b - Payload before padding.
 * @returns {number} Index of the new view.
 */
function view(b) {
    const i = bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: b.length }) - 1;
    const pad = Buffer.alloc((-b.length) & 3);

    bin.push(b, pad);
    offset += b.length + pad.length;

    return i;
}

/**
 * Append a typed accessor to the calibration rig.
 *
 * @param {number[]} arr - Flattened component values.
 * @param {string} type - glTF accessor type.
 * @param {number} size - Components per element.
 * @param {object} extra - Additional metadata such as bounds.
 * @param {boolean} short - Store unsigned shorts rather than floats.
 * @returns {number} Index of the new accessor.
 */
function acc(arr, type, size, extra = {}, short = false) {
    const data = short ? new Uint16Array(arr) : new Float32Array(arr);

    return accessors.push({ bufferView: view(Buffer.from(data.buffer)), componentType: short ? 5_123 : 5_126, count: arr.length / size, type, ...extra }) - 1;
}

const xyz = [];
const uv = [];
const joints = [];
const weights = [];
const indices = [0, 1, 2, 0, 2, 3];

for (let i = 0; i <= 8; i++) {
    const w = i === 8 ? 0.04 : 0.19;

    for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        xyz.push(x * w, i / 4, z * w);
        uv.push((x > 0 ? 0.75 : 0.25), i / 8);
        joints.push(0, 1, 0, 0);
        const t = Math.max(0, Math.min(1, (i - 3) / 2));

        weights.push(1 - t, t, 0, 0);
    }

    for (let k = 0; i && k < 4; k++) {
        const a = 4 * (i - 1) + k;
        const b = 4 * (i - 1) + (k + 1) % 4;

        indices.push(a, a + 4, b, b, a + 4, b + 4);
    }
}

indices.push(32, 34, 33, 32, 35, 34);
/**
 * Build a vertical translation matrix.
 *
 * @param {number} y - Vertical displacement.
 * @returns {number[]} Column-major transform.
 */
const mat = (y) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1];
const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 2] }],
    nodes: [{ name: 'Foot', children: [1] }, { name: 'Pivot', translation: [0, 1, 0] }, { mesh: 0, skin: 0, name: 'Wand' }],
    skins: [{ joints: [0, 1], skeleton: 0, inverseBindMatrices: acc([...mat(0), ...mat(-1)], 'MAT4', 16) }],
    meshes: [{
        primitives: [{
            attributes: {
                POSITION: acc(xyz, 'VEC3', 3, { min: [-0.19, 0, -0.19], max: [0.19, 2, 0.19] }),
                TEXCOORD_0: acc(uv, 'VEC2', 2), JOINTS_0: acc(joints, 'VEC4', 4, {}, true), WEIGHTS_0: acc(weights, 'VEC4', 4),
            },
            material: 0, indices: acc(indices, 'SCALAR', 1, {}, true),
        }],
    }],
    images: [{ bufferView: view(png), mimeType: 'image/png' }], textures: [{ source: 0 }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    animations: [{
        name: 'Bend', channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }], samplers: [{
            input: acc([0, 0.25, 0.5, 0.75, 1], 'SCALAR', 1, { min: [0], max: [1] }),
            output: acc([0, 1, 0, -1, 0].flatMap((a) => [0, 0, Math.sin(a * 0.6), Math.cos(a * 0.6)]), 'VEC4', 4),
        }],
    }],
    accessors, bufferViews, buffers: [{ byteLength: offset }],
};
const json = JSON.stringify(doc);
const data = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));

writeFileSync(process.argv[2], Buffer.concat([int(0x46_54_6C_67), int(2), int(28 + data.length + offset), int(data.length), int(0x4E_4F_53_4A), data, int(offset), int(0x00_4E_49_42), ...bin]), { flag: 'wx' });
