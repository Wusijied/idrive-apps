// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';

const assert = require('assert');
const EventEmitter = require('events');
const { HudEngine } = require('../../../native/waze-on-cluster/hud/hud_daemon.js');
const Font = require('../../../native/waze-on-cluster/hud/hud_font.js');
const nav = require('../../../native/waze-on-cluster/hud/hud_navigation.js');
const prompts = require('../../../native/waze-on-cluster/hud/hud_panel_prompts.js');
const PanelOutput = require('../../../native/waze-on-cluster/hud/hud_panel_output.js');

const font = new Font(require('../../../native/waze-on-cluster/hud/hud_font_data.js'));
const route = nav.snapshot({
    state: 'navigating', direction: 'left', distanceM: 320, nextRoad: '示例道路',
    remainingTimeS: 900, remainingDistanceM: 12500, lanes: [
        { directions: ['straight'], recommended: true, follow: ['straight'] },
        { directions: ['left'], recommended: true, follow: ['left'] }
    ]
});
const frames = prompts.render(route, font, 1800000000000);
assert.strictEqual(frames.showTurn, true);
assert.strictEqual(frames.showEta, true);
assert.strictEqual(frames.turn.length, prompts.turnWidth * prompts.turnHeight * 4);
assert.strictEqual(frames.eta.length, prompts.etaWidth * prompts.etaHeight * 4);
assert(frames.turn.some((value, i) => i % 4 === 3 && value > 0), 'turn card has visible pixels');
assert(frames.eta.some((value, i) => i % 4 === 3 && value > 0), 'ETA capsule has visible pixels');
assert.strictEqual(frames.turn[3], 0, 'turn prompt background remains transparent');
assert.strictEqual(frames.eta[3], 0, 'ETA prompt background remains transparent');
assert(frames.turn.some((value, i) => i % 4 === 0 && value === 0 && frames.turn[i + 1] === 187 && frames.turn[i + 2] === 255),
    'turn prompt uses the blue navigation instruction color');

const inactive = prompts.render(nav.snapshot({ state: 'inactive' }), font, 1800000000000);
assert.strictEqual(inactive.showTurn, false);
assert.strictEqual(inactive.showEta, false);

class FakeRender extends EventEmitter {
    constructor() {
        super();
        this.backend = 'id7';
        this.targets = 'panel:1920x720,hud:800x480';
        this.ready = false;
        this.closed = false;
        this.layers = [];
        this.frames = [];
        this.changes = [];
    }
    connect() {}
    image(options) { this.layers.push(options); return this.layers.length; }
    pixels(ref, rects, pixels) { this.frames.push({ ref, rects, pixels }); }
    set(ref, changes) { this.changes.push({ ref, changes }); }
    close() { this.closed = true; }
}
const fakeRender = new FakeRender();
const output = new PanelOutput('/unused', { info() {}, warn() {} }, fakeRender);
fakeRender.ready = true;
fakeRender.emit('ready');
assert.deepStrictEqual(fakeRender.layers.map(layer => [layer.target, layer.x, layer.y, layer.w, layer.h]), [
    ['panel', 760, 18, prompts.turnWidth, prompts.turnHeight],
    ['panel', 700, 628, prompts.etaWidth, prompts.etaHeight]
]);
output.setPromptPositions(40, -10, -20, 15, 0, 0, 0, 0);
assert(fakeRender.changes.some(change => change.ref === 1 && change.changes.x === 800 && change.changes.y === 8),
    'cluster turn prompt moves independently');
assert(fakeRender.changes.some(change => change.ref === 2 && change.changes.x === 680 && change.changes.y === 643),
    'cluster ETA prompt moves independently');
output.update(route, font);
assert.strictEqual(fakeRender.frames.length, 2, 'both prompt layers receive image pixels');
assert(fakeRender.changes.some(change => change.ref === 1 && change.changes.visible));
assert(fakeRender.changes.some(change => change.ref === 2 && change.changes.visible));
output.update(null, font);
assert(fakeRender.changes.some(change => change.ref === 1 && change.changes.visible === false));
assert(fakeRender.changes.some(change => change.ref === 2 && change.changes.visible === false));
output.setHudPositions(30, -10, -20, 10);
output.setHudEnabled(true);
assert.deepStrictEqual(fakeRender.layers.slice(2).map(layer => [layer.target, layer.x, layer.y, layer.w, layer.h]), [
    ['hud', 270, 2, 320, 80],
    ['hud', 172, 426, 416, 52]
], 'HUD prompts use separate in-bounds positions');
assert.deepStrictEqual(fakeRender.layers.slice(2).map(layer => [layer.iw, layer.ih, layer.sampling]), [
    [prompts.turnWidth, prompts.turnHeight, 'bilinear'],
    [prompts.etaWidth, prompts.etaHeight, 'bilinear']
], 'smaller HUD prompt layers scale the original pixels smoothly');
output.setPromptScale(110, 80, 120, 70);
assert(fakeRender.changes.some(change => change.ref === 1 &&
    change.changes.w === Math.round(prompts.turnWidth * 1.1) &&
    change.changes.h === Math.round(prompts.turnHeight * 1.1)),
    'cluster turn prompt scale changes its layer size');
assert(fakeRender.changes.some(change => change.ref === 2 &&
    change.changes.w === Math.round(prompts.etaWidth * 0.8) &&
    change.changes.h === Math.round(prompts.etaHeight * 0.8)),
    'cluster ETA prompt scale changes its layer size');
