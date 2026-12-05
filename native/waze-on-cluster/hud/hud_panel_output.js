// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';

var ClusterRender = require('./hud_cluster_render_client.js').ClusterRender;
var panelRenderer = require('./hud_panel_prompts.js');

var TURN_RECT = { x: 760, y: 18, w: panelRenderer.turnWidth, h: panelRenderer.turnHeight };
var ETA_RECT = { x: 700, y: 628, w: panelRenderer.etaWidth, h: panelRenderer.etaHeight };
var HUD_TURN_RECT = { x: 240, y: 12, w: 320, h: 80 };
var HUD_ETA_RECT = { x: 192, y: 416, w: 416, h: 52 };

function PanelOutput(socket, log, client) {
    this.client = client || new ClusterRender('robertn_waze_cluster_guidance', socket);
    this.log = log || { info: function() {}, warn: function() {} };
    this.turnLayer = 0;
    this.etaLayer = 0;
    this.hudTurnLayer = 0;
    this.hudEtaLayer = 0;
    this.panelEnabled = true;
    this.hudEnabled = false;
    this.panelTurnOffset = [0, 0];
    this.panelEtaOffset = [0, 0];
    this.hudTurnOffset = [0, 0];
    this.hudEtaOffset = [0, 0];
    this.panelTurnOpacity = 100;
    this.panelEtaOpacity = 100;
    this.hudTurnOpacity = 100;
    this.hudEtaOpacity = 100;
    this.panelTurnScale = 100;
    this.panelEtaScale = 100;
    this.hudTurnScale = 100;
    this.hudEtaScale = 100;
    this.state = null;
    this.font = null;
    this.closed = false;
    this.lastTurn = null;
    this.lastEta = null;
    this.lastHudTurn = null;
    this.lastHudEta = null;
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
    if (this.client.backend !== 'id7') {
        this.log.warn('navigation prompts require the iDrive 7 1920x720 panel target; got ' + this.client.targets);
        return;
    }
    if (this.panelEnabled && targets.indexOf('panel:1920x720') >= 0 && !this.turnLayer) {
        this.turnLayer = this.client.image(Object.assign({ target: 'panel', klass: 'overlay', z: 15,
            iw: TURN_RECT.w, ih: TURN_RECT.h, visible: false, exclusive: false },
            this._panelRect(TURN_RECT, this.panelTurnOffset, this.panelTurnScale)));
        this.etaLayer = this.client.image(Object.assign({ target: 'panel', klass: 'overlay', z: 14,
            iw: ETA_RECT.w, ih: ETA_RECT.h, visible: false, exclusive: false },
            this._panelRect(ETA_RECT, this.panelEtaOffset, this.panelEtaScale)));
        if (!this.turnLayer || !this.etaLayer) {
            this.log.warn('navigation prompt panel layers could not be created');
            this.turnLayer = 0;
            this.etaLayer = 0;
            return;
        }
    }
    if (this.hudEnabled && targets.indexOf('hud:800x480') >= 0 && !this.hudTurnLayer) {
        this.hudTurnLayer = this.client.image(Object.assign({ target: 'hud', klass: 'overlay', z: 15,
            iw: panelRenderer.turnWidth, ih: panelRenderer.turnHeight, sampling: 'bilinear', visible: false, exclusive: false },
        this._hudRect(HUD_TURN_RECT, this.hudTurnOffset, this.hudTurnScale)));
        this.hudEtaLayer = this.client.image(Object.assign({ target: 'hud', klass: 'overlay', z: 14,
            iw: panelRenderer.etaWidth, ih: panelRenderer.etaHeight, sampling: 'bilinear', visible: false, exclusive: false },
        this._hudRect(HUD_ETA_RECT, this.hudEtaOffset, this.hudEtaScale)));
        if (!this.hudTurnLayer || !this.hudEtaLayer) {
            this.log.warn('navigation prompt HUD layers could not be created');
            this.hudTurnLayer = 0;
            this.hudEtaLayer = 0;
            return;
        }
    }
    this.flush();
};
PanelOutput.prototype._scaledRect = function(base, offset, scale, maxW, maxH) {
    var factor = typeof scale === 'number' && scale >= 70 && scale <= 130 ? scale / 100 : 1;
    var w = Math.round(base.w * factor), h = Math.round(base.h * factor);
    return {
        x: Math.max(0, Math.min(maxW - w, base.x + offset[0])),
        y: Math.max(0, Math.min(maxH - h, base.y + offset[1])),
        w: w, h: h
    };
};
PanelOutput.prototype._panelRect = function(base, offset, scale) {
    return this._scaledRect(base, offset, scale, 1920, 720);
};
PanelOutput.prototype._hudRect = function(base, offset, scale) {
    return this._scaledRect(base, offset, scale, 800, 480);
};
PanelOutput.prototype.setPromptPositions = function(panelTurnX, panelTurnY, panelEtaX, panelEtaY, hudTurnX, hudTurnY, hudEtaX, hudEtaY) {
    var panelTurn = [panelTurnX, panelTurnY], panelEta = [panelEtaX, panelEtaY];
    var hudTurn = [hudTurnX, hudTurnY], hudEta = [hudEtaX, hudEtaY];
    if (this.panelTurnOffset[0] !== panelTurn[0] || this.panelTurnOffset[1] !== panelTurn[1]) {
        this.panelTurnOffset = panelTurn;
        if (this.client.ready && this.turnLayer) this.client.set(this.turnLayer, this._panelRect(TURN_RECT, panelTurn, this.panelTurnScale));
    }
    if (this.panelEtaOffset[0] !== panelEta[0] || this.panelEtaOffset[1] !== panelEta[1]) {
        this.panelEtaOffset = panelEta;
        if (this.client.ready && this.etaLayer) this.client.set(this.etaLayer, this._panelRect(ETA_RECT, panelEta, this.panelEtaScale));
    }
    this.setHudPositions(hudTurnX, hudTurnY, hudEtaX, hudEtaY);
};
PanelOutput.prototype.setPanelEnabled = function(enabled) {
    enabled = enabled === true;
    if (this.panelEnabled === enabled) return;
    this.panelEnabled = enabled;
    if (this.client.ready) this._ready();
};
PanelOutput.prototype.setHudEnabled = function(enabled) {
    enabled = enabled === true;
    if (this.hudEnabled === enabled) return;
    this.hudEnabled = enabled;
    if (this.client.ready) this._ready();
};
PanelOutput.prototype.setHudPositions = function(turnX, turnY, etaX, etaY) {
    if (this.hudTurnOffset[0] === turnX && this.hudTurnOffset[1] === turnY &&
        this.hudEtaOffset[0] === etaX && this.hudEtaOffset[1] === etaY) return;
    this.hudTurnOffset = [turnX, turnY];
    this.hudEtaOffset = [etaX, etaY];
    if (this.client.ready) {
        this._moveHudLayer(this.hudTurnLayer, HUD_TURN_RECT, this.hudTurnOffset, this.hudTurnScale);
        this._moveHudLayer(this.hudEtaLayer, HUD_ETA_RECT, this.hudEtaOffset, this.hudEtaScale);
    }
};
PanelOutput.prototype.setPromptOpacity = function(clusterTurn, clusterEta, hudTurn, hudEta) {
    this.panelTurnOpacity = clusterTurn;
    this.panelEtaOpacity = clusterEta;
    this.hudTurnOpacity = hudTurn;
    this.hudEtaOpacity = hudEta;
    if (this.client.ready) this.flush();
};
PanelOutput.prototype.setPromptScale = function(panelTurn, panelEta, hudTurn, hudEta) {
    this.panelTurnScale = panelTurn;
    this.panelEtaScale = panelEta;
    this.hudTurnScale = hudTurn;
    this.hudEtaScale = hudEta;
    if (!this.client.ready) return;
    if (this.turnLayer) this.client.set(this.turnLayer, this._panelRect(TURN_RECT, this.panelTurnOffset, this.panelTurnScale));
    if (this.etaLayer) this.client.set(this.etaLayer, this._panelRect(ETA_RECT, this.panelEtaOffset, this.panelEtaScale));
    this._moveHudLayer(this.hudTurnLayer, HUD_TURN_RECT, this.hudTurnOffset, this.hudTurnScale);
    this._moveHudLayer(this.hudEtaLayer, HUD_ETA_RECT, this.hudEtaOffset, this.hudEtaScale);
};
PanelOutput.prototype._moveHudLayer = function(layer, base, offset, scale) {
    if (layer) this.client.set(layer, this._hudRect(base, offset, scale));
};
PanelOutput.prototype.update = function(state, font) {
    this.state = state;
    this.font = font;
    this.flush();
};
PanelOutput.prototype.flush = function() {
    if (!this.client.ready || !this.font || this.closed) return;
    var frames = panelRenderer.render(this.state, this.font);
    this._flushCard(this.turnLayer, frames.turn, frames.showTurn && this.panelEnabled, this.lastTurn, this.panelTurnOpacity);
    this._flushCard(this.etaLayer, frames.eta, frames.showEta && this.panelEnabled, this.lastEta, this.panelEtaOpacity);
    this._flushCard(this.hudTurnLayer, frames.turn, frames.showTurn && this.hudEnabled, this.lastHudTurn, this.hudTurnOpacity);
    this._flushCard(this.hudEtaLayer, frames.eta, frames.showEta && this.hudEnabled, this.lastHudEta, this.hudEtaOpacity);
    this.lastTurn = frames.turn;
    this.lastEta = frames.eta;
    this.lastHudTurn = frames.turn;
    this.lastHudEta = frames.eta;
};
PanelOutput.prototype._flushCard = function(layer, pixels, visible, last, opacityPct) {
    if (!layer) return;
    if (!visible) this.client.set(layer, { visible: false });
    else {
        var out = pixels;
        var pct = typeof opacityPct === 'number' && opacityPct >= 10 && opacityPct <= 100 ? opacityPct : 100;
        if (pct !== 100) {
            out = Buffer.alloc(pixels.length);
            pixels.copy(out);
            for (var i = 3; i < out.length; i += 4) out[i] = Math.round(out[i] * pct / 100);
        }
        if (!last || !last.equals(out)) this.client.pixels(layer, null, out);
        this.client.set(layer, { visible: true });
    }
};
PanelOutput.prototype.close = function() {
    if (this.closed) return;
    this.closed = true;
    this.client.close();
};
PanelOutput.rects = { turn: TURN_RECT, eta: ETA_RECT, hudTurn: HUD_TURN_RECT, hudEta: HUD_ETA_RECT };
module.exports = PanelOutput;
