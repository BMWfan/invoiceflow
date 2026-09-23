// The extension is held together by message strings, not by imports: popup →
// background → content script → plugin → offscreen → Paperless. Nothing in the
// static toolchain checks those strings, and renaming one has broken the chain
// twice (the plugin global, and GET_INVOICES_PAGE). These tests pair every
// sender with its handler in both directions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/load-script.mjs';

const all = (src, re) => [...src.matchAll(re)].map(m => m[1]);
const set = arr => new Set(arr);

const background = readSource('src/background.js');
const content    = readSource('src/content.js');
const popup      = readSource('src/popup.js');
const options    = readSource('src/options.js');
const offscreen  = readSource('src/offscreen.js');

// Legacy aliases: handled on purpose for old plugins, never sent by DocFlow.
const LEGACY_INBOUND = new Set(['GET_INVOICES', 'GET_INVOICES_PAGE', 'FETCH_INVOICE']);
// Known gap: the options page calls Paperless directly instead of going through
// the offscreen document, so these handlers have no sender yet. Direct calls
// bypass the mTLS-capable fetch context (see offscreen.html).
const UNUSED_OFFSCREEN = new Set(['GET_TAGS', 'GET_CUSTOM_FIELDS', 'GET_DOCUMENT_TYPES', 'GET_CORRESPONDENTS']);

const sentToTab       = set(all(background, /action:\s*'([A-Z_]+)'/g));
const handledByTab    = set(all(content, /message\.action === '([A-Z_]+)'/g));
const sentToWorker    = set([...all(popup, /action:\s*'([A-Z_]+)'/g), ...all(options, /action:\s*'([A-Z_]+)'/g)]);
const handledByWorker = set(all(background, /msg\.action === '([A-Z_]+)'/g));
const sentToOffscreen = set(all(background, /paperless\('([A-Z_]+)'/g));
const handledOffscreen = set(all(offscreen, /case '([A-Z_]+)':/g));
const emitted         = set(all(background, /emit\(\{\s*type:\s*'([A-Z_]+)'/g));
const handledInPopup  = set(all(popup, /case '([A-Z_]+)':/g));

test('the scan finds the protocol at all (guards against a silently empty regex)', () => {
  for (const [name, s] of Object.entries({ sentToTab, handledByTab, sentToWorker, handledByWorker, sentToOffscreen, handledOffscreen, emitted, handledInPopup })) {
    assert.ok(s.size >= 3, `${name} has only ${s.size} entries — the scan pattern is probably wrong`);
  }
});

test('every action the worker sends into a tab is handled by the content script', () => {
  for (const action of sentToTab) {
    if (action === 'START_DOWNLOAD' || action === 'CANCEL_DOWNLOAD' || action === 'GET_STATUS' || action === 'SAP_CONFIG_UPDATED') continue; // worker-internal
    assert.ok(handledByTab.has(action), `background sends ${action}, content.js does not handle it`);
  }
});

test('every action the content script handles is either sent or a documented legacy alias', () => {
  for (const action of handledByTab) {
    if (LEGACY_INBOUND.has(action)) continue;
    assert.ok(sentToTab.has(action) || action === 'PING', `content.js handles ${action}, nobody sends it`);
  }
});

test('every action popup and options send is handled by the service worker', () => {
  for (const action of sentToWorker) {
    assert.ok(handledByWorker.has(action), `${action} is sent to the worker but not handled there`);
  }
});

test('every action the service worker handles is sent by popup or options', () => {
  for (const action of handledByWorker) {
    assert.ok(sentToWorker.has(action), `background handles ${action}, nobody sends it`);
  }
});

test('every offscreen action the worker calls is handled, and unused handlers are declared', () => {
  for (const action of sentToOffscreen) {
    assert.ok(handledOffscreen.has(action), `background calls paperless('${action}') but offscreen.js has no case for it`);
  }
  for (const action of handledOffscreen) {
    if (UNUSED_OFFSCREEN.has(action)) continue;
    assert.ok(sentToOffscreen.has(action), `offscreen.js handles ${action}, nobody calls it`);
  }
});

test('the known offscreen gap has not silently grown or been fixed without updating this test', () => {
  const unusedNow = [...handledOffscreen].filter(a => !sentToOffscreen.has(a)).sort();
  assert.deepEqual(unusedNow, [...UNUSED_OFFSCREEN].sort(),
    'offscreen handlers without a caller changed — update UNUSED_OFFSCREEN and the options page if the gap was closed');
});

test('every progress event the worker emits is handled by the popup', () => {
  for (const type of emitted) {
    assert.ok(handledInPopup.has(type), `background emits ${type}, popup.js ignores it`);
  }
});

test('every progress event the popup handles is emitted by the worker', () => {
  for (const type of handledInPopup) {
    assert.ok(emitted.has(type), `popup.js handles ${type}, background never emits it`);
  }
});

test('worker and offscreen agree on the offscreen message target', () => {
  assert.match(background, /target:\s*'offscreen'/);
  assert.match(offscreen, /msg\.target !== 'offscreen'/);
});

test('content script and plugins agree on the plugin global and its methods', () => {
  assert.match(content, /window\.DocFlowPlugin \?\? window\.InvoiceFlowPlugin/);
  for (const method of ['getDocuments', 'fetchDocument', 'getDocumentsFromCurrentPage']) {
    assert.match(content, new RegExp(`plugin\\.${method}\\b`), `content.js never calls plugin.${method}`);
  }
  const amazon = readSource('src/plugins/amazon.js');
  assert.match(amazon, /async getDocumentsFromCurrentPage\(/);
});

test('the source config is forwarded on both tab messages that plugins receive', () => {
  assert.match(background, /action: 'GET_DOCUMENTS',[^}]*sourceConfig/);
  assert.match(background, /action: 'FETCH_DOCUMENT',[^}]*sourceConfig/);
  assert.match(content, /getter\.call\(plugin, message\.dateFrom, message\.dateTo, message\.sourceConfig\)/);
  assert.match(content, /fetcher\.call\(plugin, message\.url, message\.sourceConfig\)/);
});
