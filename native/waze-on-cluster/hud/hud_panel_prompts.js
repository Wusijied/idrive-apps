// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';

var nav = require('./hud_navigation.js');
var arrows = require('./hud_arrows.js');

var TURN_W = 400, TURN_H = 100;
var ETA_W = 520, ETA_H = 64;

function Surface(w, h, font) {
    this.w = w;
    this.h = h;
    this.font = font;
    this.pixels = Buffer.alloc(w * h * 4);
}
Surface.prototype.pixel = function(x, y, color, alpha) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || alpha <= 0) return;
    var p = (y * this.w + x) * 4;
    var a = Math.min(1, alpha), old = this.pixels[p + 3] / 255;
    var out = a + old * (1 - a);
    for (var c = 0; c < 3; c++) this.pixels[p + c] = (color[c] * a + this.pixels[p + c] * old * (1 - a)) / out;
    this.pixels[p + 3] = out * 255;
};
Surface.prototype.roundRect = function(x, y, w, h, radius, color, alpha) {
    for (var py = Math.max(0, Math.floor(y)); py < Math.min(this.h, Math.ceil(y + h)); py++) {
        for (var px = Math.max(0, Math.floor(x)); px < Math.min(this.w, Math.ceil(x + w)); px++) {
            var dx = Math.max(x + radius - px - 0.5, 0, px + 0.5 - (x + w - radius));
            var dy = Math.max(y + radius - py - 0.5, 0, py + 0.5 - (y + h - radius));
            if (Math.sqrt(dx * dx + dy * dy) <= radius + 0.5) this.pixel(px, py, color, alpha);
        }
    }
};
Surface.prototype.measure = function(text, size) {
    var self = this;
    return Array.from(text).reduce(function(width, ch) {
        var glyph = self.font.glyph(ch);
        return width + (glyph ? glyph.advance : 64) * size / 64;
    }, 0);
};
Surface.prototype.text = function(text, x, y, size, color, maxWidth, bold) {
    text = String(text || '');
    if (maxWidth && this.measure(text, size) > maxWidth) {
        var chars = Array.from(text);
        while (chars.length && this.measure(chars.join('') + '…', size) > maxWidth) chars.pop();
        text = chars.join('') + '…';
    }
    var self = this, scale = size / 64;
    Array.from(text).forEach(function(ch) {
        var glyph = self.font.glyph(ch);
        if (!glyph) { x += size; return; }
        var pxScale = size / (glyph.s || 64);
        var left = x + glyph.x * scale, top = y + glyph.y * scale;
        for (var py = Math.floor(top); py < Math.ceil(top + glyph.h * pxScale); py++) {
            for (var px = Math.floor(left); px < Math.ceil(left + glyph.w * pxScale); px++) {
                var sx = Math.floor((px + 0.5 - left) / pxScale);
                var sy = Math.floor((py + 0.5 - top) / pxScale);
                if (sx >= 0 && sy >= 0 && sx < glyph.w && sy < glyph.h) {
                    var alpha = glyph.pixels[sy * glyph.w + sx];
                    if (bold) alpha = Math.max(alpha,
                        sx > 0 ? glyph.pixels[sy * glyph.w + sx - 1] : 0,
                        sx + 1 < glyph.w ? glyph.pixels[sy * glyph.w + sx + 1] : 0,
                        sy > 0 ? glyph.pixels[(sy - 1) * glyph.w + sx] : 0,
                        sy + 1 < glyph.h ? glyph.pixels[(sy + 1) * glyph.w + sx] : 0);
                    self.pixel(px, py, color, alpha / 255);
                }
            }
        }
        x += glyph.advance * scale;
    });
};
Surface.prototype.arrow = function(direction, x, y, size) {
    var key = arrows.keyFor(direction), geometry = key && arrows.geometry(key);
    if (!geometry) return;
    var all = geometry.branches.reduce(function(contours, branch) {
        return contours.concat(branch.contours);
    }, geometry.extra);
    var color = [225, 247, 255];
    all.forEach(function(contour) {
        var points = contour.map(function(p) {
            return [x + p[0] * size / 64, y + p[1] * size / 64];
        });
        var minY = Math.max(0, Math.floor(Math.min.apply(null, points.map(function(p) { return p[1]; }))));
        var maxY = Math.min(this.h, Math.ceil(Math.max.apply(null, points.map(function(p) { return p[1]; }))));
        for (var py = minY; py < maxY; py++) {
            var scan = py + 0.5, intersections = [];
            for (var i = 0; i < points.length; i++) {
                var a = points[i], b = points[(i + 1) % points.length];
                if ((a[1] <= scan && b[1] > scan) || (b[1] <= scan && a[1] > scan))
                    intersections.push(a[0] + (scan - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
            }
            intersections.sort(function(a, b) { return a - b; });
            for (var j = 0; j + 1 < intersections.length; j += 2) {
                for (var px = Math.max(0, Math.floor(intersections[j])); px < Math.min(this.w, Math.ceil(intersections[j + 1])); px++)
                    this.pixel(px, py, color, 1);
            }
        }
    }, this);
};

function timeText(state, now) {
    if (state.arrivalClock) return state.arrivalClock;
    var at = typeof state.arrivalUnix === 'number' ? state.arrivalUnix * 1000 :
        typeof state.remainingTimeS === 'number' ? now + state.remainingTimeS * 1000 : null;
    if (at === null) return '';
    var date = new Date(at);
    return ('0' + date.getHours()).slice(-2) + ':' + ('0' + date.getMinutes()).slice(-2);
}
function distanceText(meters) {
    if (meters === null) return '';
    var d = nav.distance(meters);
    return d.value + (d.unit ? ' ' + d.unit : '');
}
function remainingKmText(meters) {
    if (meters === null) return '';
    var km = meters / 1000;
    return (km < 1 ? km.toFixed(2) : km.toFixed(1)) + ' km';
}
function directionText(direction) {
    return {
        left: '前方左转',
        right: '前方右转',
        straight: '继续直行',
        slight_left: '稍向左转',
        slight_right: '稍向右转',
        sharp_left: '前方急左转',
        sharp_right: '前方急右转',
        uturn: '掉头',
        arrive: '即将到达',
        roundabout: '进入环岛',
        merge_left: '向左合流',
        merge_right: '向右合流'
    }[direction] || '';
}
function laneRow(turn, lanes) {
    if (!lanes || !lanes.length) return;
    var width = 24, gap = 8, start = 290;
    lanes.slice(0, 4).forEach(function(lane, i) {
        var laneDirection = null;
        if (lane.recommended && lane.follow && lane.follow.length) laneDirection = lane.follow[0];
        else if (lane.recommended && lane.directions && lane.directions.length) laneDirection = lane.directions[0];
        var key = lane.directions && lane.directions.length > 1 ? nav.laneIcon(lane.directions) : null;
        if (!key) key = laneDirection && arrows.keyFor(laneDirection);
        if (!key) key = lane.directions && lane.directions.length ? arrows.keyFor(lane.directions[0]) : null;
        if (!key) return;
        var x = start + i * (width + gap), y = 72;
        var surface = turn;
        var geometry = arrows.geometry(key);
        if (!geometry) return;
        var all = geometry.branches.reduce(function(contours, branch) {
            return contours.concat(branch.contours);
        }, geometry.extra);
        var color = lane.recommended ? [61, 220, 151] : [125, 131, 140];
        all.forEach(function(contour) {
            var points = contour.map(function(p) { return [x + p[0] * width / 64, y + p[1] * width / 64]; });
            var minY = Math.max(0, Math.floor(Math.min.apply(null, points.map(function(p) { return p[1]; }))));
            var maxY = Math.min(surface.h, Math.ceil(Math.max.apply(null, points.map(function(p) { return p[1]; }))));
            for (var py = minY; py < maxY; py++) {
                var scan = py + 0.5, intersections = [];
                for (var i2 = 0; i2 < points.length; i2++) {
                    var a = points[i2], b = points[(i2 + 1) % points.length];
                    if ((a[1] <= scan && b[1] > scan) || (b[1] <= scan && a[1] > scan))
                        intersections.push(a[0] + (scan - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
                }
                intersections.sort(function(a, b) { return a - b; });
                for (var j = 0; j + 1 < intersections.length; j += 2) {
                    for (var px = Math.max(0, Math.floor(intersections[j]));
                         px < Math.min(surface.w, Math.ceil(intersections[j + 1])); px++) surface.pixel(px, py, color, 1);
                }
            }
        });
        if (lane.recommended) turn.roundRect(x + 3, y + 25, width - 6, 2, 1, [61, 220, 151], 1);
    });
}
function render(state, font, now) {
    var turn = new Surface(TURN_W, TURN_H, font);
    var eta = new Surface(ETA_W, ETA_H, font);
    var hasTurn = !!state && state.state === 'navigating' &&
        !!(state.direction || state.distanceM !== null || state.nextRoad || state.instruction);
    if (hasTurn) {
        turn.arrow(state.direction, 16, 18, 64);
        var distance = distanceText(state.distanceM);
        turn.text(distance, 94, 12, 38, [255, 255, 255], 286);
        var instruction = directionText(state.direction) || state.instruction || state.exitLabel || '';
        turn.text(instruction, 96, 57, 20, [0, 187, 255], 188);
        var road = state.nextRoad || '';
        turn.text(road, 96, 82, 16, [255, 255, 255], 180);
        laneRow(turn, state.lanes);
    }

    var etaTime = state && state.state === 'navigating' ? timeText(state, now || Date.now()) : '';
    var remainTime = state && state.remainingTimeS !== null ? Math.ceil(state.remainingTimeS / 60) + ' min' : '';
    var remainDistance = state ? remainingKmText(state.remainingDistanceM) : '';
    var rows = [];
    if (etaTime) rows.push(['预计到达', etaTime]);
    if (remainTime) rows.push(['剩余时间', remainTime.replace(' min', ' 分钟')]);
    if (remainDistance) rows.push(['剩余公里', remainDistance]);
    var hasEta = rows.length > 0;
    if (hasEta) {
        var valueX = rows.reduce(function(x, row) {
            return Math.max(x, 18 + eta.measure(row[0], 16) + 12);
        }, 18);
        rows.forEach(function(row, i) {
            var y = 7 + i * 16;
            eta.text(row[0], 18, y, 16, [180, 190, 200], valueX - 18, true);
            eta.text(row[1], valueX, y, 18, [255, 255, 255], ETA_W - valueX - 18, true);
        });
    }
    return { turn: turn.pixels, eta: eta.pixels, showTurn: hasTurn, showEta: hasEta };
}

module.exports = { render: render, turnWidth: TURN_W, turnHeight: TURN_H, etaWidth: ETA_W, etaHeight: ETA_H };
