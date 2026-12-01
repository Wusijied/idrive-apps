// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';

/*
 * Native BMW GuidanceEventList (0xfb1b:0x0080, major 5) SOME/IP client.
 * Spawns /var/opt/waze-on-cluster/current/woc-guidance (running as hmi_5000,
 * whitelisted for 0xfb1b in /etc/vsomeip/5000_5000/vsomeip_security.json) and
 * encodes/decodes CommonAPI-SOME/IP queryContent(viewConfigs) replies
 * directly into the structure consumed by hud_navigation.js:fromBmw().
 *
 * Node 8; zero external dependencies.
 */
var cp = require('child_process');
var fs = require('fs');
var path = require('path');

var METHOD_GET_VIEW_CONTENT = 0x0003;
var METHOD_QUERY_CONTENT = 0x0004;
var DEFAULT_VIEW = 'HUD.RB.Main';
var ROAD_INTERVAL_MS = 1000;
var ROAD_TIMEOUT_MS = 900;
var ROAD_FRESH_MS = 2000;
var LANE_FIELD_LOG_INTERVAL_MS = 30000;
var GUIDANCE_GETTERS = {
    state: { method: '0002', decode: decodeGuidanceState },
    destination: { method: '0005', decode: decodeDestinationInfo },
    lanes: { method: '0019', decode: decodeCurrentLanes },
    location: { method: '0001', decode: decodeLocationStreet, service: 'location' }
};
var TEXT_STREET = 14; // NavigationDataTypes.TextIdentifier.STREET
function uptimeMs() { return process.uptime() * 1000; }
var DEFAULT_BIN = process.env.WOC_GUIDANCE_BIN || path.join(__dirname, 'woc-guidance');

var DISTANCE_UNITS = { 0: 'NONE', 1: 'KM', 2: 'MILE_UK', 3: 'MILE_US', 4: 'METER', 5: 'YARD', 6: 'FEET' };
var SPEED_UNITS = { 1: 'KM_P_H', 2: 'MI_P_H_UK', 3: 'MI_P_H_US' };
var DIRECTIONS = {
    0: 'NONE', 1: 'STRAIGHT_ON', 2: 'LEFT', 3: 'SLIGHT_LEFT', 4: 'HARD_LEFT',
    5: 'RIGHT', 6: 'SLIGHT_RIGHT', 7: 'HARD_RIGHT', 8: 'UTURN_RIGHT', 9: 'UTURN_LEFT'
};
var LANE_MARKERS = { 1: 'SOLID', 2: 'DASHED' };
var ADDITIONAL_LANE_INFO = ['NONE', 'ELLIPSIS', 'BUS', 'HOV', 'SCOOTER', 'BIKE', 'TOLL_ETC', 'TOLL_CASH', 'TOLL_ETC_CASH', 'BLOCKED'];
var BRANCH_TYPES = ['', 'BRANCH_LEFT', 'BRANCH_RIGHT', 'HIGHWAY_IN_LEFT', 'HIGHWAY_IN_RIGHT',
    'HIGHWAY_IN_STRAIGHT', 'HIGHWAY_OUT_LEFT', 'HIGHWAY_OUT_RIGHT', 'HIGHWAY_OUT_STRAIGHT',
    'FORK_LEFT', 'FORK_RIGHT', 'TRIPLE_FORK_LEFT', 'TRIPLE_FORK_RIGHT', 'TRIPLE_FORK_STRAIGHT', 'OVERPASS', 'UNDERPASS'];
var MANEUVER_BY_FORWARD = {
    2: 'intersection', 4: 'branch', 5: 'roundabout', 6: 'destinationManeuver',
    8: 'laneGuiding', 12: 'laneChange', 16: 'passiveManeuver', 17: 'speedLimitAssist'
};
// CommonAPI-SOME/IP 3.1.12 numbers union members 1..N in reverse declaration order (22 members -> 23 - idx).
var MANEUVER_BY_REVERSE = {
    21: 'intersection', 19: 'branch', 18: 'roundabout',
    17: 'destinationManeuver', 15: 'laneGuiding', 11: 'laneChange', 7: 'passiveManeuver', 6: 'speedLimitAssist'
};

/* ---- SOME/IP binary helpers (big-endian, CommonAPI 3.1.12) ---------------- */

function encodeUtf8D(str, withBom) {
    var bom = withBom === false ? Buffer.alloc(0) : Buffer.from([0xef, 0xbb, 0xbf]);
    var body = Buffer.from(str, 'utf8');
    var nul = Buffer.from([0x00]);
    var total = bom.length + body.length + nul.length;
    var out = Buffer.alloc(4 + total);
    out.writeUInt32BE(total, 0);
    bom.copy(out, 4);
    body.copy(out, 4 + bom.length);
    nul.copy(out, 4 + bom.length + body.length);
    return out;
}

function encodeGetViewContent(viewIds, withBom) {
    var items = (viewIds || [DEFAULT_VIEW]).map(function(id) { return encodeUtf8D(id, withBom); });
    var body = Buffer.concat(items);
    var out = Buffer.alloc(4 + body.length);
    out.writeUInt32BE(body.length, 0);
    body.copy(out, 4);
    return out;
}

function u32be(v) {
    var b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0, 0);
    return b;
}

