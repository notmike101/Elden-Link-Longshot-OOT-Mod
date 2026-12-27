// Metadata only. Do not open the protected Steam indexes or decode any media.
import { openSync, readSync, closeSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Count matching files and check only the first file’s header.
 *
 * @param {string} folder - Directory containing the resources.
 * @param {string} suffix - Lowercase file suffix.
 * @param {string} signature - Expected four-byte signature.
 * @returns {object} Suffix, count, sample name and printable header.
 */
function sample(folder, suffix, signature) {
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`Missing directory: ${folder}`);
    }

    const files = readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile() && f.name.toLowerCase().endsWith(suffix));

    if (!files.length) {
        throw new Error(`Missing ${suffix} files in ${folder}`);
    }

    const fd = openSync(join(folder, files[0].name), 'r');
    const bytes = Buffer.alloc(4);

    try {
        if (readSync(fd, bytes, 0, 4, 0) !== 4 || !bytes.equals(Buffer.from(signature))) {
            throw new Error(`Unexpected or truncated header in ${files[0].name}`);
        }
    } finally {
        closeSync(fd);
    }

    return { suffix, count: files.length, sample: files[0].name, header: bytes.toString('ascii').replace(/\0$/, '') };
}

/**
 * Summarize loose character and sound resources without opening protected indexes.
 *
 * @param {string} dir - Root directory of the loose assets.
 * @returns {object} Resolved root, sampled groups and limitations on direct import.
 */
function inventory(dir) {
    const root = resolve(dir);

    return {
        root, samples: [
            ...['.chrbnd.dcx', '.anibnd.dcx', '.texbnd.dcx'].map((ext) => sample(join(root, 'chr'), ext, 'DCX\0')),
            sample(join(root, 'sd', 'enus'), '.bnk', 'BKHD'),
        ], directImport: false, reason: 'Only the first header of each group was checked. Containers require separate format conversion and an event map.',
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const root = process.argv[2] || process.env.ERH_ASSETS;

        if (!root) {
            throw new Error('Pass the loose export directory or set ERH_ASSETS.');
        }

        console.log(JSON.stringify(inventory(root), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

export { inventory };
