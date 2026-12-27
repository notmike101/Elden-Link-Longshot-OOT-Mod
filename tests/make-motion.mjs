// A made-up, single-joint translation for checking the local animation converter.
import { writeFileSync } from 'node:fs';

const json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Root' }],
    buffers: [{ byteLength: 32 }],
    bufferViews: [{ buffer: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 }],
    accessors: [{ bufferView: 0, componentType: 5_126, count: 2, type: 'SCALAR', min: [0], max: [1] },
        { bufferView: 1, componentType: 5_126, count: 2, type: 'VEC3' }],
    animations: [{
        name: 'Rise', channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
        samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }],
    }],
});
const data = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
/**
 * Pack unsigned 32-bit words into the fixture buffer.
 *
 * @param {...number} values - Values in file order.
 * @returns {Buffer} Contiguous bytes of the typed array.
 */
const ints = (...values) => Buffer.from(new Uint32Array(values).buffer);

writeFileSync(process.argv[2], Buffer.concat([
    ints(0x46_54_6C_67, 2, 60 + data.length, data.length, 0x4E_4F_53_4A), data,
    ints(32, 0x00_4E_49_42), Buffer.from(new Float32Array([0, 1, 0, 0, 0, 0, 0.25, 0]).buffer),
]), { flag: 'wx' });