function encodeQueryContent(anchorTypeId, withRoadLinks) {
    // 与 OAP guidance_reader.js FALLBACK_CONFIG 一致：CCP 起点、maxElementCount=6、
    // includedTypes=[DESTINATIONS(2), ACTIVE_MANEUVERS(1), LANE_GUIDINGS(0), SPEED_LIMIT_ASSIST(11)]、
    // options 默认带 ENABLE_PRIORITIZED_VIEW(5) 与 ENABLE_ROAD_LINKS_INFO(7)，被拒时自动回退仅 [5]。
    var typeId = anchorTypeId === 2 ? 2 : 1; // 实车验证：1=standardReferencePoint；失败时回退 2
    var opts = withRoadLinks === false
        ? Buffer.concat([u32be(4), u32be(5)])
        : Buffer.concat([u32be(8), u32be(5), u32be(7)]);
    var viewConfig = Buffer.concat([
        u32be(4), u32be(typeId), u32be(1), // viewport.startPoint.anchorPoint = { standardReferencePoint: CCP(1) }
        u32be(0),                          // viewport.startPoint.offsets = []
        u32be(6),                          // viewport.maxElementCount = 6
        u32be(0),                          // viewport.endPoints = []
        u32be(16), u32be(2), u32be(1), u32be(0), u32be(11), // viewport.includedTypes
        opts,                              // options
        u32be(500),                        // minimumUpdateIntervalMs = 500
        Buffer.alloc(8)                    // segmentItemRasterLength = 0.0
    ]);
    return Buffer.concat([u32be(viewConfig.length), viewConfig]);
}

function Reader(buf, start, end) {
    this.buf = buf;
    this.off = start || 0;
    this.end = end !== undefined ? end : buf.length;
}
Reader.prototype.left = function() { return this.end - this.off; };
Reader.prototype.u8 = function() {
    if (this.left() < 1) throw new Error('truncated u8');
    return this.buf[this.off++];
};
Reader.prototype.u16 = function() {
    if (this.left() < 2) throw new Error('truncated u16');
    var v = this.buf.readUInt16BE(this.off); this.off += 2; return v;
};
Reader.prototype.u32 = function() {
    if (this.left() < 4) throw new Error('truncated u32');
    var v = this.buf.readUInt32BE(this.off); this.off += 4; return v;
};
Reader.prototype.i32 = function() {
    if (this.left() < 4) throw new Error('truncated i32');
    var v = this.buf.readInt32BE(this.off); this.off += 4; return v;
};
Reader.prototype.u64 = function() {
    var hi = this.u32(), lo = this.u32();
    return hi * 0x100000000 + lo;
};
Reader.prototype.f64 = function() {
    if (this.left() < 8) throw new Error('truncated f64');
    var v = this.buf.readDoubleBE(this.off); this.off += 8; return v;
};
Reader.prototype.skip = function(n) {
    if (n < 0 || this.left() < n) throw new Error('truncated skip ' + n);
    this.off += n;
};
Reader.prototype.utf8d = function() {
    var len = this.u32();
    if (this.left() < len) throw new Error('truncated utf8d');
    var s = this.off, e = this.off + len;
    this.off = e;
    if (e - s >= 3 && this.buf[s] === 0xef && this.buf[s + 1] === 0xbb && this.buf[s + 2] === 0xbf) s += 3;
    while (e > s && this.buf[e - 1] === 0) e--;
    return this.buf.toString('utf8', s, e);
};
Reader.prototype.sub = function() {
    var len = this.u32();
    if (this.left() < len) throw new Error('truncated container ' + len);
    var r = new Reader(this.buf, this.off, this.off + len);
    this.off += len;
    return r;
};
Reader.prototype.union = function() {
    var len = this.u32();
    var typeId = this.u32();
    if (this.left() < len) throw new Error('truncated union ' + len);
    var r = new Reader(this.buf, this.off, this.off + len);
    this.off += len;
    return { typeId: typeId, body: r };
};

function decodeDescription(r) {
    var elems = r.sub();
    var out = [];
    while (elems.left() > 0) {
        var u = elems.union();
        // Union [text, spacer, icon]: forward 1=text, 3=icon; reverse 3=text, 1=icon; spacer is 2 in both.
        if (u.typeId === 2) {
            continue;
        }
        try {
            var s = u.body.utf8d();
            if (s) out.push({ type: 'text', value: s });
        } catch (_) {
            /* icon or spacer union variant: skip safely */
        }
    }
    return { elements: out };
}

// Guidance.currentRoad returns the same Description structure as a maneuver.
function decodeCurrentRoad(buf) {
    var r = new Reader(buf);
    var description = decodeDescription(r);
    if (r.left()) throw new Error('unexpected currentRoad data');
    return description.elements.map(function(item) { return item.value; }).join(' ');
}

// Positioning.currentLocation 开头是 Wgs84Coordinate3D 和 TextDescription，只取 STREET 的正字法文字。
function decodeLocationStreet(buf) {
    var r = new Reader(buf);
    r.u8(); r.u8();                           // coordinatesValid, heightValid
    r.f64(); r.f64();                         // longitude, latitude
    r.u32(); r.f64(); r.f64();                // height: unit, displayLength, rawLengthMeter
    r.u8();                                   // textDescription.languageID（1 字节枚举）
    var map = r.sub(), street = '';           // textDescriptorList: Map<TextIdentifier, SpeechString>
    while (map.left() > 0) {
        var key = map.u32();
        var orthography = map.utf8d();
        map.utf8d(); map.utf8d();             // speechId, phonetic
        if (key === TEXT_STREET) street = orthography.replace(/[\x00-\x1f]/g, ' ').trim();
    }
    return street;
}

