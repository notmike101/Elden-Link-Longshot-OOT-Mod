/* node tools/visuals/build.mjs --authorized --assets ROOT --output ABSOLUTE_STAGE
 * ROOT/overlay contains authorized runtime files, not game archives or raw models.
 * Add --runtime to verify and stage combat resources alongside the visuals. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { combat } from './runtime.mjs';

const model = 'M2611da7a_Margit';
const weapons = ['Dagger', 'Sword', 'Hammer'].map((suffix) => model + suffix);
const files = [
    ...weapons.map((name) => `art/${name}.glb`),
    ...[model, ...weapons].map((name) => `romfs/Model/${name}.${name}.bfres.zs`),
    ...weapons.flatMap((name) => ['AO', 'Gold', 'Normal', 'Rough'].map((key) => `romfs/Model/${name}_${key}.png`)),
    ...['AO', 'Cloth', 'ClothN', 'Rough', 'Solid', 'SolidN'].map((key) => `romfs/Tex/${model}_${key}.bntx.zs`),
];

/**
 * Require a GLB with one embedded binary chunk and no external resources.
 *
 * @param {Buffer} data - Candidate mesh.
 * @returns {boolean} Whether all resources stay inside this GLB.
 */
function embedded(data) {
    const end = 20 + data.readUInt32LE(12);

    if (data.toString('latin1', 0, 4) !== 'glTF' || data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length
        || data.toString('latin1', 16, 20) !== 'JSON' || end % 4 || end + 8 >= data.length
        || data.toString('latin1', end + 4, end + 8) !== 'BIN\0' || data.readUInt32LE(end) !== data.length - end - 8) {
        return false;
    }

    const doc = JSON.parse(data.toString('utf8', 20, end));
    const padding = data.readUInt32LE(end) - doc.buffers?.[0]?.byteLength;

    return doc.asset?.version === '2.0' && doc.meshes?.some((mesh) => mesh.primitives?.length)
        && doc.buffers?.length === 1 && padding >= 0 && padding <= 3 && !('uri' in doc.buffers[0])
        && (doc.images ?? []).every((image) => !('uri' in image) && doc.bufferViews?.[image.bufferView]);
}

/**
 * Check PNG chunk boundaries and checksums before handing a texture to the builder.
 *
 * @param {Buffer} data - Candidate texture.
 * @returns {boolean} Whether the PNG has an intact header, image data and terminator.
 */
function png(data) {
    if (data.toString('hex', 0, 8) !== '89504e470d0a1a0a' || data.toString('ascii', 12, 16) !== 'IHDR') {
        return false;
    }

    let pixels = false;

    for (let start = 8; start + 12 <= data.length;) {
        const size = data.readUInt32BE(start);
        const type = data.toString('ascii', start + 4, start + 8);
        const end = start + 8 + size;

        if (end + 4 > data.length || crc32(data.subarray(start + 4, end)) !== data.readUInt32BE(end)) {
            return false;
        }

        if (type === 'IEND') {
            return pixels && size === 0 && end + 4 === data.length;
        }

        if (type === 'IDAT' && size) {
            pixels = true;
        }

        start = end + 4;
    }

    return false;
}

/**
 * Read one approved regular file, excluding redirected paths and large inputs.
 *
 * @param {string} path - Absolute path inside the user's loose overlay.
 * @param {((data: Buffer) => Buffer | void) | undefined} check - Decoded combat resource check or upgrade.
 * @returns {Buffer} Validated resource, recompressed only when upgraded.
 */
function visual(path, check) {
    const info = statSync(path, { throwIfNoEntry: false });

    if (!info?.isFile() || relative(path, realpathSync(path)) || info.size < 32 || info.size > 64 * 1_024 ** 2) {
        throw new Error(`missing, redirected or invalid file: ${path}. Use a converted loose overlay, not game archives.`);
    }

    const data = readFileSync(path);

    if (path.endsWith('.glb')) {
        if (!embedded(data)) {
            throw new Error('Expected a self-contained GLB 2.0 model.');
        }
    } else if (path.endsWith('.png')) {
        if (!png(data)) {
            throw new Error('Expected a complete PNG texture.');
        }
    } else {
        const magic = path.endsWith('.bfres.zs') ? 'FRES' : 'BNTX';
        const decoded = zstdDecompressSync(data, { maxOutputLength: 128 * 1_024 ** 2 });

        if ((path.endsWith('.bfres.zs') || path.endsWith('.bntx.zs'))
            && (decoded.toString('latin1', 0, 4) !== magic || decoded.readUInt32LE(28) !== decoded.length)) {
            throw new Error(`Expected a complete compressed ${magic} file.`);
        }

        const upgraded = check?.(decoded);

        if (upgraded) {
            return zstdCompressSync(upgraded);
        }
    }

    return data;
}

/**
 * Publish only complete visual directories into a fresh installer stage.
 *
 * @param {string} assets - Parent of the authorized loose overlay directory.
 * @param {string} output - Fresh text-only stage produced by the installer.
 * @param {Map<string, ((data: Buffer) => Buffer | void) | undefined>} resources - Approved files and their checks.
 */
function stage(assets, output, resources) {
    const root = resolve(assets, 'overlay');
    const target = resolve(output);

    if (!isAbsolute(output) || !statSync(join(target, 'mod.toml'), { throwIfNoEntry: false })?.isFile()
        || relative(target, realpathSync(target)) || existsSync(join(target, 'art')) || existsSync(join(target, 'romfs'))) {
        throw new Error('Use the absolute path to a fresh private mod stage with mod.toml and no art or romfs directory.');
    }

    const work = mkdtempSync(join(target, '.visuals-'));

    try {
        for (const [file, check] of resources) {
            const path = join(work, file);
            const input = join(root, file);

            try {
                const bytes = visual(input, check);

                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, bytes, { flag: 'wx' });
            } catch (error) {
                const reason = error instanceof RangeError ? 'Truncated file or out-of-range resource table.' : error.message;

                throw new Error(`${file}: ${reason}`, { cause: error });
            }
        }

        execFileSync('python', [join(import.meta.dirname, 'art.py'), join(work, 'art')], { stdio: 'inherit' });

        for (const folder of ['art', 'romfs']) {
            renameSync(join(work, folder), join(target, folder));
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

try {
    const { values } = parseArgs({
        options: {
            authorized: { type: 'boolean' }, assets: { type: 'string' }, output: { type: 'string' },
            runtime: { type: 'boolean' }, list: { type: 'boolean' },
        },
    });
    const resources = new Map(files.map((file) => [file, undefined]));

    if (values.runtime) {
        for (const [file, check] of combat(model)) {
            resources.set(file, check);
        }
    }

    if (values.list) {
        for (const file of resources.keys()) {
            console.log(`overlay/${file}`);
        }
    } else if (values.authorized && values.assets && values.output) {
        stage(values.assets, values.output, resources);
    } else {
        throw new Error('For files you have permission to use, pass --authorized --assets ROOT --output ABSOLUTE_STAGE.');
    }
} catch (error) {
    console.error(`Visual staging failed: ${error.message}`);
    process.exitCode = 1;
}
