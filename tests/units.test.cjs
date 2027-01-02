'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sdk = require('../index.cjs');
const { createScopedCache } = require('../src/cache.cjs');
const { TokenCache } = require('../src/tokencache.cjs');
const { createStubCache } = require('../testing/index.cjs');

test('the contract version is the package version, and the catalog is closed at 21', () => {
    assert.equal(sdk.PLUGIN_CONTRACT_VERSION, require('../package.json').version);
    assert.equal(sdk.KNOWN_CAPABILITIES.length, 21);
    assert.equal(new Set(sdk.KNOWN_CAPABILITIES).size, 21);
});

test('the offer → method table covers every operation offer, sync.list and watch.list sharing one method', () => {
    for (const offer of sdk.OPERATION_OFFERS) assert.ok(sdk.OFFER_METHODS[offer], offer);
    assert.deepEqual(sdk.OFFER_METHODS['sync.list'], sdk.OFFER_METHODS['watch.list']);
    assert.deepEqual([...sdk.OFFER_METHODS['retrieve.chapterPages']], ['listPages', 'downloadPage']);
});

test('PluginError carries a brand, not a class identity, and only contract codes', () => {
    const e = new sdk.PluginError('rate_limited', 'slow down');
    assert.equal(sdk.isPluginError(e), true);
    const lookalike = Object.assign(new Error('x'), { code: 'rate_limited' });
    assert.equal(sdk.isPluginError(lookalike), false);
    const branded = Object.assign(new Error('x'), { code: 'offline', [Symbol.for('manga-list.PluginError')]: true });
    assert.equal(sdk.isPluginError(branded), true, 'a PluginError from another SDK copy is recognized');
    assert.throws(() => new sdk.PluginError('unauthorized', 'x'), /not a contract error code/);
});

test('perEntry: one result per entry, in order; a failure stays with its entry', async () => {
    const out = await sdk.perEntry(['a', 'b', 'c'], async (id) => {
        if (id === 'b') throw new sdk.PluginError('not_found', 'gone');
        return { value: id };
    });
    assert.deepEqual(out, [
        { value: 'a', pluginEntryId: 'a', success: true },
        { pluginEntryId: 'b', success: false, error: { code: 'not_found', message: 'gone' } },
        { value: 'c', pluginEntryId: 'c', success: true },
    ]);
    const plain = await sdk.perEntry([{ pluginEntryId: 'x' }], async () => { throw new Error('boom'); });
    assert.equal(plain[0].error?.code, 'source_error');
});

test('markCached and notFoundEntry give the contract\'s shapes', () => {
    assert.deepEqual(sdk.markCached({ pluginEntryId: '1' }, new Date(0)), { pluginEntryId: '1', cached: true, fetchedAt: '1970-01-01T00:00:00.000Z' });
    assert.deepEqual(sdk.notFoundEntry('1').error.code, 'not_found');
});

test('validators: a contract-shaped result has no problems; omitted nullable keys, linkState and comparison are named', () => {
    assert.deepEqual(sdk.validateResult('pullProgress', { pluginEntryId: '1', status: null, chapter: 3, rating: null, lastUpdated: null }), []);
    assert.match(sdk.validateResult('pullProgress', { pluginEntryId: '1', chapter: 3 }).join(' '), /'status' is missing/);
    assert.match(sdk.validateResult('summarizeEntries', [{ pluginEntryId: '1', success: true, summary: { label: null, status: null, latestChapter: null, lastUpdated: null, linkState: 'linked' } }]).join(' '), /linkState/);
    const listEntry = { pluginEntryId: '1', title: null, canonicalUrl: null, status: 'reading', chapter: null, rating: null, volume: null, listId: null, priority: null, lastUpdated: null, altTitles: null };
    assert.deepEqual(sdk.validateResult('getReadingList', [listEntry]), []);
    assert.match(sdk.validateResult('getReadingList', [{ ...listEntry, comparison: {} }]).join(' '), /comparison/);
    const manifest = { syncOptions: { statusVocabulary: { pull: { reading: 'READING' } } } };
    assert.match(sdk.validateResult('getReadingList', [{ ...listEntry, status: 'READING' }], { manifest }).join(' '), /not a key of syncOptions.statusVocabulary.pull/);
});