// 仅记录定位通道的可用性与结构特征，不输出具体经纬度。
function probeLocationBuffer(buf) {
    try {
        var r = new Reader(buf);
        var coordValid = r.u8(), heightValid = r.u8();
        var lon = r.f64(), lat = r.f64();
        r.u32(); r.f64(); r.f64();
        r.u8();
        var map = r.sub(), hasStreet = 0, textKeys = [];
        while (map.left() > 0) {
            var key = map.u32();
            var orthography = map.utf8d();
            map.utf8d(); map.utf8d();
            if (orthography && orthography.trim()) {
                textKeys.push(key);
                if (key === TEXT_STREET) hasStreet = 1;
            }
        }
        var nonZero = (isFinite(lon) && isFinite(lat) && (Math.abs(lon) > 1e-6 || Math.abs(lat) > 1e-6)) ? 1 : 0;
        return 'coordValid=' + coordValid + ' nonZero=' + nonZero + ' heightValid=' + heightValid +
            ' street=' + hasStreet + ' textKeys=' + (textKeys.length ? textKeys.join(',') : '-') +
            ' tailBytes=' + r.left();
    } catch (_) {
        return null;
    }
}

function decodeGuidanceState(buf) {
    if (buf.length !== 4) return null;
    return ['INACTIVE', 'CALCULATING_ROUTE', 'ACTIVE'][buf.readUInt32BE(0)] || null;
}

function decodeDestinationInfo(buf) {
    if (buf.length < 30) return null;
    var r = new Reader(buf);
    r.u32(); // delayTime
    r.u32(); // delayStatus
    var seconds = r.u32();
    r.skip(5); // includedTimeOffset; the supplied hour/minute are the destination clock
    var dateInvalid = r.u8();
    var year = r.u16(), month = r.u8(), day = r.u8();
    var clockInvalid = r.u8();
    var hour = r.u8(), minute = r.u8(), second = r.u8();
    var clock = dateInvalid === 0 && clockInvalid === 0 && year >= 1970 &&
        month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 59
        ? ('0' + hour).slice(-2) + ':' + ('0' + minute).slice(-2) : '';
    return { remainingTimeS: seconds > 0 && seconds < 0xffffffff ? seconds : null, arrivalClock: clock };
}

function decodeSpeedLimitAssist(u) {
    // Union [nil(Enum), value(Struct{reason: Union[speedLimitSign, speedLimitInfo], ...})].
    // nil is 4 bytes (enum); value is > 8 bytes.
    if (u.body.left() <= 4) return null;
    try {
        var reason = u.body.union();
        // speedLimitInfo = { speedLimit: u32, speedUnit: u32(enum), speedingInfo: u32(enum) } = 12 bytes
        if (reason.body.left() === 12) {
            var speedLimit = reason.body.u32();
            var speedUnit = SPEED_UNITS[reason.body.u32()] || '';
            reason.body.u32();
            if (speedLimit > 0 && speedUnit) {
                return { type: 'value', value: { reason: { type: 'speedLimitInfo',
                    value: { speedLimit: speedLimit, speedUnit: speedUnit } } } };
            }
        }
    } catch (_) {
        /* ignore malformed optional assist info */
    }
    return null;
}

function decodeGeoCoord(r) {
    var valid = r.u8() === 1;
    r.u8(); // heightValid
    var lon = r.f64(), lat = r.f64();
    r.u32(); r.f64(); r.f64(); // height { unit, displayLength, rawLengthMeter }
    return valid && isFinite(lon) && isFinite(lat) ? { lon: lon, lat: lat } : null;
}

function decodeRoadLink(r) {
    r.u32(); var tileId = r.u32(); r.u16(); var linkId = r.u32(); // linkDescriptor { productId(4), tileId(4), updateRegionId(2), linkId(4) }
    return { tileId: tileId, linkId: linkId, start: decodeGeoCoord(r), end: decodeGeoCoord(r) };
}

function headingDeg(a, b) {
    if (!a || !b) return null;
    var cosLat = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
    var dx = (b.lon - a.lon) * cosLat, dy = b.lat - a.lat;
    if (dx * dx + dy * dy < 1e-14) return null;
    return Math.atan2(dx, dy) * 180 / Math.PI;
}

function decodeRoadlinks(u) {
    var len = u.body.left();
    if (len < 218) return { present: false, typeId: u.typeId, bytes: len, turnAngleDeg: null, validCoords: 0 };
    try {
        var entry = decodeRoadLink(u.body);
        var exit = decodeRoadLink(u.body);
        var turnPt = decodeGeoCoord(u.body);
        var validCoords = (entry.start ? 1 : 0) + (entry.end ? 1 : 0) + (exit.start ? 1 : 0) + (exit.end ? 1 : 0) + (turnPt ? 1 : 0);
        var hIn = headingDeg(entry.start, entry.end || turnPt);
        var hOut = headingDeg(exit.start || turnPt, exit.end);
        var angle = null;
        if (hIn !== null && hOut !== null) {
            angle = hOut - hIn;
            while (angle > 180) angle -= 360;
            while (angle < -180) angle += 360;
            angle = Math.round(angle * 10) / 10;
        }
        return {
            present: true, typeId: u.typeId, bytes: len, turnAngleDeg: angle,
            validCoords: validCoords, entryLinkId: entry.linkId, exitLinkId: exit.linkId
        };
    } catch (_) {
        return { present: false, typeId: u.typeId, bytes: len, turnAngleDeg: null, validCoords: 0 };
    }
}

