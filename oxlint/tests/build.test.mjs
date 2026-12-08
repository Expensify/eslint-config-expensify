/* eslint-disable rulesdir/prefer-underscore-method -- Node-only tooling */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';

import {buildRulesJson, rulesPath} from '../../scripts/build-oxlint.js';
import {splitRuleID} from '../hosting.js';
import {ruleMapsOf} from '../rule-entry.js';
import {checkScopedImportSettings} from '../presets.js';
import {
    buildOxlintConfig, getPresetRuleEntry, reactCompilerRuleNames, toEslintRuleID,
} from '../index.js';
import {SKIP_WHEN_REACT_IN_CHECKOUT, buildConfigInProject, lintProject} from './helpers.mjs';

/**
 * @param {import('oxlint').OxlintConfig} config
 * @param {string} name a rule name as written in the config, like `hosted/exhaustive-deps`
 * @returns {boolean} whether the root or any override sets the rule
 */
const hasRule = (config, name) => ruleMapsOf(config).some(rules => name in rules);

test('both base presets report the performance rules using native oxlint diagnostics', async () => {
    const code = `
export const grow = [1, 2].reduce((acc, value) => [...acc, value], []);
export const flatten = [1, 2].map(value => [value]).flat();
export const exists = [1, 2].filter(value => value > 1).length > 0;
export const spread = [...[1, 2]];
`;
    const expected = [
        'oxc(no-accumulating-spread)',
        'unicorn(no-useless-spread)',
        'unicorn(prefer-array-flat-map)',
        'unicorn(prefer-array-some)',
    ];

    for (const preset of ['browser', 'node']) {
        const config = await buildOxlintConfig({presets: [preset]});
        const result = await lintProject(config, {'input.js': code});
        assert.ok(result.loaded, result.stderr);
        assert.equal(result.status, 1);
        assert.deepEqual(result.diagnostics.map(({code: rule}) => rule).sort(), expected);
    }
});

test('the native accumulating-spread rule runs without a base preset', async () => {
    const config = await buildOxlintConfig({presets: ['prettier']});
    const code = 'export const grow = [1, 2].reduce((acc, value) => [...acc, value], []);\n';
    const result = await lintProject(config, {'input.js': code});

    assert.ok(result.loaded, result.stderr);
    assert.equal(result.status, 1);
    assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code), ['oxc(no-accumulating-spread)']);
});

test('nativeRules runs an always-hosted rule with oxlint\'s version, and rejects other IDs', async () => {
    const presets = ['react'];
    const optionsOf = (config, name) => ruleMapsOf(config).map(rules => rules[name]).find(Boolean);

    const hosted = await buildConfigInProject({presets});
    const native = await buildConfigInProject({presets, nativeRules: ['react-hooks/exhaustive-deps']});

    assert.ok(hasRule(hosted, 'hosted/exhaustive-deps') && !hasRule(hosted, 'react/exhaustive-deps'));
    assert.ok(hasRule(native, 'react/exhaustive-deps') && !hasRule(native, 'hosted/exhaustive-deps'));
    assert.deepEqual(optionsOf(native, 'react/exhaustive-deps'), optionsOf(hosted, 'hosted/exhaustive-deps'));

    await assert.rejects(buildConfigInProject({presets, nativeRules: ['no-console']}), /nativeRules has no-console/);
});

/**
 * @param {string} ruleID
 * @param {unknown} entry
 * @returns {[string, unknown] | undefined} the React Compiler rules under an `rc/` name, and no change for the others
 */
function renameCompilerRules(ruleID, entry) {
    const {prefix, name} = splitRuleID(ruleID);
    return prefix === 'react-hooks' && reactCompilerRuleNames.includes(name) ? [`rc/${name}`, entry] : undefined;
}

test('an override is refused when oxlint would load its rule name and it would do nothing', async () => {
    const build = (rule, options) => buildConfigInProject({
        presets: ['browser', 'react', 'typescript'], overrides: [{files: ['**/*.js'], rules: {[rule]: 'off'}}], ...options,
    });
    const rename = {transformRule: renameCompilerRules};
    const renameTypeScript = {transformRule: ruleID => (ruleID === '@typescript-eslint/no-explicit-any' ? ['rc/no-explicit-any', 'error'] : undefined)};
    const nativeRules = ['react-hooks/exhaustive-deps'];

    // A rule that runs as core/ or hosted/, named as ESLint does, or with another prefix oxlint accepts
    await assert.rejects(build('dot-notation'), /runs as "core\/dot-notation"/);
    await assert.rejects(build('eslint/no-undef'), /runs as "core\/no-undef"/);
    await assert.rejects(build('react/exhaustive-deps'), /runs as "hosted\/exhaustive-deps"/);
    await assert.rejects(build('import-x/prefer-default-export'), /runs as "hosted\/prefer-default-export"/);

    await assert.rejects(build('react-hooks/set-state-in-effect', rename), /runs as "rc\/set-state-in-effect"/);
    await assert.rejects(build('typescript/no-explicit-any', renameTypeScript), /runs as "rc\/no-explicit-any"/);
    await assert.rejects(build('hosted/exhaustive-deps', {nativeRules}), /runs as "react\/exhaustive-deps"/);

    // The names the rules run under are not refused
    await build('hosted/exhaustive-deps');
    await build('react/exhaustive-deps', {nativeRules});
    await build('rc/set-state-in-effect', rename);
});

