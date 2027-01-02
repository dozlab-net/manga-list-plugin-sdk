'use strict';

/**
 * What a search is handed and what a source declares for it (contract §2.3, §2.4.2; 4.14.0, A56–A58): the manifest's
 * two lists, the entries a title is already linked to, and the series types wanted.
 */

const { CAPABILITY_SEARCH_QUERY, CAPABILITY_SEARCH_LOOKUP, CAPABILITY_ENRICH } = require('./contract.cjs');

/** @typedef {{ pluginName: string, pluginEntryId: string }} PluginEntryIdentity */

/** @param {unknown} value @returns {value is string} */
const isName = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * What is wrong with the manifest's `searchOptions.namesEntriesOf` (A56) or `findsEntriesOf` (A57), or null: each a
 * list of plugin names, once each and never the plugin's own, from a plugin with the offers they describe. The SDK
 * refuses the definition with it, and the host the package.
 * @param {{ pluginName?: unknown, capabilities?: unknown, searchOptions?: unknown } | null | undefined} manifest
 * @returns {string | null}
 */
function searchOptionsProblem(manifest) {
    const options = manifest ? manifest.searchOptions : undefined;
    if (!manifest || options === undefined) return null;
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        return 'searchOptions is { requiresCredential?: boolean, namesEntriesOf?: string[], findsEntriesOf?: string[] } (§2.3)';
    }
    const capabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
    const lists = /** @type {Record<string, unknown>} */ (options);
    /** @type {Array<[string, string, string[]]>} */
    const fields = [
        ['namesEntriesOf', 'A56', [CAPABILITY_SEARCH_QUERY, CAPABILITY_SEARCH_LOOKUP, CAPABILITY_ENRICH]],
        ['findsEntriesOf', 'A57', [CAPABILITY_SEARCH_QUERY]],
    ];
    for (const [field, amendment, offers] of fields) {
        const names = lists[field];
        if (names === undefined) continue;
        if (!Array.isArray(names) || !names.every(isName) || new Set(names).size !== names.length) {
            return `searchOptions.${field} is a list of plugin names, each once (§2.3, ${amendment})`;
        }
        if (names.some((name) => name === manifest.pluginName)) {
            return `searchOptions.${field} names the plugin itself: it lists other sources' plugins (§2.3, ${amendment})`;
        }
        if (names.length && !offers.some((offer) => capabilities.includes(offer))) {
            return `searchOptions.${field} needs ${offers.map((o) => `'${o}'`).join(' or ')}, which this plugin does not declare (${amendment})`;
        }
    }
    return null;
}

/**
 * A57: the identifiers a search was handed for one source, in that source's plugin's own form; none when it was handed
 * none.
 * @param {{ sameAs?: readonly PluginEntryIdentity[] } | null | undefined} options - the search's options
 * @param {string} pluginName - the other source's plugin
 * @returns {string[]}
 */
function linkedEntryIds(options, pluginName) {
    const list = options && Array.isArray(options.sameAs) ? options.sameAs : [];
    return [...new Set(list.filter((i) => i && i.pluginName === pluginName && isName(i.pluginEntryId)).map((i) => i.pluginEntryId))];
}

/** @param {string} type @returns {string} */
const foldType = (type) => type.trim().toLowerCase();

/**
 * A58: whether a record of this type is wanted by a search. It is when the search names no types, when the record has
 * none, and when its word is one of the search's, compared without regard to case.
 * @param {unknown} seriesType
 * @param {{ types?: readonly string[] } | null | undefined} options - the search's options
 * @returns {boolean}
 */
function isTypeWanted(seriesType, options) {
    const types = options && Array.isArray(options.types) ? options.types.filter(isName) : [];
    if (!types.length || !isName(seriesType)) return true;
    return types.map(foldType).includes(foldType(seriesType));
}

module.exports = { searchOptionsProblem, linkedEntryIds, isTypeWanted };
