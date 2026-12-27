const { sleep } = require("../core/gameClient");

const DEFAULT_DAILY_WELFARE_KINDS = [
    1080, 1070, 1060, 1050, 1040, 1030, 1020, 1010, 1000,
    3035, 3036, 3037, 3038, 3039, 3040, 3041, 3042, 3043,
    3044, 3045, 3046, 3047, 3048, 3049, 3050, 3051, 3052,
    3053, 3054, 3055, 3056
];

// ActiveView.TYPE_* cần bỏ qua khi nhận thưởng tự động (không phải mốc nhận quà thường)
const NON_CLAIMABLE_TYPES = new Set([15, 100, 101, 102]);

// Nhiệm Vụ Hàng Ngày -> Nhận Thể Lực miễn phí (Mission.TYPE_SP = 12)
const MISSION_TYPE_SP = 12;
const FREE_SP_SLOTS = [
    { key: "12", label: "12:00 – 14:00", sp: 120, startHour: 12, endHour: 14 },
    { key: "18", label: "18:00 – 20:00", sp: 60, startHour: 18, endHour: 20 },
    { key: "21", label: "21:00 – 24:00", sp: 60, startHour: 21, endHour: 24 }
];

function getVnNowParts() {
    const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
    return {
        year: vn.getUTCFullYear(),
        month: vn.getUTCMonth() + 1,
        day: vn.getUTCDate(),
        hour: vn.getUTCHours(),
        minute: vn.getUTCMinutes()
    };
}

