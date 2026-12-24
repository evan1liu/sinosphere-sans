/**
 * Authentic starter vector seeds across all 4 Sinosphere writing groups
 * (TW/HK Traditional + Bopomofo, China Simplified, Japan Kanji + Kana, Korea Hangul)
 *
 * Used strictly on first-boot Firestore initialization so the live matrix,
 * font tester, and Stroke Order Over Time history charts have rich, real persisted
 * multi-hand data from day one (including genuine regional stroke-order divergences
 * on classics like 必, 火, 右, 王, 田, 愛/爱, 龍/竜/龙, ㄅ, あ, ア, ㄱ, 한!).
 */

import { applyDrawingToGlyph } from './averaging.js';
import { CATALOG_BY_CHAR } from './catalog.js';

// Deterministic pseudo-random wobble so each simulated starter hand feels human & organic
function makePrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function jitterStrokes(strokes, seed, amp = 14) {
  const rand = makePrng(seed);
  const dxGlobal = (rand() - 0.5) * amp * 1.4;
  const dyGlobal = (rand() - 0.5) * amp * 1.4;
  const scale = 0.95 + rand() * 0.1;
  return strokes.map((line) => {
    const dxS = (rand() - 0.5) * amp * 0.9;
    const dyS = (rand() - 0.5) * amp * 0.9;
    return line.map(([x, y]) => [
      Math.round((500 + (x - 500) * scale + dxGlobal + dxS + (rand() - 0.5) * amp * 0.5) * 10) / 10,
      Math.round((500 + (y - 500) * scale + dyGlobal + dyS + (rand() - 0.5) * amp * 0.5) * 10) / 10,
    ]);
  });
}

function reorder(strokes, perm) {
  return perm.map((idx) => strokes[idx]);
}

