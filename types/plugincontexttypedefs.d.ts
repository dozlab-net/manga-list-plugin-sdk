/**
 * The context the host injects at WrapperClass.init() (contract §3). Adding a field is a minor bump;
 * removing or changing one is a major. From 4.11.0 (A47) it is built in the plugin's own process, `cache`
 * reaching the host's adapter through the host.
 */

import type { PluginCacheAdapterLike, PluginServiceSettings } from './plugintypedefs';

export interface PluginContextUtils {
  /** NFKD-normalise, strip filesystem-unsafe characters, collapse whitespace, lowercase, trim. */
  sanitizeForSearch(text: string): string;
}

export interface PluginContextLike {
  utils: PluginContextUtils;
  /** The host's HTTP client instance; the SDK's http wraps it. */
  http: unknown;
  /** Null when the host's cache is disabled: every read a miss, every write a no-op. */
  cache: PluginCacheAdapterLike | null;
}

/**
 * The plugin's settings as the host gives them at WrapperClass.init() (A48, 4.11.0): read-only, over the
 * values the host resolved from the plugin's settings file. The SDK's wrapper reads `getAll()` only when
 * `serviceSettings` is missing.
 */
export interface PluginApiSettings {
  /** The settings document's `metadata.componentName`, when it has one. */
  readonly componentName: string | undefined;
  /** A copy of every resolved value. */
  getAll(): PluginServiceSettings;
  get(key: string): unknown;
  getSetting(key: string): unknown;
  /** A copy of the settings document's `metadata`, or null without a document. */
  getMetadata(): Record<string, unknown> | null;
  /** The settings document's `schema`, or undefined without a document. */
  getSchema(): Record<string, unknown> | undefined;
}

export interface PluginWrapperInitOptions {
  context: PluginContextLike;
  apiSettings?: PluginApiSettings | null;
  serviceSettings?: PluginServiceSettings | null;
}
