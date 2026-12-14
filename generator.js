// 成语打江山 - 纵横成语关卡生成器
// 确定性伪随机 + 严格纵横交叉几何校验，确保移动端大格子、无歧义、由易到难

(function (global) {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }

  const DIFFICULTY_CONFIG = {
    easy: {
      id: 'easy',
      name: '休闲',
      desc: '常见成语 · 空格少 · 轻松护眼',
      poolSize: 1500,
      minIdioms: 3,
      maxIdioms: 5,
      blankRatioBase: 0.34,
      blankRatioMax: 0.44,
      maxBlanks: 9,
      distractors: 0,
      maxGridDim: 7
    },
    medium: {
      id: 'medium',
      name: '标准',
      desc: '丰富词库 · 适中难度 · 稳步闯关',
      poolSize: 4000,
      minIdioms: 4,
      maxIdioms: 6,
      blankRatioBase: 0.44,
      blankRatioMax: 0.56,
      maxBlanks: 13,
      distractors: 0,
      maxGridDim: 8
    },
    hard: {
      id: 'hard',
      name: '挑战',
      desc: '全量7200+成语 · 含干扰字 · 烧脑闯关',
      poolSize: 7208,
      minIdioms: 5,
      maxIdioms: 8,
      blankRatioBase: 0.54,
      blankRatioMax: 0.65,
      maxBlanks: 16,
      distractors: 3,
      maxGridDim: 8
    }
  };

  // Pre-build character index lazily per poolSize
  const indexCache = {};

  function getPoolAndIndex(poolSize) {
    const data = global.IDIOM_DATA || [];
    const actualSize = Math.min(poolSize, data.length);
    if (indexCache[actualSize]) return indexCache[actualSize];

    const charToIdioms = new Map();
    for (let idx = 0; idx < actualSize; idx++) {
      const word = data[idx][0];
      for (let pos = 0; pos < 4; pos++) {
        const ch = word[pos];
        let list = charToIdioms.get(ch);
        if (!list) {
          list = [];
          charToIdioms.set(ch, list);
        }
        list.push({ idx, pos });
      }
    }

    const res = { size: actualSize, charToIdioms };
    indexCache[actualSize] = res;
    return res;
  }

  function getLevelParams(level, difficulty) {
    const cfg = DIFFICULTY_CONFIG[difficulty] || DIFFICULTY_CONFIG.medium;
    // Smooth progression from level 1 onward
    const progress = Math.min(1, (level - 1) / 25);

    let targetIdioms;
    if (difficulty === 'easy') {
      if (level <= 2) targetIdioms = 3;
      else if (level <= 8) targetIdioms = 4;
      else targetIdioms = 5;
    } else if (difficulty === 'medium') {
      if (level <= 2) targetIdioms = 4;
      else if (level <= 7) targetIdioms = 5;
      else targetIdioms = 6;
    } else {
      if (level <= 2) targetIdioms = 5;
      else if (level <= 6) targetIdioms = 6;
      else if (level <= 14) targetIdioms = 7;
      else targetIdioms = 8;
    }

    // Pool expands gradually as level rises so early levels stay super familiar
    const minPool = difficulty === 'easy' ? 400 : (difficulty === 'medium' ? 800 : 1800);
    const dynamicPool = Math.round(minPool + (cfg.poolSize - minPool) * Math.min(1, (level - 1) / 40));

    const blankRatio = cfg.blankRatioBase + (cfg.blankRatioMax - cfg.blankRatioBase) * progress;
    const distractors = difficulty === 'hard'
      ? (level <= 3 ? 1 : (level <= 10 ? 2 : cfg.distractors))
      : 0;

    return {
      cfg,
      targetIdioms,
      poolSize: Math.min(cfg.poolSize, dynamicPool),
      blankRatio,
      maxBlanks: cfg.maxBlanks,
      distractors,
      maxGridDim: cfg.maxGridDim
    };
  }

  function canPlace(grid, word, r, c, dir, maxDim) {
    const dr = dir === 'V' ? 1 : 0;
    const dc = dir === 'H' ? 1 : 0;

    // Check endcaps before start and after end
    const preKey = `${r - dr},${c - dc}`;
    const postKey = `${r + 4 * dr},${c + 4 * dc}`;
    if (grid.cells.has(preKey) || grid.cells.has(postKey)) {
      return null;
    }

    let intersections = 0;
    let minR = grid.minR, maxR = grid.maxR, minC = grid.minC, maxC = grid.maxC;

    for (let i = 0; i < 4; i++) {
      const rr = r + i * dr;
      const cc = c + i * dc;
      const key = `${rr},${cc}`;
      const existing = grid.cells.get(key);

      if (existing) {
        if (existing.char !== word[i]) return null;
        // Cannot overlap collinearly with same direction
        if (existing.dirs.has(dir)) return null;
        intersections++;
      } else {
        // Side neighbors perpendicular to dir must be empty
        if (dir === 'H') {
          if (grid.cells.has(`${rr - 1},${cc}`) || grid.cells.has(`${rr + 1},${cc}`)) {
            return null;
          }
        } else {
          if (grid.cells.has(`${rr},${cc - 1}`) || grid.cells.has(`${rr},${cc + 1}`)) {
            return null;
          }
        }
      }

      if (rr < minR) minR = rr;
      if (rr > maxR) maxR = rr;
      if (cc < minC) minC = cc;
      if (cc > maxC) maxC = cc;
    }

    if (grid.idioms.length > 0 && intersections === 0) return null;

    const newH = maxR - minR + 1;
    const newW = maxC - minC + 1;
    if (newH > maxDim || newW > maxDim) return null;

    // Prefer compact layouts (small bounding box + more intersections)
    const areaScore = intersections * 12 - (newH * newW) * 0.4 - Math.abs(newH - newW) * 1.2;
    return { intersections, newH, newW, areaScore };
  }

  function placeIdiom(grid, entryIdx, word, r, c, dir) {
    const dr = dir === 'V' ? 1 : 0;
    const dc = dir === 'H' ? 1 : 0;
    const idiomId = grid.idioms.length;

    grid.idioms.push({ id: idiomId, entryIdx, word, r, c, dir });
    grid.usedWords.add(word);

    for (let i = 0; i < 4; i++) {
      const rr = r + i * dr;
      const cc = c + i * dc;
      const key = `${rr},${cc}`;
      let cell = grid.cells.get(key);
      if (!cell) {
        cell = { r: rr, c: cc, char: word[i], dirs: new Set(), idiomIds: [] };
        grid.cells.set(key, cell);
      }
      cell.dirs.add(dir);
      cell.idiomIds.push(idiomId);

      if (rr < grid.minR) grid.minR = rr;
      if (rr > grid.maxR) grid.maxR = rr;
      if (cc < grid.minC) grid.minC = cc;
      if (cc > grid.maxC) grid.maxC = cc;
    }
  }

  function buildBoardAttempt(params, rng, avoidWords) {
    const data = global.IDIOM_DATA;
    const { size, charToIdioms } = getPoolAndIndex(params.poolSize);

    // Pick a good starter idiom whose characters have many connections
    let starterIdx = -1;
    for (let tries = 0; tries < 30; tries++) {
      const idx = Math.floor(rng() * size);
      const w = data[idx][0];
      if (avoidWords && avoidWords.has(w)) continue;
      let conn = 0;
      for (let i = 0; i < 4; i++) {
        conn += (charToIdioms.get(w[i]) || []).length;
      }
      if (conn >= 16) {
        starterIdx = idx;
        break;
      }
    }
    if (starterIdx === -1) starterIdx = Math.floor(rng() * size);

    const grid = {
      cells: new Map(),
      idioms: [],
      usedWords: new Set(),
      minR: 0, maxR: 0, minC: 0, maxC: 0
    };

    const startDir = rng() < 0.6 ? 'H' : 'V';
    placeIdiom(grid, starterIdx, data[starterIdx][0], 0, 0, startDir);

    // Grow crossword
    for (let step = 1; step < params.targetIdioms; step++) {
      const candidates = [];
      const existingCells = Array.from(grid.cells.values());
      const shuffledCells = shuffle(existingCells, rng);

      for (const cell of shuffledCells) {
        // Only branch perpendicular to existing single-direction cells
        if (cell.dirs.size >= 2) continue;
        const newDir = cell.dirs.has('H') ? 'V' : 'H';
        const matches = charToIdioms.get(cell.char);
        if (!matches || matches.length < 2) continue;

        // Sample up to 24 candidate idioms sharing this char
        const sampleCount = Math.min(matches.length, 24);
        const startOffset = Math.floor(rng() * matches.length);
        for (let s = 0; s < sampleCount; s++) {
          const m = matches[(startOffset + s) % matches.length];
          const w = data[m.idx][0];
          if (grid.usedWords.has(w)) continue;
          if (avoidWords && avoidWords.has(w) && rng() < 0.85) continue;

          const startR = newDir === 'V' ? cell.r - m.pos : cell.r;
          const startC = newDir === 'H' ? cell.c - m.pos : cell.c;
          const check = canPlace(grid, w, startR, startC, newDir, params.maxGridDim);
          if (check) {
            candidates.push({
              entryIdx: m.idx,
              word: w,
              r: startR,
              c: startC,
              dir: newDir,
              score: check.areaScore + rng() * 3.5
            });
          }
        }
        if (candidates.length >= 40) break;
      }

      if (candidates.length === 0) break;
      candidates.sort((a, b) => b.score - a.score);
      const topK = Math.min(4, candidates.length);
      const chosen = candidates[Math.floor(rng() * topK)];
      placeIdiom(grid, chosen.entryIdx, chosen.word, chosen.r, chosen.c, chosen.dir);
    }

    return grid;
  }

  // 易混/异形字保护表：尽量保留这些成语中容易写错或与日常异形写法混淆的字作为已知字
  const VARIANT_PROTECT_POS = {
    '号啕大哭': [0],
    '川流不息': [0],
    '迫不及待': [2],
    '再接再厉': [3],
    '墨守成规': [0],
    '按部就班': [1],
    '一筹莫展': [1],
    '破釜沉舟': [1],
    '草菅人命': [1],
    '沧海一粟': [3],
    '鬼鬼祟祟': [2, 3],
    '味同嚼蜡': [3],
    '走投无路': [1],
    '名副其实': [1],
    '铤而走险': [0],
    '融会贯通': [1],
    '欢呼雀跃': [2],
    '脍炙人口': [0, 1],
    '矫揉造作': [0, 1],
    '针砭时弊': [1],
    '刚愎自用': [1],
    '良莠不齐': [1],
    '既往不咎': [3],
    '卑躬屈膝': [1],
    '脉脉含情': [0, 1]
  };

  function selectBlanks(grid, params, rng) {
    const allCells = Array.from(grid.cells.values());
    const totalCells = allCells.length;
    const minBlanks = Math.max(grid.idioms.length, 3);
    const targetBlanks = Math.min(
      params.maxBlanks,
      Math.max(minBlanks, Math.round(totalCells * params.blankRatio))
    );

    const blankKeys = new Set();
    const protectedKeys = new Set();
    const idiomBlankCount = new Array(grid.idioms.length).fill(0);
    const idiomMaxBlanks = params.cfg.id === 'easy' ? 2 : 3;

    // 保护规则 A：异形/易混字尽量保留为已知字（除非该字是唯一可挖的交叉格）
    for (const im of grid.idioms) {
      const positions = VARIANT_PROTECT_POS[im.word];
      if (!positions) continue;
      const dr = im.dir === 'V' ? 1 : 0;
      const dc = im.dir === 'H' ? 1 : 0;
      for (const p of positions) {
        const key = `${im.r + p * dr},${im.c + p * dc}`;
        if (grid.cells.has(key)) protectedKeys.add(key);
      }
    }

    // 保护规则 B：若本关内有多个成语首字相同（如“奋发图强”与“奋不顾身”），
    // 为每个涉及的成语保护 1 个非交叉的区分字，避免玩家填入另一个真成语却被判错
    const byFirstChar = new Map();
    for (const im of grid.idioms) {
      const ch0 = im.word[0];
      if (!byFirstChar.has(ch0)) byFirstChar.set(ch0, []);
      byFirstChar.get(ch0).push(im);
    }
    for (const group of byFirstChar.values()) {
      if (group.length < 2) continue;
      for (const im of group) {
        const dr = im.dir === 'V' ? 1 : 0;
        const dc = im.dir === 'H' ? 1 : 0;
        // 优先保护尾字(3)、次字(1)、第三字(2)的非交叉格作为区分锚点
        for (const p of [3, 1, 2]) {
          const k = `${im.r + p * dr},${im.c + p * dc}`;
          const cObj = grid.cells.get(k);
          if (cObj && cObj.idiomIds.length === 1) {
            protectedKeys.add(k);
            break;
          }
        }
      }
    }

    function canBlankCell(cell, ignoreProtected) {
      const key = `${cell.r},${cell.c}`;
      if (!ignoreProtected && protectedKeys.has(key)) return false;
      for (const id of cell.idiomIds) {
        if (idiomBlankCount[id] >= idiomMaxBlanks) return false;
      }
      return true;
    }

    function markBlank(cell) {
      const key = `${cell.r},${cell.c}`;
      if (blankKeys.has(key)) return false;
      blankKeys.add(key);
      for (const id of cell.idiomIds) {
        idiomBlankCount[id]++;
      }
      return true;
    }

    // Step 1: Prefer blanking ~60% of intersection cells first (classic feel)
    const intersections = shuffle(allCells.filter(c => c.idiomIds.length >= 2), rng);
    for (const cell of intersections) {
      if (blankKeys.size >= targetBlanks) break;
      if (rng() < 0.7 && canBlankCell(cell, false)) {
        markBlank(cell);
      }
    }

    // Step 2: Ensure EVERY idiom has at least 1 blank
    const idiomOrder = shuffle(grid.idioms.map((_, i) => i), rng);
    for (const id of idiomOrder) {
      if (idiomBlankCount[id] > 0) continue;
      const idiom = grid.idioms[id];
      const dr = idiom.dir === 'V' ? 1 : 0;
      const dc = idiom.dir === 'H' ? 1 : 0;
      const positions = shuffle([0, 1, 2, 3], rng);
      let placed = false;
      for (const p of positions) {
        const cell = grid.cells.get(`${idiom.r + p * dr},${idiom.c + p * dc}`);
        if (canBlankCell(cell, false)) {
          markBlank(cell);
          placed = true;
          break;
        }
      }
      if (!placed) {
        for (const p of positions) {
          const cell = grid.cells.get(`${idiom.r + p * dr},${idiom.c + p * dc}`);
          if (canBlankCell(cell, true)) {
            markBlank(cell);
            break;
          }
        }
      }
    }

    // Step 3: Fill up to targetBlanks with remaining non-protected cells
    const remaining = shuffle(allCells, rng);
    for (const cell of remaining) {
      if (blankKeys.size >= targetBlanks) break;
      const key = `${cell.r},${cell.c}`;
      if (blankKeys.has(key)) continue;
      if (canBlankCell(cell, false)) {
        markBlank(cell);
      }
    }

    return blankKeys;
  }

  function generateLevel(levelNumber, difficulty, variantSeed, extraDistractors) {
    const level = Math.max(1, Math.floor(levelNumber || 1));
    const diff = DIFFICULTY_CONFIG[difficulty] ? difficulty : 'medium';
    const params = getLevelParams(level, diff);
    if (typeof extraDistractors === 'number' && Number.isFinite(extraDistractors) && extraDistractors >= 0) {
      params.distractors = Math.min(10, Math.floor(extraDistractors));
    }
    const data = global.IDIOM_DATA;

    const diffSalt = diff === 'easy' ? 101 : (diff === 'medium' ? 202 : 303);
    const baseSeed = (level * 2654435761) ^ (diffSalt * 40503) ^ ((variantSeed || 0) * 123457);
    const rng = mulberry32(baseSeed);

    // Try several attempts and pick the best-formed crossword
    let bestGrid = null;
    let bestScore = -Infinity;

    for (let attempt = 0; attempt < 12; attempt++) {
      const grid = buildBoardAttempt(params, rng, null);
      const h = grid.maxR - grid.minR + 1;
      const w = grid.maxC - grid.minC + 1;
      const countScore = grid.idioms.length * 40;
      const compactScore = -(h * w) * 0.6 - Math.abs(h - w) * 2;
      const totalScore = countScore + compactScore;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestGrid = grid;
      }
      if (grid.idioms.length >= params.targetIdioms && Math.max(h, w) <= params.maxGridDim) {
        break;
      }
    }

    // Normalize coordinates to (0, 0)
    const offsetR = bestGrid.minR;
    const offsetC = bestGrid.minC;
    const rows = bestGrid.maxR - bestGrid.minR + 1;
    const cols = bestGrid.maxC - bestGrid.minC + 1;

    const blankKeys = selectBlanks(bestGrid, params, rng);

    const cells = [];
    const cellMap = {};
    for (const rawCell of bestGrid.cells.values()) {
      const r = rawCell.r - offsetR;
      const c = rawCell.c - offsetC;
      const origKey = `${rawCell.r},${rawCell.c}`;
      const isBlank = blankKeys.has(origKey);
      const cellObj = {
        key: `${r},${c}`,
        r,
        c,
        target: rawCell.char,
        fixed: !isBlank,
        idiomIds: rawCell.idiomIds.slice()
      };
      cells.push(cellObj);
      cellMap[cellObj.key] = cellObj;
    }

    // Sort cells top-to-bottom, left-to-right for predictable cursor navigation
    cells.sort((a, b) => (a.r - b.r) || (a.c - b.c));

    const idioms = bestGrid.idioms.map(im => {
      const info = data[im.entryIdx];
      const dr = im.dir === 'V' ? 1 : 0;
      const dc = im.dir === 'H' ? 1 : 0;
      const cellKeys = [];
      for (let i = 0; i < 4; i++) {
        cellKeys.push(`${(im.r - offsetR) + i * dr},${(im.c - offsetC) + i * dc}`);
      }
      return {
        id: im.id,
        word: info[0],
        pinyin: info[1],
        explanation: info[2],
        r: im.r - offsetR,
        c: im.c - offsetC,
        dir: im.dir,
        cellKeys
      };
    });

    // Build candidate tiles (all blank target chars + optional distractors in Hard mode)
    const poolChars = [];
    const blankCharSet = new Set();
    for (const cell of cells) {
      if (!cell.fixed) {
        poolChars.push({ char: cell.target, isDistractor: false });
        blankCharSet.add(cell.target);
      }
    }

    if (params.distractors > 0) {
      let added = 0;
      for (let tries = 0; tries < 50 && added < params.distractors; tries++) {
        const randIdiom = data[Math.floor(rng() * params.poolSize)][0];
        const ch = randIdiom[Math.floor(rng() * 4)];
        if (!blankCharSet.has(ch)) {
          blankCharSet.add(ch);
          poolChars.push({ char: ch, isDistractor: true });
          added++;
        }
      }
    }

    const candidates = shuffle(poolChars, rng).map((item, idx) => ({
      id: `cand_${idx}`,
      char: item.char,
      isDistractor: item.isDistractor
    }));

    return {
      level,
      difficulty: diff,
      rows,
      cols,
      cells,
      cellMap,
      idioms,
      candidates
    };
  }

  global.LevelGenerator = {
    DIFFICULTY_CONFIG,
    generateLevel
  };
})(typeof window !== 'undefined' ? window : globalThis);
