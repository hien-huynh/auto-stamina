const { sleep, randomDelayMs } = require("../core/gameClient");

const MISSION_LEVEL_NAMES = {
    1: "D",
    2: "C",
    3: "B",
    4: "A",
    5: "S"
};

const REFRESH_DELAY_MIN_MS = 1000;
const REFRESH_DELAY_MAX_MS = 1500;
const PROBE_HERO_DELAY_MS = 150;
const FIGHT_WAIT_MIN_MS = 10000;
const FIGHT_WAIT_MAX_MS = 12000;
const BETWEEN_MISSIONS_MIN_MS = 1500;
const BETWEEN_MISSIONS_MAX_MS = 2500;
const MAX_REFRESH_PER_MISSION = 25;

function parseMissionOptions(rawStr = "") {
    const out = { count: 5, autoRefreshGold: false, autoRefreshStone: false };
    for (const part of String(rawStr || "").split(",")) {
        const [k, v] = part.split("=").map((s) => String(s || "").trim().toLowerCase());
        if (k === "count") out.count = Math.max(1, Math.min(25, Number(v) || 5));
        if (k === "gold") out.autoRefreshGold = (v === "1" || v === "true");
        if (k === "stone") out.autoRefreshStone = (v === "1" || v === "true");
    }
    return out;
}

