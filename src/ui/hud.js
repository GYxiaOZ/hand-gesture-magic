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
    slots: {}
  };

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
    cd: { sword: -1, fist: -1, palm: -1 },
    ready: { sword: null, fist: null, palm: null },
    hurt: null
  };

  /**
   * 依据手势与冷却组装底部状态文案。
   * @param {import('../input/gesture.js').GestureState} gs
   * @param {import('../game/state.js').GameState} G
   * @param {string} mode 输入模式
   * @param {number} now
   * @returns {{text:string, progress:number}}
   */
  function statusOf(gs, G, mode, now) {
    if (mode === 'keyboard') {
      return { text: '键盘模式 · 1 / 2 / 3 施法', progress: 0 };
    }
    const handAlive = now - gs.lastSeenAt < CONFIG.gesture.trailHoldMs;
    if (!handAlive) return { text: '把手放进画面', progress: 0 };
    if (gs.name === 'none') return { text: '识别中…（掌心朝向摄像头）', progress: 0 };

    const meta = SPELL_META[gs.name];
    const cd = G.cooldowns[gs.name];
    if (cd > 0) return { text: `${meta.glyph} ${meta.name} · 冷却 ${cd.toFixed(1)}s`, progress: 1 };
    if (gs.heldMs < CONFIG.gesture.holdMs) {
      return { text: `${meta.glyph} ${meta.name} · 保持一下…`, progress: gs.progress };
    }
    return { text: `${meta.glyph} ${meta.name} · 就绪`, progress: 1 };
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
        const cd = G.cooldowns[type];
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
        const active = gs.name === type && gs.phase === 'casting';
        el.slots[type].node.classList.toggle('active', active);
      }

      // 底部状态
      const st = statusOf(gs, G, info.mode, now);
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

      // 调试面板（含手势误判统计）
      if (CONFIG.debug && now - cache.dbgAt > 120) {
        cache.dbgAt = now;
        const s = info.stats;
        const total = Math.max(1, s.frames);
        const nonePct = ((s.raw.none / total) * 100).toFixed(0);
        const swordTotal = s.raw.sword + s.raw.palm;
        const flipRate = swordTotal > 0 ? ((s.flips / swordTotal) * 100).toFixed(0) : '0';
        const dbg = [
          `fps ${info.fps.toFixed(0)}  render ${info.renderMs.toFixed(1)}ms  detect ${info.detectMs.toFixed(1)}ms`,
          `手势 ${gs.name} (raw ${gs.rawName})  held ${gs.heldMs.toFixed(0)}ms  prog ${gs.progress.toFixed(2)}  phase ${gs.phase}`,
          `quality ${gs.quality.toFixed(2)}  palmW ${gs.palmW.toFixed(3)}  敌人 ${G.enemies.length}`,
          `冷却 ${G.cooldowns.sword.toFixed(2)} / ${G.cooldowns.fist.toFixed(2)} / ${G.cooldowns.palm.toFixed(2)}`,
          `统计 帧 ${s.frames}  none ${nonePct}%  歧义 ${s.ambiguous}  丢帧 ${s.droppedSize}  多手 ${s.multiHand}`,
          `触发 sword ${s.fired.sword} fist ${s.fired.fist} palm ${s.fired.palm}  被闸门拦 ${s.holdBlocked}`,
          `剑指↔张掌翻转 ${s.flips} (占比 ${flipRate}%)  ← 判断剑指方案的关键指标`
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
      for (const k of Object.keys(cache.cd)) cache.cd[k] = -1;
      for (const k of Object.keys(cache.ready)) cache.ready[k] = null;
    }
  };
}
