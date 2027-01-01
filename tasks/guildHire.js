const { sleep } = require("../core/gameClient");

const HIRE_CONFIG_PREFIX = "hire_target_config_";
const HIRE_MIN_HOLD_SEC = 30 * 60; // Game yêu cầu tướng ở trại tối thiểu 30 phút mới được RemoveHire
const DEFAULT_ALLOWED_HOURS = [0, 1, 2, 3, 4, 5, 6, 12, 13, 14, 15, 16, 17, 22, 23];
const DEFAULT_MIN_CLONE_GOLD = 1000000;
const DEFAULT_MAX_WAIT_SEC = 240; // Tối đa đợi thêm 4 phút nếu tướng đã đầy vàng và sắp đủ 30 phút
const BEFORE_FIGHT_DELAY_MS = 1200;

function cleanPlayerName(raw) {
    return String(raw || "")
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\u00A0\s]+/g, "")
        .trim()
        .toLowerCase();
}

function normalizeAllowedHours(rawHours) {
    if (!Array.isArray(rawHours)) {
        return [...DEFAULT_ALLOWED_HOURS];
    }
    const set = new Set();
    for (const h of rawHours) {
        const n = Math.floor(Number(h));
        if (Number.isFinite(n) && n >= 0 && n <= 23) {
            set.add(n);
        }
    }
    return Array.from(set).sort((a, b) => a - b);
}

function normalizePumpConfig(raw) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const ownerPlayerId = Math.max(0, Math.floor(Number(src.ownerPlayerId) || 0));
    const ownerName = String(src.ownerName || "").trim();
    const ownerAccountId = String(src.ownerAccountId || "").trim();
    const rawMinGold = Number(src.minCloneGold);
    const minCloneGold = Number.isFinite(rawMinGold) && rawMinGold >= 0
        ? Math.floor(rawMinGold)
        : DEFAULT_MIN_CLONE_GOLD;
    const rawMaxWait = Number(src.maxWaitSec);
    const maxWaitSec = Number.isFinite(rawMaxWait) && rawMaxWait >= 0
        ? Math.min(600, Math.floor(rawMaxWait))
        : DEFAULT_MAX_WAIT_SEC;

    return {
        enabled: Boolean(src.enabled),
        ownerAccountId,
        ownerPlayerId,
        ownerName,
        allowedHours: normalizeAllowedHours(src.allowedHours),
        minCloneGold,
        maxWaitSec,
        autoRehireOwner: src.autoRehireOwner !== undefined ? Boolean(src.autoRehireOwner) : true
    };
}

function buildFourHeroLineup(fullLineupCsv, hiredHeroId) {
    const hiredId = Number(hiredHeroId) || 0;
    const ids = String(fullLineupCsv || "")
        .split(",")
        .map((x) => Number(x.trim()) || 0)
        .filter((id) => id > 0 && id !== hiredId);
    const unique = [];
    for (const id of ids) {
        if (!unique.includes(id)) unique.push(id);
        if (unique.length >= 4) break;
    }
    return unique.join(",");
}

async function getServerTimeSec(client) {
    try {
        const res = await client.postRpc("ServerTime", []);
        const raw = Number(res && res.data && (res.data.time || res.data.server_time || res.data.now));
        if (Number.isFinite(raw) && raw > 1000000000) {
            return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
        }
    } catch (_e) {}
    return Math.floor(Date.now() / 1000);
}

async function pickOpenNormalStageId(client) {
    try {
        const res = await client.postRpc("ChapterInfo", [1]);
        if (res && res.ok && res.data && res.data.chapters) {
            const rawChapters = res.data.chapters;
            const buckets = Array.isArray(rawChapters)
                ? rawChapters
                : Object.values(rawChapters);
            for (const bucket of buckets) {
                const items = Array.isArray(bucket) ? bucket : (bucket && typeof bucket === "object" ? [bucket] : []);
                for (const item of items) {
                    const cid = Number(item && (item.chapter_id || item.stage_id || item.id)) || 0;
                    if (cid > 0) return cid;
                }
            }
        }
    } catch (_e) {}
    return 50011;
}

