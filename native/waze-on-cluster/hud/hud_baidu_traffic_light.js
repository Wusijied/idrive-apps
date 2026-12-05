'use strict';

// 百度地图 V22 夜间倒计时卡片，横排（灯在左、数字在右）和竖排（灯在上、数字在下）两种。
// 输入为 RGB、RGBA 或全范围 BT.601 图集。
const DIGITS = ['1110111', '0010010', '1011101', '1011011', '0111010',
    '1101011', '1101111', '1010010', '1111111', '1111011'];

function lampColor(r, g, b) {
    if (r >= 130 && r - g >= 65 && r - b >= 55) return 1;
    if (g >= 120 && g - r >= 60 && g - b >= 40) return 2;
    if (r >= 155 && g >= 120 && r - b >= 85 && g - b >= 55 && r - g >= -15 && r - g <= 65) return 3;
    return 0;
}

let chromaColor, chromaMinY;
function atlasColor(pixels, width, height) {
    // 同一组色度只计算一次：1=红，2=绿，3=黄，配合最低亮度阈值表。
    if (!chromaColor) {
        chromaColor = new Uint8Array(65536);
        chromaMinY = new Uint8Array(65536);
        for (let u = -128; u < 128; u++) for (let v = -128; v < 128; v++) {
            const red = 1.402 * v, green = -0.344136 * u - 0.714136 * v, blue = 1.772 * u;
            const key = ((u + 128) << 8) | (v + 128);
            if (red - green >= 65 && red - blue >= 55) {
                chromaColor[key] = 1;
                chromaMinY[key] = Math.max(0, Math.min(255, Math.ceil(130 - red)));
            } else if (green - red >= 60 && green - blue >= 40) {
                chromaColor[key] = 2;
                chromaMinY[key] = Math.max(0, Math.min(255, Math.ceil(120 - green)));
            } else if (red - blue >= 85 && green - blue >= 55 && red - green >= -15 && red - green <= 65) {
                chromaColor[key] = 3;
                chromaMinY[key] = Math.max(0, Math.min(255, Math.max(Math.ceil(155 - red), Math.ceil(120 - green))));
            }
        }
    }
    const chroma = width * height, plane = width >> 1;
    return (x, y, i) => {
        const uv = chroma + (y >> 1) * width + (x >> 1);
        const key = (pixels[uv] << 8) | pixels[uv + plane];
        const c = chromaColor[key];
        if (!c || pixels[i] < chromaMinY[key]) return 0;
        return c;
    };
}

function frame(pixels, width, height, channels) {
    function index(x, y) {
        x = Math.round(x);
        y = Math.round(y);
        return x >= 0 && x < width && y >= 0 && y < height ? y * width + x : -1;
    }
    const atlas = channels === 0;
    const colorAt = atlas ? atlasColor(pixels, width, height) : (x, y, i) => {
        const p = i * channels;
        return lampColor(pixels[p], pixels[p + 1], pixels[p + 2]);
    };
    function rgb(i, fn) {
        if (!atlas) return fn(pixels[i * channels], pixels[i * channels + 1], pixels[i * channels + 2]);
        // 车机图集是全范围 BT.601，按需读取对应的色度，不转整张 RGB 图。
        const uv = width * height + (Math.floor(i / width) >> 1) * width + ((i % width) >> 1);
        const u = pixels[uv] - 128, v = pixels[uv + width / 2] - 128, y = pixels[i];
        return fn(y + 1.402 * v, y - 0.344136 * u - 0.714136 * v, y + 1.772 * u);
    }
    const white = (r, g, b) => Math.min(r, g, b) >= 150 && Math.max(r, g, b) >= 180;
    const dark = (r, g, b) => Math.max(r, g, b) < 115;
    return {
        colorAt,
        color(x, y) {
            x = Math.round(x);
            y = Math.round(y);
            return x < 0 || y < 0 || x >= width || y >= height ? 0 : colorAt(x, y, y * width + x);
        },
        white(x, y) {
            const i = index(x, y);
            return i >= 0 && rgb(i, white);
        },
        dark(x, y) {
            const i = index(x, y);
            return i >= 0 && rgb(i, dark);
        }
    };
}

