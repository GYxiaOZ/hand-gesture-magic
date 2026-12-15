import { CONFIG, SPELL_META } from '../config.js';

/**
 * HUD：DOM 覆盖层。只在数值变化时写 DOM（比对缓存），避免每帧 reflow。
 */

const RING_C = 2 * Math.PI * 28;

/**
 * 创建 HUD 控制器。
 * @returns {Object} HUD API
 */
export function createHud() {
  const el = {
    hud: document.getElementById('hud'),
    hpWrap: document.getElementById('hpWrap'),
    hpFill: document.getElementById('hpFill'),
    hpNum: document.getElementById('hpNum'),
    kills: document.getElementById('kills'),
    time: document.getElementById('time'),
    status: document.getElementById('status'),
    debug: document.getElementById('debug'),
    toast: document.getElementById('toast'),
    menu: document.getElementById('menu'),
    loading: document.getElementById('loading'),
    result: document.getElementById('result'),
    rKills: document.getElementById('rKills'),
    rTime: document.getElementById('rTime'),
    chargeBar: document.getElementById('chargeBar'),
    slots: {}
  };
  const chargeFill = el.chargeBar.querySelector('i');

  document.querySelectorAll('.slot').forEach((node) => {
    const type = node.dataset.spell;
    el.slots[type] = {
      node,
      ring: node.querySelector('.fg'),
      name: node.querySelector('.nm').textContent
    };
  });

  // 状态条：文案 + 保持进度
  el.status.innerHTML = '<span class="txt">把手放进画面</span><span class="bar"><i></i></span>';
  const statusTxt = el.status.querySelector('.txt');
  const statusBar = el.status.querySelector('.bar');
  const statusBarFill = el.status.querySelector('.bar i');

  const cache = {
    hp: -1, kills: -1, time: '', status: '', dbg: '', dbgAt: 0,
    cd: { sword: -1, fist: -1, palm: -1, starfall: -1 },
    ready: { sword: null, fist: null, palm: null, starfall: null },
    hurt: null, chargeOn: null, chargePct: -1, sfDisabled: null
  };

  /**
   * 依据手势、引导信号与冷却组装底部状态文案。
   * 双手状态优先于单手（与判定顺序一致）；无手/距离/质量这类环境问题优先于手势提示，
   * 这样玩家看得到"现在该做什么"，而不是永远停在"识别中…"。
   * @param {import('../input/gesture.js').GestureState} gs
   * @param {import('../game/state.js').GameState} G
   * @param {string} mode 输入模式
   * @param {number} now
   * @param {string} [note] 输入降级说明（摄像头失败原因等）
   * @returns {{text:string, progress:number}}
   */
  function statusOf(gs, G, mode, now, note) {
    if (mode === 'keyboard') {
      return {
        text: note ? `${note} · 键盘 1/2/3/Q 可用` : '键盘模式 · 1 / 2 / 3 施法，Q 星陨',
        progress: 0
      };
    }

    // 双手：蓄力 / 冻结（合十确认与悬停）
    if (gs.two.state === 'charge') {
      return { text: `✷ 星陨 · 蓄力 ${(gs.two.progress * 100).toFixed(0)}%`, progress: gs.two.progress };
    }
    if (gs.two.frozen) {
      const d = gs.two.distRatio;
      const hint = d > CONFIG.twoHand.enterDist ? '两手再靠近一点' : '保持住…';
      return { text: `✷ 星陨 · ${hint}`, progress: gs.two.progress };
    }

    // 环境信号：无手 / 太远太近 / 质量偏低（阈值在 CONFIG.gesture.coach）
    const sig = gs.signal || { hint: 'ok' };
    const handAlive = now - gs.lastSeenAt < CONFIG.gesture.trailHoldMs;
    if (sig.hint === 'no-hand-long') {
      return { text: '没看到手 · 可按 1 / 2 / 3 键盘施法，Q 星陨', progress: 0 };
    }
    if (!handAlive || sig.hint === 'no-hand') {
      return { text: '把手放进画面 · 掌心朝摄像头，距离一臂左右', progress: 0 };
    }
    if (sig.hint === 'too-far') {
      return { text: '手太远了 · 靠近镜头，让手掌约占画面 1/3', progress: 0 };
    }
    if (sig.hint === 'too-near') {
      return { text: '手太近了 · 后退一点，让整只手都进画面', progress: 0 };
    }
    if (sig.hint === 'low-quality' && gs.name === 'none') {
      return {
        text: sig.degraded ? '识别质量偏低 · 已放宽判定，调亮光线会更稳' : '识别质量偏低 · 调亮光线 / 掌心朝向摄像头',
        progress: 0
      };
    }

    // 双手都在但距离不够：给出"靠近"提示（真机最常见卡点）
    if (gs.handCount === 2 && gs.two.bothPalm && gs.two.distRatio > CONFIG.twoHand.freezeDist && gs.two.distRatio <= 4.5) {
      return { text: '✷ 两手再靠近一点 → 星陨', progress: 0 };
    }

    if (gs.name === 'none') {
      return { text: gs.handCount === 1 ? '识别中…（还需要另一只手放星陨）' : '识别中…（掌心朝向摄像头）', progress: 0 };
    }

    const meta = SPELL_META[gs.name];
    const cd = G.cooldowns[gs.name];
    const tails = [];
    if (gs.handCount === 1 && G.cooldowns.starfall <= 0) tails.push('双手合十放星陨');
    if (gs.signal && gs.signal.degraded) tails.push('质量偏低·已放宽');
    const tail = tails.length ? `｜${tails.join('｜')}` : '';
    if (cd > 0) return { text: `${meta.glyph} ${meta.name} · 冷却 ${cd.toFixed(1)}s${tail}`, progress: 1 };
    if (gs.heldMs < CONFIG.gesture.holdMs) {
      return { text: `${meta.glyph} ${meta.name} · 保持一下…${tail}`, progress: gs.progress };
    }
    return { text: `${meta.glyph} ${meta.name} · 就绪${tail}`, progress: 1 };
  }

  return {
    /** 显示 / 隐藏 HUD。@param {boolean} on */
    showHud(on) {
      el.hud.classList.toggle('on', on);
    },

    /** 切换菜单 / 结算屏。@param {'menu'|'result'|'none'} which */
    showScreen(which) {
      el.menu.classList.toggle('hidden', which !== 'menu');
      el.result.classList.toggle('hidden', which !== 'result');
    },

    /**
     * 更新加载文案。
     * @param {string} text
     */
    setLoading(text) {
      if (el.loading.textContent !== text) el.loading.textContent = text;
    },

    /**
     * 顶部提示气泡（3 秒自动消失）。
     * @param {string} text
     */
    toast(text) {
      el.toast.textContent = text;
      el.toast.classList.add('on');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.toast.classList.remove('on'), 3200);
    },

    /**
     * 每帧刷新 HUD。
     * @param {import('../game/state.js').GameState} G
     * @param {import('../input/gesture.js').GestureState} gs
     * @param {number} now
     * @param {Object} info 调试与状态信息
     * @param {'camera'|'keyboard'|'sim'} info.mode
     * @param {number} info.fps
     * @param {number} info.renderMs
     * @param {number} info.detectMs
     * @param {import('../input/gesture.js').GestureStats} info.stats
     * @param {string} [info.note] 输入降级说明（权限失败原因等）
     */
    update(G, gs, now, info) {
      // 血量
      if (G.hp !== cache.hp) {
        cache.hp = G.hp;
        const pct = Math.max(0, (G.hp / G.maxHp) * 100);
        el.hpFill.style.width = `${pct}%`;
        el.hpNum.textContent = String(Math.round(G.hp));
      }
      const hurt = now - G.lastHurtAt < 200;
      if (hurt !== cache.hurt) {
        cache.hurt = hurt;
        el.hpWrap.classList.toggle('hurt', hurt);
      }

      // 击杀 / 时长
      if (G.kills !== cache.kills) {
        cache.kills = G.kills;
        el.kills.textContent = String(G.kills);
      }
      const timeText = G.elapsed.toFixed(1);
      if (timeText !== cache.time) {
        cache.time = timeText;
        el.time.textContent = timeText;
      }

      // 法术槽冷却环
      for (const type of Object.keys(el.slots)) {
        const total = CONFIG.spell[type].cd;
        const cd = G.cooldowns[type] ?? 0;
        const ratio = Math.round((cd / total) * 60) / 60; // 量化，避免每帧写样式
        if (ratio !== cache.cd[type]) {
          cache.cd[type] = ratio;
          el.slots[type].ring.style.strokeDasharray = String(RING_C);
          el.slots[type].ring.style.strokeDashoffset = String(RING_C * ratio);
        }
        const ready = cd <= 0;
        if (ready !== cache.ready[type]) {
          cache.ready[type] = ready;
          el.slots[type].node.classList.toggle('ready', ready);
          el.slots[type].node.classList.toggle('cooling', !ready);
        }
        const active = (gs.name === type && gs.phase === 'casting') ||
          (type === 'starfall' && gs.two.state === 'charge');
        el.slots[type].node.classList.toggle('active', active);
      }

      // 星陨格：未满足「双手都在且掌心够近」时置灰（键盘模式始终可用 Q）
      const twoReady = gs.two.state === 'charge' ||
        (gs.two.bothPalm && gs.two.distRatio > 0 && gs.two.distRatio <= CONFIG.twoHand.freezeDist);
      const sfDisabled = info.mode !== 'keyboard' && !twoReady;
      if (sfDisabled !== cache.sfDisabled) {
        cache.sfDisabled = sfDisabled;
        el.slots.starfall.node.classList.toggle('disabled', sfDisabled);
      }

      // 星陨蓄力条（0.9s，玩家唯一能判断"还要憋多久"的依据）
      const chargeOn = gs.two.state === 'charge';
      if (chargeOn !== cache.chargeOn) {
        cache.chargeOn = chargeOn;
        el.chargeBar.classList.toggle('on', chargeOn);
      }
      if (chargeOn) {
        const pct = Math.round(gs.two.progress * 100);
        if (pct !== cache.chargePct) {
          cache.chargePct = pct;
          chargeFill.style.width = `${pct}%`;
        }
      }

      // 底部状态
      const st = statusOf(gs, G, info.mode, now, info.note);
      if (st.text !== cache.status) {
        cache.status = st.text;
        statusTxt.textContent = st.text;
      }
      if (st.progress > 0 && st.progress < 1) {
        statusBar.style.display = '';
        statusBarFill.style.width = `${Math.round(st.progress * 100)}%`;
      } else {
        statusBar.style.display = 'none';
      }

      // 调试面板（含手势误判统计与引导/降级读数）
      if (CONFIG.debug && now - cache.dbgAt > 120) {
        cache.dbgAt = now;
        const s = info.stats;
        const sig = gs.signal || { hint: 'ok' };
        const total = Math.max(1, s.frames);
        const valid = Math.max(1, s.validFrames);
        const nonePct = ((s.raw.none / total) * 100).toFixed(0);
        const pctOf = (n) => `${((n / valid) * 100).toFixed(0)}%`;
        const swordTotal = s.raw.sword + s.raw.palm;
        const flipRate = swordTotal > 0 ? ((s.flips / swordTotal) * 100).toFixed(0) : '0';
        const b = s.distBuckets || [0, 0, 0, 0];
        const dbg = [
          `fps ${info.fps.toFixed(0)}  render ${info.renderMs.toFixed(1)}ms  detect ${info.detectMs.toFixed(1)}ms  ${info.intervalMs ?? '-'}ms/帧  模式 ${info.mode}  剑指 ${CONFIG.gesture.swordMode}  提示 ${sig.hint}`,
          `手数 ${gs.handCount}  主手 ${gs.primaryIndex}  手势 ${gs.name} (raw ${gs.rawName})  held ${gs.heldMs.toFixed(0)}ms  prog ${gs.progress.toFixed(2)}`,
          `quality ${gs.quality.toFixed(2)}/${sig.qualityGate.toFixed(2)}  EMA ${sig.qualityEma.toFixed(2)}  palmW ${gs.palmW.toFixed(3)} (${CONFIG.gesture.minPalmSize}~${CONFIG.gesture.maxPalmSize})  降级 ${sig.degraded ? 'Y' : 'N'}  敌人 ${G.enemies.length}`,
          `信号 无手 ${sig.noHandMs.toFixed(0)}ms  低质量 ${sig.lowQualityMs.toFixed(0)}ms  低质量帧 ${s.lowQualityFrames}/${s.frames}`,
          `双手 ${gs.two.state}  掌距 ${gs.two.distRatio.toFixed(2)}×S (1.8/2.2/2.4)  掌对齐 ${gs.two.aligned ? 'Y' : 'N'}  冻结 ${gs.two.frozen ? 'Y' : 'N'}  分布 ${b[0]}/${b[1]}/${b[2]}/${b[3]}`,
          `冷却 剑${G.cooldowns.sword.toFixed(2)} 拳${G.cooldowns.fist.toFixed(2)} 掌${G.cooldowns.palm.toFixed(2)} 陨${G.cooldowns.starfall.toFixed(2)} 后摇${(G.recoveryLeft ?? 0).toFixed(2)}`,
          `统计 帧 ${s.frames}  有效 ${s.validFrames}  none ${nonePct}%  歧义 ${s.ambiguous}  丢帧 ${s.droppedSize}(远${s.droppedFar}/近${s.droppedNear})  双手帧 ${s.twoFrames}`,
          `剑指形态 严格 ${pctOf(s.shapes.exact)}  宽松 ${pctOf(s.shapes.loose)}  V字 ${pctOf(s.shapes.v)}  其它 ${pctOf(s.shapes.other)}  （?sword=middle/v 可多吃宽松/V）`,
          `触发 剑${s.fired.sword} 拳${s.fired.fist} 掌${s.fired.palm} 陨${s.fired.starfall}  闸门拦 ${s.holdBlocked}  质量拦 ${s.qualityBlocked}`,
          `双手 确认 ${s.twoConfirm}  蓄力 ${s.twoCharge}  释放 ${s.twoRelease}  中断 ${s.twoCancel.lost}/${s.twoCancel.separated}/${s.twoCancel.pose} (丢手/分开/换姿)  暂停 ${s.twoPauseMs.toFixed(0)}ms`,
          `冻结帧 ${s.freezeFrames}  剑指↔张掌翻转 ${s.flips} (${flipRate}%)`
        ].join('\n');
        if (dbg !== cache.dbg) {
          cache.dbg = dbg;
          el.debug.textContent = dbg;
        }
      }
      el.debug.classList.toggle('on', CONFIG.debug);
    },

    /** 展示结算数据。@param {{kills:number,seconds:number}} result */
    showResult(result) {
      el.rKills.textContent = String(result.kills);
      el.rTime.textContent = `${result.seconds.toFixed(1)}s`;
      this.showScreen('result');
    },

    /** 重开后清空缓存，强制下一帧重写所有 DOM。 */
    invalidate() {
      cache.hp = -1;
      cache.kills = -1;
      cache.time = '';
      cache.status = '';
      cache.dbg = '';
      cache.chargeOn = null;
      cache.chargePct = -1;
      cache.sfDisabled = null;
      for (const k of Object.keys(cache.cd)) cache.cd[k] = -1;
      for (const k of Object.keys(cache.ready)) cache.ready[k] = null;
    }
  };
}