/**
 * Job 1 (Acc Clone): Bơm Vàng lính thuê bằng cách gọi BeforeFight (KHÔNG gọi AfterFight -> 0 SP, 0 lượt ải).
 */
async function runClonePumpBeforeFight({
    client,
    account,
    configs,
    supabase,
    playerState,
    lineupCsv,
    pumpConfig = null,
    sleepFn = sleep,
    delayMs = BEFORE_FIGHT_DELAY_MS
}) {
    let cfg = pumpConfig ? normalizePumpConfig(pumpConfig) : null;
    if (!cfg && supabase && supabase.hasConfig() && account && account.id) {
        const map = await supabase.getAppSettingsByPrefix(HIRE_CONFIG_PREFIX);
        cfg = normalizePumpConfig(map[`${HIRE_CONFIG_PREFIX}${account.id}`]);
    }
    cfg = cfg || normalizePumpConfig(null);

    const out = {
        pumpedHits: 0,
        totalGoldSpent: 0,
        skippedLowGold: false,
        resolvedOwnerName: cfg.ownerName || (cfg.ownerPlayerId ? `#${cfg.ownerPlayerId}` : ""),
        summary: "",
        playerState
    };

    if (!cfg.enabled || (!cfg.ownerPlayerId && !cfg.ownerName)) {
        out.summary = "Bơm Vàng Guild: Chưa bật hoặc chưa cấu hình chủ lính.";
        console.log(`[GOLD-PUMP] ${out.summary}`);
        return out;
    }

    const startGold = Number(playerState && playerState.gold) || 0;
    if (startGold < cfg.minCloneGold) {
        out.skippedLowGold = true;
        out.summary = `Bỏ qua bơm Vàng: Vàng clone (${startGold.toLocaleString("vi-VN")}) < mức tối thiểu (${cfg.minCloneGold.toLocaleString("vi-VN")})`;
        console.log(`[GOLD-PUMP] ${out.summary}`);
        return out;
    }

    const heroMap = (configs && configs.heroMap) || {};
    const ownerNameClean = cleanPlayerName(cfg.ownerName);

    const hireRes = await client.postRpc("GetGroupHires", []);
    if (!hireRes || !hireRes.ok || !hireRes.data || !Array.isArray(hireRes.data.hires)) {
        out.summary = `Bơm Vàng Guild: Lỗi GetGroupHires (${(hireRes && hireRes.error) || "không có dữ liệu"})`;
        console.log(`[GOLD-PUMP] ${out.summary}`);
        return out;
    }

    const ownerHires = hireRes.data.hires
        .filter((h) => {
            if (!h) return false;
            const pid = Number(h.player_id) || 0;
            if (cfg.ownerPlayerId > 0 && pid === cfg.ownerPlayerId) return true;
            if (ownerNameClean) {
                const pName = cleanPlayerName(h.player_name);
                if (pName && (pName === ownerNameClean || pName.includes(ownerNameClean))) return true;
            }
            return false;
        })
        .map((h) => ({
            player_id: Number(h.player_id) || 0,
            player_name: String(h.player_name || "").trim(),
            hero_id: Number(h.hero_id) || 0,
            hero_name: (heroMap[Number(h.hero_id)] && heroMap[Number(h.hero_id)].name) || `Hero_${h.hero_id}`,
            hero_lv: Number(h.hero_lv) || 0,
            cost_gold: Math.max(0, Number(h.cost_gold) || 0),
            hire_gold: Math.max(0, Number(h.hire_gold) || 0),
            max_gold: Math.max(0, Number(h.max_gold) || 0)
        }))
        .filter((h) => h.player_id > 0 && h.hero_id > 0);

    if (ownerHires.length === 0) {
        out.summary = `Bơm Vàng Guild: Không tìm thấy lính của [${out.resolvedOwnerName}] trong Guild.`;
        console.log(`[GOLD-PUMP] ${out.summary}`);
        return out;
    }

    if (ownerHires[0].player_name) {
        out.resolvedOwnerName = ownerHires[0].player_name.replace(/[\u3164\u200B-\u200F\uFEFF]+/g, "").trim() || out.resolvedOwnerName;
    }

    const cloneLv = Number(playerState && playerState.teamLv) || 999;
    const eligible = ownerHires.filter((h) => {
        if (h.hero_lv > cloneLv) {
            console.log(`[GOLD-PUMP] Bỏ qua [${h.hero_name}] (Lv.${h.hero_lv} > Lv clone ${cloneLv}).`);
            return false;
        }
        if (h.max_gold > 0 && h.hire_gold >= h.max_gold) {
            console.log(`[GOLD-PUMP] [${h.hero_name}] đã đầy Vàng thuê (${h.hire_gold.toLocaleString("vi-VN")}/${h.max_gold.toLocaleString("vi-VN")}).`);
            return false;
        }
        return true;
    });

    if (eligible.length === 0) {
        out.summary = `Bơm Vàng Guild (${out.resolvedOwnerName}): Toàn bộ lính hợp lệ đã đầy max_gold.`;
        console.log(`[GOLD-PUMP] ${out.summary}`);
        return out;
    }

    const stageId = await pickOpenNormalStageId(client);
    console.log(`[GOLD-PUMP] Bắt đầu bơm Vàng cho [${out.resolvedOwnerName}] (${eligible.length} tướng cần bơm | Ải mở: ${stageId} | Vàng clone: ${startGold.toLocaleString("vi-VN")} | Sàn giữ: ${cfg.minCloneGold.toLocaleString("vi-VN")})`);

    let curGold = startGold;
    let stoppedByFloor = false;

    for (const h of eligible) {
        let guard = 0;
        const maxHits = h.max_gold > 0 && h.cost_gold > 0
            ? Math.min(12, Math.ceil((h.max_gold - h.hire_gold) / h.cost_gold) + 1)
            : 3;

        while ((h.max_gold <= 0 || h.hire_gold < h.max_gold) && guard < maxHits) {
            guard++;
            if (curGold < cfg.minCloneGold || curGold < h.cost_gold) {
                stoppedByFloor = true;
                console.log(`[GOLD-PUMP] Dừng bơm: Vàng clone còn ${curGold.toLocaleString("vi-VN")} (chạm sàn ${cfg.minCloneGold.toLocaleString("vi-VN")}).`);
                break;
            }

            const fourCsv = buildFourHeroLineup(lineupCsv, h.hero_id);
            if (!fourCsv) {
                console.log(`[GOLD-PUMP] Không tạo được đội hình 4 tướng hợp lệ khi thuê [${h.hero_name}].`);
                break;
            }

            const hireStr = `${h.player_id}_${h.hero_id}`;
            const bfRes = await client.postRpc("BeforeFight", [stageId, 1, fourCsv, hireStr]);
            if (!bfRes || !bfRes.ok) {
                console.log(`[GOLD-PUMP] BeforeFight lỗi cho [${h.hero_name}]: ${(bfRes && bfRes.error) || "lỗi"} -> Chuyển tướng tiếp theo.`);
                break;
            }

            h.hire_gold += h.cost_gold;
            curGold = Math.max(0, curGold - h.cost_gold);
            out.pumpedHits++;
            out.totalGoldSpent += h.cost_gold;

            const capTxt = h.max_gold > 0
                ? `${Math.min(h.hire_gold, h.max_gold).toLocaleString("vi-VN")}/${h.max_gold.toLocaleString("vi-VN")}`
                : `${h.hire_gold.toLocaleString("vi-VN")}`;
            console.log(`[GOLD-PUMP] +1 lượt [${h.hero_name}] (-${h.cost_gold.toLocaleString("vi-VN")} Vàng | Trại: ${capTxt} | Clone còn: ${curGold.toLocaleString("vi-VN")})`);

            if (delayMs > 0) await sleepFn(delayMs);
        }

        if (stoppedByFloor) break;
    }

    if (typeof client.fetchPlayerState === "function") {
        try {
            out.playerState = await client.fetchPlayerState();
        } catch (_e) {
            if (out.playerState && typeof out.playerState.gold === "number") {
                out.playerState.gold = curGold;
            }
        }
    } else if (out.playerState && typeof out.playerState.gold === "number") {
        out.playerState.gold = curGold;
    }

    const floorNote = stoppedByFloor ? " (dừng chạm sàn Vàng)" : "";
    out.summary = out.pumpedHits > 0
        ? `Bơm Vàng Guild (${out.resolvedOwnerName}): ${out.pumpedHits} lượt (-${out.totalGoldSpent.toLocaleString("vi-VN")} Vàng, 0 SP)${floorNote}`
        : `Bơm Vàng Guild (${out.resolvedOwnerName}): Không bơm được lượt nào${floorNote}`;

    return out;
}