let visited, queue;
function rings(image, width, height) {
    const found = [];
    if (!visited || visited.length !== width * height) {
        visited = new Uint8Array(width * height);
    } else visited.fill(0);
    const maxSize = Math.floor(height * 0.21);
    const maxArea = Math.floor(maxSize * maxSize * 0.62);
    if (!queue || queue.length !== maxArea) queue = new Int32Array(maxArea);
    let visitsLeft = 65536;
    // 竖排卡片的灯环约为画面高度的 6.6%，下限留一点余量。
    const minSize = Math.max(18, height * 0.06);
    for (let y = 1; y < height - 1; y += 2) {
        seed: for (let x = 1; x < width - 1; x += 2) {
            const start = y * width + x;
            if (visited[start]) continue;
            const color = image.colorAt(x, y, start);
            if (!color) continue;
            let tail = 1;
            let left = x, right = x, top = y, bottom = y;
            queue[0] = start;
            visited[start] = 1;
            for (let head = 0; head < tail; head++) {
                // 整帧也有预算，大色块反复碰到上限时直接放弃这一帧。
                if (--visitsLeft < 0) return [];
                const index = queue[head];
                const col = index % width;
                const row = Math.floor(index / width);
                left = Math.min(left, col);
                right = Math.max(right, col);
                top = Math.min(top, row);
                bottom = Math.max(bottom, row);
                if (right - left + 1 > maxSize || bottom - top + 1 > maxSize) continue seed;
                for (let axis = 0; axis < 4; axis++) {
                    const nx = col + (axis === 0 ? -1 : axis === 1 ? 1 : 0);
                    const ny = row + (axis === 2 ? -1 : axis === 3 ? 1 : 0);
                    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                    const next = ny * width + nx;
                    if (!visited[next] && image.colorAt(nx, ny, next) === color) {
                        visited[next] = 1;
                        if (tail === maxArea) continue seed;
                        queue[tail++] = next;
                    }
                }
            }
            const dx = right - left + 1, dy = bottom - top + 1;
            if (dx < minSize || dx > maxSize || dx / dy < 0.83 || dx / dy > 1.20 ||
                tail < dx * dy * 0.10 || tail > dx * dy * 0.62) continue;
            const cx = (left + right) / 2, cy = (top + bottom) / 2;
            let sectors = 0;
            for (let n = 0; n < 16; n++) {
                const angle = n * Math.PI / 8;
                if ([0.40, 0.44, 0.47].some(r => image.color(cx + dx * r * Math.cos(angle),
                    cy + dy * r * Math.sin(angle)) === color)) sectors++;
            }
            if (sectors >= 13) {
                if (found.length >= 12) return [];
                found.push({cx, cy, size: (dx + dy) / 2, color});
            }
        }
    }
    return found;
}

function digit(pixels, height, scale) {
    const left = pixels[0].x;
    const right = pixels[pixels.length - 1].x;
    let top = pixels[0].y, bottom = top;
    for (const point of pixels) {
        top = Math.min(top, point.y);
        bottom = Math.max(bottom, point.y);
    }
    const width = right - left + 1;
    const tall = bottom - top + 1;
    if (tall < scale * 0.42 || tall > height || width > tall * 0.88) return null;
    const normalized = pixels.map(p => [(p.x - left) / (width || 1), (p.y - top) / (tall || 1)]);
    if (width / tall < 0.36) {
        // “1”的上下两段均应有亮像素，排除短划和催促高亮线。
        return normalized.filter(p => p[1] < 0.4).length >= tall * 0.35 &&
            normalized.filter(p => p[1] > 0.6).length >= tall * 0.35 ? 1 : null;
    }
    function lit(x, y, wx, wy) {
        return normalized.filter(p => Math.abs(p[0] - x) < wx && Math.abs(p[1] - y) < wy).length >=
            Math.max(2, width * tall * wx * wy * 1.1);
    }
    const segments = [lit(0.5, 0.07, 0.19, 0.13), lit(0.12, 0.26, 0.22, 0.12),
        lit(0.86, 0.26, 0.22, 0.12), lit(0.5, 0.5, 0.19, 0.11),
        lit(0.12, 0.74, 0.22, 0.12), lit(0.86, 0.74, 0.22, 0.12),
        lit(0.5, 0.91, 0.19, 0.12)].map(Number).join('');
    const value = DIGITS.indexOf(segments);
    return value < 0 ? null : value;
}

