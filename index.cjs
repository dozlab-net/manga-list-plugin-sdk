'use strict';

/**
 * @manga-list/plugin-sdk — the plugin side of the Manga List host capability contract.
 * The SDK's version is the contract version.
 */

const contract = require('./src/contract.cjs');
const { definePlugin, defineTrackerPlugin, defineAdapterPlugin } = require('./src/define.cjs');
const { PluginError, isPluginError, toPluginError, PLUGIN_ERROR_CODES, HOST_CONTRACT_VIOLATION, PLUGIN_ERROR_BRAND } = require('./src/errors.cjs');
const { perEntry, notFoundEntry, markCached } = require('./src/results.cjs');
const { validateResult, VALIDATED_METHODS } = require('./src/validators.cjs');
const { searchOptionsProblem, linkedEntryIds, isTypeWanted } = require('./src/search.cjs');
const { createSettingsClass, assertSettingsDocument, checkSettingsPlacement } = require('./src/settings.cjs');

module.exports = {
    ...contract,
    definePlugin,
    defineTrackerPlugin,
    defineAdapterPlugin,
    PluginError,
    isPluginError,
    toPluginError,
    PLUGIN_ERROR_CODES,
    PLUGIN_ERROR_BRAND,
    HOST_CONTRACT_VIOLATION,
    perEntry,
    notFoundEntry,
    markCached,
    validateResult,
    VALIDATED_METHODS,
    searchOptionsProblem,
    linkedEntryIds,
    isTypeWanted,
    createSettingsClass,
    assertSettingsDocument,
    checkSettingsPlacement,
};
