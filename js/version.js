/**
 * LoadPulse version constants.
 * VERSION and VERSION_LABEL are the single source of truth for the v33 release
 * across package.json and exports. CACHE_NAME is bumped independently in sw.js
 * to invalidate the service-worker cache whenever cached assets change.
 */
export const VERSION = '33.0.0';
export const VERSION_LABEL = 'v33';
export const CACHE_NAME = 'loadpulse-v37';