// slant 是数字的倾斜：横排卡片的数字是斜体，竖排卡片的七段数字是直的。
function countdown(image, left, right, cy, scale, slant = 0.12) {
    const columns = [];
    const halfHeight = Math.round(scale * 0.35);
    for (let x = Math.ceil(left); x <= right; x++) {
        const points = [];
        for (let y = -halfHeight; y <= halfHeight; y++) {
            // 按数字的倾斜方向校正，避免相邻数字在列投影里粘在一起。
            if (image.white(x - y * slant, cy + y)) points.push({x, y});
        }
        columns.push(points);
    }
    const groups = [];
    let current = [];
    for (const column of columns.concat([[]])) {
        if (column.length) current.push(...column);
        else if (current.length) {
            groups.push(current);
            current = [];
        }
    }
    if (groups.length < 1 || groups.length > 2) return null;
    const values = groups.map(group => digit(group, 2 * halfHeight, scale));
    if (values.includes(null)) return null;
    return Number(values.join(''));
}

function direction(image, cx, cy, size) {
    // 先求灯环内部白色箭头的包围盒中心，避免图标在环内偏移 1–2 px 时误判方向。
    const r = Math.max(2, Math.floor(size * 0.34));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, count = 0;
    for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
            if (dx * dx + dy * dy > r * r) continue;
            if (image.white(cx + dx, cy + dy)) {
                if (dx < minX) minX = dx;
                if (dx > maxX) maxX = dx;
                if (dy < minY) minY = dy;
                if (dy > maxY) maxY = dy;
                count++;
            }
        }
    }
    if (count < 6) return null;
    const ax = cx + (minX + maxX) / 2, ay = cy + (minY + maxY) / 2;
    // 局部坐标中箭头指向 +x（箭杆沿 y=0，箭翼在靠箭尖一侧 x∈[0.04, 0.16] 展开，箭尾 x∈[-0.16, -0.04] 两侧留空）。
    // angle=0 对应右转 →，Math.PI 对应左转 ←，-Math.PI/2 对应直行 ↑。
    const templates = [[0, 'right'], [2, 'left'], [3, 'straight']];
    let bestName = null, bestMargin = 0, secondMargin = 0;
    for (const [turn, name] of templates) {
        const angle = turn * Math.PI / 2;
        const cos = Math.cos(angle), sin = Math.sin(angle);
        const sample = (x, y) => image.white(ax + size * (x * cos - y * sin), ay + size * (x * sin + y * cos));
        const wing = (side, front) => [0.04, 0.08, 0.12, 0.16].reduce((n, x) =>
            n + [0.14, 0.20, 0.26].filter(y => sample(front ? x : -x, side * y)).length, 0);
        if (!sample(-0.14, 0) || !sample(0, 0) || !sample(0.13, 0)) continue;
        const fL = wing(-1, true), fR = wing(1, true);
        if (fL < 1 || fR < 1) continue;
        const margin = (fL + fR) - (wing(-1, false) + wing(1, false));
        if (margin < 2) continue;
        if (margin > bestMargin) { secondMargin = bestMargin; bestMargin = margin; bestName = name; }
        else if (margin > secondMargin) secondMargin = margin;
    }
    return bestName && bestMargin >= secondMargin + 2 ? bestName : null;
}

function hasCautionLabel(image, left, right, cy, scale) {
    const halfHeight = Math.round(scale * 0.34);
    let lit = 0;
    for (let x = Math.ceil(left); x <= right; x++) {
        for (let y = -halfHeight; y <= halfHeight; y++) {
            if (image.white(x, cy + y)) lit++;
        }
    }
    return lit >= Math.max(12, scale * scale * 0.04);
}

