/* Margit.glb (FLVER2 export) -> Stalfos BFRES v10. All pointer slots are
   inherited; only arrays containing scalars and GPU data need new space. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Round an offset up to a storage boundary.
 *
 * @param {number} n - Original offset.
 * @param {number} a - Alignment in bytes.
 * @returns {number} Aligned offset.
 */
const align = (n, a) => Math.ceil(n / a) * a;

/* Pixel rectangles per glTF base-color texture, in the two 2048² atlases.
   Keep all 26 meshes and their indices, batched by the donor's two shaders. */
const tiles = {
    Solid: {
        4: [0, 0, 1_024, 1_024], 6: [0, 1_024, 1_024, 1_024],
        14: [1_536, 0, 256, 256], 15: [1_024, 0, 512, 2_048],
    },
    Cloth: {
        0: [0, 0, 1_536, 1_536], 2: [0, 1_536, 512, 512], 8: [512, 1_536, 512, 512],
        10: [1_536, 0, 512, 1_024], 12: [1_536, 1_024, 512, 1_024],
    },
};

/**
 * Read one branch bit starting from the final key byte.
 *
 * @param {string} key - ASCII dictionary key.
 * @param {number} i - Bit index from the least significant end.
 * @returns {number} Zero or one.
 */
const bit = (key, i) => (key.charCodeAt(key.length - 1 - (i >>> 3)) >>> (i & 7)) & 1;

/**
 * Write a Patricia dictionary and verify each key resolves to its own node.
 * Node zero holds the empty key. Non-increasing links terminate a lookup.
 *
 * @param {Buffer} b - Destination resource.
 * @param {number} at - Dictionary offset.
 * @param {number[]} pointers - Pool offsets in dictionary order.
 */
function dictionary(b, at, pointers) {
    const keys = ['', ...pointers.map((p) => b.toString('ascii', p + 2, p + 2 + b.readUInt16LE(p)))];
    const nodes = [{ test: -1, next: [0, 0] }];

    /**
     * Traverse the dictionary until a terminal link or insertion limit.
     *
     * @param {string} key - Lookup key.
     * @param {number} limit - First test bit not to follow.
     * @returns {object} Parent node, branch side and child node.
     */
    function search(key, limit = Infinity) {
        let parent = 0;
        let side = 0;
        let child = nodes[0].next[0];

        while (nodes[parent].test < nodes[child].test && nodes[child].test < limit) {
            parent = child;
            side = bit(key, nodes[parent].test);
            child = nodes[parent].next[side];
        }

        return { parent, side, child };
    }

    for (let i = 1; i < keys.length; i++) {
        const key = keys[i];
        const other = keys[search(key).child];

        if (key === other) {
            throw new Error(`duplicate BFRES key ${key}`);
        }

        let test = 0;

        while (bit(key, test) === bit(other, test)) {
            test++;
        }

        const { parent, side, child } = search(key, test);
        const next = [child, child];

        next[bit(key, test)] = i;
        nodes.push({ test, next });
        nodes[parent].next[side] = i;
    }

    b.writeUInt32LE(pointers.length, at + 4);

    for (const [i, { test, next }] of nodes.entries()) {
        if (search(keys[i]).child !== i) {
            throw new Error(`unreachable BFRES key ${keys[i]}`);
        }

        const node = at + 8 + 16 * i;

        b.writeInt32LE(test, node);
        b.writeUInt16LE(next[0], node + 4);
        b.writeUInt16LE(next[1], node + 6);

        if (i) {
            b.writeBigUInt64LE(BigInt(pointers[i - 1]), node + 8);
        }
    }
}

/**
 * Read a GLB and verify its joint order and mesh count.
 *
 * @param {string} file - Source GLB path.
 * @returns {object} Parsed document, skin and accessor and image readers.
 */