test('validators: per-entry arrays are one per input, in order, with contract error codes', () => {
    const ok = [{ pluginEntryId: 'a', success: true }, { pluginEntryId: 'b', success: false, error: { code: 'not_found', message: 'x' } }];
    assert.deepEqual(sdk.validateResult('unsubscribe', ok, { inputIds: ['a', 'b'] }), []);
    assert.match(sdk.validateResult('unsubscribe', ok, { inputIds: ['a'] }).join(' '), /2 results for 1 entries/);
    assert.match(sdk.validateResult('unsubscribe', [{ pluginEntryId: 'a', success: false, error: { code: 'unauthorized', message: 'x' } }]).join(' '), /closed set/);
});

test('every §2 method and own-data read has a validator; the transitional read has left the contract (A27)', () => {
    const methods = new Set([...Object.values(sdk.OFFER_METHODS).flat(), ...sdk.OWN_READ_METHODS]);
    assert.equal(/** @type {any} */ (sdk).TRANSITIONAL_READ_METHODS, undefined);
    for (const m of methods) assert.ok(sdk.VALIDATED_METHODS.includes(m), m);
});

test('a list entry carries altTitles from 4.2.0; a package built earlier is validated without it (A30)', () => {
    const entry = { pluginEntryId: '1', title: 'One', canonicalUrl: null, status: null, chapter: null, rating: null, volume: null, listId: null, priority: null, lastUpdated: null };
    const at = (/** @type {string} */ v) => ({ manifest: { pluginContractVersion: v } });
    assert.match(sdk.validateResult('getReadingList', [entry], at('4.2.0')).join(' '), /'altTitles' is missing/);
    assert.deepEqual(sdk.validateResult('getReadingList', [{ ...entry, altTitles: null }], at('4.2.0')), []);
    assert.deepEqual(sdk.validateResult('getReadingList', [{ ...entry, altTitles: ['Ichi'] }], at('4.2.0')), []);
    assert.match(sdk.validateResult('getReadingList', [{ ...entry, altTitles: [1] }], at('4.2.0')).join(' '), /string\[\] or null/);
    assert.deepEqual(sdk.validateResult('getReadingList', [entry], at('4.1.0')), []);
    assert.match(sdk.validateResult('getReadingList', [{ ...entry, altTitles: 'One' }], at('4.1.0')).join(' '), /string\[\] or null when present/);
});

test('the scoped cache keys by scope, and a null host cache is a miss, never an error', async () => {
    const host = createStubCache();
    const cache = createScopedCache(host);
    await cache.bind('user-a').set('list', [1]);
    await cache.bind('system').set('list', [2]);
    assert.deepEqual(await cache.bind('user-a').get('list'), [1]);
    assert.deepEqual(await cache.bind('system').get('list'), [2]);
    assert.deepEqual([...host.store.keys()].sort(), ['scope:system:list', 'scope:user-a:list']);
    const none = createScopedCache(null).bind('user-a');
    await none.set('k', 1);
    assert.equal(await none.get('k'), null);
    await assert.rejects(createScopedCache(host).bind('').get('k'), /no scope/);
});

test('A31: readThrough answers from the cache unless fresh, and says when the answer was fetched', async () => {
    const host = createStubCache();
    const cache = createScopedCache(host).bind('user-a');
    let fetches = 0;
    const fetch = async () => ({ title: `Solo ${++fetches}` });

    const first = await cache.readThrough('series:1', { ttlSeconds: 60 }, fetch);
    assert.deepEqual([first.value, first.cached], [{ title: 'Solo 1' }, false]);
    assert.match(String(first.fetchedAt), /^\d{4}-\d{2}-\d{2}T/);

    const again = await cache.readThrough('series:1', {}, fetch);
    assert.deepEqual([again.value, again.cached, again.fetchedAt], [{ title: 'Solo 1' }, true, first.fetchedAt]);

    const fresh = await cache.readThrough('series:1', { fresh: true }, fetch);
    assert.deepEqual([fresh.value, fresh.cached, fetches], [{ title: 'Solo 2' }, false, 2]);

    // A value cached before reads recorded their time is cached, its time unknown.
    await cache.set('series:2', { title: 'Old' });
    assert.deepEqual(await cache.readThrough('series:2', {}, fetch), { value: { title: 'Old' }, cached: true, fetchedAt: null });

    // No host cache: every read is the source's.
    const none = createScopedCache(null).bind('user-a');
    assert.equal((await none.readThrough('series:1', {}, fetch)).cached, false);
});