// 竖排卡片：灯环里是深色底加白色方向箭头，倒计时或“注意”在灯环正下方。
// 灯环内部要是深色，避免把白底的限速牌当成灯。
function readVerticalCard(image, ring, includeDirection) {
    const {cx, cy, size, color} = ring;
    const darkInside = [[-0.3, 0.1], [0.3, 0.1], [-0.21, 0.21], [0.21, 0.21]].every(([x, y]) =>
        image.dark(cx + x * size, cy + y * size));
    const darkCard = [-0.4, 0, 0.4].every(x => image.dark(cx + x * size, cy + size * 0.62)) &&
        [-0.62, 0.62].every(x => image.dark(cx + x * size, cy + size * 1.0));
    if (!darkInside || !darkCard) return null;
    // CarPlay 竖排数字偏直立（slant=0），CarLife 百度 V22 竖排数字带斜体（slant≈0.10）。
    let seconds = countdown(image, cx - size * 0.55, cx + size * 0.55, cy + size, size, 0);
    if (seconds === null) seconds = countdown(image, cx - size * 0.55, cx + size * 0.55, cy + size, size, 0.10);
    const name = color === 1 ? 'red' : color === 2 ? 'green' : 'yellow';
    if (seconds === null) {
        if ((color !== 2 && color !== 3) || !hasCautionLabel(image, cx - size * 0.55, cx + size * 0.55, cy + size, size)) return null;
        const caution = {color: name, seconds: null, text: '注意'};
        if (includeDirection) caution.direction = direction(image, cx, cy, size);
        return caution;
    }
    const light = {color: name, seconds};
    if (includeDirection) light.direction = direction(image, cx, cy, size);
    return light;
}

function readCard(image, ring, includeDirection) {
    return readHorizontalCard(image, ring, includeDirection) || readVerticalCard(image, ring, includeDirection);
}

function readHorizontalCard(image, ring, includeDirection) {
    const {cx, cy, size, color} = ring;
    // 确认图标右边是深色卡片，且数字或“注意”文案与图标垂直居中。
    const darkCorners = [0.66, 1.08, 1.47].every(x =>
        image.dark(cx + x * size, cy - size * 0.39) && image.dark(cx + x * size, cy + size * 0.39));
    if (!darkCorners) return null;
    const seconds = countdown(image, cx + size * 0.56, cx + size * 1.55, cy, size);
    const name = color === 1 ? 'red' : color === 2 ? 'green' : 'yellow';
    if (seconds === null) {
        if ((color !== 2 && color !== 3) || !hasCautionLabel(image, cx + size * 0.56, cx + size * 1.55, cy, size)) return null;
        const caution = {color: name, seconds: null, text: '注意'};
        if (includeDirection) caution.direction = direction(image, cx, cy, size);
        return caution;
    }
    const light = {color: name, seconds};
    if (includeDirection) light.direction = direction(image, cx, cy, size);
    return light;
}

// 浮窗导航卡片的无衬线数字 5×7 模板（兼容浅底黑字与深底白字）。
const BANNER_DIGITS = [
    ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], // 0
    ['00100', '01100', '00100', '00100', '00100', '00100', '01110'], // 1
    ['01110', '10001', '00001', '00110', '01000', '10000', '11111'], // 2
    ['01110', '10001', '00001', '00110', '00001', '10001', '01110'], // 3
    ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], // 4
    ['11111', '10000', '11110', '00001', '00001', '10001', '01110'], // 5
    ['01110', '10000', '10000', '11110', '10001', '10001', '01110'], // 6
    ['11111', '00001', '00010', '00100', '01000', '01000', '01000'], // 7
    ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], // 8
    ['01110', '10001', '10001', '01111', '00001', '00010', '01100']  // 9
];