function load(file) {
    const glb = readFileSync(file);

    if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) {
        throw new Error('expected GLB 2');
    }

    const end = 20 + glb.readUInt32LE(12);
    const g = JSON.parse(glb.toString('utf8', 20, end));
    const bin = glb.subarray(end + 8);
    const skin = g.skins[0];

    if (skin.joints.length !== 151 || !skin.joints.every((j, i) => j === i + 1) || g.meshes.length !== 26) {
        throw new Error('expected the c2130 Margit extraction');
    }

    /**
     * Map a tightly packed accessor into the embedded binary chunk.
     *
     * @param {number} index - Accessor index.
     * @param {string} type - Expected glTF element shape.
     * @param {boolean} integer - Require unsigned shorts instead of floats.
     * @returns {Uint16Array|Float32Array} View of the component data.
     */
    function data(index, type, integer = false) {
        const a = g.accessors[index];
        const v = g.bufferViews[a.bufferView];

        if (a.type !== type || a.componentType !== (integer ? 5_123 : 5_126) || v.byteStride || a.sparse) {
            throw new Error(`unsupported accessor ${index}`);
        }

        const T = integer ? Uint16Array : Float32Array;
        const width = { VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16, SCALAR: 1 }[type];

        return new T(bin.buffer, bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0), a.count * width);
    }

    /**
     * Locate an embedded texture without copying the image.
     *
     * @param {number|undefined} index - Optional texture index.
     * @returns {number[]|null} File offset and byte length, or null if unspecified.
     */
    function image(index) {
        if (index === undefined) {
            return null;
        }

        const v = g.bufferViews[g.images[g.textures[index].source].bufferView];

        return [end + 8 + (v.byteOffset ?? 0), v.byteLength];
    }

    return { g, skin, data, image };
}

/**
 * Write bone transforms and palette indices, converting glTF column-major 4x4 inverse binds to row-major 3x4.
 *
 * @param {Buffer} b - Destination resource.
 * @param {number} fskl - Skeleton record offset.
 * @param {number} palette - Palette storage offset.
 * @param {number} inverse - Inverse-bind storage offset.
 * @param {object} source - Parsed GLB and accessor readers.
 * @param {number[]} names - Joint-name offsets in skin order.
 */
function skeleton(b, fskl, palette, inverse, source, names) {
    const { g, skin, data } = source;
    const bones = Number(b.readBigUInt64LE(fskl + 16));
    // identity Root plus GLB joints
    const pointers = [Number(b.readBigUInt64LE(bones)), ...names];
    const parents = new Uint16Array(skin.joints.length + 1);
    const matrices = data(skin.inverseBindMatrices, 'MAT4');

    for (const i of skin.joints) {
        const node = g.nodes[i];
        const m = node.matrix;

        for (const child of node.children ?? []) {
            parents[child] = i;
        }

        const q = bones + 88 * i;

        b.writeBigUInt64LE(BigInt(names[i - 1]), q);
        b.writeUInt16LE(parents[i], q + 0x22);
        b.writeUInt16LE(i - 1, q + 0x24);
        b.writeUInt16LE(0xFF_FF, q + 0x26);
        // visible, XYZ Euler, unit scale
        b.writeUInt32LE(0x03_00_10_01, q + 0x2C);
        const y = Math.atan2(-m[2], Math.hypot(m[0], m[1]));
        const singular = Math.hypot(m[0], m[1]) < 1e-5;
        const x = singular ? Math.atan2(-m[9], m[5]) : Math.atan2(m[6], m[10]);
        const z = singular ? 0 : Math.atan2(m[1], m[0]);

        for (const [k, v] of [1, 1, 1, x, y, z, 1, m[12], m[13], m[14]].entries()) {
            b.writeFloatLE(v, q + 0x30 + 4 * k);
        }

        b.writeUInt16LE(i, palette + 2 * (i - 1));

        for (let k = 0; k < 12; k++) {
            b.writeFloatLE(matrices[(i - 1) * 16 + (k % 4) * 4 + (k >> 2)], inverse + (i - 1) * 48 + k * 4);
        }
    }

    b.writeBigUInt64LE(BigInt(palette), fskl + 0x18);
    b.writeBigUInt64LE(BigInt(inverse), fskl + 0x20);
    b.writeUInt16LE(skin.joints.length, fskl + 0x3A);
    b.writeUInt16LE(0, fskl + 0x3C);
    dictionary(b, Number(b.readBigUInt64LE(fskl + 8)), pointers);
}

