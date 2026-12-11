import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { projectTable3D, solveTablePoseAutoOrient } from './ar-pose';
import { snapshotTableFromCameraPixels } from './ar-spotter';
import { detectTableCornersAuto } from './table-scanner';

// Real pictures of one table with the Aramith TV set (pink 4/12, tan 7/15, crimson 3, spotted cue
// ball), stored at half the size the app captures at, with the room around the table painted out.
// They hold the colours a browser hands to recognition: the phone tags its pictures Display P3,
// and they are converted to sRGB here as a browser does when it draws them.
//
// Every ball has to be found, named right, and not put up for checking, except:
//  - `doubtful`: the frame does not show the ball well enough to name it outright. A wrong name
//    there must come flagged, with the right one offered first.
//  - `askable`: named right, but the app may ask.
//  - `covered`: hidden in the picture itself (these are captures of the app's own screen).
const eight = ['12', '13', '8', '7', '6', '9', '5', 'cue'];
const solids = ['cue', '3', '7', '1', '5', '8', '4'];
const scenes = [
  // Three captures of the phone screen before a scan: the same eight balls at different exposures
  {
    photo: '9939', width: 1000, height: 462, names: eight,
    centers: [[386, 172], [459, 202], [516, 210], [662, 225], [668, 254], [317, 277], [411, 276], [530, 271]],
  },
  {
    // Overexposed: the 13's orange band has washed out to the colour of tan paint, the lamp's
    // reflection on the 5 is as big as a stripe's cap, and the app's blue rail line is drawn
    // across the far pink 12
    photo: '9945', width: 1000, height: 462, names: eight, doubtful: ['13'], askable: ['5'], covered: ['12'],
    centers: [[421, 188], [496, 214], [551, 223], [699, 234], [708, 261], [366, 289], [456, 288], [572, 281]],
  },
  {
    // A dim room. The rail line hides the white top of the 12: at half size that leaves a ball
    // that is pink all over, which is what the 4 looks like, so this one is read at full size only
    photo: '9949', width: 1000, height: 462, names: eight, scales: [1.92],
    centers: [[386, 184], [458, 207], [512, 213], [649, 219], [655, 243], [332, 278], [420, 274], [530, 264]],
  },
  // Straight from the phone's camera
  {
    // Wide lens under the lamp: the cue ball and every ball's top are blown out, and the lamp's
    // reflection runs into the 5's number circle like a stripe's white cap
    photo: 'photo-bright', width: 1000, height: 563, names: eight, doubtful: ['13'], askable: ['5'],
    centers: [[425, 216], [485, 240], [532, 246], [658, 259], [663, 283], [365, 302], [442, 301], [543, 297]],
  },
  {
    // Standing well back, so the balls are small: cloth colour bleeds into the rim of the cue ball
    photo: 'photo-far', width: 1000, height: 563, names: eight, askable: ['13'],
    centers: [[368, 187], [469, 207], [530, 209], [671, 210], [689, 230], [385, 276], [476, 267], [581, 253]],
  },
  {
    // The solids that tell this set from a standard one: crimson 3, pink 4, and a yellow 1
    photo: 'photo-solids', width: 1000, height: 563, names: solids,
    centers: [[174, 274], [350, 254], [507, 231], [567, 223], [805, 231], [713, 307], [845, 303]],
  },
  {
    // The same balls from the corner: the cue ball sits far from the lamp, where it is as yellow
    // as a pale stripe, and is still the white everything else is measured against
    photo: 'photo-corner', width: 1000, height: 563, names: solids,
    centers: [[127, 300], [331, 274], [501, 244], [566, 235], [814, 239], [730, 323], [867, 314]],
  },
];
// As stored, and enlarged to about what the app captures (1920 px wide)
const cases = scenes.flatMap(scene => (scene.scales ?? [1, 1.92]).map(scale => ({ ...scene, scale })));

function readPixels({ photo, width, height }) {
  const file = new URL(`./__fixtures__/tv-table/${photo}.rgb.deflate`, import.meta.url);
  const rgb = inflateSync(readFileSync(file));
  expect(rgb.length).toBe(width * height * 3);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let src = 0, dst = 0; src < rgb.length; src += 3, dst += 4) {
    rgba[dst] = rgb[src];
    rgba[dst + 1] = rgb[src + 1];
    rgba[dst + 2] = rgb[src + 2];
    rgba[dst + 3] = 255;
  }
  return rgba;
}