test('A31: an enrich contribution may say it was cached, and when it was fetched', () => {
    const ok = (/** @type {Record<string, unknown>} */ extra) => [{ pluginEntryId: '1', success: true, contribution: { pluginEntryId: '1', syncedAt: 'x', ...extra } }];
    assert.deepEqual(sdk.validateResult('enrich', ok({})), []);
    assert.deepEqual(sdk.validateResult('enrich', ok({ cached: true, fetchedAt: '2026-11-15T00:00:00.000Z' })), []);
    assert.match(sdk.validateResult('enrich', ok({ cached: 'yes' })).join(' '), /'cached' must be a boolean/);
    assert.match(sdk.validateResult('enrich', ok({ fetchedAt: 5 })).join(' '), /'fetchedAt' must be an ISO string/);
});

/** A full 4.4.0 candidate: its detail carries descriptive fields and a display part. */
function fullCandidate() {
    return {
        pluginEntryId: '7', title: 'Seven', altTitles: ['Sette'], confidence: 0.9, canonicalUrl: 'https://example.invalid/series/7',
        detail: {
            displayTitle: 'Seven', altTitles: ['Sette'], description: 'A series.', seriesStatus: 'cancelled', genres: ['Action'],
            authors: ['A. Writer', { name: 'B. Artist', type: 'art' }], year: 2017,
            display: {
                titles: [{ title: 'Seven', kind: 'main', language: 'en' }, { title: '七', kind: 'native', language: 'zh' }],
                descriptions: [{ text: 'A series.\nIn two lines.', language: 'en' }],
                cover: { sizes: [{ url: 'https://example.invalid/c/7.webp', width: 512 }], placeholder: { blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj' } },
                contentRating: 'suggestive', statusText: 'Cancelled (2019)', dates: { started: '2017-01-01' },
                chapters: { latest: 120 }, tags: [{ name: 'Isekai', group: 'Theme', spoiler: true }],
                ratings: [{ source: 'Example', value: 7.5, scale: 10, votes: 120 }], popularity: { follows: 2297 },
                links: [{ label: 'Listed on Site B', url: 'https://site-b.invalid/series/7', type: 'site' }],
                site: { id: 'site-a', label: 'Site A', path: '/series/7' }, progress: { chapter: 118 },
                folder: { path: 'D:/manga/Seven', exists: true },
            },
        },
    };
}

test('4.4.0: the contract\'s vocabularies, and A36\'s result cap within 1–25', () => {
    assert.ok(sdk.SERIES_STATUSES.includes('cancelled'), 'A34');
    assert.deepEqual([...sdk.CONTENT_RATINGS], ['safe', 'suggestive', 'erotica', 'pornographic']);
    assert.equal(sdk.RESULT_CAP_SETTING, 'search.resultCap');
    assert.equal(sdk.resultCapOf({}), 25);
    assert.equal(sdk.resultCapOf(null), 25);
    assert.equal(sdk.resultCapOf({ 'search.resultCap': 10 }), 10);
    assert.equal(sdk.resultCapOf({ 'search.resultCap': 50 }), 25, 'never above the ceiling');
    assert.equal(sdk.resultCapOf({ 'search.resultCap': 0 }), 25, 'a cap below 1 is the default');
});

test('A32–A34: a candidate\'s detail, and its display part, validate when they are the contract\'s', () => {
    assert.deepEqual(sdk.validateResult('search', [fullCandidate()]), []);
    assert.deepEqual(sdk.validateResult('search', [{ pluginEntryId: '8', title: 'Thin', confidence: 1, canonicalUrl: null, detail: {} }]), [], 'a thin record');
    assert.deepEqual(sdk.validateResult('search', [{ pluginEntryId: '9', title: 'No detail', confidence: 1, canonicalUrl: null }]), [], 'a 4.3.0 candidate');
});

test('A32: detail never repeats the candidate\'s identity, and a field the source does not hold is absent', () => {
    const c = fullCandidate();
    Object.assign(c.detail, { pluginEntryId: '7', syncedAt: '2026-11-20T00:00:00.000Z' });
    const problems = sdk.validateResult('search', [c]).join(' ');
    assert.match(problems, /detail\.pluginEntryId: the candidate holds the record's identity/);
    assert.match(problems, /detail\.syncedAt: the candidate holds the record's identity/);
    const empty = fullCandidate();
    Object.assign(empty.detail, { description: '', genres: [] });
    Object.assign(empty.detail.display, { magazine: null });
    const emptyProblems = sdk.validateResult('search', [empty]).join(' ');
    assert.match(emptyProblems, /detail\.description: a field the source does not hold is absent/);
    assert.match(emptyProblems, /detail\.genres: a field the source does not hold is absent/);
    assert.match(emptyProblems, /display\.magazine: a field the source does not hold is absent/);
});

test('A33: the display part\'s vocabularies, a rating within its scale, and no field outside §2.6', () => {
    const c = fullCandidate();
    Object.assign(c.detail.display, {
        contentRating: 'adult',
        ratings: [{ source: 'Example', value: 12, scale: 10 }],
        titles: [{ title: 'Seven', kind: 'matched' }],
        mood: 'grim',
    });
    Object.assign(c.detail, { seriesStatus: 'paused' });
    const problems = sdk.validateResult('search', [c]).join(' ');
    assert.match(problems, /contentRating: 'adult' is not one of/);
    assert.match(problems, /ratings\[0\]\.value: must be a number within 0–scale/);
    assert.match(problems, /titles\[0\]\.kind: must be one of main, alternate, native, romanized/);
    assert.match(problems, /display\.mood: not a PluginEntryDisplay field/);
    assert.match(problems, /seriesStatus: 'paused' is not one of/);
});

test('A33: lookup answers its display part, validated the same way', () => {
    const detail = { pluginEntryId: '7', canonicalUrl: null, syncedAt: 'x', seriesStatus: 'cancelled', display: fullCandidate().detail.display };
    assert.deepEqual(sdk.validateResult('lookup', detail), []);
    assert.match(sdk.validateResult('lookup', { ...detail, display: { ratings: [{ source: 'x', value: 1, scale: 0 }] } }).join(' '), /scale: must be a number above 0/);
    assert.match(sdk.validateResult('lookup', { ...detail, seriesStatus: 'paused' }).join(' '), /lookup\.seriesStatus: 'paused'/);
});

test('A39: a chapter carries its number and pages where the source states them, each checked when present', () => {
    const chapter = { id: 'c1', label: 'Ch. 10.5', ordering: 1, language: 'en' };
    const list = (c) => ({ chapters: [c], availableLanguages: ['en'] });
    assert.deepEqual(sdk.validateResult('listChapters', list(chapter)), [], 'both left out: the source states none');
    assert.deepEqual(sdk.validateResult('listChapters', list({ ...chapter, chapterNumber: 10.5, pageCount: 18 })), []);
    assert.deepEqual(sdk.validateResult('listChapters', list({ ...chapter, chapterNumber: 0, pageCount: 0 })), []);
    assert.match(sdk.validateResult('listChapters', list({ ...chapter, chapterNumber: '10' })).join(' '), /'chapterNumber' must be a finite number/);
    assert.match(sdk.validateResult('listChapters', list({ ...chapter, chapterNumber: -1 })).join(' '), /'chapterNumber' must be a finite number not below 0/);
    assert.match(sdk.validateResult('listChapters', list({ ...chapter, chapterNumber: null })).join(' '), /'chapterNumber'/, 'left out, never null');
    assert.match(sdk.validateResult('listChapters', list({ ...chapter, pageCount: 2.5 })).join(' '), /'pageCount' must be a whole number/);
    assert.match(sdk.validateResult('listChapters', list({ ...chapter, language: undefined })).join(' '), /'language' must be a string/);
});

test('the token cache: a set is usable while unexpired; an expired one is kept as previous', () => {
    let now = 1000;
    const tokens = new TokenCache({ now: () => now });
    tokens.set('a', { access: { value: 'x', expiresAt: 2000 }, refresh: { value: 'r' } });
    assert.ok(tokens.getUsable('a'));
    now = 3000;
    assert.equal(tokens.getUsable('a'), null);
    assert.equal(tokens.getAny('a')?.refresh.value, 'r');
    assert.equal(tokens.getUsable('b'), null);
});

test('the generic SettingsClass reads the document at settingsPath and overlays the user\'s saved values', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-settings-'));
    const file = path.join(dir, 'x-api-settings.json');
    fs.writeFileSync(file, JSON.stringify({ metadata: { componentName: 'XAPI', settingsContractVersion: '1.0.0' }, schema: { a: {} }, settings: { a: 1, b: 2 } }));
    const SettingsClass = sdk.createSettingsClass(null);
    const userSettingsService = {
        /** @param {number} userId @param {string} component @param {string} key */
        getUserSetting(userId, component, key) {
            return userId === 7 && component === 'XAPI' && key === 'b' ? { value: 20 } : null;
        },
    };
    const anonymous = await /** @type {any} */ (SettingsClass).init({ settingsPath: file });
    assert.deepEqual(anonymous.getAll(), { a: 1, b: 2 });
    const user = await /** @type {any} */ (SettingsClass).init({ settingsPath: file, userSettingsService, userId: 7 });
    assert.deepEqual(user.getAll(), { a: 1, b: 20 });
    assert.deepEqual(user.toLegacyFormat(), user.getAll());
    assert.equal(user.componentName, 'XAPI');
    assert.deepEqual(user.getSchema(), { a: {} });
    assert.equal(user.getMetadata().componentName, 'XAPI');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the SettingsClass refuses a document without its three sections or of another settings major', () => {
    assert.throws(() => sdk.createSettingsClass(/** @type {any} */ ({ metadata: { componentName: 'X' }, schema: {} })), /metadata, schema and settings/);
    assert.throws(() => sdk.createSettingsClass(/** @type {any} */ ({ metadata: { componentName: 'X', settingsContractVersion: '2.0.0' }, schema: {}, settings: {} })), /settingsContractVersion/);
});

test('A41 (4.7.0): the settings document 1.1.0 says where its settings show; a 1.0.0 document still loads', () => {
    assert.doesNotThrow(() => sdk.createSettingsClass(/** @type {any} */ ({ metadata: { componentName: 'Old', settingsContractVersion: '1.0.0' }, schema: {}, settings: {} })));
    const doc = /** @type {any} */ ({
        metadata: {
            componentName: 'XAPI', settingsContractVersion: '1.1.0',
            categories: [{ id: 'general', label: 'Search', page: 'X', pageOrder: 10, group: 'Plugin settings', groupOrder: 50, order: 10 }],
        },
        schema: {
            'search.resultCap': { type: 'number', category: 'general', label: 'Results kept per search', helpText: 'At most 25.' },
            'api.baseUrl': { type: 'string', category: 'general' },
            'stray.key': { type: 'string', category: 'nowhere', label: 'Stray' },
            'login.password': { type: 'credential', category: 'general' },
        },
        settings: {},
    });
    const placement = sdk.checkSettingsPlacement(doc);
    assert.deepEqual(placement.problems, []);
    assert.deepEqual(placement.warnings, [
        "setting 'api.baseUrl' has no label: the Settings modal shows its key",
        "setting 'stray.key' is on card 'nowhere', which metadata.categories does not declare",
    ]);
    const bad = /** @type {any} */ ({ metadata: { componentName: 'Y', categories: [{ id: 'a', page: '', groupOrder: 'first' }] }, schema: { k: { label: 3 } }, settings: {} });
    assert.deepEqual(sdk.checkSettingsPlacement(bad).problems, [
        "card 'a': page must be a non-empty string",
        "card 'a': groupOrder must be a number",
        "setting 'k': label must be a string",
    ]);
});

test('the contract version is the package version (4.14.0: A56–A58)', () => {
    assert.equal(sdk.PLUGIN_CONTRACT_VERSION, '4.14.0');
    assert.equal(sdk.PLUGIN_CONTRACT_VERSION, require('../package.json').version);
});

test('A42 (4.8.0): the settings document 1.2.0 may give a page its icon and sentence; a 1.1.0 document still loads', () => {
    assert.equal(sdk.PLUGIN_SETTINGS_CONTRACT_VERSION, '1.2.0');
    assert.doesNotThrow(() => sdk.createSettingsClass(/** @type {any} */ ({ metadata: { componentName: 'Old', settingsContractVersion: '1.1.0' }, schema: {}, settings: {} })));
    const doc = /** @type {any} */ ({
        metadata: {
            componentName: 'XAPI', settingsContractVersion: '1.2.0',
            categories: [
                { id: 'general', label: 'Search', page: 'X', pageOrder: 10, pageIcon: 'package', pageDescription: 'How Manga List works with X.', order: 10 },
                { id: 'more', label: 'More', page: 'X', order: 20 },
            ],
        },
        schema: { 'search.resultCap': { type: 'number', category: 'general', label: 'Results kept per search' } },
        settings: {},
    });
    assert.deepEqual(sdk.checkSettingsPlacement(doc), { problems: [], warnings: [] });
    const bad = /** @type {any} */ ({
        metadata: { componentName: 'Y', categories: [{ id: 'a', pageIcon: '', pageDescription: 7 }, { id: 'b', pageIcon: ['package'], pageDescription: '  ' }] },
        schema: {},
        settings: {},
    });
    assert.deepEqual(sdk.checkSettingsPlacement(bad).problems, [
        "card 'a': pageIcon must be a non-empty string",
        "card 'a': pageDescription must be a non-empty string",
        "card 'b': pageIcon must be a non-empty string",
        "card 'b': pageDescription must be a non-empty string",
    ]);
});

test('A50 (4.12.0): the latest chapter is answered where it is declared, a number not below 0 or null', () => {
    const live = (/** @type {any} */ extra) => ({ status: 'ok', data: { pluginEntryId: '1', fetchedAt: '2026-12-28T00:00:00Z', sections: [], ...extra } });
    const declares = { pluginContractVersion: '4.12.0', watchOptions: { latestChapter: true } };
    const silent = { pluginContractVersion: '4.12.0' };
    const older = { pluginContractVersion: '4.8.0' };
    const problems = (/** @type {any} */ extra, /** @type {any} */ manifest) => sdk.validateResult('queryLive', live(extra), { manifest });

    for (const value of [386, 86.5, 0, null]) assert.deepEqual(problems({ latestChapter: value }, declares), [], String(value));
    for (const value of ['386', NaN, Infinity, -1]) assert.match(problems({ latestChapter: value }, declares)[0], /not below 0, or null \(A50\)/, String(value));
    assert.match(problems({}, declares)[0], /'latestChapter' is missing/);
    assert.deepEqual(problems({}, silent), []);
    assert.deepEqual(problems({ latestChapter: null }, silent), []);
    assert.match(problems({ latestChapter: 3 }, silent)[0], /only by a plugin declaring/);
    assert.deepEqual(problems({ latestChapter: 'x' }, older), [], 'a package built before 4.12.0 is judged as before');
    assert.deepEqual(sdk.validateResult('queryLive', { status: 'not_found' }, { manifest: /** @type {any} */ (declares) }), []);

    const summary = (/** @type {any} */ latestChapter, /** @type {any} */ manifest) => sdk.validateResult('summarizeEntries',
        [{ pluginEntryId: '1', success: true, summary: { label: null, status: null, latestChapter, lastUpdated: null } }], { manifest, inputIds: ['1'] });
    assert.deepEqual(summary(12, declares), []);
    assert.deepEqual(summary(null, declares), []);
    assert.deepEqual(summary(12, older), []);
    assert.match(summary(12, silent)[0], /only by a plugin declaring/);
});

test('A53 (4.13.0): when the source looked its latest chapter up is an ISO time with its zone, beside a number only', () => {
    const declares = { pluginContractVersion: '4.13.0', watchOptions: { latestChapter: true, latestChapterKind: 'count' } };
    const problems = (/** @type {any} */ extra, /** @type {any} */ manifest = declares) => sdk.validateResult('queryLive',
        { status: 'ok', data: { pluginEntryId: '1', fetchedAt: '2026-12-29T00:00:00Z', sections: [], ...extra } }, { manifest });

    for (const latestChapterAsOf of ['2026-12-28T20:26:00.000Z', '2026-12-28T20:26:00-06:00', '2026-12-28T20:26Z']) {
        assert.deepEqual(problems({ latestChapter: 145, latestChapterAsOf }), [], latestChapterAsOf);
    }
    assert.deepEqual(problems({ latestChapter: 145 }), [], 'left out, the number is as of the read');
    for (const latestChapterAsOf of ['2026-12-28 20:26:00', '2026-12-28T20:26:00', '2026-12-28', '2026-13-45T00:00:00Z', 1798000000, null]) {
        assert.match(problems({ latestChapter: 145, latestChapterAsOf })[0], /ISO date-time with its zone/, String(latestChapterAsOf));
    }
    assert.match(problems({ latestChapter: null, latestChapterAsOf: '2026-12-28T20:26:00Z' })[0], /there is no number \(A53\)/);
    assert.deepEqual(problems({ latestChapter: 145, latestChapterAsOf: 'x' }, { ...declares, pluginContractVersion: '4.12.0' }), [], 'a package built before 4.13.0 is judged as before');
});

test('A56 (4.14.0): a record names its entries at the sources the manifest declares, and only those', () => {
    const manifest = /** @type {any} */ ({ pluginName: 'here', pluginContractVersion: '4.14.0', searchOptions: { namesEntriesOf: ['there'] } });
    const entry = { pluginName: 'there', pluginEntryId: '42' };
    /** Each read that carries a record. @param {unknown} sameAs @param {any} [judgedBy] */
    const problems = (sameAs, judgedBy = manifest) => [
        sdk.validateResult('search', [{ pluginEntryId: '1', title: 'One', confidence: 1, canonicalUrl: null, detail: { displayTitle: 'One', sameAs } }], { manifest: judgedBy }),
        sdk.validateResult('lookup', { pluginEntryId: '1', canonicalUrl: null, sameAs }, { manifest: judgedBy }),
        sdk.validateResult('enrich', [{ pluginEntryId: '1', success: true, contribution: { pluginEntryId: '1', syncedAt: '2027-01-01T00:00:00Z', sameAs } }], { manifest: judgedBy, inputIds: ['1'] }),
    ];
    for (const found of problems([entry])) assert.deepEqual(found, []);
    for (const found of problems(undefined)) assert.deepEqual(found, []);
    for (const found of problems([])) assert.match(found.join(' '), /absent where the record names none/);
    for (const found of problems('42')) assert.match(found.join(' '), /a list of \{ pluginName, pluginEntryId \}/);
    for (const bad of [{ pluginName: 'there' }, { pluginName: 'there', pluginEntryId: 42 }, { pluginName: '', pluginEntryId: '42' }, null]) {
        for (const found of problems([bad])) assert.match(found.join(' '), /both non-empty strings \(A56\)/);
    }
    for (const found of problems([{ ...entry, pluginName: 'elsewhere' }])) assert.match(found.join(' '), /'elsewhere' is not in searchOptions.namesEntriesOf/);
    for (const found of problems([entry], { ...manifest, searchOptions: undefined })) assert.match(found.join(' '), /not in searchOptions.namesEntriesOf/);
    for (const found of problems([entry], null)) assert.deepEqual(found, [], 'with no manifest, the shape alone');
    assert.deepEqual(problems('anything', { pluginName: 'here', pluginContractVersion: '4.13.0' })[1], [], 'a package built before 4.14.0 is judged as before');
});

test('A57, A58: what a search is handed, read for one source and for one record', () => {
    const options = { sameAs: [{ pluginName: 'a', pluginEntryId: '1' }, { pluginName: 'b', pluginEntryId: '2' }, { pluginName: 'a', pluginEntryId: '3' }, { pluginName: 'a', pluginEntryId: '1' }] };
    assert.deepEqual(sdk.linkedEntryIds(options, 'a'), ['1', '3']);
    assert.deepEqual(sdk.linkedEntryIds(options, 'c'), []);
    for (const none of [undefined, null, {}, { sameAs: /** @type {any} */ ('1') }]) assert.deepEqual(sdk.linkedEntryIds(none, 'a'), []);

    const wanted = { types: ['Manga', 'Original English Language', 'oel'] };
    for (const type of ['manga', ' MANGA ', 'OEL', '', undefined, null]) assert.equal(sdk.isTypeWanted(type, wanted), true, String(type));
    for (const type of ['Novel', 'Artbook']) assert.equal(sdk.isTypeWanted(type, wanted), false, type);
    for (const none of [undefined, null, {}, { types: [] }, { types: [' '] }]) assert.equal(sdk.isTypeWanted('Novel', none), true);
});
