const vm = require("vm");

const GAME_BUNDLE_URL = "https://nro.legalistech.xyz:8443/bundle/game.ef152b9d.js";
const NRPATCH_BUNDLE_URL = "https://nro.legalistech.xyz:8443/bundle/nrpatch.581d653c.js";

let cachedEngine = null;

function makeClassExtend() {
    let initializing = false;
    function Class() {}
    Class.extend = function (prop) {
        const _super = this.prototype;
        initializing = true;
        const prototype = Object.create(_super);
        initializing = false;
        for (const name in prop) {
            prototype[name] = (typeof prop[name] === "function" && typeof _super[name] === "function")
                ? (function (fnName, fn) {
                    return function () {
                        const tmp = this._super;
                        this._super = _super[fnName];
                        const ret = fn.apply(this, arguments);
                        this._super = tmp;
                        return ret;
                    };
                })(name, prop[name])
                : prop[name];
        }
        function SubClass() {
            if (!initializing && this.ctor) this.ctor.apply(this, arguments);
        }
        SubClass.prototype = prototype;
        SubClass.prototype.constructor = SubClass;
        SubClass.extend = Class.extend;
        return SubClass;
    };
    return Class;
}

function createHeadlessSandbox() {
    const BaseClass = makeClassExtend();
    const noop = () => {};
    const noopProxy = new Proxy(noop, {
        get: (_t, k) => (k === "extend" ? BaseClass.extend : noop),
        apply: () => undefined
    });

    const colorFn = (r, g, b, a) => ({ r, g, b, a });
    colorFn.WHITE = { r: 255, g: 255, b: 255, a: 255 };
    colorFn.BLACK = { r: 0, g: 0, b: 0, a: 255 };

    const ccBase = {
        Class: BaseClass,
        Node: BaseClass,
        Layer: BaseClass,
        Scene: BaseClass,
        Sprite: BaseClass,
        SpriteFrame: BaseClass,
        log: noop,
        warn: noop,
        error: noop,
        rect: (x, y, w, h) => ({ x: x || 0, y: y || 0, width: w || 0, height: h || 0 }),
        rectContainsPoint: (rect, pt) => Boolean(rect && pt && pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height),
        rectGetMinX: (rect) => (rect ? rect.x : 0),
        rectGetMinY: (rect) => (rect ? rect.y : 0),
        rectGetMaxX: (rect) => (rect ? rect.x + rect.width : 0),
        rectGetMaxY: (rect) => (rect ? rect.y + rect.height : 0),
        p: (x, y) => ({ x: x || 0, y: y || 0 }),
        pAdd: (a, b) => ({ x: (a ? a.x : 0) + (b ? b.x : 0), y: (a ? a.y : 0) + (b ? b.y : 0) }),
        pSub: (a, b) => ({ x: (a ? a.x : 0) - (b ? b.x : 0), y: (a ? a.y : 0) - (b ? b.y : 0) }),
        pDistance: (a, b) => Math.hypot((a ? a.x : 0) - (b ? b.x : 0), (a ? a.y : 0) - (b ? b.y : 0)),
        size: (w, h) => ({ width: w || 0, height: h || 0 }),
        color: colorFn,
        hexToColor: () => ({ r: 255, g: 255, b: 255, a: 255 }),
        sys: { isNative: false, os: "web", localStorage: { getItem: () => null, setItem: noop } },
        director: {
            getWinSize: () => ({ width: 1136, height: 640 }),
            getRunningScene: () => null,
            getScheduler: () => ({ scheduleUpdateForTarget: noop, unscheduleUpdateForTarget: noop })
        },
        loader: { loadTxt: noop, loadJs: noop, cache: {} },
        spriteFrameCache: noopProxy,
        textureCache: noopProxy,
        audioEngine: noopProxy
    };
    ccBase.Node.create = () => ({ setPosition: noop, addChild: noop, removeFromParent: noop, runAction: noop });

    const cc = new Proxy(ccBase, {
        get(target, prop) {
            if (prop in target) return target[prop];
            return noopProxy;
        }
    });

    const sandbox = {
        console,
        Math,
        Date,
        JSON,
        Array,
        Object,
        Number,
        String,
        Boolean,
        RegExp,
        Error,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        setTimeout,
        clearTimeout,
        performance: typeof performance !== "undefined" ? performance : { now: () => Date.now() },
        cc,
        ccui: new Proxy({}, { get: () => noopProxy }),
        window: {},
        h5_language: "vn",
        resource_language: [],
        MUL_LANGUAGE: true,
        LANSTR: new Proxy({}, { get: (_t, k) => String(k) }),
        WINSIZE: { width: 1136, height: 640 },
        BATTLE_POSITION: { x: -390.5, y: 250 },
        res: {},
        resPlist: {},
        MapRes: {},
        UiRes: {},
        LandingRes: {},
        gameColor: { orange: {}, gold: {} },
        Delgate: new Proxy({}, { get: () => ({}) }),
        EventConst: new Proxy({}, { get: (_t, k) => String(k) }),
        EventDispatcher: { shared: () => ({ addListener: noop, removeListenerByDelgate: noop, dispatchEvent: noop }) },
        Netty: { shared: () => ({ sendPackage: noop }) },
        Loading: { add: noop, remove: noop },
        NumUnit: new Proxy({}, { get: () => noop }),
        juggler: { add: noop, remove: noop, delayCall: noop },
        Cache: { getServerTime: () => Date.now(), FAIL: 0, FAIl: 0, WIN_STAR: 1, WIN_WORD: 2 },
        BaseLayer: BaseClass.extend({}),
        MAINSCENE: {}
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    return sandbox;
}

async function getHeadlessEngine(rawConfigText, bundleOpts = {}) {
    if (cachedEngine) return cachedEngine;

    const gUrl = bundleOpts.gameBundleUrl || GAME_BUNDLE_URL;
    const pUrl = bundleOpts.nrpatchBundleUrl || NRPATCH_BUNDLE_URL;

    console.log(`[ENGINE] Đang tải ${gUrl.split("/").pop()} & ${pUrl.split("/").pop()} từ server để chạy Battle Engine...`);
    const gRes = await fetch(gUrl);
    if (!gRes.ok) throw new Error(`Không tải được ${gUrl}: HTTP ${gRes.status}`);
    const gCode = await gRes.text();

    let pCode = bundleOpts.nrpatchText || "";
    if (!pCode) {
        const pRes = await fetch(pUrl).catch(() => null);
        if (pRes && pRes.ok) pCode = await pRes.text();
    }

    const sandbox = createHeadlessSandbox();
    vm.createContext(sandbox);
    vm.runInContext(gCode, sandbox);
    if (pCode) {
        try {
            vm.runInContext(pCode, sandbox);
        } catch (err) {
            console.log(`[ENGINE-WARN] Bỏ qua phần UI của nrpatch (${err.message})`);
        }
    }

    sandbox.Config.initData(rawConfigText);
    if (!sandbox.BATTLE_POSITION) {
        sandbox.BATTLE_POSITION = { x: -390.5, y: 250 };
    }
    if (!sandbox.WINSIZE) {
        sandbox.WINSIZE = { width: 1136, height: 640 };
    }
    cachedEngine = sandbox;
    console.log("[ENGINE] Đã nạp xong Battle Engine headless!");
    return cachedEngine;
}

function syncAccountToEngine(sb, { playerAttr, herosObj, secretsArr, bagData, mineralStr, commonStr }) {
    const gp = sb.gamePlayer;
    gp.onReset();
    gp.getHeros = [];
    gp.unGetHeros = [];
    gp.tactics = [];
    gp.items = [];
    gp.equips = [];
    gp.ninjaTools = [];

    if (playerAttr) {
        gp.id = Number(playerAttr.player_id || playerAttr.id) || gp.id;
        gp.team_lv = Number(playerAttr.team_lv) || 1;
        gp.vip_lv = Number(playerAttr.vip_lv) || 0;
        gp.gold = Number(playerAttr.gold) || 0;
        gp.stone = Number(playerAttr.stone) || 0;
    }

    if (bagData) {
        for (const k in (bagData.items || {})) gp.updateItem(bagData.items[k]);
        for (const k in (bagData.equip || {})) gp.updateEquip(bagData.equip[k]);
        for (const k in (bagData.ninja_tools || {})) gp.updateNinjaTool(bagData.ninja_tools[k]);
    }

    if (Array.isArray(secretsArr) && typeof gp.loadTactics === "function") {
        gp.loadTactics(secretsArr);
    }

    for (const hid in (herosObj || {})) {
        const rawH = herosObj[hid];
        if (!rawH || !sb.Config.hero[hid]) continue;
        const h = new sb.Hero(sb.Config.hero[hid]);
        h.has_awake = rawH.has_awake ? 1 : 0;
        h.initUpdate(rawH);
        h.status = sb.Hero.HERO_HAD;
        h.idle = rawH.status;
        gp.getHeros.push(h);
    }
    gp.getHeros.sort((a, b) => (a.quality.quality < b.quality.quality ? 1 : (a.quality.quality > b.quality.quality ? -1 : 0)));

    if (sb.gameArmy) {
        sb.gameArmy.mineral_str = mineralStr || "";
        sb.gameArmy.common_str = commonStr || "";
    }
}

function buildMineralAttackLineup(sb, customHeroIds = null) {
    const allHeros = Array.isArray(sb.gamePlayer.getHeros) ? sb.gamePlayer.getHeros : [];
    const heroById = Object.create(null);
    for (let i = 0; i < allHeros.length; i++) {
        if (allHeros[i]) heroById[String(Number(allHeros[i].id))] = allHeros[i];
    }

    let selected = [];
    const pickFromIds = (ids) => {
        for (let i = 0; i < ids.length; i++) {
            const h = heroById[String(Number(ids[i]))];
            if (h && selected.indexOf(h) === -1 && selected.length < 5) selected.push(h);
        }
    };

    if (Array.isArray(customHeroIds) && customHeroIds.length > 0) pickFromIds(customHeroIds);
    if (selected.length === 0 && sb.gameArmy && sb.gameArmy.mineral_str) {
        pickFromIds(String(sb.gameArmy.mineral_str).split(",").map((s) => Number(s.trim())).filter(Boolean));
    }
    if (selected.length === 0 && sb.gameArmy && sb.gameArmy.common_str) {
        pickFromIds(String(sb.gameArmy.common_str).split(/[,;]/).map((s) => Number(s.trim())).filter(Boolean));
    }
    if (selected.length === 0 && allHeros.length > 0) {
        selected = allHeros.slice().sort((a, b) => {
            const qa = (a.quality && a.quality.quality) || 0;
            const qb = (b.quality && b.quality.quality) || 0;
            if (qa !== qb) return qb - qa;
            if ((a.level || 0) !== (b.level || 0)) return (b.level || 0) - (a.level || 0);
            return (b.config ? b.config.id : 0) - (a.config ? a.config.id : 0);
        }).slice(0, 5);
    }

    selected.sort((e, t) => {
        const tpE = (sb.Config && sb.Config.skill && sb.Config.skill[e.config.id]) ? sb.Config.skill[e.config.id].getValByKey("target_point") : 0;
        const tpT = (sb.Config && sb.Config.skill && sb.Config.skill[t.config.id]) ? sb.Config.skill[t.config.id].getValByKey("target_point") : 0;
        if (tpE !== tpT) return tpE > tpT ? 1 : -1;
        return e.config.id - t.config.id;
    });
    return selected;
}

function createFreshPlunderBattleModel(sb, rawTreasureData, armyArr) {
    const freshVo = new sb.PlunderVo(rawTreasureData);
    const atkGroup = [];
    const heroCfgIds = [];
    let uid = 0;
    let hireStr = "";

    for (let i = 0; i < armyArr.length; i++) {
        const h = armyArr[i];
        const u = new sb.BattleUnit(h, h.maxhp, 0);
        u.id = ++uid;
        atkGroup.push(u);
        if (sb.Hero && sb.Hero.Hire_ID_BASE && h.id > sb.Hero.Hire_ID_BASE) {
            hireStr = Math.floor(h.id / sb.Hero.Hire_ID_BASE) + "_" + h.config.id;
            continue;
        }
        heroCfgIds.push(h.config.id);
    }

    const bm = new sb.BattleModle();
    bm.attackGroup = atkGroup;
    bm.attackGroupBackup = atkGroup.slice(0);
    const foeHeros = Array.isArray(freshVo.heros) ? freshVo.heros : [];
    for (let i = 0; i < foeHeros.length; i++) {
        const fh = foeHeros[i];
        const du = new sb.BattleUnit(fh, fh.maxhp, 0);
        du.id = ++uid;
        du.isMonster = true;
        du.isboss = false;
        bm.defenceGroup.push(du);
    }
    if (typeof sb.collectBattleModel === "function") sb.collectBattleModel(bm);
    return { bm, freshVo, heroCfgIds, hireStr };
}

function getScenarioLabel(scenarioIndex) {
    if (scenarioIndex <= 1) return "Auto tức thì (1->5)";
    if (scenarioIndex === 2) return "Auto đảo thứ tự (5->1)";
    if (scenarioIndex === 3) return "Dồn Combo 2 tướng";
    if (scenarioIndex === 4) return "Dồn Combo 3 tướng";
    if (scenarioIndex >= 5 && scenarioIndex <= 10) {
        const hold = [6, 14, 24, 38, 56, 80][scenarioIndex - 5];
        return `Trễ nhịp ${hold} ticks (${Math.round(hold * 16)}ms)`;
    }
    return `Rẽ nhánh thông minh #${scenarioIndex}`;
}

function simulatePlunderInstant(sb, bm, seed, enableAutoSkill = true, scenarioIndex = 1) {
    const t0 = Date.now();
    try {
        if (typeof sb.BattleManager.destroyInstance === "function") sb.BattleManager.destroyInstance();
        const bmg = sb.BattleManager.shared();
        bmg.init();
        bmg.openlog = false;
        bmg.beginWithModle(bm, false, seed);
        bmg.unscheduleUpdate();
        bmg._runningout = 0;
        if (bmg.ai && typeof bmg.ai.autoFight === "function") bmg.ai.autoFight(Boolean(enableAutoSkill));

        const readySinceTick = Object.create(null);
        let castCounter = 0;
        let isEnded = false;
        let ticks = 0;

        while (!isEnded && ticks < 10000) {
            ticks++;
            if (enableAutoSkill && bmg.isBattleInRunning && Array.isArray(bmg.clientSkillCastList)) {
                bmg.clientSkillCastList.length = 0;
                const tp = bmg.battleTime();
                const atkGroup = bm.attackGroup || [];
                const n = atkGroup.length;

                const ordered = [];
                if (scenarioIndex === 2) {
                    for (let i = n - 1; i >= 0; i--) ordered.push(atkGroup[i]);
                } else if (scenarioIndex > 10 && n > 0) {
                    const offset = (scenarioIndex + castCounter) % n;
                    for (let i = 0; i < n; i++) ordered.push(atkGroup[(offset + i) % n]);
                } else {
                    for (let i = 0; i < n; i++) ordered.push(atkGroup[i]);
                }

                let aliveCount = 0;
                const readyUnits = [];
                for (let i = 0; i < ordered.length; i++) {
                    const u = ordered[i];
                    if (!u || u.getHp() <= 0) {
                        if (u) readySinceTick[u.id] = 0;
                        continue;
                    }
                    aliveCount++;
                    const hasPower = (u.getPower() === u.getMaxPower() || u.inSkillPowerStatus || u.inSkillGuildStatus || u.skillcatagroy > 0);
                    if (!hasPower) {
                        readySinceTick[u.id] = 0;
                        continue;
                    }
                    const canCast = ((typeof u.canCastSkill === "function" && u.canCastSkill(bmg, tp, true)) || u.skillcatagroy > 0);
                    const notFainted = ((typeof u.hasFaintBuff === "function" ? !u.hasFaintBuff(tp) : true) || u.skillcatagroy > 0);
                    if (canCast && notFainted) {
                        if (!readySinceTick[u.id]) readySinceTick[u.id] = ticks;
                        readyUnits.push(u);
                    }
                }

                if (readyUnits.length > 0) {
                    let chosen = null;
                    if (scenarioIndex <= 2) {
                        chosen = readyUnits[0];
                    } else if (scenarioIndex === 3 || scenarioIndex === 4) {
                        const needCombo = scenarioIndex === 3 ? 2 : 3;
                        const maxHold = scenarioIndex === 3 ? 90 : 120;
                        for (let i = 0; i < readyUnits.length; i++) {
                            const u = readyUnits[i];
                            const hpRatio = u.getMaxHp() > 0 ? (u.getHp() / u.getMaxHp()) : 1;
                            const waited = ticks - (readySinceTick[u.id] || ticks);
                            if (readyUnits.length >= needCombo || aliveCount < needCombo || hpRatio < 0.38 || waited >= maxHold) {
                                chosen = u;
                                break;
                            }
                        }
                    } else if (scenarioIndex >= 5 && scenarioIndex <= 10) {
                        const reqHold = [6, 14, 24, 38, 56, 80][scenarioIndex - 5];
                        for (let i = 0; i < readyUnits.length; i++) {
                            const u = readyUnits[i];
                            const hpRatio = u.getMaxHp() > 0 ? (u.getHp() / u.getMaxHp()) : 1;
                            const waited = ticks - (readySinceTick[u.id] || ticks);
                            if (hpRatio < 0.30 || waited >= reqHold) {
                                chosen = u;
                                break;
                            }
                        }
                    } else {
                        for (let i = 0; i < readyUnits.length; i++) {
                            const u = readyUnits[i];
                            const hpRatio = u.getMaxHp() > 0 ? (u.getHp() / u.getMaxHp()) : 1;
                            const reqHold = (scenarioIndex * 37 + u.id * 17 + castCounter * 29) % 85;
                            const waited = ticks - (readySinceTick[u.id] || ticks);
                            if (hpRatio < 0.30 || waited >= reqHold) {
                                chosen = u;
                                break;
                            }
                        }
                    }

                    if (chosen) {
                        bmg.clientSkillCastList.push({ unit_id: chosen.id });
                        readySinceTick[chosen.id] = 0;
                        castCounter++;
                    }
                }
            }
            isEnded = Boolean(bmg.onProcess());
        }
        if ((bmg.battleTimeup || !isEnded) && !bmg._isSendBattleEndEvent) bmg.battleEnd();

        const skillCastList = Array.isArray(bm.skillCastList)
            ? bm.skillCastList.slice()
            : (Array.isArray(bmg.skillCastList) ? bmg.skillCastList.slice() : []);

        return {
            ok: true,
            win: Boolean(bm.result),
            skillCastList,
            ticks,
            scenarioIndex,
            scenarioLabel: getScenarioLabel(scenarioIndex),
            battleMsX1: ticks * 16,
            battleMsX2: Math.round((ticks * 16) / 2),
            elapsedMs: Date.now() - t0
        };
    } catch (err) {
        return { ok: false, win: false, skillCastList: [], ticks: 0, errorMsg: String(err && err.message ? err.message : err) };
    } finally {
        try { if (typeof sb.BattleManager.destroyInstance === "function") sb.BattleManager.destroyInstance(); } catch (_e) {}
    }
}

function evaluatePreBattleWinChance(sb, rawTreasureData, armyArr, cfg) {
    const t0 = Date.now();
    const totalTrials = Math.max(1, Number(cfg.preCheckTrials) || 6);
    const minWins = Math.max(1, Number(cfg.minPreCheckWins) || 1);
    const earlyPass = Math.max(minWins, Number(cfg.preCheckEarlyPassWins) || 2);
    let wins = 0;
    let runs = 0;

    for (let i = 1; i <= totalTrials; i++) {
        runs++;
        const testSeed = (104729 * i + Number(rawTreasureData.id || 1) * 7919 + (Date.now() & 0xffff)) >>> 0;
        const scenarioIdx = (i <= 2) ? 1 : ((i === 3) ? 3 : ((i === 4) ? 2 : i));
        const pack = createFreshPlunderBattleModel(sb, rawTreasureData, armyArr);
        const sim = simulatePlunderInstant(sb, pack.bm, testSeed, cfg.enableAutoSkill, scenarioIdx);
        if (sim.ok && sim.win) {
            wins++;
            if (wins >= earlyPass) break;
        }
        const remaining = totalTrials - i;
        if (wins + remaining < minWins) break;
    }

    return {
        pass: wins >= minWins,
        wins,
        runs,
        elapsedMs: Date.now() - t0
    };
}

function calcLootableDiamonds(sb, treasure) {
    if (!treasure) return 0;
    let allTime = Math.floor((sb.Cache.getServerTime() - Number(treasure.create_time || 0) * 1000) / 1000);
    if (allTime < 0) allTime = 0;
    const times = Math.floor(allTime / 180);
    return 5 * Math.floor(times * (sb.MineralData.getStone() / 20 / 2));
}

module.exports = {
    getHeadlessEngine,
    syncAccountToEngine,
    buildMineralAttackLineup,
    createFreshPlunderBattleModel,
    simulatePlunderInstant,
    evaluatePreBattleWinChance,
    calcLootableDiamonds
};
