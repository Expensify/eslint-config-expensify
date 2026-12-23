/* eslint-disable es/no-optional-chaining, es/no-nullish-coalescing-operators, rulesdir/prefer-underscore-method -- Node-only tooling */
/** Syntax-only port of the preset's naming-convention checks. See NOTICE.md for attribution. */
import {isIdentifierPart, isIdentifierStart} from 'tsrs/ast/scanner';

const RULE_ID = '@typescript-eslint/naming-convention';
const SELECTOR_GROUPS = {
    property: ['classProperty', 'objectLiteralProperty', 'typeProperty'],
    method: ['classMethod', 'objectLiteralMethod', 'typeMethod'],
    typeLike: ['class', 'interface', 'typeAlias', 'enum', 'typeParameter'],
};
const SELECTORS = new Set([
    'variable', 'parameter', 'function', 'enumMember',
    ...Object.keys(SELECTOR_GROUPS),
    ...Object.values(SELECTOR_GROUPS).flat(),
]);
const OPTION_KEYS = new Set(['selector', 'format', 'filter', 'leadingUnderscore']);
const FUNCTION_VALUE_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'TSEmptyBodyFunctionExpression']);

const FORMATS = {
    camelCase: name => !name.includes('_') && name[0] === name[0]?.toLowerCase(),
    PascalCase: name => !name.includes('_') && name[0] === name[0]?.toUpperCase(),
    UPPER_CASE: name => name === name.toUpperCase() && !name.startsWith('_') && !name.endsWith('_') && !name.includes('__'),
};

// Keep the upstream message IDs for consumers that fall back to the original rule.
const messages = {
    doesNotMatchFormat: '{{type}} name `{{name}}` must match one of the following formats: {{formats}}',
    doesNotMatchFormatTrimmed: '{{type}} name `{{name}}` trimmed as `{{processedName}}` must match one of the following formats: {{formats}}',
    missingAffix: '{{type}} name `{{name}}` must have one of the following {{position}}es: {{affixes}}',
    missingUnderscore: '{{type}} name `{{name}}` must have {{count}} {{position}} underscore(s).',
    satisfyCustom: '{{type}} name `{{name}}` must {{regexMatch}} the RegExp: {{regex}}',
    unexpectedUnderscore: '{{type}} name `{{name}}` must not have {{count}} {{position}} underscore(s).',
};

function asArray(value) {
    return Array.isArray(value) ? value : [value];
}

function supportsOption(option) {
    return option && Object.keys(option).every(key => OPTION_KEYS.has(key))
        && asArray(option.selector).every(selector => SELECTORS.has(selector))
        && (option.format === null || (Array.isArray(option.format) && option.format.every(format => Object.hasOwn(FORMATS, format))))
        && (option.leadingUnderscore === undefined || option.leadingUnderscore === 'allow')
        && (option.filter === undefined || typeof option.filter === 'string'
            || (typeof option.filter?.regex === 'string' && typeof option.filter.match === 'boolean'));
}

function buildOptionsBySelector(options) {
    const entries = options.flatMap(({
        selector, filter, format, leadingUnderscore,
    }) => {
        const regex = filter === undefined ? null : new RegExp(typeof filter === 'string' ? filter : filter.regex, 'u');
        const match = typeof filter === 'string' ? true : filter?.match;
        return asArray(selector).map(name => ({
            selectors: SELECTOR_GROUPS[name] ?? [name], isGroup: Object.hasOwn(SELECTOR_GROUPS, name), regex, match, format, leadingUnderscore,
        }));
    });

    // Individual selectors beat groups. Within the same selector, filtered options beat unfiltered options.
    entries.sort((left, right) => Number(left.isGroup) - Number(right.isGroup) || Number(!!right.regex) - Number(!!left.regex));
    return new Map([...SELECTORS].map(selector => [selector, entries.filter(entry => entry.selectors.includes(selector))]));
}