function bannerDigit(pixels, scale) {
    let left = pixels[0].x, right = left, top = pixels[0].y, bottom = top;
    for (const p of pixels) {
        if (p.x < left) left = p.x;
        if (p.x > right) right = p.x;
        if (p.y < top) top = p.y;
        if (p.y > bottom) bottom = p.y;
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (h < scale * 0.36 || h > scale * 0.85 || w > h * 0.95) return null;
    if (w / h < 0.34) return 1;
    const grid = new Float32Array(35);
    const cellArea = Math.max(1, (w / 5) * (h / 7));
    for (const p of pixels) {
        const gx = Math.min(4, Math.floor((p.x - left) * 5 / w));
        const gy = Math.min(6, Math.floor((p.y - top) * 7 / h));
        grid[gy * 5 + gx] += 1 / cellArea;
    }
    let normA = 0;
    for (let i = 0; i < 35; i++) {
        if (grid[i] > 1) grid[i] = 1;
        normA += grid[i] * grid[i];
    }
    normA = Math.sqrt(normA);
    if (!normA) return null;
    let best = -1, bestScore = 0, second = 0;
    for (let d = 0; d < 10; d++) {
        let dot = 0, normB = 0;
        for (let gy = 0; gy < 7; gy++) {
            const row = BANNER_DIGITS[d][gy];
            for (let gx = 0; gx < 5; gx++) {
                const b = row[gx] === '1' ? 1 : 0;
                dot += grid[gy * 5 + gx] * b;
                normB += b;
            }
        }
        const score = dot / (normA * Math.sqrt(normB));
        if (score > bestScore) { second = bestScore; bestScore = score; best = d; }
        else if (score > second) second = score;
    }
    return best >= 0 && bestScore >= 0.68 && bestScore - second >= 0.025 ? best : null;
}

// 音乐/桌面全屏页顶部浮出导航小卡片里的实心圆红绿灯（仅在主地图卡片未命中时触发）。
// 搜索范围限定在顶部居中浮窗区域 y∈[4%..24%]、x∈[36%..76%]，兼容白天浅底黑字与夜间深底白字。
function readFloatingBannerLight(image, width, height) {
    const xMin = Math.floor(width * 0.36), xMax = Math.floor(width * 0.76);
    const yMin = Math.floor(height * 0.04), yMax = Math.floor(height * 0.24);
    const minD = Math.max(16, Math.floor(height * 0.04)), maxD = Math.floor(height * 0.10);
    const seen = new Uint8Array((xMax - xMin) * (yMax - yMin));
    const sw = xMax - xMin;
    for (let y = yMin; y < yMax; y += 2) {
        for (let x = xMin; x < xMax; x += 2) {
            const si = (y - yMin) * sw + (x - xMin);
            if (seen[si]) continue;
            const color = image.colorAt(x, y, y * width + x);
            if (!color) continue;
            const q = [[x, y]];
            seen[si] = 1;
            let l = x, r = x, t = y, b = y;
            for (let head = 0; head < q.length && q.length <= maxD * maxD; head++) {
                const [cx, cy] = q[head];
                if (cx < l) l = cx; if (cx > r) r = cx;
                if (cy < t) t = cy; if (cy > b) b = cy;
                for (let axis = 0; axis < 4; axis++) {
                    const nx = cx + (axis === 0 ? -1 : axis === 1 ? 1 : 0);
                    const ny = cy + (axis === 2 ? -1 : axis === 3 ? 1 : 0);
                    if (nx < xMin || nx >= xMax || ny < yMin || ny >= yMax) continue;
                    const nsi = (ny - yMin) * sw + (nx - xMin);
                    if (!seen[nsi] && image.colorAt(nx, ny, ny * width + nx) === color) {
                        seen[nsi] = 1;
                        q.push([nx, ny]);
                    }
                }
            }
            const dx = r - l + 1, dy = b - t + 1;
            if (dx < minD || dx > maxD || dy < minD || dy > maxD || dx / dy < 0.82 || dx / dy > 1.22) continue;
            if (q.length < dx * dy * 0.25) continue;
            const cx = (l + r) / 2, cy = (t + b) / 2, size = (dx + dy) / 2;
            // 确认灯右侧上下边缘是统一浮窗底色（浅底或深底）。
            const brightBg = [0.7, 1.2, 1.7].every(k => image.white(cx + k * size, cy - size * 0.45) && image.white(cx + k * size, cy + size * 0.45));
            const darkBg = !brightBg && [0.7, 1.2, 1.7].every(k => image.dark(cx + k * size, cy - size * 0.45) && image.dark(cx + k * size, cy + size * 0.45));
            if (!brightBg && !darkBg) continue;
            const ink = brightBg ? (px, py) => image.dark(px, py) : (px, py) => image.white(px, py);
            const left = Math.ceil(cx + size * 0.52), right = Math.floor(cx + size * 1.95);
            const hh = Math.round(size * 0.42);
            const groups = [];
            let cur = [];
            for (let px = left; px <= right + 1; px++) {
                const pts = [];
                if (px <= right) {
                    for (let py = -hh; py <= hh; py++) if (ink(px, cy + py)) pts.push({x: px, y: py});
                }
                if (pts.length) cur.push(...pts);
                else if (cur.length) { groups.push(cur); cur = []; }
            }
            if (groups.length < 1 || groups.length > 2) continue;
            const vals = groups.map(g => bannerDigit(g, size));
            if (vals.includes(null)) continue;
            return {
                color: color === 1 ? 'red' : color === 2 ? 'green' : 'yellow',
                seconds: Number(vals.join('')),
                direction: null
            };
        }
    }
    return null;
}

function findCards(pixels, width, height, channels, includeDirection) {
    if (!(pixels instanceof Uint8Array) || !Number.isInteger(width) || !Number.isInteger(height) ||
        width <= 0 || height <= 0 || width * height > 3840 * 2160 ||
        (channels === 0 ? width % 2 || height % 2 || pixels.length !== width * height * 1.5 :
            (channels !== 3 && channels !== 4) || pixels.length !== width * height * channels)) return [];
    const image = frame(pixels, width, height, channels);
    const cards = [];
    for (const ring of rings(image, width, height)) {
        const light = readCard(image, ring, includeDirection);
        if (!light) continue;
        // 去重：同一灯环若被扫描命中两次，只保留一个。
        if (cards.some(c => Math.hypot(c.ring.cx - ring.cx, c.ring.cy - ring.cy) < Math.max(c.ring.size, ring.size) * 0.6)) continue;
        cards.push({ring, light});
    }
    if (!cards.length) {
        const floating = readFloatingBannerLight(image, width, height);
        if (floating) {
            if (!includeDirection) delete floating.direction;
            cards.push({ring: {cx: width / 2, cy: height * 0.12, size: 30}, light: floating});
        }
    }
    return cards;
}

function recognizeBaiduTrafficLights(pixels, width, height, channels = 3, includeDirection = true) {
    const cards = findCards(pixels, width, height, channels, includeDirection);
    if (!cards.length) return [];
    const cx = width / 2, cy = height / 2;
    // 先找离画面中心最近的主灯，再收集与它同一排并排的同尺寸方向灯（如巡航/路口双灯、三灯）。
    let best = cards[0], bestDist = Math.hypot(cards[0].ring.cx - cx, cards[0].ring.cy - cy);
    for (let i = 1; i < cards.length; i++) {
        const d = Math.hypot(cards[i].ring.cx - cx, cards[i].ring.cy - cy);
        if (d < bestDist) { best = cards[i]; bestDist = d; }
    }
    const group = cards.filter(c => {
        if (c === best) return true;
        const maxS = Math.max(c.ring.size, best.ring.size);
        const minS = Math.min(c.ring.size, best.ring.size);
        return minS / maxS >= 0.75 &&
            Math.abs(c.ring.cy - best.ring.cy) <= maxS * 0.6 &&
            Math.abs(c.ring.cx - best.ring.cx) <= maxS * 4.5;
    });
    group.sort((a, b) => a.ring.cx - b.ring.cx);
    return group.slice(0, 3).map(c => c.light);
}

function recognizeBaiduTrafficLight(pixels, width, height, channels = 3, includeDirection = true) {
    const cards = findCards(pixels, width, height, channels, includeDirection);
    if (!cards.length) return null;
    const cx = width / 2, cy = height / 2;
    let best = null, bestDistance = Infinity;
    for (const c of cards) {
        const distance = Math.hypot(c.ring.cx - cx, c.ring.cy - cy);
        if (distance < bestDistance) { best = c.light; bestDistance = distance; }
    }
    return best;
}

module.exports = {recognizeBaiduTrafficLight, recognizeBaiduTrafficLights};