function decodeManeuver(kind, r) {
    var uidHi = r.u32(), uidLo = r.u32();
    var uid = uidHi || uidLo ? uidHi + ':' + uidLo : '';
    var distanceToDestination = r.f64();      // Double
    var unreliable = r.u8() === 1;
    r.union();                                // sourceId (Union)
    var fdDist = r.utf8d();                   // formattedDistance.distance
    var fdUnit = DISTANCE_UNITS[r.u32()] || 'NONE'; // formattedDistance.unit
    r.f64();                                  // formattedDistance.rawDistance
    var description = decodeDescription(r);   // description
    var travelTime = r.u32();                 // travelTime
    r.u32();                                  // travelTimeDelay
    var tsOverview = r.sub();                 // trafficSegmentsInfo.overview (ArrayD)
    var tsSegments = r.sub();                 // trafficSegmentsInfo.segments (ArrayD)
    var guidingStep = r.u32();                // guidingStep (Enum)
    var speedLimitAssistInfo = decodeSpeedLimitAssist(r.union());
    var combinedManeuverType = r.u32();       // combinedManeuverType (Enum)
    var maneuverRestriction = r.u32();        // maneuverRestriction (Enum)

    var ev = {
        uid: uid,
        distanceToDestination: distanceToDestination,
        unreliable: unreliable,
        travelTime: travelTime,
        formattedDistance: { distance: fdDist, unit: fdUnit },
        description: description,
        speedLimitAssistInfo: speedLimitAssistInfo,
        guidingStep: guidingStep,
        combinedManeuverType: combinedManeuverType,
        maneuverRestriction: maneuverRestriction,
        trafficOverviewBytes: tsOverview.left(),
        trafficSegmentsBytes: tsSegments.left()
    };
    if (kind === 'intersection' || kind === 'branch') {
        var code = r.u32();
        var label = kind === 'intersection' ? DIRECTIONS[code] : BRANCH_TYPES[code];
        if (label === undefined) throw new Error('invalid maneuver direction');
        if (kind === 'intersection') ev.direction = label;
        else ev.branchType = label;
        ev.roadlinks = decodeRoadlinks(r.union());
        var geom = r.u32();
        if (geom > 31) throw new Error('invalid maneuver geometry');
        ev.detailedGeometry = geom;
    } else if (kind === 'laneChange') {
        var side = r.u32();
        if (side > 2) throw new Error('invalid lane change side');
        ev.changeSide = [null, 'LEFT', 'RIGHT'][side];
    } else if (kind === 'roundabout') {
        ev.exitAngle = r.u16();
        ev.exitNumber = r.u8();
        if (r.u32() > 2) throw new Error('invalid roundabout direction');
        ev.roadlinks = decodeRoadlinks(r.union());
    } else if (kind === 'destinationManeuver') {
        if (r.u32() > 4) throw new Error('invalid destination side');
        var flag = r.u8();
        if (flag > 1) throw new Error('invalid destination flag');
        ev.isCheckeredFlag = flag === 1;
        r.u32(); // stopOverNumber
        ev.roadlinks = decodeRoadlinks(r.union());
        r.union(); // chargingInfo
        r.union(); // poi
    } else if (kind === 'passiveManeuver') {
        r.u32(); // passiveManeuverType
    }
    if (r.left()) throw new Error('unexpected maneuver fields');
    return { type: kind, value: ev };
}

function decodeDirectionArray(sub) {
    var out = [];
    while (sub.left() > 0) {
        var code = sub.u32();
        var name = DIRECTIONS[code];
        if (!name) throw new Error('invalid lane direction ' + code);
        if (name !== 'NONE') out.push(name);
    }
    return out;
}

// LaneGuiding 继承 GuidanceRangedEvent（GuidanceEvent 的 uid、distanceToDestination、
// unreliable、sourceId 加上 length），之后才是车道行本身。
function decodeLaneGuidingStruct(r) {
    r.u64();                                  // uid
    var distanceToDestination = r.f64();      // Double
    var unreliable = r.u8();                  // unreliable (Bool)
    if (unreliable > 1) throw new Error('invalid bool');
    r.union();                                // sourceId (Union)
    var length = r.f64();                     // length (Double)
    var row = decodeLaneRow(r);
    row.distanceToDestination = distanceToDestination;
    row.length = length;
    row.unreliable = unreliable === 1;
    return row;
}

function decodeLaneGuiding(r) {
    var row = decodeLaneGuidingStruct(r);
    if (r.left() !== 0 || row.lanes.length === 0) throw new Error('laneGuiding mismatch');
    return { type: 'laneGuiding', value: row };
}

function decodeLaneRow(r) {
    var lanesBuf = r.sub();                   // lanes: ArrayD<Struct>
    var lanes = [];
    while (lanesBuf.left() > 0) {
        var dirCode = lanesBuf.u32();
        var directionToFollow = DIRECTIONS[dirCode];
        if (!directionToFollow) throw new Error('invalid lane directionToFollow ' + dirCode);
        var otherDirections = decodeDirectionArray(lanesBuf.sub());
        var hi = lanesBuf.u8();
        if (hi > 1) throw new Error('invalid isHighlighted');
        var addInfo = lanesBuf.u32();         // additionalLaneInfo (Enum 0..9)
        if (addInfo > 9) throw new Error('invalid additionalLaneInfo ' + addInfo);
        var directionsToFollow = decodeDirectionArray(lanesBuf.sub());
        lanes.push({
            directionToFollow: directionToFollow,
            otherDirections: otherDirections,
            isHighlighted: hi === 1,
            additionalLaneInfo: ADDITIONAL_LANE_INFO[addInfo],
            directionsToFollow: directionsToFollow
        });
    }
    var markersBuf = r.sub();                 // laneMarkers: ArrayD<Enum>
    var laneMarkers = [];
    while (markersBuf.left() > 0) {
        var mCode = markersBuf.u32();
        laneMarkers.push(LANE_MARKERS[mCode] || 'NONE');
    }
    var recommendedCarPositionLaneIndex = r.u8();
    var bargraphProgress = r.u8();
    return { lanes: lanes, laneMarkers: laneMarkers,
        recommendedCarPositionLaneIndex: recommendedCarPositionLaneIndex, bargraphProgress: bargraphProgress };
}

