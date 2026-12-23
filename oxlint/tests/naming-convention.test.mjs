/* eslint-disable rulesdir/prefer-underscore-method -- Node-only tooling */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {getPresetRuleEntry} from '../index.js';
import {lintProject} from './helpers.mjs';

const pluginURL = new URL('../plugins/hosted.js', import.meta.url);
const presetEntry = await getPresetRuleEntry('typescript', '@typescript-eslint/naming-convention');

function lintNames(code, entry = presetEntry) {
    return lintProject({
        jsPlugins: [{name: 'hosted', specifier: fileURLToPath(pluginURL)}],
        rules: {'hosted/naming-convention': entry},
        categories: {correctness: 'off'},
    }, {'input.ts': code});
}

test('the hosted preset does not load the classic compiler or its ESLint plugin', () => {
    execFileSync(process.execPath, ['--input-type=module', '-e', `
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier, context, next) {
    if (/^(?:typescript|typescript-eslint|@typescript-eslint\\/eslint-plugin)(?:\\/|$)/.test(specifier)) {
        throw new Error('Unexpected compiler dependency: ' + specifier);
    }
    return next(specifier, context);
}});
const {rules} = await import(${JSON.stringify(pluginURL.href)});
const visitor = rules['naming-convention'].create({options: ${JSON.stringify(presetEntry.slice(1))}, sourceCode: {}});
visitor.VariableDeclarator({id: {type: 'Identifier', name: 'goodName'}});
`], {stdio: 'pipe'});
});

test('preset checks selector groups, names that require quotes, filters, and both disable comment spellings', async () => {
    const result = await lintNames([
        'const {nested: [bad_variable]} = source;',
        "const settings = {'has-dash': 1, café: 2, __esModule: true, private_label: 'x'};",
        'interface bad_type {Callback: () => void; bad_method(): void}',
        'function testFunction(_GoodParameter: string, _bad_parameter: string) {}',
        '// eslint-disable-next-line @typescript-eslint/naming-convention -- preserve the external key',
        'const disabled_variable = true;',
        '// oxlint-disable-next-line hosted/naming-convention -- preserve the external key',
        'const also_disabled = true;',
    ].join('\n'));

    assert.ok(result.loaded, result.stderr);
    assert.deepEqual(result.diagnostics.map(({code, line, message}) => [code, line, message]), [
        ['hosted(naming-convention)', 1, 'Variable name `bad_variable` must match one of the following formats: camelCase, UPPER_CASE, PascalCase'],
        ['hosted(naming-convention)', 2, 'Object Literal Property name `has-dash` must match one of the following formats: camelCase, UPPER_CASE, PascalCase'],
        ['hosted(naming-convention)', 3, 'Interface name `bad_type` must match one of the following formats: PascalCase'],
        ['hosted(naming-convention)', 3, 'Type Method name `bad_method` must match one of the following formats: camelCase, PascalCase'],
        ['hosted(naming-convention)', 4, 'Parameter name `_bad_parameter` trimmed as `bad_parameter` must match one of the following formats: camelCase, PascalCase'],
    ]);
});

test('a specific override takes precedence over the filtered group, while other options still use ESLint', async () => {
    const override = await lintNames('const settings = {bad_property: 1};', [...presetEntry, {selector: 'objectLiteralProperty', format: null}]);
    assert.ok(override.loaded, override.stderr);
    assert.equal(override.status, 0, override.stderr);
    const fallback = await lintNames('const invalid = true;', ['error', {selector: 'variable', format: null, prefix: ['valid_']}]);
    assert.ok(fallback.loaded, fallback.stderr);
    assert.deepEqual(fallback.diagnostics.map(({message}) => message), ['Variable name `invalid` must have one of the following prefixes: valid_']);
});