/**
 * Job 2 (Acc Chủ): Thu Vàng lính đã đầy max_gold & đặt lại chính xác tướng đó.
 * Hỗ trợ Smart Wait: nếu tướng đã đầy vàng nhưng còn thiếu <= maxWaitSec (mặc định 4 phút) để đủ mốc 30 phút,
 * sẽ đợi thêm cho đủ rồi thu & đặt lại luôn trong cùng phiên.
 */
async function runOwnerCollectAndRehire({
    client,
    configs,
    playerState,
    maxWaitSec = DEFAULT_MAX_WAIT_SEC,
    forceCollect = false,
    sleepFn = sleep,
    actionDelayMs = 400
}) {
    const heroMap = (configs && configs.heroMap) || {};
    const waitLimit = Math.max(0, Math.min(600, Math.floor(Number(maxWaitSec) || 0)));

    const out = {
        rehiredCount: 0,
        collectedGoldEst: 0,
        waitedSec: 0,
        skippedTooYoung: 0,
        summary: "",
        playerState
    };

    const [hireRes, nowSec] = await Promise.all([
        client.postRpc("GetPlayerHires", []),
        getServerTimeSec(client)
    ]);

    if (!hireRes || !hireRes.ok || !hireRes.data || !Array.isArray(hireRes.data.hires)) {
        out.summary = `Thu Vàng Lính Guild: Lỗi GetPlayerHires (${(hireRes && hireRes.error) || "không có dữ liệu"})`;
        console.log(`[GOLD-COLLECT] ${out.summary}`);
        return out;
    }

    const readyNow = [];
    const waitable = [];
    const notFull = [];

    for (const h of hireRes.data.hires) {
        const hid = Number(h && h.hero_id) || 0;
        if (!hid) continue;
        const hGold = Math.max(0, Number(h && h.hire_gold) || 0);
        const mGold = Math.max(0, Number(h && h.max_gold) || 0);
        const cGold = Math.max(0, Number(h && h.camp_gold) || 0);
        const hireTime = Number(h && h.hire_time) || 0;
        const hName = (heroMap[hid] && heroMap[hid].name) || `Hero_${hid}`;

        const isFull = mGold > 0 ? hGold >= mGold : hGold > 0;
        const canCollect = isFull || (forceCollect && hGold > 0);
        if (!canCollect) {
            notFull.push({ hid, hName, hGold, mGold });
            continue;
        }

        const elapsedSec = Math.max(0, nowSec - hireTime);
        const remainSec = Math.max(0, HIRE_MIN_HOLD_SEC - elapsedSec);
        const entry = { hid, hName, hGold, mGold, cGold, elapsedSec, remainSec };

        if (remainSec <= 0) {
            readyNow.push(entry);
        } else if (remainSec <= waitLimit) {
            waitable.push(entry);
        } else {
            out.skippedTooYoung++;
            const remainMin = Math.ceil(remainSec / 60);
            console.log(`[GOLD-COLLECT] [${hName}] đã đầy Vàng nhưng còn ${remainMin}p mới đủ 30p (> ${Math.floor(waitLimit / 60)}p) -> Chờ phiên sau.`);
        }
    }

    async function collectOne(entry) {
        const rmRes = await client.postRpc("RemoveHire", [entry.hid]);
        if (!rmRes || !rmRes.ok) {
            console.log(`[GOLD-COLLECT] Lỗi RemoveHire(${entry.hName}): ${(rmRes && rmRes.error) || "lỗi"}`);
            return false;
        }
        if (actionDelayMs > 0) await sleepFn(actionDelayMs);

        const setRes = await client.postRpc("SetHire", [entry.hid]);
        if (!setRes || !setRes.ok) {
            console.log(`[GOLD-COLLECT] Đã thu Vàng [${entry.hName}] nhưng lỗi SetHire lại: ${(setRes && setRes.error) || "lỗi"}`);
            return false;
        }

        const est = entry.hGold + entry.cGold;
        out.rehiredCount++;
        out.collectedGoldEst += est;
        console.log(`[GOLD-COLLECT] Đã thu +${est.toLocaleString("vi-VN")} Vàng & đặt lại [${entry.hName}] thành công!`);
        if (actionDelayMs > 0) await sleepFn(Math.min(300, actionDelayMs));
        return true;
    }

    for (const entry of readyNow) {
        await collectOne(entry);
    }

    if (waitable.length > 0) {
        const maxRemain = Math.max(...waitable.map((x) => x.remainSec));
        const sleepSec = maxRemain + 3;
        out.waitedSec = sleepSec;
        const names = waitable.map((x) => `${x.hName} (còn ${x.remainSec}s)`).join(", ");
        console.log(`[GOLD-COLLECT] Smart Wait: Đợi thêm ${sleepSec}s cho đủ 30p để thu nốt [${names}]...`);
        await sleepFn(sleepSec * 1000);

        for (const entry of waitable) {
            await collectOne(entry);
        }
    }

    if (typeof client.fetchPlayerState === "function") {
        try {
            out.playerState = await client.fetchPlayerState();
        } catch (_e) {}
    }

    if (out.rehiredCount > 0) {
        const waitNote = out.waitedSec > 0 ? ` (đợi thông minh ${out.waitedSec}s)` : "";
        out.summary = `Thu Vàng Lính Guild: Nhận & đặt lại ${out.rehiredCount} tướng (+${out.collectedGoldEst.toLocaleString("vi-VN")} Vàng)${waitNote}`;
    } else if (out.skippedTooYoung > 0) {
        out.summary = `Thu Vàng Lính Guild: ${out.skippedTooYoung} tướng đã đầy Vàng nhưng chưa đủ 30 phút (chờ phiên sau).`;
    } else {
        out.summary = `Thu Vàng Lính Guild: Chưa có tướng nào đạt trần max_gold (${notFull.length} tướng đang chờ bơm).`;
    }

    return out;
}

module.exports = {
    HIRE_CONFIG_PREFIX,
    HIRE_MIN_HOLD_SEC,
    DEFAULT_ALLOWED_HOURS,
    DEFAULT_MIN_CLONE_GOLD,
    DEFAULT_MAX_WAIT_SEC,
    BEFORE_FIGHT_DELAY_MS,
    cleanPlayerName,
    normalizeAllowedHours,
    normalizePumpConfig,
    normalizeHireConfig: normalizePumpConfig,
    buildFourHeroLineup,
    getServerTimeSec,
    pickOpenNormalStageId,
    runClonePumpBeforeFight,
    runOwnerCollectAndRehire
};
