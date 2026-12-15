/**
 * 计数器：把「真机上到底观察到什么」变成可以直接抄进回报表格的数字。
 *
 * 每一项都对应可行性评估里的一条待验证项：
 *  - 关键点实际几个        -> keyCountHist
 *  - 关键点坐标系          -> spaceHist / maxAbs
 *  - 字段名到底叫什么      -> fieldVariant
 *  - 双手是否返回两组      -> handCountHist
 *  - 四种手势能不能识别    -> gestureTargets / actionHist
 *  - 包围盒有没有          -> bboxFrames
 */

/** 目标手势（取值来自官方《手势说明》，见 README 的引用） */
var TARGET_ACTIONS = ['index_finger_up', 'fist', 'hand_open', 'namaste'];

/** 目标手势的中文名，仅用于屏幕显示 */
var TARGET_LABELS = {
  index_finger_up: '食指上',
  fist: '握拳',
  hand_open: '张掌',
  namaste: '合十'
};

function bump(map, key) {
  if (!map[key]) map[key] = 0;
  map[key] = map[key] + 1;
}

/**
 * @param {Object} log
 * @returns {Object} 统计句柄
 */
function createStats(log) {
  var data;

  function fresh() {
    return {
      frames: 0,
      framesWithHands: 0,
      detectErrors: 0,
      keyCountHist: {},
      handCountHist: {},
      spaceHist: {},
      actionHist: {},
      seqActionHist: {},
      fieldVariant: {},
      gestureTargets: {},
      gestureMissFrames: 0,
      bboxFrames: 0,
      maxAbs: 0,
      lastKeyCount: -1,
      lastKeys: ''
    };
  }

  data = fresh();

  // 目标手势从 0 开始，保证表格里一定有这四行
  for (var i = 0; i < TARGET_ACTIONS.length; i++) {
    data.gestureTargets[TARGET_ACTIONS[i]] = 0;
  }

  /**
   * 吸收一帧检测结果。
   * @param {Object} res detector.detect() 的返回值
   * @param {{space: string, maxAbs: number}} space keyPoints 坐标系判定
   */
  function observe(res, space) {
    if (!res) return;
    if (res.error) {
      data.detectErrors++;
      return;
    }
    data.frames++;
    data.handCountHist[String(res.hands.length)] = (data.handCountHist[String(res.hands.length)] || 0) + 1;

    if (res.hands.length > 0) {
      data.framesWithHands++;
    }

    var hitTarget = false;
    for (var i = 0; i < res.hands.length; i++) {
      var h = res.hands[i];

      // 关键点数量：每次变化都记一条日志，方便回放「哪一帧开始变成 22 个」
      if (h.points.length !== data.lastKeyCount) {
        if (data.lastKeyCount !== -1) {
          log.push('[points] 关键点数量变化: ' + data.lastKeyCount + ' -> ' + h.points.length);
        }
        data.lastKeyCount = h.points.length;
      }
      bump(data.keyCountHist, String(h.points.length));
      data.maxAbs = Math.max(data.maxAbs, space ? space.maxAbs : 0);
      bump(data.spaceHist, space ? space.space : 'unknown');

      if (h.bbox) data.bboxFrames++;

      // 字段组合指纹：pointsField|bboxField|actionsType
      var variant = h.pointsField + '|' + h.bboxField + '|' + h.actionsType;
      bump(data.fieldVariant, variant);

      var keysJoined = h.keys.join(',');
      if (keysJoined && keysJoined !== data.lastKeys) {
        data.lastKeys = keysJoined;
        log.push('[fields] hand[' + i + '] keys=' + keysJoined);
      }

      for (var a = 0; a < h.actions.length; a++) {
        var name = h.actions[a];
        bump(data.actionHist, name);
        if (TARGET_ACTIONS.indexOf(name) !== -1) {
          data.gestureTargets[name] = data.gestureTargets[name] + 1;
          hitTarget = true;
        }
      }

      if (h.seqAction !== undefined && h.seqAction !== null) {
        bump(data.seqActionHist, String(h.seqAction));
      }
    }

    if (res.hands.length > 0 && !hitTarget) data.gestureMissFrames++;
  }

  function reset() {
    data = fresh();
    log.push('[stats] 计数已重置');
  }

  /** @returns {Object} 原始数据（只读用途） */
  function raw() {
    return data;
  }

  /**
   * 把 map 渲染成 "k:v  k:v" 一行。
   * @param {Object} map
   * @returns {string}
   */
  function mapLine(map) {
    var keys = Object.keys(map);
    if (keys.length === 0) return '（无）';
    var parts = [];
    for (var i = 0; i < keys.length; i++) parts.push(keys[i] + '×' + map[keys[i]]);
    return parts.join('  ');
  }

  /** @returns {string[]} 供屏幕显示的多行摘要 */
  function lines() {
    var gestureParts = [];
    for (var i = 0; i < TARGET_ACTIONS.length; i++) {
      var k = TARGET_ACTIONS[i];
      gestureParts.push(TARGET_LABELS[k] + '(' + k + ')=' + data.gestureTargets[k]);
    }
    return [
      '检测帧 ' + data.frames + ' / 有手 ' + data.framesWithHands + ' / 报错 ' + data.detectErrors,
      '关键点数 ' + mapLine(data.keyCountHist),
      '手数 ' + mapLine(data.handCountHist),
      '坐标系 ' + mapLine(data.spaceHist) + '  maxAbs=' + data.maxAbs.toFixed(1),
      '字段 ' + mapLine(data.fieldVariant),
      '包围盒帧 ' + data.bboxFrames,
      '目标手势 ' + gestureParts.join('  '),
      '有手但无目标手势 ' + data.gestureMissFrames + ' 帧',
      'actions 全集 ' + mapLine(data.actionHist),
      'seqAction ' + mapLine(data.seqActionHist)
    ];
  }

  return {
    observe: observe,
    reset: reset,
    raw: raw,
    lines: lines,
    mapLine: mapLine,
    TARGET_ACTIONS: TARGET_ACTIONS,
    TARGET_LABELS: TARGET_LABELS
  };
}

module.exports = { createStats: createStats, TARGET_ACTIONS: TARGET_ACTIONS, TARGET_LABELS: TARGET_LABELS };