// Guidance.currentLaneGuiding = { rows: ArrayD<LaneGuiding>, carPositionLaneIndex: UInt8 }。
function decodeCurrentLanes(buf) {
    var r = new Reader(buf), rows = r.sub(), row = null;
    if (rows.left() > 0) row = decodeLaneGuidingStruct(rows);
    r.u8(); // carPositionLaneIndex is not a recommendation
    if (r.left()) throw new Error('unexpected current lanes data');
    // A single explicitly current row can be used. With multiple rows there is no maneuver association.
    if (rows.left()) return { status: 'not-single-row', row: null };
    if (!row || !row.lanes.length) return { status: 'empty', row: null };
    return row.unreliable ? { status: 'unreliable', row: null } : { status: 'received', row: row };
}

function decodeViewContentStruct(r, laneInfo) {
    r.u32(); // configSequenceId
    r.u8();  // indexedPosition.valid
    r.i32(); // indexedPosition.ccpOffset
    r.u32(); // indexedPosition.totalElementCount
    var list = r.sub(); // eventsInView: ArrayD<Union>
    var events = [];
    while (list.left() > 0) {
        var u = list.union();
        if (laneInfo.rawTypes) {
            var tk = String(u.typeId);
            laneInfo.rawTypes[tk] = (laneInfo.rawTypes[tk] || 0) + 1;
        }
        // Both orders occur in BMW data. Require the body's exact shape before accepting a tag.
        var kinds = [MANEUVER_BY_REVERSE[u.typeId], MANEUVER_BY_FORWARD[u.typeId]];
        for (var i = 0; i < kinds.length; i++) {
            var kind = kinds[i];
            if (!kind) continue;
            var body = new Reader(u.body.buf, u.body.off, u.body.end);
            try {
                events.push(kind === 'laneGuiding' ? decodeLaneGuiding(body) : decodeManeuver(kind, body));
                break;
            } catch (_) {
                if (kind === 'laneGuiding') laneInfo.rejected++;
            }
        }
    }
    return events;
}

function decodeGetViewContent(buf) {
    var r = new Reader(buf);
    var errCode = r.u32(); // GenericListError: 0=NO_ERROR, 1=UNKNOWN_VIEW_ID
    if (errCode !== 0) {
        return { error: errCode, events: [] };
    }
    var map = r.sub(); // viewContent.viewsContent: Map<Utf8D, ViewContentStruct>
    var events = [], laneInfo = { rejected: 0, rawTypes: Object.create(null) };
    while (map.left() > 0) {
        map.utf8d(); // viewId key
        events = events.concat(decodeViewContentStruct(map, laneInfo));
    }
    var currentDistances = r.left() >= 32 ? { carDistanceToFinalDestination: r.f64() } : null;
    return { error: 0, events: events, currentDistances: currentDistances, laneRejected: laneInfo.rejected, rawTypes: laneInfo.rawTypes };
}

function decodeQueryContent(buf) {
    var r = new Reader(buf);
    var errCode = r.u32(); // GuidanceEventListError: 0=NO_ERROR, 1=UNKNOWN_VIEW_ID, 2=INVALID_VIEW_PARAMS
    if (errCode !== 0) {
        return { error: errCode, events: [] };
    }
    var list = r.sub(); // viewContent: ArrayD<ViewContentStruct>
    var events = [], laneInfo = { rejected: 0, rawTypes: Object.create(null) };
    while (list.left() > 0) {
        events = events.concat(decodeViewContentStruct(list, laneInfo));
    }
    var currentDistances = r.left() >= 32 ? { carDistanceToFinalDestination: r.f64() } : null;
    return { error: 0, events: events, currentDistances: currentDistances, laneRejected: laneInfo.rejected, rawTypes: laneInfo.rawTypes };
}

/* ---- Native child-process reader ------------------------------------------ */

function NativeGuidanceReader(options) {
    var o = options || {};
    this.bin = o.bin || DEFAULT_BIN;
    this.viewId = o.viewId || DEFAULT_VIEW;
    this.timeoutMs = o.timeoutMs || 3000;
    this.log = o.log || { info: function() {}, warn: function() {}, error: function() {} };
    this.onAvailability = typeof o.onAvailability === 'function' ? o.onAvailability : null;
    this.child = null;
    this.available = false;
    this.nextId = 1;
    this.pending = {};
    this.buf = '';
    this.lastErr = '';
    this.loggedFirstEvent = false;
    this.roadAvailable = false;
    this.roadName = '';
    this.roadAt = 0;
    this.roadNext = 0;
    this.roadId = null;
    this.roadTimer = null;
    this.roadStatus = '';
    this.locationAvailable = false;
    this.fields = Object.create(null);
    this.laneLogTimes = Object.create(null);
    this.lastGeomSig = '';
    this.lastLocProbe = '';
    this.initialAnchorTypeId = o.anchorTypeId === 2 ? 2 : 1;
    this.explicitAnchor = o.anchorTypeId !== undefined;
    this.anchorTypeId = this.initialAnchorTypeId;
    this.anchorLocked = this.explicitAnchor;
    this.withRoadLinks = o.withRoadLinks !== false;
    this.reqHex = encodeQueryContent(this.anchorTypeId, this.withRoadLinks).toString('hex');
}

NativeGuidanceReader.prototype.supported = function() {
    try { return fs.existsSync(this.bin); } catch (_) { return false; }
};

NativeGuidanceReader.prototype._diag = function(level, msg) {
    if (msg === this.lastErr) return;
    this.lastErr = msg;
    (this.log[level] || this.log.warn).call(this.log, 'native guidance: ' + msg);
};

NativeGuidanceReader.prototype._setAvailable = function(up) {
    if (this.available === up) return;
    this.available = up;
    this.log.info('native guidance: 0xfb1b:0x0080 ' + (up ? 'available' : 'unavailable'));
    if (this.onAvailability) {
        try { this.onAvailability(up); } catch (_) {}
    }
};