// Clean hand-plotted vector strokes in 0..1000 em-box
const BASE_STROKES = {
  // 必 (5 strokes): 0=top dot, 1=heart curve, 2=diagonal pie, 3=left dot, 4=right dot
  '必': [
    [[455, 220], [505, 275], [535, 325]],
    [[330, 390], [365, 580], [455, 735], [615, 765], [755, 730], [740, 620]],
    [[695, 225], [600, 420], [445, 620], [235, 790]],
    [[235, 455], [205, 560], [175, 635]],
    [[795, 425], [845, 520], [885, 610]],
  ],
  // 山 (3 strokes): 0=center vertical, 1=left vertical + bottom bar, 2=right vertical
  '山': [
    [[500, 175], [500, 520], [500, 785]],
    [[215, 410], [215, 785], [500, 785], [790, 770]],
    [[795, 385], [795, 620], [790, 825]],
  ],
  // 水 (4 strokes): 0=center hook, 1=left angle, 2=right upper flick, 3=right sweep
  '水': [
    [[505, 165], [505, 540], [505, 815], [410, 745]],
    [[210, 445], [385, 430], [315, 580], [185, 745]],
    [[775, 315], [670, 415], [555, 495]],
    [[530, 465], [645, 625], [825, 775]],
  ],
  // 火 (4 strokes): 0=left dot, 1=right dot, 2=center sweep, 3=right sweep
  '火': [
    [[250, 395], [270, 495], [295, 555]],
    [[770, 330], [705, 430], [640, 495]],
    [[505, 175], [495, 450], [415, 655], [215, 825]],
    [[490, 500], [615, 670], [810, 815]],
  ],
  // 心 (4 strokes): 0=left dot, 1=bottom curve hook, 2=middle dot, 3=right dot
  '心': [
    [[220, 450], [185, 575], [160, 660]],
    [[335, 410], [375, 645], [500, 745], [685, 745], [725, 610]],
    [[485, 290], [535, 370], [575, 435]],
    [[765, 390], [835, 485], [880, 575]],
  ],
  // 人 (2 strokes)
  '人': [
    [[510, 175], [465, 435], [355, 665], [190, 835]],
    [[465, 435], [585, 635], [715, 765], [835, 830]],
  ],
  // 右 (5 strokes): 0=horizontal, 1=diagonal pie, 2=left of 口, 3=top-right of 口, 4=bottom of 口
  '右': [
    [[185, 355], [500, 345], [825, 335]],
    [[515, 165], [435, 375], [315, 565], [175, 725]],
    [[385, 565], [395, 705], [405, 835]],
    [[390, 570], [735, 560], [710, 800]],
    [[405, 810], [565, 805], [715, 800]],
  ],
  // 王 (4 strokes): 0=top bar, 1=mid bar, 2=vertical, 3=bottom bar
  '王': [
    [[250, 235], [500, 230], [755, 225]],
    [[290, 515], [500, 510], [715, 505]],
    [[500, 235], [500, 515], [500, 795]],
    [[185, 800], [500, 795], [820, 790]],
  ],
  // 田 (5 strokes): 0=left vertical, 1=top-right corner, 2=inner vertical, 3=inner horizontal, 4=bottom bar
  '田': [
    [[220, 230], [230, 520], [240, 800]],
    [[225, 235], [775, 225], [760, 795]],
    [[500, 235], [500, 515], [500, 785]],
    [[240, 515], [500, 510], [755, 505]],
    [[240, 795], [500, 790], [760, 785]],
  ],
  // 愛 (11 simplified expressive strokes capturing traditional 愛 — TW/HK/JP)
  '愛': [
    [[685, 130], [500, 160], [315, 185]],
    [[310, 220], [335, 275]],
    [[490, 200], [510, 260]],
    [[715, 190], [665, 265]],
    [[215, 315], [190, 405]],
    [[215, 320], [785, 310], [745, 385]],
    [[260, 445], [230, 535]],
    [[360, 410], [395, 535], [565, 550], [640, 495]],
    [[500, 390], [530, 445]],
    [[455, 575], [375, 675], [240, 775]],
    [[425, 625], [645, 615], [535, 745], [320, 855]],
    [[395, 695], [565, 785], [785, 865]],
  ],
  // 爱 (10 strokes — China Simplified)
  '爱': [
    [[685, 135], [500, 168], [305, 195]],
    [[310, 230], [340, 295]],
    [[495, 210], [515, 280]],
    [[720, 200], [665, 285]],
    [[215, 340], [185, 430]],
    [[215, 345], [790, 335], [745, 415]],
    [[250, 485], [515, 475], [770, 465]],
    [[475, 395], [415, 575], [300, 745], [190, 845]],
    [[405, 595], [655, 585], [535, 735], [300, 855]],
    [[405, 665], [575, 775], [795, 860]],
  ],
  // 永 (5 strokes — Eight Principles of Yong)
  '永': [
    [[445, 150], [505, 205], [540, 245]],
    [[355, 315], [520, 295], [520, 565], [515, 825], [420, 765]],
    [[220, 495], [390, 480], [325, 620], [190, 760]],
    [[760, 370], [655, 460], [545, 520]],
    [[530, 495], [655, 645], [820, 795]],
  ],
  // 国 (8 strokes — CN + JP)
  '国': [
    [[205, 190], [210, 505], [215, 835]],
    [[205, 195], [790, 185], [785, 830]],
    [[325, 355], [505, 350], [675, 345]],
    [[350, 515], [505, 510], [655, 505]],
    [[505, 355], [505, 515], [505, 680]],
    [[300, 685], [505, 680], [705, 675]],
    [[605, 565], [645, 615]],
    [[215, 820], [505, 815], [785, 810]],
  ],
  // 龙 (5 strokes — China Simplified)
  '龙': [
    [[200, 390], [495, 380], [795, 365]],
    [[480, 165], [440, 435], [345, 655], [190, 825]],
    [[535, 380], [540, 685], [600, 795], [795, 800], [820, 675]],
    [[740, 475], [645, 610], [525, 725]],
    [[650, 195], [715, 255], [755, 295]],
  ],
  // 竜 (10 strokes — Japan Shinjitai)
  '竜': [
    [[500, 145], [500, 225]],
    [[265, 240], [500, 235], [735, 230]],
    [[365, 255], [395, 355]],
    [[635, 250], [595, 355]],
    [[190, 375], [500, 370], [810, 365]],
    [[285, 470], [295, 680]],
    [[285, 475], [715, 465], [700, 675]],
    [[300, 575], [500, 570], [700, 565]],
    [[300, 675], [500, 670], [695, 665]],
    [[500, 475], [500, 745], [565, 825], [795, 825], [815, 710]],
  ],
  // 风 (4 strokes — China Simplified)
  '风': [
    [[265, 215], [260, 520], [220, 730], [165, 845]],
    [[265, 220], [735, 205], [720, 595], [765, 795], [835, 835], [840, 710]],
    [[610, 355], [495, 555], [345, 720]],
    [[390, 415], [520, 555], [640, 700]],
  ],
  // ㄅ (2 strokes — Taiwan Bopomofo b)
  'ㄅ': [
    [[245, 245], [745, 235], [715, 535], [645, 780], [505, 815], [415, 735]],
    [[260, 475], [485, 470], [695, 460]],
  ],
  // ㄆ (4 strokes — Taiwan Bopomofo p)
  'ㄆ': [
    [[415, 195], [355, 345], [275, 470]],
    [[375, 345], [585, 335], [785, 325]],
    [[645, 345], [535, 585], [375, 740], [215, 830]],
    [[385, 480], [535, 640], [700, 765], [820, 825]],
  ],
  // あ (3 strokes — Japan Hiragana a)
  'あ': [
    [[245, 305], [505, 285], [730, 260]],
    [[485, 165], [465, 445], [475, 685], [520, 810]],
    [[645, 385], [555, 590], [390, 745], [250, 735], [255, 590], [420, 475], [665, 470], [775, 575], [740, 725], [585, 820]],
  ],
  // の (1 stroke — Japan Hiragana no)
  'の': [
    [[510, 265], [465, 485], [360, 685], [245, 705], [205, 565], [285, 365], [485, 250], [710, 295], [795, 475], [730, 695], [545, 815]],
  ],
  // ア (2 strokes — Japan Katakana a)
  'ア': [
    [[205, 255], [795, 240], [665, 405], [535, 515]],
    [[495, 395], [485, 575], [405, 735], [265, 835]],
  ],
  // ㄱ (1 stroke — Korea Hangul Jamo giyeok)
  'ㄱ': [
    [[235, 260], [760, 255], [750, 565], [740, 810]],
  ],
  // ㅎ (3 strokes — Korea Hangul Jamo hieut)
  'ㅎ': [
    [[415, 200], [505, 200], [595, 200]],
    [[220, 345], [500, 340], [780, 335]],
    [[500, 465], [350, 515], [305, 645], [390, 775], [540, 800], [675, 725], [695, 585], [600, 480], [500, 465]],
  ],
  // 한 (6 strokes — Korea Hangul syllable han)
  '한': [
    [[270, 185], [365, 185]],
    [[175, 285], [475, 280]],
    [[325, 355], [230, 415], [235, 515], [345, 550], [435, 485], [420, 385], [325, 355]],
    [[645, 165], [645, 395], [645, 610]],
    [[645, 385], [795, 385]],
    [[295, 650], [295, 830], [530, 830], [755, 825]],
  ],
  // 글 (6 strokes — Korea Hangul syllable geul)
  '글': [
    [[240, 185], [735, 180], [715, 355]],
    [[175, 460], [500, 455], [825, 450]],
    [[260, 565], [725, 560], [720, 680]],
    [[265, 685], [500, 680], [725, 675]],
    [[265, 685], [265, 825], [515, 825], [760, 820]],
  ],
};