/**
 * Pack three signed normalized components and a two-bit fourth channel.
 *
 * @param {Float32Array} v - Source vector components.
 * @param {number} i - First component index.
 * @param {number} w - Fourth-channel value.
 * @returns {number} Unsigned packed word.
 */
function packed(v, i, w) {
    return ((Math.round(v[i] * 511) & 1_023) | ((Math.round(v[i + 1] * 511) & 1_023) << 10)
        | ((Math.round(v[i + 2] * 511) & 1_023) << 20) | ((w & 3) << 30)) >>> 0;
}

/**
 * Interleave skinned vertices and rebase indices into the material batch.
 *
 * @param {Buffer} b - Destination resource.
 * @param {object} source - GLB accessor readers.
 * @param {object} part - Mesh primitive and attribute indices.
 * @param {number} vertices - Vertex destination offset.
 * @param {number} indices - Index destination offset.
 * @param {number} base - Vertices already present in this batch.
 * @param {number[]} box - Atlas rectangle in pixels.
 */
function geometry(b, source, part, vertices, indices, base, box) {
    const { data } = source;
    const a = part.attributes;
    const pos = data(a.POSITION, 'VEC3');
    const normal = data(a.NORMAL, 'VEC3');
    const uv = data(a.TEXCOORD_0, 'VEC2');
    const tangent = a.TANGENT === undefined ? null : data(a.TANGENT, 'VEC4');
    const joints = data(a.JOINTS_0, 'VEC4', true);
    const weights = data(a.WEIGHTS_0, 'VEC4');

    for (let i = 0; i < pos.length / 3; i++) {
        const v = vertices + i * 32;

        for (let k = 0; k < 3; k++) {
            b.writeFloatLE(pos[3 * i + k], v + k * 4);
        }

        b.writeUInt32LE(packed(normal, i * 3, 1), v + 12);
        b.writeUInt32LE(tangent ? packed(tangent, i * 4, tangent[i * 4 + 3]) : 0x40_00_01_FF, v + 16);

        for (let k = 0; k < 2; k++) {
            const t = Math.min(1, Math.max(0, uv[2 * i + k]));
            const pixel = box[k] + 0.5 + t * (box[k + 2] - 1);

            b.writeUInt16LE(Math.round(pixel * 65_535 / 2_048), v + 20 + 2 * k);
        }

        let sum = 0;
        let largest = 0;

        for (let k = 0; k < 4; k++) {
            b[v + 24 + k] = joints[4 * i + k];
            const w = Math.round(weights[4 * i + k] * 255);

            b[v + 28 + k] = w;

            if (w > b[v + 28 + largest]) {
                largest = k;
            }

            sum += w;
        }

        b[v + 28 + largest] += 255 - sum;
    }

    const faces = data(part.indices, 'SCALAR', true);

    for (const [k, face] of faces.entries()) {
        b.writeUInt16LE(base + face, indices + k * 2);
    }
}

/**
 * Rebuild the donor skeleton and material batches with the supplied GLB data.
 *
 * @param {Buffer} donor - Uncompressed donor resource.
 * @param {string} glb - Input GLB path.
 * @param {string} outfile - Output path used to locate texture products.
 * @param {string} name - Replacement model name.
 * @param {(text: string) => number} appendString - String-pool allocator.
 * @param {Set<number>} relocated - Relocated pointer slots.
 * @param {boolean} bodyOnly - Omit non-body meshes when requested.
 * @returns {Buffer} Converted, uncompressed resource.
 */