NativeGuidanceReader.prototype._setAnchor = function(anchorTypeId) {
    this.anchorTypeId = anchorTypeId;
    this.reqHex = encodeQueryContent(anchorTypeId, this.withRoadLinks).toString('hex');
};

NativeGuidanceReader.prototype._onQueryTimeout = function() {
    if (!this.withRoadLinks) return;
    this.withRoadLinks = false;
    this.anchorLocked = this.explicitAnchor;
    this._setAnchor(this.initialAnchorTypeId);
    this.log.warn('native guidance: queryContent timed out with ENABLE_ROAD_LINKS_INFO, falling back to base query');
};

NativeGuidanceReader.prototype._retryAlternateAnchor = function(p, reason) {
    if (!this.child) return false;
    if (!this.anchorLocked) {
        // 车机明确拒绝了当前编码，先尝试另一种 anchorTypeId 并锁定。
        this._setAnchor(this.anchorTypeId === 2 ? 1 : 2);
        this.anchorLocked = true;
        this.log.warn('native guidance: ' + reason + ', retrying queryContent with anchorTypeId=' + this.anchorTypeId +
            ' roadLinksOpt=' + (this.withRoadLinks ? 1 : 0));
    } else if (this.withRoadLinks) {
        // 若两种 anchorTypeId 带 ENABLE_ROAD_LINKS_INFO 都被拒，去掉该选项回退基础查询。
        this.withRoadLinks = false;
        this.anchorLocked = this.explicitAnchor;
        this._setAnchor(this.initialAnchorTypeId);
        this.log.warn('native guidance: ' + reason + ', disabling ENABLE_ROAD_LINKS_INFO and retrying anchorTypeId=' + this.anchorTypeId);
    } else {
        return false;
    }
    var retryId = String(this.nextId++);
    var self = this;
    clearTimeout(p.timer);
    p.timer = setTimeout(function() {
        if (self.pending[retryId]) {
            delete self.pending[retryId];
            self._onQueryTimeout();
            p.reject(new Error('native guidance query timed out'));
        }
    }, this.timeoutMs);
    this.pending[retryId] = p;
    try {
        this.child.stdin.write(retryId + ' ' + METHOD_QUERY_CONTENT.toString(16) + ' ' + this.reqHex + '\n');
        return true;
    } catch (err) {
        clearTimeout(p.timer);
        delete this.pending[retryId];
        p.reject(err);
        return true;
    }
};

NativeGuidanceReader.prototype._ensureChild = function() {
    if (this.child) return true;
    if (!this.supported()) {
        this._diag('warn', 'bridge binary missing: ' + this.bin);
        return false;
    }
    var self = this;
    var child = cp.spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this._setAvailable(false);
    this.buf = '';
    this.log.info('native guidance: started ' + this.bin);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function(chunk) {
        if (self.child !== child) return;
        self.buf += chunk;
        var nl;
        while ((nl = self.buf.indexOf('\n')) >= 0) {
            var line = self.buf.slice(0, nl).trim();
            self.buf = self.buf.slice(nl + 1);
            if (line) self._onLine(line);
        }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function(chunk) {
        var text = String(chunk).trim();
        if (text) self.log.warn('woc-guidance stderr: ' + text.slice(0, 200));
    });
    child.on('error', function(err) {
        if (self.child !== child) return;
        self._diag('warn', 'spawn error: ' + (err && err.message ? err.message : String(err)));
        self._cleanupChild('bridge error');
    });
    child.on('exit', function(code, sig) {
        if (self.child !== child) return;
        self._diag('warn', 'bridge exited (code=' + code + ' sig=' + sig + ')');
        self._cleanupChild('bridge exited');
    });
    return true;
};

NativeGuidanceReader.prototype._finishRoad = function(name, status) {
    clearTimeout(this.roadTimer);
    this.roadTimer = null;
    this.roadId = null;
    this.roadName = name;
    this.roadAt = name ? uptimeMs() : 0;
    if (status && status !== this.roadStatus) this.log.info('native current road: ' + status);
    this.roadStatus = status;
};

// Return the last fresh value and refresh in the background. A road query never delays maneuver guidance.
NativeGuidanceReader.prototype.currentRoad = function() {
    // CarPlay 导航时 Guidance.currentRoad 由投屏引导提供，百度不发当前路名，改用原厂定位的街道名。
    return this._guidanceRoad() || this.guidanceField('location') || '';
};

NativeGuidanceReader.prototype._guidanceRoad = function() {
    if (!this.child || !this.roadAvailable) return '';
    var now = uptimeMs();
    if (this.roadId === null && now >= this.roadNext) {
        this.roadNext = now + ROAD_INTERVAL_MS;
        this.roadId = String(this.nextId++);
        var self = this;
        this.roadTimer = setTimeout(function() { self._finishRoad('', 'timeout'); }, ROAD_TIMEOUT_MS);
        try {
            this.child.stdin.write(this.roadId + ' road -\n');
        } catch (_) {
            this._finishRoad('', 'write failed');
        }
    }
    return this.roadName && now - this.roadAt < ROAD_FRESH_MS ? this.roadName : '';
};

// 车机当前车道和定位街道名（CarPlay 导航时路名的兜底）的查询结果，同一结果 30 秒记一次。
var FIELD_LOG_PREFIX = { lanes: 'HUD lanes current getter: ', location: 'native location street: ' };
NativeGuidanceReader.prototype._reportField = function(key, status) {
    if (key === 'lanes') return this._reportCurrentLanes(status);
    if (!FIELD_LOG_PREFIX[key]) return;
    var now = uptimeMs(), tag = key + '/' + status, last = this.laneLogTimes[tag];
    if (last !== undefined && now - last < LANE_FIELD_LOG_INTERVAL_MS) return;
    this.laneLogTimes[tag] = now;
    this.log.info(FIELD_LOG_PREFIX[key] + status);
};

