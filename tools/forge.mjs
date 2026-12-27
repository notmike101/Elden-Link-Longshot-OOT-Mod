/** Generate only original geometry and instrumental cues. No game files are inputs. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const out = process.argv[2] ? pathToFileURL(`${process.argv[2]}/`) : new URL('../encounter/art/', import.meta.url);

mkdirSync(out, { recursive: true });
/**
 * Write a generated resource to the selected output directory.
 *
 * @param {string} name - Relative file name.
 * @param {Buffer} b - Complete resource bytes.
 */
const save = (name, b) => {
    writeFileSync(new URL(name, out), b);
};

/**
 * Encode a little-endian four-byte header field.
 *
 * @param {number} n - Unsigned integer.
 * @returns {Buffer} Encoded word.
 */
function word(n) {
    const b = Buffer.alloc(4);

    b.writeUInt32LE(n);

    return b;
}

const palette = [[1, 0.58, 0.08, 1], [1, 0.96, 0.65, 1], [0.78, 0.27, 0.035, 1], [1, 0.82, 0.32, 1]];

/**
 * Sweep octagonal sections into a palette-coloured GLB mesh.
 *
 * @param {string} name - Output name without extension.
 * @param {Array<[number[][],number?,number?,number?,number?]>} parts - Section profiles with optional angle, offsets and palette index.
 */
function forge(name, parts) {
    const faces = palette.map(() => []);

    // Sections are height, half-width and half-depth. Rotate around an offset pivot.
    for (const [sections, angle = 0, x = 0, y = 0, color = 0] of parts) {
        const rings = sections.map(([h, r, d = r]) => Array.from({ length: 8 }, (_, i) => {
            const a = i * Math.PI / 4;
            const u = r * Math.cos(a);

            return [x + u * Math.cos(angle) - h * Math.sin(angle), y + h * Math.cos(angle) + u * Math.sin(angle), d * Math.sin(a)];
        }));

        for (let k = 1; k < rings.length; k++) {
            for (let i = 0; i < 8; i++) {
                const j = (i + 1) % 8;
                const a = rings[k - 1];
                const b = rings[k];

                faces[color === 0 ? [0, 1, 3, 2][i % 4] : color].push(...a[i], ...b[i], ...a[j], ...a[j], ...b[i], ...b[j]);
            }
        }
    }

    const binary = [];
    const accessors = [];
    const bufferViews = [];
    const primitives = [];
    let byteLength = 0;

    for (const [material, positions] of faces.entries()) {
        if (!positions.length) {
            continue;
        }

        const b = Buffer.from(new Float32Array(positions).buffer);
        /**
         * Reduce vertex positions independently along each axis.
         *
         * @param {(...values: number[]) => number} fn - Minimum or maximum reducer.
         * @returns {number[]} Three coordinate bounds in XYZ order.
         */
        const bounds = (fn) => [0, 1, 2].map((c) => fn(...positions.filter((_, i) => i % 3 === c)));

        primitives.push({ attributes: { POSITION: accessors.length }, material });
        accessors.push({ bufferView: bufferViews.length, componentType: 5_126, type: 'VEC3', count: positions.length / 3, min: bounds(Math.min), max: bounds(Math.max) });
        bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: b.length });
        binary.push(b);
        byteLength += b.length;
    }

    const doc = {
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives }],
        materials: palette.map((baseColorFactor) => ({ doubleSided: true, pbrMetallicRoughness: { baseColorFactor } })),
        buffers: [{ byteLength }], bufferViews, accessors,
    };
    let json = JSON.stringify(doc);

    json += ' '.repeat((-json.length) & 3);
    save(`${name}.glb`, Buffer.concat([Buffer.from('glTF'), word(2), word(28 + json.length + byteLength),
        word(json.length), Buffer.from(`JSON${json}`), word(byteLength), Buffer.from('BIN\0'), ...binary]));
}

const grip = [[-0.35, 0], [-0.31, 0.065], [-0.26, 0.035], [0, 0.042], [0.03, 0]];
const guard = [[[-0.32, 0], [-0.22, 0.055], [0, 0.085], [0.22, 0.055], [0.32, 0]], Math.PI / 2];

forge('sword', [[grip], guard, [[[0, 0], [0.06, 0.12, 0.05], [0.22, 0.095, 0.04], [1.21, 0.062, 0.025], [1.52, 0]]],
    ...[-1, 1].map((s) => [[[0, 0], [0.09, 0.035], [0.43, 0]], s * 0.27, s * 0.19, 0, 1])]);
forge('dart', [[grip], guard, [[[0, 0], [0.22, 0.14, 0.055], [0.78, 0]]]]);
forge('maul', [[[[-0.24, 0], [-0.19, 0.08], [0, 0.05], [1.35, 0.048], [1.65, 0]]],
    [[[-0.61, 0], [-0.58, 0.3], [-0.46, 0.32], [-0.39, 0.23], [0.39, 0.23], [0.46, 0.32], [0.58, 0.3], [0.61, 0]], Math.PI / 2, 0, 1.29],
    ...[-1, 1].map((s) => [[[-0.05, 0], [-0.04, 0.33], [0.04, 0.33], [0.05, 0]], Math.PI / 2, s * 0.46, 1.29, 1])]);
forge('beacon', [[[[0, 0], [0.38, 0.088], [0.64, 0]]], [[[0.65, 0], [0.74, 0.065], [0.88, 0]], 0, 0, 0, 1]]);

/**
 * Render a sequence of decaying notes to a mono PCM file.
 *
 * @param {string} name - Output name without extension.
 * @param {number} duration - Total time in seconds.
 * @param {number[][]} notes - Each note’s onset, frequency, level and decay rate.
 */
function sound(name, duration, notes) {
    const rate = 32_000;
    const n = Math.ceil(rate * duration);
    const pcm = Buffer.alloc(n * 2);

    for (let i = 0; i < n; i++) {
        let v = 0;

        for (const [start, f, level, decay] of notes) {
            const t = i / rate - start;
            const w = 2 * Math.PI * t * f;

            if (t > 0) {
                v += level * Math.min(1, t * 150) * Math.exp(-t * decay) * (Math.sin(w) + 0.35 * Math.sin(w * 2.01) + 0.17 * Math.sin(w * 4.18));
            }
        }

        pcm.writeInt16LE(Math.round(27_000 * Math.tanh(v) * Math.min(1, (n - i) / 900)), i * 2);
    }

    save(`${name}.wav`, Buffer.concat([Buffer.from('RIFF'), word(36 + pcm.length), Buffer.from('WAVEfmt '), word(16), word(65_537), word(rate), word(rate * 2), word(1_048_578), Buffer.from('data'), word(pcm.length), pcm]));
}

sound('signal', 0.62, [[0, 880, 0.28, 8], [0.07, 1_320, 0.21, 7]]);
sound('summon', 2.4, [[0, 146.83, 0.46, 1.6], [0.24, 220, 0.26, 1.8], [0.61, 311.13, 0.23, 1.9], [1.03, 440, 0.22, 2.4]]);
sound('break', 2.2, [[0, 82.41, 0.6, 2], [0, 110, 0.35, 2], [0.15, 466.16, 0.23, 2], [0.32, 440, 0.27, 2]]);
sound('clear', 3, [[0, 146.83, 0.38, 1.5], [0.22, 220, 0.33, 1.5], [0.52, 293.66, 0.27, 1.5], [0.84, 369.99, 0.28, 1.5], [1.19, 587.33, 0.2, 1.5]]);