test('transformRule can rename or drop a rule', async () => {
    const transformRule = (ruleID, entry) => (ruleID === 'no-console' ? null : renameCompilerRules(ruleID, entry));

    const config = await buildConfigInProject({presets: ['browser', 'react'], transformRule});

    assert.ok(hasRule(config, 'rc/immutability'));
    assert.ok(!hasRule(config, 'no-console'));
});

test('plugins replaces the plugin file of this package\'s hosted plugin', async () => {
    const config = await buildOxlintConfig({presets: ['browser'], plugins: {hosted: '/repo/hosted.js'}});

    assert.deepEqual(config.jsPlugins.filter(plugin => plugin.name === 'hosted'), [{name: 'hosted', specifier: '/repo/hosted.js'}]);
});

test('a repo can switch on hosted/no-unresolved, which no preset enables', async () => {
    const config = await buildOxlintConfig({
        presets: ['browser', 'typescript'],
        overrides: [{files: ['**/*.ts'], rules: {'hosted/no-unresolved': 'error'}}],
    });

    assert.ok(config.jsPlugins.some(plugin => plugin.name === 'hosted'));
});

test('the React version comes from the installed react, a repo\'s settings.react.version replaces it, and no react fails', {skip: SKIP_WHEN_REACT_IN_CHECKOUT}, async () => {
    const withInstalled = await buildConfigInProject({presets: ['react'], settings: {react: {pragma: 'React'}}});

    assert.equal(withInstalled.settings.react.version, '19.0.0');
    assert.equal(withInstalled.settings.react.pragma, 'React');
    assert.equal((await buildConfigInProject({presets: ['react'], settings: {react: {version: '18.2.0'}}})).settings.react.version, '18.2.0');
    await assert.rejects(buildConfigInProject({presets: ['react']}, {react: false}), /Install react\./);
});

test('{preset, files} runs a preset for locations on those files only, in oxlint', async () => {
    const config = await buildConfigInProject({presets: ['browser', {preset: 'jest', files: ['unit/**']}]});

    // The jest preset turns no-console off, and the browser preset turns it on. A *.test.js outside the folder is not a jest file anymore.
    const code = 'console.log(1);\n';
    const {diagnostics, stderr} = await lintProject(config, {'unit/in.js': code, 'other/out.js': code, 'other/out.test.js': code});
    const found = diagnostics
        .filter(diagnostic => diagnostic.code === 'eslint(no-console)')
        .map(diagnostic => `${diagnostic.filename} ${diagnostic.code}`)
        .sort();

    assert.ok(diagnostics.length > 0, `oxlint did not load the config: ${stderr}`);
    assert.deepEqual(found, ['other/out.js eslint(no-console)', 'other/out.test.js eslint(no-console)']);
});

test('{preset, files} refuses a preset for file types, and react whose settings oxlint cannot scope', async () => {
    const build = preset => buildOxlintConfig({presets: [preset]});

    await assert.rejects(build({preset: 'typescript', files: ['src/**']}), /"typescript" preset is for file types \(\*\*\/\*\.ts\), so it cannot be limited to files/);
    await assert.rejects(build({preset: 'react', files: ['src/**']}), /oxlint has no per-file settings/);
});

test('repo options are merged after the presets', async () => {
    const own = {name: 'mine', specifier: '/repo/mine.mjs'};
    const override = {files: ['**/*.ts'], rules: {eqeqeq: 'off'}};

    const presets = ['browser', 'react'];
    const base = await buildConfigInProject({presets});
    const config = await buildConfigInProject({
        presets,
        ignorePatterns: ['dist/**'],
        env: {myEnv: true},
        globals: {MY_GLOBAL: 'readonly'},
        settings: {react: {linkComponents: ['Link']}, mine: {a: 1}},
        jsPlugins: [own],
        overrides: [override],
    });

    assert.deepEqual([config.ignorePatterns.includes('dist/**'), config.env.myEnv, config.globals.MY_GLOBAL], [true, true, 'readonly']);
    assert.deepEqual(config.settings, {...base.settings, react: {...base.settings.react, linkComponents: ['Link']}, mine: {a: 1}});
    assert.deepEqual(config.jsPlugins, [...base.jsPlugins, own]);
    assert.deepEqual(config.overrides, [...base.overrides, override]);
});