// Realistic initial multi-hand schedules demonstrating Stroke Order Over Time!
const SEED_SCRIPTS = {
  '必': [
    // Early days: Japan/classic curve-first led, then Taiwan & China hands joined and shifted consensus!
    { daysAgo: 6, perm: [1, 2, 0, 3, 4], region: 'jp' },
    { daysAgo: 6, perm: [1, 2, 0, 3, 4], region: 'jp' },
    { daysAgo: 5, perm: [1, 2, 0, 3, 4], region: 'jp' },
    { daysAgo: 4, perm: [0, 2, 1, 3, 4], region: 'tw_hk' },
    { daysAgo: 4, perm: [0, 2, 1, 3, 4], region: 'tw_hk' },
    { daysAgo: 3, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 3, perm: [0, 2, 1, 3, 4], region: 'tw_hk' },
    { daysAgo: 2, perm: [0, 2, 1, 3, 4], region: 'tw_hk' },
    { daysAgo: 2, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 1, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 1, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 0, perm: [0, 2, 1, 3, 4], region: 'tw_hk' },
  ],
  '右': [
    // Classic Japan (pie-first [1,0,2,3,4]) vs Taiwan/China (bar-first [0,1,2,3,4])
    { daysAgo: 5, perm: [1, 0, 2, 3, 4], region: 'jp' },
    { daysAgo: 5, perm: [1, 0, 2, 3, 4], region: 'jp' },
    { daysAgo: 4, perm: [0, 1, 2, 3, 4], region: 'tw_hk' },
    { daysAgo: 3, perm: [1, 0, 2, 3, 4], region: 'jp' },
    { daysAgo: 2, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 1, perm: [0, 1, 2, 3, 4], region: 'tw_hk' },
    { daysAgo: 0, perm: [0, 1, 2, 3, 4], region: 'cn' },
  ],
  '王': [
    // China/Taiwan [0,1,2,3] vs Japan [0,2,1,3]
    { daysAgo: 5, perm: [0, 2, 1, 3], region: 'jp' },
    { daysAgo: 4, perm: [0, 2, 1, 3], region: 'jp' },
    { daysAgo: 3, perm: [0, 1, 2, 3], region: 'tw_hk' },
    { daysAgo: 2, perm: [0, 1, 2, 3], region: 'cn' },
    { daysAgo: 1, perm: [0, 2, 1, 3], region: 'jp' },
    { daysAgo: 0, perm: [0, 1, 2, 3], region: 'tw_hk' },
  ],
  '田': [
    // China/Taiwan [0,1,2,3,4] vs Japan [0,1,3,2,4]
    { daysAgo: 5, perm: [0, 1, 3, 2, 4], region: 'jp' },
    { daysAgo: 4, perm: [0, 1, 3, 2, 4], region: 'jp' },
    { daysAgo: 3, perm: [0, 1, 2, 3, 4], region: 'tw_hk' },
    { daysAgo: 2, perm: [0, 1, 2, 3, 4], region: 'cn' },
    { daysAgo: 1, perm: [0, 1, 2, 3, 4], region: 'kr' },
    { daysAgo: 0, perm: [0, 1, 3, 2, 4], region: 'jp' },
  ],
  '火': [
    { daysAgo: 5, perm: [0, 1, 2, 3], region: 'tw_hk' },
    { daysAgo: 4, perm: [2, 3, 0, 1], region: 'cn' },
    { daysAgo: 3, perm: [0, 1, 2, 3], region: 'jp' },
    { daysAgo: 2, perm: [0, 1, 2, 3], region: 'kr' },
    { daysAgo: 1, perm: [0, 2, 1, 3], region: 'cn' },
    { daysAgo: 0, perm: [0, 1, 2, 3], region: 'tw_hk' },
  ],
  '山': [
    { daysAgo: 5, perm: [1, 0, 2], region: 'cn' },
    { daysAgo: 4, perm: [0, 1, 2], region: 'tw_hk' },
    { daysAgo: 3, perm: [0, 1, 2], region: 'jp' },
    { daysAgo: 2, perm: [0, 1, 2], region: 'kr' },
    { daysAgo: 1, perm: [1, 0, 2], region: 'cn' },
    { daysAgo: 0, perm: [0, 1, 2], region: 'tw_hk' },
  ],
  '心': [
    { daysAgo: 4, perm: [0, 1, 2, 3], region: 'tw_hk' },
    { daysAgo: 3, perm: [0, 1, 3, 2], region: 'jp' },
    { daysAgo: 2, perm: [0, 1, 2, 3], region: 'cn' },
    { daysAgo: 1, perm: [0, 1, 2, 3], region: 'kr' },
    { daysAgo: 0, perm: [0, 1, 2, 3], region: 'tw_hk' },
  ],
  '한': [
    { daysAgo: 4, perm: [0, 1, 2, 3, 4, 5], region: 'kr' },
    { daysAgo: 3, perm: [0, 1, 2, 3, 4, 5], region: 'kr' },
    { daysAgo: 2, perm: [1, 0, 2, 3, 4, 5], region: 'kr' },
    { daysAgo: 1, perm: [0, 1, 2, 3, 4, 5], region: 'kr' },
    { daysAgo: 0, perm: [0, 1, 2, 3, 4, 5], region: 'kr' },
  ],
  'あ': [
    { daysAgo: 4, perm: [0, 1, 2], region: 'jp' },
    { daysAgo: 3, perm: [0, 1, 2], region: 'jp' },
    { daysAgo: 2, perm: [1, 0, 2], region: 'jp' },
    { daysAgo: 1, perm: [0, 1, 2], region: 'jp' },
    { daysAgo: 0, perm: [0, 1, 2], region: 'jp' },
  ],
};