assert(fakeRender.changes.some(change => change.ref === 3 &&
    change.changes.w === 384 && change.changes.h === 96),
    'HUD turn prompt scale changes its displayed size');
assert(fakeRender.changes.some(change => change.ref === 4 &&
    change.changes.w === Math.round(416 * 0.7) && change.changes.h === Math.round(52 * 0.7)),
    'HUD ETA prompt scale changes its displayed size');
fakeRender.frames.length = 0;
output.update(route, font);
assert.strictEqual(fakeRender.frames.length, 4, 'each panel and HUD overlay receives navigation pixels');
assert(fakeRender.changes.some(change => change.ref === 3 && change.changes.visible));
assert(fakeRender.changes.some(change => change.ref === 4 && change.changes.visible));
output.close();
assert.strictEqual(fakeRender.closed, true);

let panelOutput;
const engine = new HudEngine({
    nativeGuidance: { supported: () => false, stop() {} },
    traffic: { reset() {}, read: () => Promise.resolve(null) },
    fontLoader: () => font,
    panelOutputFactory: () => (panelOutput = {
        updates: [], closed: false, panelEnabled: false, hudEnabled: false,
        setPanelEnabled(value) { this.panelEnabled = value; },
        setHudEnabled(value) { this.hudEnabled = value; },
        setPromptPositions(clusterX, clusterY, clusterEtaX, clusterEtaY, x, y, etaX, etaY) {
            this.clusterTurnOffsetX = clusterX; this.clusterTurnOffsetY = clusterY;
            this.clusterEtaOffsetX = clusterEtaX; this.clusterEtaOffsetY = clusterEtaY;
            this.hudTurnOffsetX = x; this.hudTurnOffsetY = y; this.hudEtaOffsetX = etaX; this.hudEtaOffsetY = etaY;
        },
        setPromptScale(clusterTurn, clusterEta, turn, eta) {
            this.clusterTurnScale = clusterTurn; this.clusterEtaScale = clusterEta;
            this.hudTurnScale = turn; this.hudEtaScale = eta;
        },
        update(state) { this.updates.push(state); },
        close() { this.closed = true; }
    })
});
engine.settings({ cluster: 1, hud: 0, hud_simple: 0, cluster_turn_offset_x: 30, cluster_eta_offset_y: -20 });
assert.strictEqual(engine.shouldRun(), true, 'cluster map enables background navigation');
engine.handleNav(route);
assert.strictEqual(panelOutput.updates[panelOutput.updates.length - 1].direction, 'left');
assert.deepStrictEqual([panelOutput.clusterTurnOffsetX, panelOutput.clusterEtaOffsetY], [30, -20]);
engine.settings({ cluster: 1, hud: 0, hud_simple: 0, cluster_turn_offset_x: 45, cluster_eta_offset_y: -30 });
assert.deepStrictEqual([panelOutput.clusterTurnOffsetX, panelOutput.clusterEtaOffsetY], [45, -30],
    'position-only settings updates move live cluster layers');
engine.handleNav(nav.snapshot({ state: 'inactive' }));
assert.strictEqual(panelOutput.updates[panelOutput.updates.length - 1], null, 'navigation end clears prompts');
engine.settings({ cluster: 0, hud: 0, hud_simple: 0 });
assert.strictEqual(panelOutput.closed, true, 'turning off both displays releases prompt layers');
assert.strictEqual(engine.shouldRun(), false);
engine.settings({ cluster: 0, hud: 1, hud_simple: 0, hud_turn_offset_x: 20, hud_eta_offset_y: -10,
    hud_turn_scale_pct: 120, hud_eta_scale_pct: 80 });
engine.handleNav(route);
assert.strictEqual(panelOutput.panelEnabled, false);
assert.strictEqual(panelOutput.hudEnabled, true, 'the regular HUD map enables HUD navigation overlays');
assert.deepStrictEqual([panelOutput.hudTurnOffsetX, panelOutput.hudEtaOffsetY], [20, -10]);
assert.deepStrictEqual([panelOutput.hudTurnScale, panelOutput.hudEtaScale], [120, 80],
    'daemon forwards HUD prompt scale to overlay output');
engine.settings({ cluster: 0, hud: 0, hud_simple: 1 });
assert.strictEqual(engine.hudPromptsEnabled, false, 'structured HUD mode does not create duplicate overlays');
engine.stop();

console.log('通过：顶部转向卡、底部到达时间、无导航清屏及仪表地图启停');

async function testBackgroundNavigationQuery() {
    let queries = 0, latest;
    const backgroundEngine = new HudEngine({
        nativeGuidance: {
            supported: () => true,
            read: () => {
                queries++;
                return Promise.resolve({ events: [{ type: 'intersection', value: {
                    direction: 'LEFT', formattedDistance: { distance: '320', unit: 'METER' }
                } }] });
            },
            stop() {}
        },
        traffic: { reset() {}, read: () => Promise.resolve(null) },
        fontLoader: () => font,
        panelOutputFactory: () => ({ update(state) { latest = state; }, close() {} })
    });
    backgroundEngine.settings({ cluster: 1, hud: 0, hud_simple: 0 });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert(queries > 0, 'cluster-only mode queries BMW guidance while the HUD is off');
    assert.strictEqual(latest.direction, 'left');
    backgroundEngine.settings({ cluster: 0, hud: 0, hud_simple: 0 });
    backgroundEngine.stop();
}

testBackgroundNavigationQuery().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
