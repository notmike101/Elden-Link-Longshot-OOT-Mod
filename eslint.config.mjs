import { fixupPluginRules } from '@eslint/compat';
import javascript from '@notmike101/eslint-config-js';
import jsdoc from '@notmike101/eslint-config-jsdoc';
import typescript from '@notmike101/eslint-config-ts';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';

// eslint-plugin-import 2.32 uses SourceCode methods removed by ESLint 10.
const imports = fixupPluginRules(javascript.find((config) => config.plugins?.import).plugins.import);

/**
 * Share the adapted import rules between the two language presets.
 *
 * @param {object} config - One flat config entry.
 * @returns {object} The entry with its other plugins preserved.
 */
function compatible(config) {
    return config.plugins?.import ? { ...config, plugins: { ...config.plugins, import: imports } } : config;
}

const jsRules = Object.assign({}, ...javascript.map((config) => config.rules));
const tsRules = Object.assign({}, ...typescript.map((config) => config.rules));

export default defineConfig(
    // Longshot generates the SDK declarations, not the mod author.
    globalIgnores(['.local/', 'vendor/', '**/dist/', '**/build/', '**/types/longshot*.d.ts']),
    {
        files: ['**/*.{js,mjs,cjs,jsx}'],
        extends: [...javascript.map(compatible), ...jsdoc],
        languageOptions: { globals: globals.nodeBuiltin, parserOptions: { ecmaFeatures: { jsx: true } } },
        settings: { jsdoc: { mode: 'typescript' } },
        rules: {
            // Node resolves package export maps that the legacy resolver cannot read.
            'import/no-unresolved': 'off',
        },
    },
    {
        files: ['**/*.{ts,tsx,mts,cts}'],
        extends: [...typescript.map(compatible), ...jsdoc],
        settings: { jsdoc: { mode: 'typescript' } },
        rules: {
            /* The TS preset already includes JS style, Unicorn, class and import-order rules.
               Take JS's local module checks; TypeScript resolves virtual Longshot exports,
               which import/{no-unresolved,named,default,namespace} cannot inspect. */
            'import/export': jsRules['import/export'],
            'import/no-duplicates': jsRules['import/no-duplicates'],
            'import/no-unresolved': 'off',
            // TypeScript owns types; JSDoc still requires descriptions, parameters and return values.
            'jsdoc/no-types': 'error',
            'jsdoc/require-param-type': 'off',
            'jsdoc/require-returns-type': 'off',
            'jsdoc/require-property-type': 'off',
            // Keep existing structural type aliases and public API names intact.
            '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
            '@typescript-eslint/naming-convention': [
                ...tsRules['@typescript-eslint/naming-convention'],
                // Serialized game keys may contain slashes; JSX components require capitals.
                { selector: ['objectLiteralProperty', 'objectLiteralMethod'], modifiers: ['requiresQuotes'], format: null },
                { selector: 'function', format: ['camelCase', 'snake_case', 'PascalCase'] },
            ],
        },
    },
    {
        files: ['**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}'],
        // Stylistic requires multiline empty blocks; Unicorn would collapse them again.
        rules: { 'unicorn/empty-brace-spaces': 'off' },
    },
    {
        files: ['tests/**', '**/test/**'],
        // Replays and fake frame advances must finish in order on one shared game.
        rules: { 'no-await-in-loop': 'off' },
    },
    {
        files: ['encounter/src/effects.ts', 'importer/preview/src/main.ts'],
        // Load native meshes serially so only one is pending and a failed clip can release all prior poses.
        rules: { 'no-await-in-loop': 'off' },
    },
    {
        files: ['tools/**', 'tests/make-*.mjs'],
        // These CLI programs use stdout as their output channel.
        rules: { 'no-console': 'off' },
    },
);