function defaultScript(char, strokesCount, meta) {
  const defaultRegion = meta.groups.includes('tw_hk')
    ? 'tw_hk'
    : meta.groups.includes('cn')
    ? 'cn'
    : meta.groups.includes('jp')
    ? 'jp'
    : 'kr';
  const identity = Array.from({ length: strokesCount }, (_, i) => i);
  const alt = strokesCount >= 2 ? [...identity] : identity;
  if (strokesCount >= 2) {
    const tmp = alt[0];
    alt[0] = alt[1];
    alt[1] = tmp;
  }
  return [
    { daysAgo: 4, perm: identity, region: defaultRegion },
    { daysAgo: 3, perm: identity, region: meta.groups[1] || defaultRegion },
    { daysAgo: 2, perm: alt, region: defaultRegion },
    { daysAgo: 1, perm: identity, region: meta.groups[0] || defaultRegion },
    { daysAgo: 0, perm: identity, region: defaultRegion },
  ];
}

export function buildStarterSeedStates(baseDate = new Date()) {
  const states = {};
  let totalDrawings = 0;

  let seedCounter = 1001;
  for (const [char, baseStrokes] of Object.entries(BASE_STROKES)) {
    const meta = CATALOG_BY_CHAR[char];
    if (!meta) continue;
    const script = SEED_SCRIPTS[char] || defaultScript(char, baseStrokes.length, meta);
    let state = {
      glyphId: meta.id,
      char,
      drawingCount: 0,
      strokeCount: baseStrokes.length,
      groups: {},
      meanStrokes: [],
      consensusOrder: [],
      dominantShare: 100,
      orderVariants: {},
      orderTimeline: [],
      updatedAt: baseDate.toISOString(),
    };

    for (const step of script) {
      seedCounter += 37;
      const dt = new Date(baseDate.getTime() - step.daysAgo * 86400 * 1000);
      const handStrokes = jitterStrokes(reorder(baseStrokes, step.perm), seedCounter, 15);
      const res = applyDrawingToGlyph(state, handStrokes, {
        region: step.region,
        nowIso: dt.toISOString(),
      });
      if (res.accepted) {
        state = res.state;
        totalDrawings += 1;
      }
    }
    states[meta.id] = state;
  }

  return { states, totalDrawings };
}
