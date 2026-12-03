// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';

var ClusterRender = require('./hud_cluster_render_client.js').ClusterRender;
var panelRenderer = require('./hud_panel_prompts.js');

var TURN_RECT = { x: 760, y: 18, w: panelRenderer.turnWidth, h: panelRenderer.turnHeight };
var ETA_RECT = { x: 700, y: 628, w: panelRenderer.etaWidth, h: panelRenderer.etaHeight };

function PanelOutput(socket, log, client) {
    this.client = client || new ClusterRender('robertn_waze_cluster_guidance', socket);
    this.log = log || { info: function() {}, warn: function() {} };
    this.turnLayer = 0;
    this.etaLayer = 0;
    this.state = null;
    this.font = null;
    this.closed = false;
    this.lastTurn = null;
    this.lastEta = null;
    var self = this;
    this.client.on('ready', function() { self._ready(); });
    this.client.on('socket_error', function(err) {
        self.log.warn('navigation prompt renderer socket error: ' + (err && (err.code || err.message) || 'unknown'));
    });
    this.client.on('refused', function(op, ref, reason) {
        self.log.warn('navigation prompt layer refused: ' + op + ' ref=' + ref + ' ' + reason);
    });
    this.client.on('layer', function(ref, state, reason) {
        if (state === 'error') self.log.warn('navigation prompt layer error: ref=' + ref + ' ' + (reason || 'unknown'));
    });
    this.client.connect();
}
PanelOutput.prototype._ready = function() {
    var targets = String(this.client.targets || '').split(',');
    if (this.client.backend !== 'id7' || targets.indexOf('panel:1920x720') < 0) {
        this.log.warn('navigation prompts require the iDrive 7 1920x720 panel target; got ' + this.client.targets);
        return;
    }
    if (!this.turnLayer) {
        this.turnLayer = this.client.image(Object.assign({ target: 'panel', klass: 'overlay', z: 15,
            iw: TURN_RECT.w, ih: TURN_RECT.h, visible: false, exclusive: false }, TURN_RECT));
        this.etaLayer = this.client.image(Object.assign({ target: 'panel', klass: 'overlay', z: 14,
            iw: ETA_RECT.w, ih: ETA_RECT.h, visible: false, exclusive: false }, ETA_RECT));
        if (!this.turnLayer || !this.etaLayer) {
            this.log.warn('navigation prompt panel layers could not be created');
            this.turnLayer = 0;
            this.etaLayer = 0;
            return;
        }
    }
    this.flush();
};
PanelOutput.prototype.update = function(state, font) {
    this.state = state;
    this.font = font;
    this.flush();
};
PanelOutput.prototype.flush = function() {
    if (!this.client.ready || !this.turnLayer || !this.etaLayer || !this.font || this.closed) return;
    var frames = panelRenderer.render(this.state, this.font);
    if (!frames.showTurn) {
        this.client.set(this.turnLayer, { visible: false });
    } else {
        if (!this.lastTurn || !this.lastTurn.equals(frames.turn)) this.client.pixels(this.turnLayer, null, frames.turn);
        this.client.set(this.turnLayer, { visible: true });
    }
    if (!frames.showEta) {
        this.client.set(this.etaLayer, { visible: false });
    } else {
        if (!this.lastEta || !this.lastEta.equals(frames.eta)) this.client.pixels(this.etaLayer, null, frames.eta);
        this.client.set(this.etaLayer, { visible: true });
    }
    this.lastTurn = frames.turn;
    this.lastEta = frames.eta;
};
PanelOutput.prototype.close = function() {
    if (this.closed) return;
    this.closed = true;
    this.client.close();
};
PanelOutput.rects = { turn: TURN_RECT, eta: ETA_RECT };
module.exports = PanelOutput;
