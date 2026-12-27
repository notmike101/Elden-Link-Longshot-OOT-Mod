// Read-only preflight. Never opens payloads or calls an unpacker.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Locate the game executable in an explicit directory or registered Steam library.
 *
 * @param {string|undefined} manual - Optional installation or Game directory.
 * @param {string[]} steamRoots - Steam roots to search when no path was supplied.
 * @returns {string} Directory containing the executable.
 */
function locate(manual, steamRoots) {
    const candidates = [];

    if (manual) {
        candidates.push(resolve(manual));
    } else {
        for (const root of steamRoots) {
            const libraries = [root];
            const vdf = join(root, 'steamapps/libraryfolders.vdf');

            if (existsSync(vdf)) {
                for (const [,path] of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/gi)) {
                    libraries.push(path.replaceAll('\\\\', '\\'));
                }
            }

            for (const lib of libraries) {
                candidates.push(join(lib, 'steamapps/common/ELDEN RING'));
            }
        }
    }

    for (const path of candidates) {
        for (const game of [path, join(path, 'Game')]) {
            if (existsSync(join(game, 'eldenring.exe'))) {
                return game;
            }
        }
    }

    throw new Error('Cannot find eldenring.exe. Pass the ELDEN RING or Game directory as the first argument.');
}

/**
 * Check the manifest, required file sizes and unprotected index signatures.
 *
 * @param {string} game - Directory containing the game executable.
 * @returns {object} Build identifier, missing or opaque files and import status.
 */
function inspect(game) {
    const manifest = join(dirname(dirname(dirname(game))), 'appmanifest_1245620.acf');
    const build = existsSync(manifest) ? readFileSync(manifest, 'utf8').match(/"buildid"\s+"(\d+)"/i)?.[1] : null;
    const missing = [];
    const opaque = [];

    for (const base of ['Data0', 'Data1', 'Data2', 'Data3', 'sd/sd']) {
        for (const suffix of ['.bhd', '.bdt']) {
            const name = base + suffix;
            const path = join(game, name);
            const stats = statSync(path, { throwIfNoEntry: false });

            if (!stats?.isFile() || stats.size < 4) {
                missing.push(name);
                continue;
            }

            if (suffix === '.bdt') {
                continue;
            }

            const fd = openSync(path, 'r');
            const bytes = Buffer.alloc(4);

            try {
                readSync(fd, bytes, 0, 4, 0);
            } finally {
                closeSync(fd);
            }

            if (bytes.toString('ascii') !== 'BHD5') {
                opaque.push(name);
            }
        }
    }

    const unsupported = 'Packed-only installations are unsupported. Supply authorized loose files separately; this tool never unpacks game archives.';
    let reason = opaque.length ? `Archive indexes are not plain BHD5. ${unsupported}` : unsupported;

    if (missing.length) {
        reason = 'Missing or truncated archive files. Verify the installation in Steam.';
    }

    return { game, build, missing, opaque, supported: false, reason };
}

/**
 * Look for a per-user Steam installation before trying the standard paths.
 *
 * @returns {string|undefined} Registered Steam directory, if available.
 */
function steamPath() {
    try {
        const value = execFileSync('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

        return value.match(/REG_SZ\s+([^\n\r]+)/)?.[1];
    } catch {
        // A missing key or unavailable registry does not rule out a standard installation.
        return undefined;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const roots = [process.env.STEAM_PATH, 'C:/Program Files (x86)/Steam'].filter(Boolean);

        if (!process.argv[2] && process.platform === 'win32') {
            const path = steamPath();

            if (path) {
                roots.unshift(path);
            }
        }

        const result = inspect(locate(process.argv[2], roots));

        console.log(JSON.stringify(result, null, 2));

        if (!result.supported) {
            process.exitCode = 2;
        }
    } catch (e) {
        console.error(e.message);
        process.exitCode = 1;
    }
}

export { inspect, locate };