NativeGuidanceReader.prototype._reportCurrentLanes = function(status) {
    var now = uptimeMs(), last = this.laneLogTimes[status];
    if (last !== undefined && now - last < LANE_FIELD_LOG_INTERVAL_MS) return;
    this.laneLogTimes[status] = now;
    this.log.info('HUD lanes current getter: ' + status);
};

NativeGuidanceReader.prototype.guidanceField = function(key, context) {
    var getter = GUIDANCE_GETTERS[key];
    if (!this.child || !(getter.service === 'location' ? this.locationAvailable : this.roadAvailable)) {
        this._reportField(key, 'service-unavailable');
        return null;
    }
    var field = this.fields[key];
    if (!field || field.context !== context) {
        field = this.fields[key] = { id: null, next: 0, at: 0, value: null, context: context };
    }
    var now = uptimeMs();
    if (now >= field.next) {
        // 替换超时的请求编号，上一条有效值仍受新鲜度和路口约束。
        if (field.id !== null) this._reportField(key, 'timeout');
        field.next = now + ROAD_INTERVAL_MS;
        field.id = String(this.nextId++);
        try { this.child.stdin.write(field.id + ' ' + key + ' -\n'); }
        catch (_) {
            field.id = null;
            field.value = null;
            this._reportField(key, 'write-failed');
        }
    }
    return now - field.at < ROAD_FRESH_MS ? field.value : null;
};

NativeGuidanceReader.prototype._cleanupChild = function(reason) {
    this.child = null;
    this.roadAvailable = false;
    this.locationAvailable = false;
    this.fields = Object.create(null);
    this.roadNext = 0;
    this._finishRoad('', '');
    this._setAvailable(false);
    var pend = this.pending;
    this.pending = {};
    Object.keys(pend).forEach(function(id) {
        clearTimeout(pend[id].timer);
        pend[id].reject(new Error(reason));
    });
};