export function convert(donor, glb, outfile, name, appendString, relocated, bodyOnly) {
    const source = load(glb);
    const { g, skin } = source;
    /**
     * Resolve an existing donor pointer.
     *
     * @param {number} x - Byte offset from the beginning of the file.
     * @returns {number} Referenced file offset.
     */
    const ptr = (x) => Number(donor.readBigUInt64LE(x));
    const model = ptr(40);
    const fskl = ptr(model + 24);
    const shapes = ptr(model + 40);
    const mats = ptr(model + 56);
    const pool = ptr(176);
    const gpu = ptr(pool + 8);
    const tail = ptr(168);
    const rlt = donor.readUInt32LE(24);

    if (donor.readUInt16LE(fskl + 56) !== 152 || donor.readUInt16LE(model + 106) !== 7
        || donor.readUInt32LE(rlt + 8) !== 6 || gpu + donor.readUInt32LE(pool + 4) !== tail) {
        throw new Error('expected Stalfos BFRES v10 with six relocation sections');
    }

    const groups = [{ material: 1, texture: 'Solid', parts: [] }, { material: 2, texture: 'Cloth', parts: [] }];
    const plan = { Solid: [], Cloth: [] };
    const boxes = [];

    for (const [i, m] of g.materials.entries()) {
        const tex = m.pbrMetallicRoughness.baseColorTexture.index;
        const layer = m.alphaMode === 'MASK' ? 'Cloth' : 'Solid';
        const box = tiles[layer][tex];

        if (!box) {
            throw new Error(`no atlas tile for ${m.name}`);
        }

        boxes[i] = box;

        if (!plan[layer].some((t) => t.box === box)) {
            plan[layer].push({ box, color: source.image(tex), normal: source.image(m.normalTexture?.index) });
        }
    }

    for (const [i, mesh] of g.meshes.entries()) {
        if (bodyOnly && i !== 17) {
            continue;
        }

        for (const part of mesh.primitives) {
            const cutout = g.materials[part.material].alphaMode === 'MASK';

            groups[cutout ? 1 : 0].parts.push(part);
        }
    }

    if (bodyOnly) {
        groups.pop();
    }

    let indexBytes = 0;
    let vertexBytes = 0;

    for (const group of groups) {
        if (!group.parts.length) {
            throw new Error(`empty shape ${group.texture}`);
        }

        group.index = indexBytes;
        group.vertex = vertexBytes;
        group.nv = group.parts.reduce((n, p) => n + g.accessors[p.attributes.POSITION].count, 0);
        group.ni = group.parts.reduce((n, p) => n + g.accessors[p.indices].count, 0);

        if (group.nv > 65_536) {
            throw new Error('shape exceeds u16 vertex range');
        }

        indexBytes += align(group.ni * 2, 256);
        vertexBytes += align(group.nv * 32, 256);
    }

    // Section 0 grows past _STR into a new scalar-only skin and bounds region.
    const palette = gpu;
    const inverse = align(palette + 2 * skin.joints.length, 16);
    const spheres = inverse + skin.joints.length * 48;
    const start = align(spheres + skin.joints.length * 16, 4_096);
    const stop = align(start + indexBytes + vertexBytes, 4_096);
    const shift = stop - tail;
    const table = rlt + shift;
    const b = Buffer.alloc(donor.length + shift);

    mkdirSync(dirname(outfile), { recursive: true });
    execFileSync('python', [join(import.meta.dirname, 'margit-atlas.py'), glb, join(dirname(outfile), name)], {
        input: JSON.stringify(plan),
    });
    const strings = new Map();

    for (const { material, texture } of groups) {
        const first = ptr(mats + 176 * material + 32);

        for (const [i, suffix] of [texture, `${texture}N`, 'Rough', 'AO'].entries()) {
            const slot = first + 8 * i;

            if (!relocated.has(slot)) {
                throw new Error('missing material relocation');
            }

            if (!strings.has(suffix)) {
                strings.set(suffix, appendString(`${name}_${suffix}`));
            }

            donor.writeBigUInt64LE(BigInt(strings.get(suffix)), slot);
        }
    }

    // Append the joint names before copying the header and string pool.
    const names = skin.joints.map((i) => appendString(g.nodes[i].name));

    donor.copy(b, 0, 0, gpu);
    skeleton(b, fskl, palette, inverse, source, names);
    donor.copy(b, stop, tail);
    /**
     * Write a 32-bit resource field.
     *
     * @param {number} x - Byte offset from the beginning of the file.
     * @param {number} n - Unsigned field value.
     * @returns {number} Offset immediately after the field.
     */
    const write = (x, n) => b.writeUInt32LE(n, x);
    /**
     * Write a 64-bit resource pointer.
     *
     * @param {number} x - Byte offset from the beginning of the file.
     * @param {number} n - Referenced file offset.
     * @returns {number} Offset immediately after the field.
     */
    const point = (x, n) => b.writeBigUInt64LE(BigInt(n), x);

    write(24, table);
    write(28, b.length);
    write(table + 4, table);
    point(ptr(208) - 12, table - (ptr(208) - 20));
    write(pool + 4, stop - start);
    point(pool + 8, start);
    /**
     * Locate a relocation section record.
     * Section four points to the memory-pool object after the GPU region.
     *
     * @param {number} k - Section index.
     * @returns {number} File offset of the record.
     */
    const section = (k) => table + 16 + 24 * k;

    write(section(0) + 12, start);
    write(section(1) + 8, start);
    write(section(1) + 12, indexBytes);
    write(section(2) + 8, start + indexBytes);
    write(section(2) + 12, stop - start - indexBytes);

    for (let k = 3; k < 6; k++) {
        write(section(k) + 8, b.readUInt32LE(section(k) + 8) + shift);
    }

    point(168, stop);

    for (let i = 0; i < 7; i++) {
        const shape = shapes + i * 96;

        point(ptr(shape + 16) + 24, stop);

        for (let l = 0; l < 4; l++) {
            point(ptr(shape + 24) + l * 56 + 8, stop);
        }
    }

    b.writeUInt16LE(groups.length, model + 104);
    b.writeUInt16LE(groups.length, model + 106);
    dictionary(b, ptr(model + 48), groups.map((_, i) => ptr(shapes + 96 * i + 8)));
    // four influences, 32-byte stride
    const template = ptr(shapes + 2 * 96 + 16);

    for (let j = 0; j < skin.joints.length; j++) {
        b.writeFloatLE(10, spheres + j * 16 + 12);
    }

    for (const [i, { parts, material, vertex, index, nv, ni }] of groups.entries()) {
        const shape = shapes + i * 96;
        const fv = ptr(shape + 16);

        b.writeUInt16LE(material, shape + 0x52);
        point(shape + 32, palette);
        point(shape + 64, spheres);
        b.writeUInt16LE(skin.joints.length, shape + 0x58);
        b[fv + 0x54] = 4;
        b[shape + 0x5A] = 4;
        point(fv + 8, ptr(template + 8));
        point(fv + 16, ptr(template + 16));
        b[fv + 0x4C] = 6;
        write(ptr(fv + 48), nv * 32);
        write(ptr(fv + 56), 32);
        write(fv + 72, indexBytes + vertex);
        write(fv + 80, nv);

        for (let l = 0; l < 4; l++) {
            const mesh = ptr(shape + 24) + 56 * l;

            write(mesh + 32, index);
            write(mesh + 44, ni);
            write(mesh + 48, 0);
            write(ptr(mesh) + 4, ni);
            write(ptr(mesh + 24), ni * 2);

            for (let k = 0; k < 2; k++) {
                const box = ptr(shape + 56) + (l * 2 + k) * 24;

                for (const [a, v] of [0, 1.6, 0, 2.1, 2, 5.3].entries()) {
                    b.writeFloatLE(v, box + a * 4);
                }
            }
        }

        let base = 0;
        let at = start + index;

        for (const p of parts) {
            geometry(b, source, p, start + indexBytes + vertex + base * 32, at, base, boxes[p.material]);
            base += g.accessors[p.attributes.POSITION].count;
            at += g.accessors[p.indices].count * 2;
        }

        console.log(`shape ${i}: ${parts.length} mesh(es), ${nv} verts, ${ni / 3} triangles`);
    }

    return b;
}