/** The picture `k` times larger (bilinear) */
function enlarge(src, w, h, k) {
  if (k === 1) return { pixels: src, width: w, height: h };
  const dw = Math.round(w * k);
  const dh = Math.round(h * k);
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) / k - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) / k - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      for (let c = 0; c < 3; c++) {
        const top = src[(y0 * w + x0) * 4 + c] * (1 - (fx - x0)) + src[(y0 * w + x1) * 4 + c] * (fx - x0);
        const bottom = src[(y1 * w + x0) * 4 + c] * (1 - (fx - x0)) + src[(y1 * w + x1) * 4 + c] * (fx - x0);
        out[(y * dw + x) * 4 + c] = top * (1 - (fy - y0)) + bottom * (fy - y0);
      }
      out[(y * dw + x) * 4 + 3] = 255;
    }
  }
  return { pixels: out, width: dw, height: dh };
}

/** Find the table and the balls as the app does on capture; each ball with its place in the picture */
function mapTable(pixels, width, height) {
  const outline = detectTableCornersAuto(pixels, width, height);
  expect(outline.autoDetected).toBe(true);
  const table = solveTablePoseAutoOrient(outline.corners, width, height, '8ft', 'cloth-edge', outline.longRailEdge);
  expect(table).toBeTruthy();
  const snapshot = snapshotTableFromCameraPixels(pixels, width, height, table.corners, '8ft', 'cloth-edge');
  const balls = snapshot.balls.map(ball => ({
    ...ball, ...projectTable3D(table.pose, ball.u, ball.v, table.pose.ballRadiusM),
  }));
  return { snapshot, balls };
}

describe('AR Map Table on TV-colour phone photos', () => {
  it.each(cases)('locates and identifies the balls in $photo (x$scale)', (scene) => {
    const { centers, names, scale: k, doubtful = [], askable = [], covered = [] } = scene;
    const frame = enlarge(readPixels(scene), scene.width, scene.height, k);
    const { snapshot, balls } = mapTable(frame.pixels, frame.width, frame.height);
    const seen = new Set();
    centers.forEach(([x, y], i) => {
      const want = names[i];
      const ball = balls.find(b => Math.hypot(b.x - x * k, b.y - y * k) < 8 * k);
      if (ball) seen.add(ball.id);
      if (covered.includes(want)) return;
      expect(ball, `missing ${want} at ${x}, ${y}`).toBeDefined();
      if (doubtful.includes(want)) {
        if (ball.ballType === want) return;
        expect(ball.needsReview, `${want} named ${ball.ballType} without asking`).toBe(true);
        expect(ball.alternatives[0], `${want} named ${ball.ballType}`).toBe(want);
        return;
      }
      expect(ball.ballType, `the ${want}`).toBe(want);
      if (!askable.includes(want)) expect(ball.needsReview, `${want} put up for checking`).toBe(false);
    });
    expect(snapshot.poolSet).toBe('tv');
    // Nothing that is not a ball, and no ball twice
    expect(balls).toHaveLength(seen.size);
  });

  // The far shot again, this time as the app's own capture handed it to recognition: shown to the
  // app as its camera in a phone-shaped window, at full size, cut down to the table, with the
  // corners the app had tracked. From this low the black liner of the far right corner pocket
  // stands over the cloth past the pocket's own zone, and was taken for the green 6 (which made
  // the real 6 a 14).
  it('maps the frame the app captured, with the corners it tracked', () => {
    const frame = { photo: 'app-frame', width: 1875, height: 514 };
    const corners = [[176, 89.5], [1356.7, 40.9], [1834.8, 250.9], [40.6, 473.3]].map(([x, y]) => ({ x, y }));
    const snapshot = snapshotTableFromCameraPixels(
      readPixels(frame), frame.width, frame.height, corners, '8ft', 'cloth-edge'
    );
    expect(snapshot.poolSet).toBe('tv');
    expect(snapshot.balls.map(ball => ball.ballType).sort()).toEqual([...eight].sort());
    // Only the 13, whose band has paled towards tan, may be put up for checking
    expect(snapshot.balls.filter(ball => ball.needsReview && ball.ballType !== '13')).toEqual([]);
  });
});