NativeGuidanceReader.prototype._onLine = function(line) {
    var parts = line.split(' ');
    if (parts[0] === 'avail') {
        this._setAvailable(parts[1] === '1');
        return;
    }
    if (parts[0] === 'location-avail') {
        this.locationAvailable = parts[1] === '1';
        if (!this.locationAvailable) delete this.fields.location;
        return;
    }
    if (parts[0] === 'road-avail') {
        this.roadAvailable = parts[1] === '1';
        if (!this.roadAvailable) {
            this._finishRoad('', 'unavailable');
            delete this.fields.state;
            delete this.fields.destination;
            delete this.fields.lanes;
        }
        return;
    }
    var id = parts[1];
    if (id === this.roadId) {
        if (parts[0] !== 'reply' || parts[2] !== '0001' || parts[3] !== '00') {
            this._finishRoad('', 'query failed');
            return;
        }
        try {
            var name = decodeCurrentRoad(Buffer.from(parts[4] || '', 'hex'));
            this._finishRoad(name, name ? 'received' : 'empty');
        } catch (_) {
            this._finishRoad('', 'decode failed');
        }
        return;
    }
    var p = this.pending[id];
    if (!p) {
        var keys = Object.keys(this.fields);
        for (var i = 0; i < keys.length; i++) {
            var name = keys[i], field = this.fields[name];
            if (field.id !== id) continue;
            field.id = null;
            field.value = null;
            var getter = GUIDANCE_GETTERS[name], status = 'query-failed';
            if (parts[0] === 'reply' && parts[2] === getter.method && parts[3] === '00') {
                try {
                    var fieldBuf = Buffer.from(parts[4] || '', 'hex');
                    var decodedField = getter.decode(fieldBuf);
                    if (name === 'lanes') {
                        status = decodedField.status;
                        field.value = decodedField.row;
                    } else {
                        field.value = decodedField;
                        if (name === 'location') {
                            status = decodedField ? 'received' : 'empty';
                            var lp = probeLocationBuffer(fieldBuf);
                            if (lp && lp !== this.lastLocProbe) {
                                this.lastLocProbe = lp;
                                this.log.info('native location probe: ' + lp);
                            }
                        }
                    }
                } catch (_) { status = 'decode-rejected'; }
            }
            this._reportField(name, status);
            field.at = uptimeMs();
            break;
        }
        return;
    }
    delete this.pending[id];
    if (parts[0] === 'err') {
        clearTimeout(p.timer);
        p.reject(new Error(parts.slice(2).join(' ') || 'bridge error'));
        return;
    }
    if (parts[0] === 'reply') {
        var rc = parseInt(parts[3] || 'ff', 16);
        var hex = parts[4] || '-';
        if (rc !== 0) {
            if (this._retryAlternateAnchor(p, 'someip rc=0x' + (parts[3] || 'ff'))) return;
            clearTimeout(p.timer);
            p.reject(new Error('someip rc=0x' + (parts[3] || 'ff')));
            return;
        }
        try {
            var buf = hex === '-' ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
            var decoded = decodeQueryContent(buf);
            if (decoded.error === 2) {
                if (this._retryAlternateAnchor(p, 'INVALID_VIEW_PARAMS')) return;
                this._diag('warn', 'queryContent returned INVALID_VIEW_PARAMS (anchorTypeId=' + this.anchorTypeId + ')');
                clearTimeout(p.timer);
                p.reject(new Error('GuidanceEventList INVALID_VIEW_PARAMS'));
                return;
            }
            if (decoded.error !== 0) {
                this._diag('warn', 'queryContent returned error=' + decoded.error + ' head=' + hex.slice(0, 64));
                clearTimeout(p.timer);
                p.reject(new Error('GuidanceEventList error=' + decoded.error));
                return;
            }
            if (decoded.events.length > 0 && !this.anchorLocked) {
                // 解出事件才说明起点编码被车机正确理解，此时才锁定。
                this.anchorLocked = true;
                this.log.info('native guidance: queryContent anchorTypeId=' + this.anchorTypeId + ' locked');
            } else if (decoded.events.length === 0 && !this.anchorLocked) {
                // 空内容可能只是没在导航，也可能是起点编码被误解；下次换另一种编码，直到解出事件。
                this._setAnchor(this.anchorTypeId === 2 ? 1 : 2);
            }
            if (!this.loggedFirstEvent && decoded.events.length > 0) {
                this.loggedFirstEvent = true;
                this.log.info('native guidance: decoded first event (' + decoded.events[0].type + ', total=' + decoded.events.length + ')');
            } else if (decoded.events.length === 0) {
                this._diag('info', 'queryContent ok but 0 events (bytes=' + buf.length + ' head=' + hex.slice(0, 64) + ')');
            }
            var rawTypes = decoded.rawTypes || {};
            var typeKeys = Object.keys(rawTypes).sort(function(a, b) { return Number(a) - Number(b); });
            var typesText = typeKeys.length ? typeKeys.map(function(k) { return k + ':' + rawTypes[k]; }).join(',') : '-';
            var primary = null;
            for (var gi = 0; gi < decoded.events.length; gi++) {
                var ge = decoded.events[gi];
                if (ge.type === 'intersection' || ge.type === 'branch' || ge.type === 'roundabout' || ge.type === 'destinationManeuver') {
                    primary = ge;
                    if (ge.type !== 'destinationManeuver') break;
                }
            }
            if (primary || typeKeys.length > 0) {
                var gv = primary && primary.value ? primary.value : {};
                var rl = gv.roadlinks;
                var rlText = !rl ? 'none' : rl.present
                    ? ('value(angle=' + rl.turnAngleDeg + ',coords=' + rl.validCoords + '/5,in=' + rl.entryLinkId + ',out=' + rl.exitLinkId + ',bytes=' + rl.bytes + ')')
                    : ('nil(type=' + rl.typeId + ',bytes=' + rl.bytes + ')');
                var segText = (gv.trafficOverviewBytes || 0) + '/' + (gv.trafficSegmentsBytes || 0);
                var gSig = [this.withRoadLinks ? 1 : 0, typesText, primary ? primary.type : '-',
                    gv.direction || gv.branchType || '-', gv.detailedGeometry || 0, gv.exitAngle || 0,
                    gv.guidingStep || 0, gv.combinedManeuverType || 0, gv.maneuverRestriction || 0, segText, rlText].join('|');
                if (gSig !== this.lastGeomSig) {
                    this.lastGeomSig = gSig;
                    this.log.info('native guidance channels: roadLinksOpt=' + (this.withRoadLinks ? 1 : 0) +
                        ' types=' + typesText + ' kind=' + (primary ? primary.type : '-') +
                        ' dir=' + (gv.direction || gv.branchType || '-') +
                        ' detailedGeometry=' + (gv.detailedGeometry || 0) + ' exitAngle=' + (gv.exitAngle || 0) +
                        ' guidingStep=' + (gv.guidingStep || 0) + ' combined=' + (gv.combinedManeuverType || 0) +
                        ' restriction=' + (gv.maneuverRestriction || 0) + ' trafficSeg=' + segText +
                        ' roadlinks=' + rlText);
                }
            }
            if (decoded.events.length > 0) this.lastErr = '';
            clearTimeout(p.timer);
            var state = this.fields.state;
            decoded.guidanceState = state && uptimeMs() - state.at < ROAD_FRESH_MS ? state.value : null;
            p.resolve(decoded);
        } catch (err) {
            clearTimeout(p.timer);
            this._diag('warn', 'decode failed (' + err.message + '), head=' + hex.slice(0, 96));
            p.reject(err);
        }
    }
};

NativeGuidanceReader.prototype.read = function() {
    var self = this;
    if (!this._ensureChild()) return Promise.reject(new Error('native guidance unavailable'));
    this.guidanceField('state');
    if (!this.available) return Promise.reject(new Error('GuidanceEventList 0xfb1b unavailable'));
    return new Promise(function(resolve, reject) {
        var id = String(self.nextId++);
        var timer = setTimeout(function() {
            if (self.pending[id]) {
                delete self.pending[id];
                self._onQueryTimeout();
                reject(new Error('native guidance query timed out'));
            }
        }, self.timeoutMs);
        self.pending[id] = { resolve: resolve, reject: reject, timer: timer };
        try {
            self.child.stdin.write(id + ' ' + METHOD_QUERY_CONTENT.toString(16) + ' ' + self.reqHex + '\n');
        } catch (err) {
            clearTimeout(timer);
            delete self.pending[id];
            reject(err);
        }
    });
};

NativeGuidanceReader.prototype.stop = function() {
    var child = this.child;
    this._cleanupChild('stopped');
    if (child) {
        try { child.stdin.end(); } catch (_) {}
        try { child.kill('SIGTERM'); } catch (_) {}
    }
};

module.exports = {
    NativeGuidanceReader: NativeGuidanceReader,
    encodeGetViewContent: encodeGetViewContent,
    decodeGetViewContent: decodeGetViewContent,
    encodeQueryContent: encodeQueryContent,
    decodeQueryContent: decodeQueryContent,
    encodeUtf8D: encodeUtf8D,
    METHOD_GET_VIEW_CONTENT: METHOD_GET_VIEW_CONTENT,
    METHOD_QUERY_CONTENT: METHOD_QUERY_CONTENT,
    DEFAULT_VIEW: DEFAULT_VIEW
};