test('a mistyped option or an unknown preset is rejected', async () => {
    await assert.rejects(buildOxlintConfig({presets: ['react'], ignorePattern: []}), /does not know the option ignorePattern/);

    // reactVersion is gone, so the React version can only come from the installed react
    await assert.rejects(buildOxlintConfig({presets: ['react'], reactVersion: '19.0.0'}), /does not know the option reactVersion/);
    await assert.rejects(buildOxlintConfig({presets: ['reakt']}), /Unknown preset "reakt"/);
});

test('a plugin is loaded only when a rule that is on uses it', async () => {
    const pluginNames = config => config.jsPlugins.map(plugin => plugin.name).filter(name => ['rulesdir', 'core', 'hosted'].includes(name));
    const coreOverride = {files: ['**/*.js'], rules: {'core/no-restricted-syntax': 'error'}};

    assert.equal(pluginNames(await buildOxlintConfig({presets: ['browser', 'typescript']})).includes('rulesdir'), false);
    assert.deepEqual(pluginNames(await buildOxlintConfig({presets: ['prettier'], overrides: [coreOverride]})), ['core']);
});

test('toEslintRuleID maps oxlint names back to ESLint rule IDs', () => {
    assert.equal(toEslintRuleID('typescript(no-explicit-any)'), '@typescript-eslint/no-explicit-any');
    assert.equal(toEslintRuleID('hosted(prefer-default-export)'), 'import/prefer-default-export');
    assert.equal(toEslintRuleID('hosted(exhaustive-deps)'), 'react-hooks/exhaustive-deps');
    assert.equal(toEslintRuleID('core(dot-notation)'), 'dot-notation');
    assert.equal(toEslintRuleID('jsx_a11y(alt-text)'), 'jsx-a11y/alt-text');
    assert.equal(toEslintRuleID('react(rules-of-hooks)'), 'react-hooks/rules-of-hooks');
    assert.equal(toEslintRuleID('react(immutability)'), 'react-hooks/immutability');
    assert.equal(toEslintRuleID('react(jsx-key)'), 'react/jsx-key');
    assert.equal(toEslintRuleID('rc(immutability)', {pluginPrefixes: {rc: 'react-hooks'}}), 'react-hooks/immutability');
    assert.equal(toEslintRuleID('hosted(require-jsdoc)', {hostedRules: {'require-jsdoc': 'jsdoc/require-jsdoc'}}), 'jsdoc/require-jsdoc');
    assert.throws(() => toEslintRuleID('hosted(unknown-rule)'), /no ESLint ID/);
});

test('getPresetRuleEntry returns the setting a preset gives a rule, merged over its blocks, for an override to extend', async () => {
    // naming-convention is on for TS files and off for JS files, and curly is set in two blocks (`multi-line`, then `all`) where the later one wins
    const namingConvention = await getPresetRuleEntry('typescript', '@typescript-eslint/naming-convention');
    const noConsole = await getPresetRuleEntry('browser', 'no-console');
    const curly = await getPresetRuleEntry('browser', 'curly');

    assert.equal(namingConvention[0], 'error');
    assert.ok(namingConvention.slice(1).every(option => option.selector), JSON.stringify(namingConvention));
    assert.deepEqual(noConsole, ['error', {allow: ['debug', 'error']}]);
    assert.deepEqual(curly, ['error', 'all']);

    await assert.rejects(getPresetRuleEntry('typescript', 'not-a-rule'), /"typescript" preset does not turn on not-a-rule/);
});

test('a preset that sets an import/* setting for some files only fails, unless the merge is known to be safe', () => {
    const forAll = {settings: {'import/internal-regex': '^@app/'}};
    const forTypeScript = settings => ({files: ['**/*.ts'], settings});

    // Safe: a setting for all files, external-module-folders, and import/parsers, which oxlint does not have
    checkScopedImportSettings('fake', [forAll, forTypeScript({'import/external-module-folders': ['node_modules', 'node_modules/@types']})]);
    checkScopedImportSettings('fake', [forTypeScript({'import/parsers': {'@typescript-eslint/parser': ['.ts']}})]);

    assert.throws(() => checkScopedImportSettings('fake', [forAll, forTypeScript({'import/internal-regex': '^@ts/'})]), /"fake" preset sets import\/internal-regex for \*\*\/\*\.ts only/);
});

test('generated/rules.json is up to date', async () => {
    const rebuilt = await buildRulesJson();

    // A stale file would leave a rule the presets need without a plugin to host it
    assert.equal(fs.readFileSync(rulesPath, 'utf8'), rebuilt, 'Run npm run build:oxlint');
});