function getVnDateKey() {
    const p = getVnNowParts();
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

// Nhiệm Vụ Hàng Ngày (Mission.js / MissionMain.js / HonorItemRender)
const MISSION_TYPE_VIP = 13;
const DAILY_MISSION_CARDS = {
    0: { key: "PLAYER_CARD_EXPIRE_TIME", forever: false },
    24: { key: "NR_SILVER_CARD_EXPIRE_TIME", forever: false },
    1: { key: "PLAYER_GOLD_CARD_EXPIRE_TIME", forever: false },
    25: { key: "NR_PLAT_CARD_EXPIRE_TIME", forever: false },
    19: { key: "MONTH_CARD_FOREVER", forever: true },
    26: { key: "NR_BRONZE_WEEK_CARD_EXPIRE_TIME", forever: false },
    27: { key: "NR_SILVER_WEEK_CARD_EXPIRE_TIME", forever: false },
    21: { key: "PLAYER_WEEK_CARD_EXPIRE_TIME", forever: false },
    23: { key: "PLAYER_PLATINUM_WEEK_CARD_EXPIRE_TIME", forever: false }
};
const DAILY_MISSION_EXTRA_REWARDS = {
    0: [[1, 40010, 20]],
    26: [[1, 40010, 30]],
    24: [[1, 40010, 40]],
    27: [[1, 40010, 60]]
};

function formatDailyMissionReward(itemType, itemId, amount, configs) {
    const t = Number(itemType) || 0;
    const id = Number(itemId) || 0;
    const amt = Number(amount) || 0;
    if (t <= 0 || amt <= 0) return "";
    const amtStr = amt.toLocaleString("vi-VN");

    if (t === 1) {
        const it = configs && configs.itemMap && configs.itemMap[id];
        return `${it ? it.name : `Vật phẩm #${id}`} ×${amtStr}`;
    }
    if (t === 2) {
        const eq = configs && configs.equipMap && configs.equipMap[id];
        return `${eq ? eq.name : `Trang bị #${id}`} ×${amtStr}`;
    }
    if (t === 3) return `${amtStr} EXP Đội`;
    if (t === 4) return `${amtStr} Vàng`;
    if (t === 5) return `${amtStr} KC`;
    if (t === 6) {
        const it = configs && configs.itemMap && configs.itemMap[id];
        return `${it ? it.name : `Hồn #${id}`} ×${amtStr}`;
    }
    if (t === 7) {
        const eq = configs && configs.equipMap && configs.equipMap[id];
        return `${eq ? eq.name : `Mảnh #${id}`} ×${amtStr}`;
    }
    if (t === 8) return `${amtStr} SP`;
    if (t === 9) return `${amtStr} Xu Bang`;
    if (t === 10) return `${amtStr} EXP VIP`;
    return `Quà #${id || t} ×${amtStr}`;
}

function isDailyMissionVisibleByLevel(taskType, teamLv, vipLv, globalVarMap = {}) {
    const lv = Number(teamLv) || 0;
    const vip = Number(vipLv) || 0;
    const gv = (k, fallback) => Number(globalVarMap[k]) || fallback;
    switch (Number(taskType)) {
        case 4: return lv >= gv("DIFF_2_OPEN_LV", 5);
        case 5: return lv >= gv("DIFF_3_OPEN_LV", 10);
        case 6: return lv >= gv("RENZHE_SHILIAN_OPEN_LV", 25);
        case 8: return lv >= gv("ARENA_OPEN_LV", 10);
        case 9: return lv >= gv("SHOULIE_OPEN_LV", 18);
        case 10: return lv >= gv("BEAST_OPEN_LV", 32);
        case 11: return lv >= gv("NINJA_FIGHT_OPEN_LV", 30);
        case 13: return vip >= 1;
        case 15: return lv >= gv("GROUP_OPEN_LV", 32);
        case 16: return lv >= gv("TREASURE_OPEN_LV", 42);
        default: return true;
    }
}

async function fetchDailyCountMap(client) {
    const res = await client.postRpc("DailyInfo", []);
    return (res.ok && res.data && res.data.dailyCount && typeof res.data.dailyCount === "object")
        ? res.data.dailyCount
        : {};
}

async function fetchDailyFreeSpStatus(client, prefetchedDailyCount = null) {
    const vnNow = getVnNowParts();
    const dailyCount = prefetchedDailyCount && typeof prefetchedDailyCount === "object"
        ? prefetchedDailyCount
        : await fetchDailyCountMap(client);

    const slots = FREE_SP_SLOTS.map((s) => {
        // Lưu ý: game dùng chính xác key "PLAYER_COMPLETE_DAILT_TASK_12_<hour>" (có chữ DAILT)
        const flagKey = `PLAYER_COMPLETE_DAILT_TASK_${MISSION_TYPE_SP}_${s.key}`;
        const claimed = Number(dailyCount[flagKey]) > 0;
        const isOpenNow = vnNow.hour >= s.startHour && vnNow.hour < s.endHour;
        return {
            key: s.key,
            label: s.label,
            sp: s.sp,
            startHour: s.startHour,
            endHour: s.endHour,
            claimed,
            canClaimNow: isOpenNow && !claimed
        };
    });

    return {
        date_vn: getVnDateKey(),
        updated_at: new Date().toISOString(),
        slots
    };
}

// Đọc danh sách Nhiệm Vụ Hàng Ngày (Config.daily_task + DailyInfo) khớp 100% Mission.js & MissionMain.js
async function fetchDailyMissions(client, configs, playerState, prefetchedDailyCount = null) {
    const dailyCount = prefetchedDailyCount && typeof prefetchedDailyCount === "object"
        ? prefetchedDailyCount
        : await fetchDailyCountMap(client);

    const teamLv = Number(playerState && playerState.teamLv) || 0;
    const vipLv = Number(playerState && playerState.vipLv) || 0;
    const globalVarMap = (configs && configs.globalVarMap) || {};
    const taskDefs = Array.isArray(configs && configs.dailyTaskList) ? configs.dailyTaskList : [];
    const nowMs = Date.now();

    const items = [];
    let claimableCount = 0;
    let claimedCount = 0;

    for (const cfg of taskDefs) {
        if (!cfg) continue;
        const taskType = Number(cfg.task_type);
        if (!Number.isInteger(taskType) || taskType < 0) continue;

        // Task 12 (Nhận thể lực 12h/18h/21h) đã có thẻ Nhận Thể Lực riêng phía trên
        if (taskType === MISSION_TYPE_SP) continue;

        if (!isDailyMissionVisibleByLevel(taskType, teamLv, vipLv, globalVarMap)) {
            continue;
        }

        // Lưu ý: Server game dùng chính xác key DAILT (nhận xong) và DIALY (tiến độ)
        const hasReceived = Number(dailyCount[`PLAYER_COMPLETE_DAILT_TASK_${taskType}`]) > 0;
        const cardDef = DAILY_MISSION_CARDS[taskType] || null;
        let isCard = Boolean(cardDef);
        let progress = 0;
        let target = Math.max(0, Number(cfg.amount) || 0);
        let canClaim = false;

        if (cardDef) {
            const rawVal = Number(dailyCount[cardDef.key]) || 0;
            const isActive = cardDef.forever ? (rawVal === 1) : (rawVal * 1000 > nowMs);
            // Chỉ hiển thị nhiệm vụ thẻ nếu người chơi đang sở hữu thẻ còn hạn hoặc đã nhận hôm nay
            if (!isActive && !hasReceived) continue;
            target = 1;
            progress = 1;
            canClaim = !hasReceived && isActive;
        } else if (taskType === MISSION_TYPE_VIP) {
            target = 1;
            progress = vipLv >= 1 ? 1 : 0;
            canClaim = !hasReceived && vipLv >= 1;
        } else {
            if (target <= 0) continue;
            const rawProg = Number(dailyCount[`PLAYER_DIALY_TASK_${taskType}`]) || 0;
            progress = hasReceived ? Math.max(target, rawProg) : rawProg;
            canClaim = !hasReceived && progress >= target;
        }

        // Tổng hợp phần thưởng (3 ô từ Config.daily_task + ô thưởng thêm Mission.NR_EXTRA)
        const rewards = [];
        for (let slot = 1; slot <= 3; slot++) {
            const aType = Number(cfg[`award_type_${slot}`]) || 0;
            const aId = Number(cfg[`award_id_${slot}`]) || 0;
            let aAmt = Number(cfg[`award_amount_${slot}`]) || 0;
            if (aType <= 0 || aAmt <= 0) continue;
            if (taskType === MISSION_TYPE_VIP) {
                aAmt = aAmt + Math.max(vipLv - 1, 0) * 10;
            }
            const label = formatDailyMissionReward(aType, aId, aAmt, configs);
            if (label) rewards.push(label);
        }
        const extraRewards = DAILY_MISSION_EXTRA_REWARDS[taskType] || [];
        for (const [eType, eId, eAmt] of extraRewards) {
            const label = formatDailyMissionReward(eType, eId, eAmt, configs);
            if (label) rewards.push(label);
        }

        let intro = String(cfg.intro || "").trim();
        if (taskType === MISSION_TYPE_VIP && vipLv >= 1) {
            const totalTickets = (Number(cfg.award_amount_1) || 20) + Math.max(vipLv - 1, 0) * 10;
            intro = `VIP ${vipLv} nhận ${totalTickets} Thẻ Càn Quét mỗi ngày.`;
        }

        if (canClaim) claimableCount++;
        if (hasReceived) claimedCount++;

        items.push({
            task_type: taskType,
            name: String(cfg.name || `Nhiệm vụ #${taskType}`),
            intro,
            progress,
            target,
            hasReceived,
            canClaim,
            isCard,
            rewards
        });
    }

    // Sắp xếp: Sẵn sàng nhận lên đầu -> Chưa xong (theo % gần xong nhất) -> Đã nhận xuống cuối
    items.sort((a, b) => {
        const rankA = a.canClaim ? 0 : (a.hasReceived ? 2 : 1);
        const rankB = b.canClaim ? 0 : (b.hasReceived ? 2 : 1);
        if (rankA !== rankB) return rankA - rankB;
        if (rankA === 1) {
            const pctA = a.target > 0 ? (a.progress / a.target) : 0;
            const pctB = b.target > 0 ? (b.progress / b.target) : 0;
            if (pctB !== pctA) return pctB - pctA;
        }
        return a.task_type - b.task_type;
    });

    return {
        date_vn: getVnDateKey(),
        updated_at: new Date().toISOString(),
        claimable_count: claimableCount,
        claimed_count: claimedCount,
        total_count: items.length,
        items
    };
}

async function claimDailyFreeSp(client, configs, playerState) {
    console.log("\n[FREE-SP] Đang kiểm tra Nhiệm Vụ Hàng Ngày -> Nhận Thể Lực (12h / 18h / 21h)...");
    const beforeFreeSp = await fetchDailyFreeSpStatus(client);
    const activeSlot = beforeFreeSp.slots.find((s) => s.canClaimNow);

    if (!activeSlot) {
        const vnNow = getVnNowParts();
        const inWindow = beforeFreeSp.slots.find((s) => vnNow.hour >= s.startHour && vnNow.hour < s.endHour);
        const msg = inWindow
            ? `Khung giờ ${inWindow.label} đã nhận SP rồi`
            : `Hiện tại (${String(vnNow.hour).padStart(2, "0")}:${String(vnNow.minute).padStart(2, "0")} VN) chưa nằm trong khung 12h–14h, 18h–20h hoặc 21h–24h`;
        console.log(`[FREE-SP] Bỏ qua: ${msg}`);
        const dailyWelfare = await fetchDailyWelfare(client, configs, playerState, beforeFreeSp);
        return {
            claimed: false,
            slot: inWindow || null,
            addedSp: 0,
            dailyWelfare,
            playerState,
            summary: `Nhận SP miễn phí: ${msg}`
        };
    }

    const spBefore = Number(playerState && playerState.sp) || 0;
    // Đúng trình tự HonorItemRender.toReach: DailyTaskAward([12]) -> SpInfo([])
    const awardRes = await client.postRpc("DailyTaskAward", [MISSION_TYPE_SP]);
    if (!awardRes.ok) {
        console.log(`[FREE-SP] Lỗi DailyTaskAward([12]): ${awardRes.error || "lỗi"}`);
        const dailyWelfare = await fetchDailyWelfare(client, configs, playerState);
        return {
            claimed: false,
            slot: activeSlot,
            addedSp: 0,
            dailyWelfare,
            playerState,
            summary: `Nhận SP miễn phí (${activeSlot.label}) thất bại: ${awardRes.error || "lỗi"}`
        };
    }

    await client.postRpc("SpInfo", []);
    await sleep(300);
    const freshPlayer = await client.fetchPlayerState();
    const addedSp = Math.max(activeSlot.sp, (Number(freshPlayer.sp) || 0) - spBefore);
    const dailyWelfare = await fetchDailyWelfare(client, configs, freshPlayer);

    const summary = `Nhận SP miễn phí (${activeSlot.label}): +${addedSp} SP`;
    console.log(`[FREE-SP] Thành công! ${summary} (SP: ${spBefore} -> ${freshPlayer.sp})`);
    return {
        claimed: true,
        slot: activeSlot,
        addedSp,
        dailyWelfare,
        playerState: freshPlayer,
        summary
    };
}

// Tự động kiểm tra & nhận SP miễn phí (12h-14h / 18h-20h / 21h-24h) trước khi chạy săn mảnh / càn quét.
// Ngoài khung giờ sẽ thoát ngay (0 RPC thừa).
async function tryAutoClaimDailyFreeSp(client, configs, playerState) {
    const vnNow = getVnNowParts();
    const inWindow = FREE_SP_SLOTS.find((s) => vnNow.hour >= s.startHour && vnNow.hour < s.endHour);
    if (!inWindow) {
        return { claimed: false, slot: null, addedSp: 0, playerState, note: "" };
    }

    const beforeFreeSp = await fetchDailyFreeSpStatus(client);
    const activeSlot = beforeFreeSp.slots.find((s) => s.canClaimNow);
    if (!activeSlot) {
        console.log(`[AUTO-FREE-SP] Khung giờ ${inWindow.label} đã nhận SP rồi -> Tiếp tục tác vụ chính.`);
        return { claimed: false, slot: inWindow, addedSp: 0, playerState, note: "" };
    }

    const spBefore = Number(playerState && playerState.sp) || 0;
    const awardRes = await client.postRpc("DailyTaskAward", [MISSION_TYPE_SP]);
    if (!awardRes.ok) {
        console.log(`[AUTO-FREE-SP] Lỗi DailyTaskAward([12]) (${activeSlot.label}): ${awardRes.error || "lỗi"}`);
        return { claimed: false, slot: activeSlot, addedSp: 0, playerState, note: "" };
    }

    await client.postRpc("SpInfo", []);
    await sleep(300);
    const freshPlayer = await client.fetchPlayerState();
    const addedSp = Math.max(activeSlot.sp, (Number(freshPlayer.sp) || 0) - spBefore);
    console.log(`[AUTO-FREE-SP] Tự động nhận SP miễn phí (${activeSlot.label}): +${addedSp} SP (SP: ${spBefore} -> ${freshPlayer.sp})`);
    return {
        claimed: true,
        slot: activeSlot,
        addedSp,
        playerState: freshPlayer,
        note: ` | Nhận SP (${activeSlot.label}): +${addedSp} SP`
    };
}

// Đọc nhóm 3 (index = 2) trong ConfigGlobalVar.ACTIVITI_TITLE -> chính xác là mục "Phúc Lợi Ngày" (act_bar_title_3)
function getDailyWelfareKindSet(configs) {
    const set = Object.create(null);
    const raw = (configs && configs.globalVarMap && configs.globalVarMap.ACTIVITI_TITLE) || "";
    const groups = String(raw).trim().split(";");
    const dailyGroupStr = groups.length >= 3 ? groups[2] : "";
    let count = 0;

    if (dailyGroupStr) {
        for (const tok of dailyGroupStr.split(",")) {
            const k = parseInt(tok.trim(), 10);
            if (!Number.isNaN(k) && k > 0) {
                set[k] = true;
                count++;
            }
        }
    }

    if (count === 0) {
        for (const k of DEFAULT_DAILY_WELFARE_KINDS) set[k] = true;
    }
    return set;
}

function formatRewardLabel(r, configs) {
    const type = Number(r.type) || 0;
    const itemId = Number(r.item_id) || 0;
    const amount = Number(r.amount) || 0;
    const amtStr = amount.toLocaleString("vi-VN");

    if (type === 1) {
        const it = configs && configs.itemMap && configs.itemMap[itemId];
        return `${it ? it.name : `Vật phẩm #${itemId}`} ×${amtStr}`;
    }
    if (type === 2) {
        const eq = configs && configs.equipMap && configs.equipMap[itemId];
        return `${eq ? eq.name : `Trang bị #${itemId}`} ×${amtStr}`;
    }
    if (type === 3) return `${amtStr} Vàng`;
    if (type === 4) return `${amtStr} KC`;
    if (type === 5) return `${amtStr} SP`;
    if (type === 6) return `${amtStr} Xu Đấu Trường`;
    if (type === 7) return `${amtStr} Xu Kage`;
    if (type === 8) return `${amtStr} Xu Tranh Bá`;
    if (type === 9) return `${amtStr} Xu Bang`;
    if (type === 10) return `${amtStr} EXP Đội`;
    if (type === 11) return `${amtStr} Xu Liên SV`;
    if (type === 12) return `Nhẫn cụ #${itemId} ×${amtStr}`;
    return `Quà #${itemId || type} ×${amtStr}`;
}

function parseRewards(itemsStr, configs) {
    if (!itemsStr || typeof itemsStr !== "string") return [];
    const out = [];
    for (const part of itemsStr.split("-")) {
        const segs = part.split(",");
        if (segs.length < 3) continue;
        const type = parseInt(segs[0], 10) || 0;
        const item_id = parseInt(segs[1], 10) || 0;
        const amount = parseInt(segs[2], 10) || 0;
        if (amount <= 0) continue;
        out.push({
            type,
            item_id,
            amount,
            label: formatRewardLabel({ type, item_id, amount }, configs)
        });
    }
    return out;
}

function cleanTitle(raw) {
    const s = String(raw || "").trim();
    const semi = s.indexOf(";");
    return (semi > 0 ? s.slice(0, semi) : s).trim();
}

function cleanIntro(raw) {
    const s = String(raw || "").split("<>")[0] || "";
    return s.replace(/;/g, " ").replace(/\s+/g, " ").trim();
}

// Lấy toàn bộ danh sách mục "Hoạt động -> Phúc Lợi Ngày" + trạng thái Nhận SP miễn phí + Nhiệm Vụ Hàng Ngày (DailyInfo)
async function fetchDailyWelfare(client, configs, playerState, prefetchedFreeSp = null) {
    const dailyCount = await fetchDailyCountMap(client);
    const freeSp = prefetchedFreeSp || await fetchDailyFreeSpStatus(client, dailyCount);
    const dailyMissions = await fetchDailyMissions(client, configs, playerState, dailyCount);

    const result = {
        date_vn: getVnDateKey(),
        updated_at: new Date().toISOString(),
        claimable_count: 0,
        total_count: 0,
        free_sp: freeSp,
        daily_missions: dailyMissions,
        groups: []
    };

    const kindSet = getDailyWelfareKindSet(configs);
    const playerId = Number((playerState && playerState.rawAttr && playerState.rawAttr.id) || 0);
    const vipLv = Number((playerState && playerState.vipLv) || 0);

    // Đúng trình tự ActiveView.initLayer: GetAllEvents([]) -> GetAllEventsProcess([])
    const evRes = await client.postRpc("GetAllEvents", []);
    if (!evRes.ok || !evRes.data || !evRes.data.events) {
        console.log(`[DAILY-WELFARE] Lỗi GetAllEvents: ${evRes.error || "không có dữ liệu"}`);
        return result;
    }

    const procRes = await client.postRpc("GetAllEventsProcess", []);
    const processList = (procRes.ok && procRes.data && Array.isArray(procRes.data.process_list))
        ? procRes.data.process_list
        : [];

    const procByEventId = Object.create(null);
    for (const p of processList) {
        if (!p || !p.event_id) continue;
        const eid = Number(p.event_id);
        if (!procByEventId[eid]) procByEventId[eid] = [];
        procByEventId[eid].push(p);
    }

    const groupMap = Object.create(null);
    const rawEvents = evRes.data.events;

    for (const typeKey of Object.keys(rawEvents)) {
        const list = rawEvents[typeKey];
        if (!Array.isArray(list) || list.length === 0) continue;

        for (const ev of list) {
            if (!ev) continue;
            const kind = Number(ev.kind) || 0;
            if (!kindSet[kind]) continue; // Chỉ lấy đúng nhóm "Phúc Lợi Ngày" (Label 3)

            const id = Number(ev.id) || 0;
            const types = Number(ev.types) || 0;
            if (id <= 0 || NON_CLAIMABLE_TYPES.has(types)) continue;

            const condParts = String(ev.conditions || "").split(",");
            const target = parseInt(condParts[0], 10) || 0;
            const reqVip = parseInt(condParts[1], 10) || 0;

            let processVal = 0;
            let hasReceived = false;
            const pRows = procByEventId[id] || [];
            for (const pr of pRows) {
                if (playerId === 0 || Number(pr.player_id) === playerId) {
                    if (Number(pr.has_received) === 1) hasReceived = true;
                }
                if (Number(ev.is_global) === 1) {
                    if (Number(pr.player_id) === 0) processVal = Number(pr.process) || 0;
                } else if (playerId === 0 || Number(pr.player_id) === playerId) {
                    processVal = Number(pr.process) || 0;
                }
            }

            let canClaim = !hasReceived && target > 0 && processVal >= target;
            if (types === 13 && vipLv < reqVip) {
                canClaim = false;
            }

            if (!groupMap[kind]) {
                groupMap[kind] = {
                    kind,
                    sort: Number(ev.sort) || 0,
                    title: cleanTitle(ev.title) || `Phúc lợi #${kind}`,
                    claimable: 0,
                    items: []
                };
            }

            const rewards = parseRewards(ev.items, configs);
            groupMap[kind].items.push({
                id,
                types,
                intro: cleanIntro(ev.content) || cleanTitle(ev.title) || `Mốc #${id}`,
                process: processVal,
                target,
                hasReceived,
                canClaim,
                rewards: rewards.map((r) => r.label)
            });
            if (canClaim) {
                groupMap[kind].claimable++;
                result.claimable_count++;
            }
            result.total_count++;
        }
    }

    const sortedGroups = Object.values(groupMap).sort((a, b) => (b.sort - a.sort) || (b.kind - a.kind));
    for (const grp of sortedGroups) {
        grp.items.sort((a, b) => a.id - b.id);
    }

    result.groups = sortedGroups;
    return result;
}

async function claimDailyWelfare(client, configs, playerState, selectedEventIds = null) {
    console.log("\n[DAILY-WELFARE] Đang kiểm tra & nhận thưởng Phúc Lợi Ngày...");
    const before = await fetchDailyWelfare(client, configs, playerState);

    const filterSet = (Array.isArray(selectedEventIds) && selectedEventIds.length > 0)
        ? new Set(selectedEventIds.map((x) => Number(x)).filter((n) => n > 0))
        : null;

    const targets = [];
    for (const grp of before.groups) {
        for (const it of grp.items) {
            if (!it.canClaim) continue;
            if (filterSet && !filterSet.has(it.id)) continue;
            targets.push({ groupTitle: grp.title, item: it });
        }
    }

    if (targets.length === 0) {
        console.log("[DAILY-WELFARE] Không có mốc Phúc Lợi Ngày nào đủ điều kiện nhận.");
        return {
            claimedCount: 0,
            claimedLabels: [],
            dailyWelfare: before,
            summary: "Phúc lợi ngày: Không có mốc nào để nhận"
        };
    }

    let claimedCount = 0;
    const claimedLabels = [];

    for (const entry of targets) {
        const { item, groupTitle } = entry;
        const res = await client.postRpc("ReceivedEventAward", [item.types, item.id]);
        if (res.ok) {
            claimedCount++;
            claimedLabels.push(`${groupTitle}: ${item.intro}`);
            console.log(`[DAILY-WELFARE] Đã nhận [${groupTitle}] #${item.id} (${item.intro}) -> Quà: ${item.rewards.join(", ")}`);
        } else {
            console.log(`[DAILY-WELFARE] Lỗi nhận #${item.id} (${item.intro}): ${res.error || "lỗi"}`);
        }
        await sleep(450);
    }

    // Đồng bộ lại trạng thái Phúc Lợi Ngày & thông số tài khoản sau khi nhận
    const after = await fetchDailyWelfare(client, configs, playerState);
    const freshPlayer = await client.fetchPlayerState();

    const summary = claimedCount > 0
        ? `Nhận ${claimedCount}/${targets.length} mốc Phúc Lợi Ngày (còn ${after.claimable_count} mốc có thể nhận)`
        : "Phúc lợi ngày: Không nhận được mốc nào";

    console.log(`[DAILY-WELFARE] Hoàn tất: ${summary}`);
    return {
        claimedCount,
        claimedLabels,
        dailyWelfare: after,
        playerState: freshPlayer,
        summary
    };
}

// Nhận thưởng Nhiệm Vụ Hàng Ngày (DailyTaskAward([task_type]) -> SpInfo([]))
async function claimDailyMissions(client, configs, playerState, selectedTaskTypes = null) {
    console.log("\n[DAILY-MISSION] Đang kiểm tra & nhận thưởng Nhiệm Vụ Hàng Ngày...");
    const before = await fetchDailyWelfare(client, configs, playerState);
    const missions = before.daily_missions || { items: [], claimable_count: 0 };

    const filterSet = (Array.isArray(selectedTaskTypes) && selectedTaskTypes.length > 0)
        ? new Set(selectedTaskTypes.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0))
        : null;

    const targets = (missions.items || []).filter((it) => {
        if (!it || !it.canClaim) return false;
        if (filterSet && !filterSet.has(Number(it.task_type))) return false;
        return true;
    });

    if (targets.length === 0) {
        console.log("[DAILY-MISSION] Không có Nhiệm Vụ Hàng Ngày nào đủ điều kiện nhận.");
        return {
            claimedCount: 0,
            claimedLabels: [],
            dailyWelfare: before,
            playerState,
            summary: "Nhiệm vụ hàng ngày: Không có nhiệm vụ nào để nhận"
        };
    }

    let claimedCount = 0;
    const claimedLabels = [];

    for (const item of targets) {
        const res = await client.postRpc("DailyTaskAward", [Number(item.task_type)]);
        if (res.ok) {
            claimedCount++;
            claimedLabels.push(item.name);
            console.log(`[DAILY-MISSION] Đã nhận [#${item.task_type}] ${item.name} -> Quà: ${(item.rewards || []).join(", ")}`);
        } else {
            console.log(`[DAILY-MISSION] Lỗi nhận [#${item.task_type}] ${item.name}: ${res.error || "lỗi"}`);
        }
        await sleep(400);
    }

    await client.postRpc("SpInfo", []);
    await sleep(250);

    const freshPlayer = await client.fetchPlayerState();
    const after = await fetchDailyWelfare(client, configs, freshPlayer);
    const remainClaimable = (after.daily_missions && Number(after.daily_missions.claimable_count)) || 0;

    const summary = claimedCount > 0
        ? `Nhận ${claimedCount}/${targets.length} Nhiệm Vụ Hàng Ngày (${claimedLabels.slice(0, 4).join(", ")}${claimedLabels.length > 4 ? "..." : ""}) — còn ${remainClaimable} có thể nhận`
        : "Nhiệm vụ hàng ngày: Không nhận được nhiệm vụ nào";

    console.log(`[DAILY-MISSION] Hoàn tất: ${summary}`);
    return {
        claimedCount,
        claimedLabels,
        dailyWelfare: after,
        playerState: freshPlayer,
        summary
    };
}