async function runNinjaMissionTask(client, configs, playerState, heros = [], options = {}) {
    const targetCount = Math.max(1, Math.min(25, Number(options.count) || 5));
    const autoRefreshGold = Boolean(options.autoRefreshGold);
    const autoRefreshStone = Boolean(options.autoRefreshStone);

    const taskMap = configs.taskMap || {};
    const globalVar = configs.globalVarMap || {};
    const heroMap = configs.heroMap || {};

    const openLv = Number(globalVar.TASK_OPEN_LV) || 40;
    const goldRefreshCost = Number(globalVar.TASK_GOLD_REFRESH_COST) || 50000;
    const maxGoldRefreshPerDay = Number(globalVar.TASK_GOLD_REFRESH_PER_DAY_COUNT) || 20;
    const stoneRefreshCost = Number(globalVar.TASK_STONE_REFRESH_COST) || 30;
    const stoneRefreshVipMin = Number(globalVar.TASK_STONE_REFRESH_VIP_LIMIT) || 5;

    if (playerState.teamLv > 0 && playerState.teamLv < openLv) {
        return {
            completed: 0,
            playerState,
            summary: `Nhiệm vụ Ninja: Chưa đủ cấp mở (Team Lv.${playerState.teamLv}/${openLv})`
        };
    }

    const ownedHeroes = (Array.isArray(heros) ? heros : [])
        .map((h) => {
            const id = Number(h && (h.hero_id || h.id)) || 0;
            return {
                id,
                name: (heroMap[id] && heroMap[id].name) || `Ninja_${id}`
            };
        })
        .filter((h) => h.id > 0);

    if (ownedHeroes.length === 0) {
        return {
            completed: 0,
            playerState,
            summary: "Nhiệm vụ Ninja: Không tìm thấy Ninja nào trong tài khoản"
        };
    }

    console.log(
        `\n[NHIEM-VU] Bắt đầu Nhiệm Vụ Ninja | Mục tiêu: ${targetCount} ải (chỉ độ khó A/S)` +
        ` | Làm mới Vàng: ${autoRefreshGold ? "BẬT" : "TẮT"} | Làm mới KC: ${autoRefreshStone ? "BẬT" : "TẮT"}`
    );

    let completed = 0;
    let goldRefreshed = 0;
    let stoneRefreshed = 0;
    let lastTodayCount = 0;
    let lastTotalCount = 25;
    let stopReason = "";

    for (let step = 1; step <= targetCount; step++) {
        // 1. Lấy thông tin nhiệm vụ hiện tại
        let taskRes = await client.postRpc("TaskInfo", []);
        if (!taskRes.ok || !taskRes.data) {
            stopReason = `Lỗi TaskInfo: ${taskRes.error || "không có dữ liệu"}`;
            console.log(`[NHIEM-VU] ${stopReason}`);
            break;
        }

        let taskInfo = taskRes.data;
        lastTodayCount = Number(taskInfo.today_count) || 0;
        lastTotalCount = Number(taskInfo.total_count) || 25;

        if (lastTodayCount >= lastTotalCount) {
            stopReason = `Đã hoàn thành tối đa hôm nay (${lastTodayCount}/${lastTotalCount})`;
            console.log(`[NHIEM-VU] ${stopReason}`);
            break;
        }

        // 2. Kiểm tra độ khó A (lv=4) hoặc S (lv=5) — nếu là D/C/B thì làm mới theo cấu hình Vàng / KC
        let taskId = Number(taskInfo.task_id) || 0;
        let taskCfg = taskMap[taskId] || null;
        let taskLv = Number(taskCfg && taskCfg.lv) || 0;
        let refreshGuard = 0;

        while (taskLv < 4 && refreshGuard < MAX_REFRESH_PER_MISSION) {
            refreshGuard++;
            const rankName = MISSION_LEVEL_NAMES[taskLv] || `Lv${taskLv}`;
            const usedGoldRefresh = Number(taskInfo.gold_refresh_count) || 0;

            const canUseGold = autoRefreshGold
                && usedGoldRefresh < maxGoldRefreshPerDay
                && playerState.gold >= goldRefreshCost;

            const canUseStone = autoRefreshStone
                && playerState.vipLv >= stoneRefreshVipMin
                && playerState.stone >= stoneRefreshCost;

            if (canUseGold) {
                console.log(`[NHIEM-VU] Nhiệm vụ [${taskCfg ? taskCfg.name : taskId}] hạng ${rankName} (< A/S) -> Làm mới bằng Vàng (${goldRefreshCost.toLocaleString("vi-VN")} Vàng, lượt ${usedGoldRefresh + 1}/${maxGoldRefreshPerDay})...`);
                const rRes = await client.postRpc("RefreshTask", [1]);
                if (!rRes.ok || !rRes.data) {
                    stopReason = `Làm mới Vàng lỗi: ${rRes.error || "lỗi"}`;
                    console.log(`[NHIEM-VU] ${stopReason}`);
                    break;
                }
                goldRefreshed++;
                playerState.gold = Math.max(0, playerState.gold - goldRefreshCost);
                taskInfo = rRes.data;
                taskId = Number(taskInfo.task_id) || 0;
                taskCfg = taskMap[taskId] || null;
                taskLv = Number(taskCfg && taskCfg.lv) || 0;
                await sleep(randomDelayMs(REFRESH_DELAY_MIN_MS, REFRESH_DELAY_MAX_MS));
                continue;
            }

            if (canUseStone) {
                console.log(`[NHIEM-VU] Nhiệm vụ [${taskCfg ? taskCfg.name : taskId}] hạng ${rankName} (< A/S) -> Làm mới bằng Kim Cương (${stoneRefreshCost} KC, đảm bảo A/S)...`);
                const rRes = await client.postRpc("RefreshTask", [2]);
                if (!rRes.ok || !rRes.data) {
                    stopReason = `Làm mới KC lỗi: ${rRes.error || "lỗi"}`;
                    console.log(`[NHIEM-VU] ${stopReason}`);
                    break;
                }
                stoneRefreshed++;
                playerState.stone = Math.max(0, playerState.stone - stoneRefreshCost);
                taskInfo = rRes.data;
                taskId = Number(taskInfo.task_id) || 0;
                taskCfg = taskMap[taskId] || null;
                taskLv = Number(taskCfg && taskCfg.lv) || 0;
                await sleep(randomDelayMs(REFRESH_DELAY_MIN_MS, REFRESH_DELAY_MAX_MS));
                continue;
            }

            // Không bật làm mới hoặc đã hết lượt / hết Vàng / hết KC
            if (!autoRefreshGold && !autoRefreshStone) {
                stopReason = `Nhiệm vụ hiện tại hạng ${rankName} (không phải A/S) và chưa bật Auto làm mới`;
            } else if (autoRefreshGold && usedGoldRefresh >= maxGoldRefreshPerDay && !autoRefreshStone) {
                stopReason = `Hết lượt làm mới Vàng hôm nay (${usedGoldRefresh}/${maxGoldRefreshPerDay}) khi gặp nhiệm vụ hạng ${rankName}`;
            } else if (autoRefreshStone && playerState.vipLv < stoneRefreshVipMin) {
                stopReason = `Chưa đủ VIP.${stoneRefreshVipMin} để làm mới bằng Kim Cương`;
            } else {
                stopReason = `Không đủ Vàng/KC để làm mới nhiệm vụ hạng ${rankName}`;
            }
            console.log(`[NHIEM-VU] Dừng an toàn: ${stopReason}`);
            break;
        }

        if (taskLv < 4) {
            if (!stopReason) stopReason = `Không ra nhiệm vụ A/S sau ${refreshGuard} lần làm mới`;
            break;
        }

        // 3. Kiểm tra Thể Lực trước khi vào trận (nếu bật autoBuySpOneByOne -> tự mua từng 1 lần SP khi < 8 SP)
        const spCost = Number(taskCfg && taskCfg.cost_sp) || 8;
        if (playerState.sp < spCost && options.autoBuySpOneByOne) {
            console.log(`[NHIEM-VU] Thiếu SP (${playerState.sp}/${spCost}) -> Mua thêm 1 lần Thể Lực để làm tiếp...`);
            const buyRes = await client.buyStaminaTimes(1, configs.spBuyTiers, playerState);
            if (buyRes && buyRes.playerState) playerState = buyRes.playerState;
        }
        if (playerState.sp < spCost) {
            stopReason = `Hết thể lực (${playerState.sp}/${spCost} SP)`;
            console.log(`[NHIEM-VU] ${stopReason}`);
            break;
        }

        const rankName = MISSION_LEVEL_NAMES[taskLv] || `Lv${taskLv}`;
        const taskName = (taskCfg && taskCfg.name) || `Task_${taskId}`;
        console.log(`[NHIEM-VU] (#${step}/${targetCount} • Hôm nay ${lastTodayCount}/${lastTotalCount}) Bắt đầu [${taskName}] hạng ${rankName} (-${spCost} SP)...`);

        // 4. Chọn đội hình theo đúng logic NRO_ALL_IN_ONE_TOOL:
        //    (A) Tướng chỉ định limit_heros -> (B) Top 5 tướng mạnh nhất -> (C) Dò từng tướng trong kho
        const candidateSquads = [];
        const addCandidate = (csv) => {
            const clean = String(csv || "").trim();
            if (clean && !candidateSquads.includes(clean)) candidateSquads.push(clean);
        };

        if (taskCfg && taskCfg.limit_heros && String(taskCfg.limit_heros) !== "0") {
            const requiredIds = String(taskCfg.limit_heros).split(";").map(Number).filter(Boolean);
            const matchedIds = ownedHeroes.filter((h) => requiredIds.includes(h.id)).map((h) => h.id);
            console.log(`[NHIEM-VU] [WHITELIST] Nhiệm vụ chỉ định Ninja: [${requiredIds.join(", ")}] -> Sở hữu: [${matchedIds.join(", ")}]`);
            if (matchedIds.length > 0) addCandidate(matchedIds.join(","));
        }

        addCandidate(ownedHeroes.slice(0, 5).map((h) => h.id).join(","));

        let signCode = null;
        let usedSquad = "";

        for (const squadStr of candidateSquads) {
            const bRes = await client.postRpc("BeforeTaskFight", [squadStr]);
            if (bRes.ok && bRes.data && bRes.data.sign) {
                signCode = bRes.data.sign;
                usedSquad = squadStr;
                break;
            }
            console.log(`[NHIEM-VU] Đội hình [${squadStr}] chưa hợp lệ (${bRes.error || "lỗi"}) -> Thử phương án tiếp...`);
        }

        if (!signCode) {
            console.log(`[NHIEM-VU] Bắt đầu tự động dò từng Ninja trong kho (${ownedHeroes.length} tướng)...`);
            for (const hero of ownedHeroes) {
                const singleStr = String(hero.id);
                const bRes = await client.postRpc("BeforeTaskFight", [singleStr]);
                if (bRes.ok && bRes.data && bRes.data.sign) {
                    console.log(`[NHIEM-VU] Tìm thấy Ninja hợp lệ: [${hero.name}] (ID=${hero.id})!`);
                    signCode = bRes.data.sign;
                    usedSquad = singleStr;
                    break;
                }
                await sleep(PROBE_HERO_DELAY_MS);
            }
        }

        if (!signCode) {
            stopReason = `Không có Ninja nào đáp ứng điều kiện nhiệm vụ [${taskName}] (hạng ${rankName})`;
            console.log(`[NHIEM-VU] ${stopReason}`);
            break;
        }

        // 5. Chờ thời gian đánh trận thật (10s - 12s) rồi chốt AfterTaskFight
        const fightWait = randomDelayMs(FIGHT_WAIT_MIN_MS, FIGHT_WAIT_MAX_MS);
        await sleep(fightWait);

        const aRes = await client.postRpc("AfterTaskFight", [signCode, true]);
        if (!aRes.ok) {
            stopReason = `AfterTaskFight lỗi tại [${taskName}]: ${aRes.error || "lỗi"}`;
            console.log(`[NHIEM-VU] ${stopReason}`);
            break;
        }

        completed++;
        lastTodayCount++;
        playerState.sp = Math.max(0, playerState.sp - spCost);
        const rewardItems = (aRes.data && Array.isArray(aRes.data.items)) ? aRes.data.items : [];
        console.log(`[NHIEM-VU] [DONE] Hoàn thành [${taskName}] hạng ${rankName} (Đội: ${usedSquad}) | Quà: ${rewardItems.length} gói | Tiến độ ngày: ${lastTodayCount}/${lastTotalCount} | SP còn ~${playerState.sp}`);

        if (step < targetCount && lastTodayCount < lastTotalCount) {
            await sleep(randomDelayMs(BETWEEN_MISSIONS_MIN_MS, BETWEEN_MISSIONS_MAX_MS));
        }
    }

    playerState = await client.fetchPlayerState();
    const refreshParts = [];
    if (goldRefreshed > 0) refreshParts.push(`làm mới Vàng ${goldRefreshed} lần`);
    if (stoneRefreshed > 0) refreshParts.push(`làm mới KC ${stoneRefreshed} lần`);
    const refreshStr = refreshParts.length > 0 ? ` (${refreshParts.join(", ")})` : "";
    const reasonStr = stopReason ? ` • ${stopReason}` : "";
    const summary = `Nhiệm Vụ Ninja: Hoàn thành ${completed}/${targetCount} ải A/S (Ngày ${lastTodayCount}/${lastTotalCount})${refreshStr}${reasonStr}`;

    return {
        completed,
        todayCount: lastTodayCount,
        totalCount: lastTotalCount,
        goldRefreshed,
        stoneRefreshed,
        playerState,
        summary
    };
}

module.exports = {
    parseMissionOptions,
    runNinjaMissionTask
};