function requiresQuoting(name) {
    if (!name || !isIdentifierStart(name.charCodeAt(0))) {
        return true;
    }

    // Match the classic compiler helper's caller: it checks UTF-16 code units even for surrogate pairs.
    for (let index = 1; index < name.length; index += 1) {
        if (!isIdentifierPart(name.charCodeAt(index))) {
            return true;
        }
    }
    return false;
}

function visitPattern(pattern, visitIdentifier) {
    switch (pattern?.type) {
        case 'Identifier':
            visitIdentifier(pattern);
            break;
        case 'AssignmentPattern':
            visitPattern(pattern.left, visitIdentifier);
            break;
        case 'RestElement':
            visitPattern(pattern.argument, visitIdentifier);
            break;
        case 'ArrayPattern':
            for (const element of pattern.elements) {
                visitPattern(element, visitIdentifier);
            }
            break;
        case 'ObjectPattern':
            for (const property of pattern.properties) {
                visitPattern(property.type === 'RestElement' ? property.argument : property.value, visitIdentifier);
            }
            break;
        default:
            break;
    }
}

function createNamingConventionRule(createFallback) {
    return {
        meta: {messages, schema: false},
        create(context) {
            if (!context.options.length || !context.options.every(supportsOption)) {
                return createFallback(context);
            }
            const bySelector = buildOptionsBySelector(context.options);

            function check(selector, node, isKey = false) {
                if (!node) {
                    return;
                }
                const name = node.name ?? `${node.value}`;
                const option = bySelector.get(selector).find(({regex, match}) => !regex || regex.test(name) === match);
                if (!option?.format?.length) {
                    return;
                }
                const processedName = option.leadingUnderscore === 'allow' && name.startsWith('_') ? name.slice(1) : name;
                if ((!isKey || !requiresQuoting(name)) && option.format.some(format => FORMATS[format](processedName))) {
                    return;
                }
                const type = selector.replaceAll(/([A-Z])/g, ' $1');
                context.report({
                    node,
                    messageId: processedName === name ? 'doesNotMatchFormat' : 'doesNotMatchFormatTrimmed',
                    data: {
                        type: type[0].toUpperCase() + type.slice(1), name, processedName, formats: option.format.join(', '),
                    },
                });
            }

            return {
                VariableDeclarator: node => visitPattern(node.id, identifier => check('variable', identifier)),
                'FunctionDeclaration, TSDeclareFunction, FunctionExpression': node => check('function', node.id),
                'FunctionDeclaration, TSDeclareFunction, TSEmptyBodyFunctionExpression, FunctionExpression, ArrowFunctionExpression': (node) => {
                    for (const param of node.params) {
                        visitPattern(param, identifier => check('parameter', identifier));
                    }
                },
                'PropertyDefinition[computed=false], TSAbstractPropertyDefinition[computed=false]': (node) => {
                    check(FUNCTION_VALUE_TYPES.has(node.value?.type) ? 'classMethod' : 'classProperty', node.key, true);
                },
                'MethodDefinition[computed=false][kind=method], TSAbstractMethodDefinition[computed=false][kind=method]': node => check('classMethod', node.key, true),
                ':not(ObjectPattern) > Property[computed=false][kind=init]': (node) => {
                    check(FUNCTION_VALUE_TYPES.has(node.value?.type) ? 'objectLiteralMethod' : 'objectLiteralProperty', node.key, true);
                },
                'TSMethodSignature[computed=false]': node => check('typeMethod', node.key, true),
                'TSPropertySignature[computed=false]': (node) => {
                    check(node.typeAnnotation?.typeAnnotation.type === 'TSFunctionType' ? 'typeMethod' : 'typeProperty', node.key, true);
                },
                'ClassDeclaration, ClassExpression': node => check('class', node.id),
                TSInterfaceDeclaration: node => check('interface', node.id),
                TSTypeAliasDeclaration: node => check('typeAlias', node.id),
                TSEnumDeclaration: node => check('enum', node.id),
                TSEnumMember: node => check('enumMember', node.id, true),
                'TSTypeParameterDeclaration > TSTypeParameter': node => check('typeParameter', node.name),
            };
        },
    };
}

export {createNamingConventionRule, RULE_ID};