// Nhận riêng các nhóm Phúc Lợi Ngày theo danh sách kind (VD: [1020] = Phúc Lợi Thể Lực để cộng SP ngay trước khi càn quét)
async function claimDailyWelfareByKinds(client, configs, playerState, allowedKinds = []) {
    const kindSet = new Set(
        (Array.isArray(allowedKinds) ? allowedKinds : [])
            .map((k) => Number(k))
            .filter((k) => k > 0)
    );
    if (kindSet.size === 0) {
        return { claimedCount: 0, claimedLabels: [], dailyWelfare: null, playerState, summary: "" };
    }

    const before = await fetchDailyWelfare(client, configs, playerState);
    const eventIds = [];
    for (const grp of (before.groups || [])) {
        if (!kindSet.has(Number(grp.kind))) continue;
        for (const it of (grp.items || [])) {
            if (it && it.canClaim && Number(it.id) > 0) {
                eventIds.push(Number(it.id));
            }
        }
    }

    if (eventIds.length === 0) {
        console.log(`[DAILY-WELFARE] Không có mốc Phúc Lợi (kind=${Array.from(kindSet).join(",")}) nào đủ điều kiện nhận.`);
        return { claimedCount: 0, claimedLabels: [], dailyWelfare: before, playerState, summary: "" };
    }

    const out = await claimDailyWelfare(client, configs, playerState, eventIds);
    await client.postRpc("SpInfo", []);
    const freshPlayer = await client.fetchPlayerState();
    return {
        ...out,
        playerState: freshPlayer
    };
}

// Nhận sớm Nhiệm Vụ Hàng Ngày miễn phí (VIP Thẻ Càn Quét #13 + các Thẻ Tháng/Tuần/Vĩnh Viễn đang hoạt động) trước khi đi càn quét
const EARLY_FREE_DAILY_MISSION_IDS = [13, 0, 1, 19, 21, 23, 24, 25, 26, 27];
async function claimEarlyFreeDailyMissions(client, configs, playerState) {
    return claimDailyMissions(client, configs, playerState, EARLY_FREE_DAILY_MISSION_IDS);
}

module.exports = {
    getDailyWelfareKindSet,
    fetchDailyFreeSpStatus,
    fetchDailyMissions,
    claimDailyFreeSp,
    tryAutoClaimDailyFreeSp,
    fetchDailyWelfare,
    claimDailyWelfare,
    claimDailyWelfareByKinds,
    claimDailyMissions,
    claimEarlyFreeDailyMissions
};
